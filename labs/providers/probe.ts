import { probe } from "./client.ts";

try {
  const result = await probe(process.env, process.argv[2] ?? "");
  console.log(result);
  if (!result.matched) process.exitCode = 1;
} catch {
  console.error(
    "Probe failed. Check provider selection, configuration, transport and response format.",
  );
  process.exitCode = 1;
}
