// One OpenAI Responses call with usage, cost and latency. Results are cached by request, so a rerun never pays twice.
import { mkdir } from "node:fs/promises";
export const root = new URL(".", import.meta.url).pathname;
const key = (await Bun.file(`${root}../clip-selection-eval/.secrets/openai.key`).text()).trim();
export const RATES: Record<string, [number, number, number]> = { "gpt-6-luna": [0.1, 0.01, 0.5], "gpt-6.1-terra": [1, 0.05, 5], "gpt-6.2-sol": [NaN, NaN, NaN] };
export type Call = { model: string; effort: string; system: string; user: string; schema: object; schemaName?: string; maxOutput?: number; tier?: string };
export type Result = { json: any; usage: { in: number; cached: number; out: number; reasoning: number }; usd: number; ms: number };
export async function call(c: Call, tag = ""): Promise<Result> {
  await mkdir(`${root}out/cache`, { recursive: true });
  const body: any = { model: c.model, reasoning: { effort: c.effort }, max_output_tokens: c.maxOutput ?? 16000, store: false,
    input: [{ role: "system", content: c.system }, { role: "user", content: c.user }],
    text: { format: { type: "json_schema", name: c.schemaName ?? "content_suite", strict: true, schema: c.schema } }, ...(c.tier ? { service_tier: c.tier } : {}) };
  const id = new Bun.CryptoHasher("sha256").update(JSON.stringify(body) + tag).digest("hex").slice(0, 24);
  const file = Bun.file(`${root}out/cache/${id}.json`);
  if (await file.exists()) return file.json();
  const t = performance.now();
  for (let attempt = 0; ; attempt++) {
    const res = await fetch("https://api.openai.com/v1/responses", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(300_000) });
    if (!res.ok) { const e = await res.text(); if (attempt < 3 && (res.status === 429 || res.status >= 500)) { await Bun.sleep(4000 * (attempt + 1)); continue; } throw new Error(`${res.status} ${e.slice(0, 400)}`); }
    const p: any = await res.json();
    if (p.status !== "completed") throw new Error(`status ${p.status} ${JSON.stringify(p.incomplete_details)}`);
    const text = p.output.flatMap((o: any) => o.content ?? []).map((x: any) => x.text ?? "").join("");
    const u = { in: p.usage.input_tokens, cached: p.usage.input_tokens_details?.cached_tokens ?? 0, out: p.usage.output_tokens, reasoning: p.usage.output_tokens_details?.reasoning_tokens ?? 0 };
    const [ri, rc, ro] = RATES[c.model]!;
    const r: Result = { json: JSON.parse(text), usage: u, usd: ((u.in - u.cached) * ri + u.cached * rc + u.out * ro) / 1e6, ms: Math.round(performance.now() - t) };
    await Bun.write(file, JSON.stringify(r));
    return r;
  }
}
export const load = (slug: string) => Bun.file(`${root}data/${slug}.json`).json() as Promise<{ slug: string; title: string; durationSec: number; lang: string; speakers: number; text: string; utterances: { startSec: number; endSec: number; speakerLabel: string; text: string }[] }>;
