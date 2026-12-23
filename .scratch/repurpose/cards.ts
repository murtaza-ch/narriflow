// bun run cards.ts <name>  Every quote card with the label its passage carries, that label's share of the words, and the name printed.
import { readdirSync } from "node:fs";
import { toPassages, countWords, quoteForCard, writingLanguage } from "../../packages/services/src/content-suite-recording";
import { load, root } from "./llm";
const name = process.argv[2]!, only = process.argv.slice(3);
for (const file of readdirSync(`${root}out/${name}`).filter((f) => f.endsWith(".json"))) {
  const slug = file.slice(0, -5);
  if (only.length && !only.includes(slug)) continue;
  const d = await load(slug), passages = toPassages(d.utterances as never), out = await Bun.file(`${root}out/${name}/${file}`).json();
  const language = writingLanguage(d.lang, passages.map((p) => p.text).join(" "));
  const total = passages.reduce((n, p) => n + countWords(p.text), 0), share = (label: string) => Math.round(1000 * passages.filter((p) => p.speaker === label).reduce((n, p) => n + countWords(p.text), 0) / total) / 10;
  const people = out.calls.find((c: any) => c.name === "editor").json.people as { labels: string[]; name: string }[];
  const cards = out.written.find((w: any) => w.type === "quote_cards")?.content.quotes ?? [];
  console.log(`\n== ${slug}  ${out.calls.find((c: any) => c.name === "editor").json.kind}  ${people.map((p) => `${p.labels.map((l) => `${l}(${share(l)}%)`).join("/")}=${p.name || "?"}`).join(", ")}`);
  for (const q of out.calls.find((c: any) => c.name === "quote_cards")?.json.quotes ?? []) {
    const said = quoteForCard(q.text, q.passage, passages, language), kept = cards.find((c: any) => c.text === said?.text);
    if (kept) console.log(`  model ${q.speaker || "-"} passage ${said!.passage.speaker} -> ${kept.speaker ?? "(no name)"} | ${kept.text}`);
  }
}
