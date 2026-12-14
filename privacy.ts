#!/usr/bin/env node

/** Fail-closed checks for content currently present in the Git index. */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

type FindingCategory =
  | "private-path"
  | "secret"
  | "machine-path"
  | "email"
  | "session-artifact"
  | "symlink"
  | "binary"
  | "forbidden-workflow"
  | "unscannable";

interface IndexedEntry {
  readonly mode: string;
  readonly objectId: string;
  readonly stage: number;
  readonly path: string;
}

interface Finding {
  readonly path: string;
  readonly category: FindingCategory;
  readonly line?: number;
}

const MACHINE_PATH_PATTERNS = [
  /\x2f(?:home|Users|mnt)\x2f[^\s"'<>|]+/gi,
  /[A-Za-z]:[\\/]Users[\\/][^\s"'<>|]+/gi,
  /\x2frun\x2fuser\x2f[0-9]+(?:\x2f[^\s"'<>|]*)?/gi,
];

const SECRET_PATTERNS = [
  /-----BEGIN\s+(?:(?:RSA|EC|OPENSSH|DSA)\s+)?PRIVATE\s+KEY-----/gi,
  /\b(?:gsk|cfut)_[A-Za-z0-9_-]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/g,
  /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g,
  /(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|private[_-]?key)\s*[:=]\s*["'](?!(?:placeholder|example|dummy|synthetic|replace[-_ ]?me))[^"'\r\n]{20,}["']/gi,
];

const SESSION_ARTIFACT_PATTERNS = [
  /(?:^|\/)(?:\.codex|\.agents|\.claude|\.cursor|AGENTS\.md|agent-config|session-notes|rollout_summaries)(?:\/|$)/i,
  /(?:^|\/)(?:session|conversation|chatgpt|codex)[^/]*\.(?:jsonl|json|md)$/i,
  /(?:^|\/)(?:assistant|codex|chatgpt)[-_](?:session|conversation|transcript)(?:[-_.][^/]*)?$/i,
];

const PRIVATE_PATH_PATTERNS = [
  /^(?:Vault|spec)(?:\/|$)/i,
  /^(?:ARCHITECTURE|AGENT_EVOLUTION)\.md$/i,
  /(?:^|\/)(?:\.codex|\.agents|\.claude|\.cursor|agent-config|session-notes|rollout_summaries)(?:\/|$)/i,
  /(?:^|\/)(?:AGENTS\.md|\.gitconfig|known_hosts|authorized_keys)$/i,
  /(?:^|\/)(?:\.ssh|\.aws|\.config\/gcloud|profiles?|coverage|test-results|node_modules|dist)(?:\/|$)/i,
  /(?:^|\/)[^/]+\.(?:log|db|sqlite(?:3)?)(?:-[^/]*)?$/i,
];

const SECRET_PATH_PATTERNS = [
  /(?:^|\/)(?:[^/]+\.(?:pem|key|p12|pfx)|id_(?:rsa|ecdsa|ed25519)|credentials?[^/]*|secrets?[^/]*)$/i,
];

const NPM_LOCK_PATH = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json)$/i;

function addTextMatches(
  findings: Finding[],
  path: string,
  text: string,
  category: FindingCategory,
  pattern: RegExp,
): void {
  let line = 1;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index;
    while (cursor < index) {
      if (text.charCodeAt(cursor) === 10) line += 1;
      cursor += 1;
    }
    findings.push({ path, category, line });
  }
}

function decodeText(bytes: Buffer, decoder: TextDecoder): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    const text = decoder.decode(bytes);
    const sample = bytes.subarray(0, Math.min(bytes.length, 8_000));
    let controls = 0;
    for (const byte of sample) {
      if ((byte < 32 && byte !== 9 && byte !== 10 && byte !== 12 && byte !== 13) || byte === 127) {
        controls += 1;
      }
    }
    return sample.length > 0 && controls / sample.length > 0.3 ? undefined : text;
  } catch {
    return undefined;
  }
}

/** Read every index entry, including conflict stages, without consulting the worktree. */
function repositoryRoot(): string {
  const output = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: null,
    maxBuffer: 1024 * 1024,
  });
  if (output[output.length - 1] !== 10) throw new Error("Git returned an invalid repository root");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(output.subarray(0, -1));
  } catch {
    throw new Error("Repository path is not valid UTF-8");
  }
}

