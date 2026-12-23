// bun run prod.ts <name> <slug...>   Runs the app's own writer (packages/services) over the test videos.
// TYPES=show_notes,quote_cards  TAG=x (fresh calls)  MODEL_show_notes=gpt-6-luna/medium
import { mkdir } from "node:fs/promises";
import { ALL_TEXT_OUTPUT_TYPES, contentAssetText, type TextOutputType } from "../../packages/validators/src";
import { writeContentSuite } from "../../packages/services/src/content-suite-writer";
import { call, load, root } from "./llm";

const NAMES: Record<string, string> = { content_editor: "editor", content_quotes: "quote_cards" };
const types = (process.env.TYPES?.split(",") ?? ALL_TEXT_OUTPUT_TYPES) as TextOutputType[];
const [name, ...slugs] = process.argv.slice(2);
const dir = `${root}out/${name}`;
await mkdir(dir, { recursive: true });

await Promise.all(slugs.map(async (slug) => {
  const d = await load(slug), calls: { name: string; usd: number; ms: number; json: unknown }[] = [];
  const started = performance.now();
  const outcome = await writeContentSuite({ title: d.title, durationSec: d.durationSec, languageCode: d.lang, utterances: d.utterances as never, types, rewrite: null }, async (c) => {
    const part = NAMES[c.name] ?? c.name, [model, effort] = process.env[`MODEL_${part}`]?.split("/") ?? [c.model, c.reasoning.effort];
    const r = await call({ model: model!, effort: effort!, system: c.system, user: c.user, schema: c.answer, schemaName: c.name, maxOutput: c.maxOutputTokens }, process.env.TAG ?? "");
    calls.push({ name: part, usd: r.usd, ms: r.ms, json: r.json });
    return JSON.stringify(r.json);
  }).catch((e) => { console.log(slug, "FAILED", e.message); return null; });
  if (!outcome) return;
  const total = (part: string) => calls.filter((c) => c.name === part).reduce((n, c) => n + c.ms, 0);
  const wall = Math.max(total("quote_cards"), total("editor") + Math.max(0, ...types.filter((t) => t !== "quote_cards").map(total)));
  const usd = calls.reduce((n, c) => n + c.usd, 0), again = calls.map((c) => c.name).filter((n, i, all) => all.indexOf(n) !== i);
  await Bun.write(`${dir}/${slug}.md`, outcome.written.map((w) => `# [${w.type}]\n\n${contentAssetText(w)}`).join("\n\n---\n\n"));
  await Bun.write(`${dir}/${slug}.json`, JSON.stringify({ usd, wall, calls, written: outcome.written }, null, 1));
  console.log(slug.padEnd(18), `$${usd.toFixed(4)}`, `${(wall / 1000).toFixed(0)}s (editor ${(total("editor") / 1000).toFixed(0)}s, real ${((performance.now() - started) / 1000).toFixed(0)}s)`, again.length ? `second drafts: ${again.join(", ")}` : "", outcome.failed.map((f) => `${f.type} FAILED ${(f.error as Error).message}`).join("; "));
}));
