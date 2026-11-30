import { CAPTION_SCENE_NAMES, type CaptionSceneName } from "@narriflow/validators";
import { realFixtureCues, unreadableWords } from "../src/readability-support";

/**
 * Reports the words a Scene Style does not keep readable (opaque, unsquashed, mostly unclipped) through their spoken interval,
 * in its default scene over the real-cue fixture: the pre-existing defects a Scene Look wave records before it tags a template.
 *
 *   bun run packages/caption-scene/scripts/unreadable-words.ts [scene…]   (no names: every template)
 */

const names = (process.argv.slice(2).length > 0 ? process.argv.slice(2) : [...CAPTION_SCENE_NAMES]) as CaptionSceneName[];
for (const name of names) if (!CAPTION_SCENE_NAMES.includes(name)) throw new Error(`Unknown Scene Style: ${name}`);

const cues = realFixtureCues();
let total = 0;
for (const name of names) {
  const misses = unreadableWords(name, cues);
  total += misses.length;
  if (misses.length === 0) {
    console.log(`${name}: every word readable`);
    continue;
  }
  console.log(`${name}: ${misses.length} word(s) not readable through their spoken time`);
  for (const miss of misses) {
    const first = miss.missingMs[0]!;
    const last = miss.missingMs.at(-1)!;
    console.log(`  cue ${miss.cue} "${miss.text}" spoken ${miss.startMs}-${miss.endMs} ms: unreadable on ${miss.missingMs.length} frame(s), ${first}-${last} ms`);
  }
}
console.log(`${total} unreadable word(s) across ${names.length} template(s)`);
