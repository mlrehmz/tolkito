import { endingQuery, f2 } from "../../tests/fixtures/context/f2.ts";
import { RetrievalStudy } from "../retrieval/study.ts";

function prompt() {
  const study = new RetrievalStudy(f2);
  try {
    const result = study.query("causal", endingQuery);
    if (
      result.status !== "ok" ||
      result.evidence.length !== 1 ||
      result.evidence[0]?.id !== "formal"
    )
      throw new Error("Unexpected evidence");
    return [result.evidence[0].text, endingQuery.text, "Answer in one word."].join("\n");
  } finally {
    study.close();
  }
}

export async function probe(env: NodeJS.ProcessEnv, mode: string, send = fetch) {
  if (!["auto", "groq", "cloudflare"].includes(mode)) throw new Error("Invalid provider");
  const content = prompt();
  const id = env.CLOUDFLARE_ACCOUNT_ID;
  const endpoints = [];
  if (mode !== "cloudflare" && env.GROQ_API_KEY)
    endpoints.push({
      provider: "groq",
      model: "openai/gpt-oss-20b",
      key: env.GROQ_API_KEY,
      url: "https://api.groq.com/openai/v1/chat/completions",
    });
  if (mode !== "groq" && env.CLOUDFLARE_API_TOKEN && id && /^[a-f0-9]{32}$/i.test(id))
    endpoints.push({
      provider: "cloudflare",
      model: "@cf/meta/llama-3.1-8b-instruct-fp8-fast",
      key: env.CLOUDFLARE_API_TOKEN,
      url: `https://api.cloudflare.com/client/v4/accounts/${id}/ai/v1/chat/completions`,
    });
  const attempts = [];
  for (const { provider, model, url, key } of endpoints) {
    const response = await send(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content }],
        max_tokens: provider === "groq" ? 128 : 8,
        ...(provider === "groq" ? { reasoning_effort: "low" } : {}),
      }),
    });
    const status = response.status;
    attempts.push({ provider, model, status });
    if (!response.ok) {
      await response.body?.cancel();
      if (attempts.length < endpoints.length && (status === 429 || status >= 500)) continue;
      return { provider, attempts, matched: false };
    }
    const answer = (await response.json())?.choices?.[0]?.message?.content;
    return {
      provider,
      attempts,
      matched: typeof answer === "string" && /^formal\.?$/i.test(answer.trim()),
    };
  }
  throw new Error("Missing provider configuration");
}