function listIndex(root: string): IndexedEntry[] {
  const output = execFileSync("git", ["ls-files", "--stage", "-z"], {
    cwd: root,
    encoding: null,
    maxBuffer: 64 * 1024 * 1024,
  });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: IndexedEntry[] = [];
  let offset = 0;

  while (offset < output.length) {
    const end = output.indexOf(0, offset);
    if (end < 0) throw new Error("Git returned a truncated index listing");
    const record = output.subarray(offset, end);
    const separator = record.indexOf(9);
    if (separator < 0) throw new Error("Git returned a malformed index record");

    const metadata = record.subarray(0, separator).toString("ascii");
    const match = /^(\d{6}) ([0-9a-f]{40}|[0-9a-f]{64}) ([0-3])$/.exec(metadata);
    if (!match?.[1] || !match[2] || !match[3])
      throw new Error("Git returned an unsupported index entry");

    let path: string;
    try {
      path = decoder.decode(record.subarray(separator + 1));
    } catch {
      throw new Error("Git index contains a path that is not valid UTF-8");
    }

    entries.push({
      mode: match[1],
      objectId: match[2],
      stage: Number(match[3]),
      path,
    });
    offset = end + 1;
  }
  return entries;
}

/** Inspect staged object contents and path metadata, never printing matched text. */
function inspectIndex(root: string, entries: readonly IndexedEntry[]): Finding[] {
  const findings: Finding[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });

  for (const entry of entries) {
    const indexedPath = entry.path;
    if (PRIVATE_PATH_PATTERNS.some((pattern) => pattern.test(indexedPath))) {
      findings.push({ path: entry.path, category: "private-path" });
    }
    if (SESSION_ARTIFACT_PATTERNS.some((pattern) => pattern.test(indexedPath))) {
      findings.push({ path: entry.path, category: "session-artifact" });
    }
    if (
      /(?:^|\/)\.env(?:\.[^/]+)?$/i.test(indexedPath) &&
      !/\.(?:example|sample|template)$/i.test(indexedPath)
    ) {
      findings.push({ path: entry.path, category: "secret" });
    }
    if (SECRET_PATH_PATTERNS.some((pattern) => pattern.test(indexedPath))) {
      findings.push({ path: entry.path, category: "secret" });
    }
    if (/(?:^|\/)\.github\/workflows(?:\/|$)/i.test(indexedPath)) {
      findings.push({ path: entry.path, category: "forbidden-workflow" });
    }
    if (entry.mode === "120000") {
      findings.push({ path: entry.path, category: "symlink" });
    }
    if (entry.mode === "160000") {
      findings.push({ path: entry.path, category: "unscannable" });
      continue;
    }
    if (!["100644", "100755", "120000"].includes(entry.mode)) {
      findings.push({ path: entry.path, category: "unscannable" });
      continue;
    }

    let bytes: Buffer;
    try {
      bytes = execFileSync("git", ["cat-file", "blob", entry.objectId], {
        cwd: root,
        encoding: null,
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch {
      throw new Error("Unable to read an indexed blob for privacy inspection");
    }
    // Only the inspected synthetic capture from tests/04/readme.cjs is permitted.
    // Any change to the image requires fresh visual and metadata review.
    if (
      indexedPath === "docs/images/workspace.png" &&
      entry.mode === "100644" &&
      createHash("sha256").update(bytes).digest("hex") ===
        "d3184248526eba47fe628dc5547de232de60b13132ee66b23776bbc095bf747d"
    )
      continue;
    const text = decodeText(bytes, decoder);
    if (text === undefined) {
      findings.push({ path: entry.path, category: "binary" });
      continue;
    }

    for (const pattern of MACHINE_PATH_PATTERNS) {
      addTextMatches(findings, entry.path, indexedPath, "machine-path", pattern);
      addTextMatches(findings, entry.path, text, "machine-path", pattern);
    }
    for (const pattern of SECRET_PATTERNS) {
      addTextMatches(findings, entry.path, text, "secret", pattern);
    }

    if (!NPM_LOCK_PATH.test(indexedPath)) {
      const emailPattern = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
      addTextMatches(findings, entry.path, text, "email", emailPattern);
    }
  }
  return findings;
}

function main(): number {
  const root = repositoryRoot();
  const uniqueFindings = new Map<string, Finding>();
  for (const finding of inspectIndex(root, listIndex(root))) {
    uniqueFindings.set(
      JSON.stringify([finding.path, finding.category, finding.line ?? null]),
      finding,
    );
  }
  const findings = [...uniqueFindings.values()];
  for (const finding of findings) {
    const line = finding.line === undefined ? "" : `:${finding.line}`;
    process.stdout.write(`${JSON.stringify(finding.path)}${line} [${finding.category}]\n`);
  }
  if (findings.length > 0) {
    process.stderr.write(`Privacy check failed with ${findings.length} finding(s).\n`);
    return 1;
  }
  process.stdout.write("Privacy check passed: all indexed files were inspected.\n");
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown inspection failure";
    process.stderr.write(`Privacy check could not complete: ${message}\n`);
    process.exitCode = 2;
  }
}
