import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { cloudTransport } from "./cloud.ts";
import { localProvider, NotDispatchedError, type Provider } from "./index.ts";
import type { Approval } from "./session.ts";

export type InferenceVendor = "manual" | "local" | "groq" | "cloudflare";
export type TransferReview = { id: string; preview: string };
export type InferenceModel = {
  id: string;
  name: string;
  available: boolean;
  verification: "configured" | "advertised" | "catalog" | "verified";
  capabilities: string[];
  reason?: string;
};
export type InferenceView = {
  kind: "inference";
  active: { provider: InferenceVendor; model: string };
  providers: {
    id: InferenceVendor;
    name: string;
    configured: boolean;
    reason?: string;
    models: InferenceModel[];
  }[];
  runtime: {
    approval: "automatic" | "browser" | "terminal";
    transfer?: TransferReview;
    freeOnly: boolean;
    requestLimit: number;
    used: number;
    confirmedTokens: number;
    unknownRequests: number;
    pending?: { attempt: string; model: string };
  };
  error?: string;
};
export interface InferenceRuntime {
  readonly provider: Provider | undefined;
  view(): InferenceView;
  execute(input: unknown): Promise<InferenceView>;
  close(): void;
}
export type RuntimeOptions = {
  readOnly?: boolean;
  env: NodeJS.ProcessEnv;
  approve?: Approval;
  review?: {
    pending(): TransferReview | undefined;
    decide(id: string, allow: boolean): boolean;
  };
  fetch?: typeof fetch;
  local?: { endpoint: string; model: string };
  initial?: { provider: InferenceVendor; model: string };
};
const names = {
  manual: "Manual notes",
  local: "Local Writer",
  groq: "Groq",
  cloudflare: "Cloudflare",
};
const defaults = {
  groq: "openai/gpt-oss-20b",
  cloudflare: "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
};
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function vendor(value: unknown): value is InferenceVendor {
  return typeof value === "string" && Object.hasOwn(names, value);
}
function model(
  id: string,
  verification: InferenceModel["verification"],
  available = true,
): InferenceModel {
  return {
    id,
    name: id,
    available,
    verification,
    capabilities: ["Text conversation", "512 output tokens per reply", "32 KiB prompt limit"],
    ...(verification === "verified"
      ? {
          reason:
            "A visible reply completed successfully in this profile. Future availability may change.",
        }
      : verification === "catalog"
        ? { reason: "Listed for this account. Generation compatibility has not been smoke-tested." }
        : verification === "advertised"
          ? {
              reason:
                "Advertised model. Refresh the catalog to check account listing; generation is not verified.",
            }
          : {}),
  };
}

