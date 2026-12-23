import { toPassages, passageLines } from "../../packages/services/src/content-suite-recording";
const [slug, a, b] = process.argv.slice(2); const d = await Bun.file(`data/${slug}.json`).json();
console.log(passageLines(toPassages(d.utterances).slice(+a! - 1, +b!)));
