import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";

/** Discover only layer-owned test files; never fall back to Node's default search. */
async function discoverFiles(layer?: string): Promise<string[]> {
  const root = resolve("tests");
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d{2}$/.test(entry.name)) continue;
    if (layer !== undefined && entry.name !== layer) continue;
    for (const file of await readdir(resolve(root, entry.name), { withFileTypes: true })) {
      if (file.isFile() && file.name.endsWith(".test.ts")) {
        files.push(resolve(root, entry.name, file.name));
      }
    }
  }
  files.sort();
  if (files.length === 0) throw new Error("No matching test files");
  return files;
}

/** Deterministic, fail-closed selector for the Node 22 lab acceptance suite. */
async function main(arguments_: readonly string[]): Promise<void> {
  let layer: string | undefined;
  let caseId: string | undefined;
  if (arguments_.length > 0) {
    if (
      arguments_[0] !== "--layer" ||
      (arguments_.length !== 2 && arguments_.length !== 3) ||
      !/^\d{2}$/.test(arguments_[1] ?? "")
    )
      throw new Error("Usage: run-tests.ts [--layer NN [NN.N]]");
    layer = arguments_[1];
    caseId = arguments_[2];
    if (
      caseId !== undefined &&
      (!/^\d{2}\.[1-9]\d*$/.test(caseId) || !caseId.startsWith(`${layer}.`))
    ) {
      throw new Error("Case must be NN.N and belong to the selected layer");
    }
  }
  const files = await discoverFiles(layer);
  let completed = false;
  let accepted = false;
  let actualTests = 0;
  const stream = run({
    files,
    concurrency: 1,
    execArgv: ["--experimental-strip-types"],
    ...(caseId === undefined ? {} : { testNamePatterns: [`^${caseId.replace(".", "\\.")} `] }),
  });
  stream.on("test:summary", (summary) => {
    // Node counts an empty file as a passing wrapper in its aggregate summary.
    // File summaries count actual node:test cases and close that false-pass path.
    if (summary.file !== undefined) {
      actualTests += summary.counts.tests;
      return;
    }
    completed = true;
    const counts = summary.counts;
    accepted =
      counts.tests > 0 &&
      counts.passed > 0 &&
      summary.success &&
      counts.cancelled === 0 &&
      counts.skipped === 0 &&
      counts.todo === 0;
  });
  for await (const chunk of stream.compose(spec)) process.stdout.write(chunk);
  if (!completed || !accepted || actualTests === 0)
    throw new Error(
      "Test selection failed: require at least one passing test and no failures, cancellations, skips or TODOs",
    );
}

await main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
