// bun run rewrite.ts <name> <slug> <format> [note]   Writes one format of a set again, as the Rewrite button does.
import { contentAssetText, type TextOutputType, type WrittenContent } from "../../packages/validators/src";
import { writeContentSuite } from "../../packages/services/src/content-suite-writer";
import { call, load, root } from "./llm";

const [name, slug, type, note] = process.argv.slice(2) as [string, string, TextOutputType, string?];
const d = await load(slug), set = await Bun.file(`${root}out/${name}/${slug}.json`).json();
const current = set.written.find((w: WrittenContent) => w.type === type) as WrittenContent;
let usd = 0, calls = 0;
const started = performance.now();
const outcome = await writeContentSuite({ title: d.title, durationSec: d.durationSec, languageCode: d.lang, utterances: d.utterances as never, types: [type], rewrite: { current, note: note || null } }, async (c) => {
  const r = await call({ model: c.model, effort: c.reasoning.effort, system: c.system, user: c.user, schema: c.answer, schemaName: c.name, maxOutput: c.maxOutputTokens });
  usd += r.usd;
  calls += 1;
  return JSON.stringify(r.json);
});
console.log(`== ${slug} ${type} | ${note ?? "(no note)"} | $${usd.toFixed(4)} ${calls} calls ${((performance.now() - started) / 1000).toFixed(0)}s\n`);
console.log(outcome.written.map(contentAssetText).join("\n"), outcome.failed);