async function catalogBody(response: Response): Promise<unknown> {
  if (!response.body) throw Error("Catalog unavailable");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 1048576) throw Error("Catalog unavailable");
      chunks.push(chunk.value);
    }
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    ) as unknown;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Profile-owned settings and conservative hosted accounting. Status never makes a network request. */
export function openInference(dir: string, options: RuntimeOptions): InferenceRuntime {
  if (!options.readOnly) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const privateStorage = (path: string, directory: boolean) => {
    const entry = lstatSync(path);
    if (
      entry.isSymbolicLink() ||
      (directory ? !entry.isDirectory() : !entry.isFile()) ||
      (entry.mode & 0o077) !== 0 ||
      (process.getuid && entry.uid !== process.getuid())
    )
      throw Error("Inference storage must be private and owned by the current user");
  };
  privateStorage(dir, true);
  const path = join(dir, "inference.sqlite");
  let exists = false;
  try {
    privateStorage(path, false);
    exists = true;
  } catch (cause) {
    if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT")) throw cause;
  }
  const db = new DatabaseSync(options.readOnly && !exists ? ":memory:" : path, {
    readOnly: !!options.readOnly && exists,
  });
  if (!options.readOnly) chmodSync(path, 0o600);
  if (!options.readOnly || !exists)
    db.exec(
      "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS selection(singleton INTEGER PRIMARY KEY CHECK(singleton=1), provider TEXT NOT NULL, model TEXT NOT NULL); CREATE TABLE IF NOT EXISTS requests(attempt TEXT PRIMARY KEY, model TEXT NOT NULL, maximum INTEGER NOT NULL, tokens INTEGER); CREATE TABLE IF NOT EXISTS model_success(provider TEXT NOT NULL, model TEXT NOT NULL, PRIMARY KEY(provider,model))",
    );
  const env = { ...options.env };
  const request = options.fetch ?? fetch;
  const freeOnly = env.TOLKITO_FREE_ONLY === "1";
  const requestLimit = Number(env.TOLKITO_REQUEST_LIMIT ?? 5);
  if (!Number.isSafeInteger(requestLimit) || requestLimit < 1 || requestLimit > 1000) {
    db.close();
    throw Error("TOLKITO_REQUEST_LIMIT must be between 1 and 1000");
  }
  const catalog: Record<InferenceVendor, InferenceModel[]> = {
    manual: [],
    local: options.local ? [model(options.local.model, "configured")] : [],
    groq: [model(defaults.groq, "advertised")],
    cloudflare: [model(defaults.cloudflare, "advertised")],
  };
  const problems: Partial<Record<InferenceVendor, string>> = {};
  let error: string | undefined;
  let active: InferenceView["active"] = { provider: "manual", model: "" };
  let selected: Provider | undefined;
  let dispatching = false;
  let refreshing = false;
  let closed = false;
  const saved = db.prepare("SELECT provider,model FROM selection WHERE singleton=1").get();
  if (saved && vendor(saved.provider) && typeof saved.model === "string")
    active = { provider: saved.provider, model: saved.model };
  else if (options.initial) active = { ...options.initial };
  if (active.provider !== "manual" && !catalog[active.provider].some((m) => m.id === active.model))
    catalog[active.provider].push(model(active.model, "advertised"));
  for (const id of Object.keys(catalog) as InferenceVendor[]) {
    catalog[id] = catalog[id].map((entry) =>
      db.prepare("SELECT 1 FROM model_success WHERE provider=? AND model=?").get(id, entry.id)
        ? model(entry.id, "verified", entry.available)
        : entry,
    );
  }
  function configuration(id: InferenceVendor): string | undefined {
    if (id === "local" && !options.local)
      return "No local writer configured. Set TOLKITO_LOCAL_ENDPOINT and TOLKITO_LOCAL_MODEL.";
    if (id === "groq" && !env.GROQ_API_KEY) return "Set GROQ_API_KEY in the owner environment.";
    if (
      id === "cloudflare" &&
      (!env.CLOUDFLARE_API_TOKEN || !/^[a-fA-F0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID ?? ""))
    )
      return "Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the owner environment.";
    if ((id === "groq" || id === "cloudflare") && !freeOnly)
      return `Verify billing is disabled and set TOLKITO_FREE_ONLY=1. Hosted requests use the selected provider within the workspace allowance.`;
    return undefined;
  }
  function usage() {
    const count = db
      .prepare(
        "SELECT count(*) AS used, coalesce(sum(tokens), 0) AS confirmed, count(*) - count(tokens) AS unknown FROM requests",
      )
      .get();
    const pending = db
      .prepare("SELECT attempt, model FROM requests WHERE tokens IS NULL LIMIT 1")
      .get();
    const transfer = options.review?.pending();
    return {
      approval: options.review
        ? ("browser" as const)
        : options.approve
          ? ("terminal" as const)
          : ("automatic" as const),
      ...(transfer ? { transfer } : {}),
      freeOnly,
      requestLimit,
      used: Number(count?.used ?? 0),
      confirmedTokens: Number(count?.confirmed ?? 0),
      unknownRequests: Number(count?.unknown ?? 0),
      ...(pending
        ? { pending: { attempt: String(pending.attempt), model: String(pending.model) } }
        : {}),
    };
  }
  function view(): InferenceView {
    return {
      kind: "inference",
      active: { ...active },
      providers: (Object.keys(names) as InferenceVendor[]).map((id) => {
        const reason = configuration(id) ?? problems[id];
        return {
          id,
          name: names[id],
          configured: !configuration(id),
          ...(reason ? { reason } : {}),
          models: structuredClone(catalog[id]),
        };
      }),
      runtime: usage(),
      ...(error ? { error } : {}),
    };
  }
  function build(): Provider | undefined {
    if (active.provider === "manual") return undefined;
    const issue = configuration(active.provider);
    if (issue) {
      error = issue;
      return undefined;
    }
    if (active.provider === "local" && options.local)
      return localProvider(options.local.endpoint, active.model);
    if (active.provider !== "groq" && active.provider !== "cloudflare") return undefined;
    const transport = cloudTransport(active.provider, env, active.model, request);
    return {
      model: transport.model,
      supervised: true,
      ...(transport.peerTools ? { peerTools: true as const } : {}),
      async *stream(input) {
        const { brief, text, attempt, signal } = input;
        if (signal.aborted) throw new NotDispatchedError("Transfer cancelled before dispatch");
        if (closed || dispatching) throw new NotDispatchedError("Writer is busy or closed");
        dispatching = true;
        let transportStarted = false;
        try {
          const maxOutput = input.maxOutput ?? 512;
          if (maxOutput !== 512 && maxOutput !== 1024)
            throw Error("Shorten the prompt before sending");
          const promptBytes = Buffer.byteLength(brief) + Buffer.byteLength(text);
          const maximum = promptBytes + 512 + maxOutput;
          if (promptBytes > 32768 || !/^[A-Za-z0-9_-]{1,128}$/.test(attempt))
            throw Error("Shorten the prompt before sending");
          const status = usage();
          if (status.pending)
            throw Error(
              "Check provider usage and resolve the interrupted request before sending again",
            );
          if (status.used >= requestLimit)
            throw Error(
              "Request allowance reached. Increase TOLKITO_REQUEST_LIMIT only after checking your free allowance",
            );
          const preview = JSON.stringify({
            provider: active.provider,
            model: transport.model,
            brief,
            text,
            maxOutput,
            ...(input.peerTool ? { consultPeer: input.peerTool } : {}),
          }).replace(
            /[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,
            (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
          );
          if (options.approve && !(await options.approve(preview, signal)))
            throw Error("Transfer declined. No request was sent");
          signal.throwIfAborted();
          db.prepare("INSERT INTO requests VALUES(?,?,?,NULL)").run(
            attempt,
            transport.model,
            maximum,
          );
          let visible = false;
          transportStarted = true;
          for await (const part of transport.stream(input)) {
            if (part.type === "delta" && part.text.trim()) visible = true;
            if (part.type === "done") {
              if (!Number.isSafeInteger(part.tokens) || part.tokens < 1 || part.tokens > maximum)
                throw Error("Provider usage could not be confirmed");
              db.prepare("UPDATE requests SET tokens=? WHERE attempt=?").run(part.tokens, attempt);
              if (!visible && !part.peerAction && !part.truncated)
                throw Error("No visible reply. Check provider usage and revise the prompt");
              db.prepare("INSERT OR IGNORE INTO model_success VALUES(?,?)").run(
                active.provider,
                transport.model,
              );
              catalog[active.provider] = catalog[active.provider].map((entry) =>
                entry.id === transport.model ? model(entry.id, "verified", true) : entry,
              );
              error = undefined;
            }
            yield part;
          }
        } catch (cause) {
          // Only these adapter-owned messages are public; provider bodies and secrets never are.
          const message = cause instanceof Error ? cause.message : "";
          error =
            /^(Check provider|Verify credentials|Check model|Shorten the prompt|Request allowance|Transfer declined|No visible reply|Provider usage)/.test(
              message,
            )
              ? message
              : "Provider outcome unknown. Check usage before trying again";
          if (!transportStarted) throw new NotDispatchedError(error);
          throw Error(error);
        } finally {
          dispatching = false;
        }
      },
    };
  }
  try {
    selected = options.readOnly ? undefined : build();
    if (!saved && options.initial && selected)
      db.prepare("INSERT INTO selection VALUES(1,?,?)").run(active.provider, active.model);
  } catch {
    error = "Invalid saved provider configuration. Choose a configured writer.";
  }
  return {
    get provider() {
      return selected;
    },
    view,
    async execute(input) {
      if (closed) throw Error("Inference runtime closed");
      if (!record(input) || typeof input.action !== "string") {
        error = "Invalid writer action";
        return view();
      }
      if (input.action === "status") return view();
      if (options.readOnly) {
        error = "Recovery image · writer settings are read-only.";
        return view();
      }
      if (input.action === "approveTransfer" || input.action === "declineTransfer") {
        if (
          typeof input.id !== "string" ||
          input.confirm !== true ||
          Object.keys(input).some((key) => !["action", "id", "confirm"].includes(key))
        )
          error = "Confirm the exact transfer review before deciding.";
        else
          error = options.review?.decide(input.id, input.action === "approveTransfer")
            ? undefined
            : "Transfer review is stale or unavailable.";
        return view();
      }
      if (dispatching || refreshing) {
        error = refreshing
          ? "Wait for the catalog refresh before changing writer settings"
          : "Wait for the current reply before changing writer settings";
        return view();
      }
      if (input.action === "select" && vendor(input.provider) && typeof input.model === "string") {
        const id = input.provider;
        const issue = configuration(id);
        if (issue) error = issue;
        else if (id !== "manual" && !catalog[id].some((m) => m.id === input.model && m.available))
          error = "Choose an available model from the configured catalog";
        else {
          const next = { provider: id, model: id === "manual" ? "" : input.model };
          const old = active;
          active = next;
          try {
            const provider = build();
            db.prepare(
              "INSERT INTO selection VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET provider=excluded.provider,model=excluded.model",
            ).run(active.provider, active.model);
            selected = provider;
            error = undefined;
          } catch {
            active = old;
            error = "Invalid provider configuration. Selection was not changed.";
          }
        }
      } else if (
        input.action === "refresh" &&
        (input.provider === "groq" || input.provider === "cloudflare")
      ) {
        const id = input.provider;
        const issue = configuration(id);
        if (issue) {
          error = issue;
          return view();
        }
        const url =
          id === "groq"
            ? "https://api.groq.com/openai/v1/models"
            : `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/models/search?task=Text%20Generation&per_page=100`;
        refreshing = true;
        try {
          const entries: unknown[] = [];
          const signal = AbortSignal.timeout(10000);
          for (let page = 1; page <= 10; page++) {
            const response = await request(page === 1 ? url : `${url}&page=${page}`, {
              method: "GET",
              headers: {
                authorization: `Bearer ${id === "groq" ? env.GROQ_API_KEY : env.CLOUDFLARE_API_TOKEN}`,
              },
              redirect: "error",
              signal,
            });
            if (!response.ok) {
              await response.body?.cancel();
              throw Error(
                [401, 403].includes(response.status)
                  ? "Verify credentials and account permissions"
                  : response.status === 429
                    ? "Catalog rate limit reached. Try again later"
                    : "Catalog unavailable. Your selected writer is unchanged",
              );
            }
            const data = await catalogBody(response);
            const items = record(data) ? (id === "groq" ? data.data : data.result) : undefined;
            if (
              !Array.isArray(items) ||
              items.length > 1000 ||
              (id === "cloudflare" && record(data) && data.success === false)
            )
              throw Error("Catalog unavailable. Your selected writer is unchanged");
            entries.push(...items);
            if (entries.length > 1000)
              throw Error("Catalog too large. Your selected writer is unchanged");
            const info = record(data) && record(data.result_info) ? data.result_info : undefined;
            const totalPages =
              info && Number.isSafeInteger(info.total_pages) ? Number(info.total_pages) : undefined;
            if (
              id === "groq" ||
              (totalPages !== undefined ? page >= totalPages : items.length < 100)
            )
              break;
            if (page === 10) throw Error("Catalog too large. Your selected writer is unchanged");
          }
          const models: InferenceModel[] = [];
          for (const entry of entries) {
            if (!record(entry)) continue;
            const value = id === "groq" ? entry.id : entry.name;
            if (typeof value !== "string" || !/^[A-Za-z0-9@][A-Za-z0-9@/_.:-]{0,255}$/.test(value))
              continue;
            const supported =
              entry.active !== false && !/whisper|orpheus|embed|guard|tts/i.test(value);
            models.push({
              ...model(
                value,
                db
                  .prepare("SELECT 1 FROM model_success WHERE provider=? AND model=?")
                  .get(id, value)
                  ? "verified"
                  : "catalog",
                supported,
              ),
              ...(!supported
                ? { reason: "This model is unavailable or does not support writing conversations." }
                : {}),
            });
          }
          if (!models.length)
            throw Error("No compatible models were returned. Your selected writer is unchanged");
          if (active.provider === id && !models.some((entry) => entry.id === active.model)) {
            const previous = catalog[id].find((entry) => entry.id === active.model);
            models.push({
              ...(previous ?? model(active.model, "advertised", false)),
              available: false,
              reason:
                "The active model is not listed in the refreshed account catalog. Your selection is unchanged; choose another available model if needed.",
            });
          }
          catalog[id] = models;
          delete problems[id];
          error = undefined;
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "";
          error = /^(Verify credentials|Catalog |No compatible)/.test(message)
            ? message
            : "Catalog unavailable. Your selected writer is unchanged";
          problems[id] = error;
        } finally {
          refreshing = false;
        }
      } else if (
        input.action === "resolve" &&
        typeof input.attempt === "string" &&
        Number.isSafeInteger(input.tokens) &&
        Number(input.tokens) >= 0 &&
        input.confirm === true
      ) {
        const result = db
          .prepare("UPDATE requests SET tokens=? WHERE attempt=? AND tokens IS NULL AND maximum>=?")
          .run(Number(input.tokens), input.attempt, Number(input.tokens));
        error = result.changes ? undefined : "No interrupted request matches this usage";
      } else error = "Invalid writer action";
      return view();
    },
    close() {
      closed = true;
      db.close();
    },
  };
}
