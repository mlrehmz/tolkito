import { execFile } from "node:child_process";

const names = ["GROQ_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"] as const;
type Lookup = (name: string) => Promise<string>;
function lookup(name: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      "secret-tool",
      ["lookup", "application", "tolkito", "credential", name],
      { timeout: 3000, maxBuffer: 4096, encoding: "utf8" },
      (error, stdout) => resolve(error ? "" : stdout.trim()),
    );
  });
}
/** Explicit opt-in, owner service only. Environment overrides the operating-system keyring. */
export async function ownerEnvironment(
  env: NodeJS.ProcessEnv,
  read: Lookup = lookup,
): Promise<NodeJS.ProcessEnv> {
  const result = { ...env };
  if (env.TOLKITO_KEYRING !== "1") return result;
  await Promise.all(
    names.map(async (name) => {
      if (result[name]) return;
      try {
        const value = await read(name);
        if (
          value &&
          value.length <= 4096 &&
          ![...value].some((char) => [0, 10, 13].includes(char.charCodeAt(0)))
        )
          result[name] = value;
      } catch {
        /* Missing or locked keyring leaves setup unavailable without logging secrets. */
      }
    }),
  );
  return result;
}
