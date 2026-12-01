/**
 * Where libass cuts an event's text into separate shaping runs by script. Browser-safe: the worker's
 * HarfBuzz measure (`layoutCaptionLine`) and the Studio's scene painter read the same rule.
 *
 * libass 0.17 (`ass_shaper_determine_script`, then `ass_shaper_find_runs` in ass_shaper.c) gives every code
 * point its Unicode script, lets Common and Inherited code points take the script of the nearest real-script
 * code point before them (else after them), and starts a new HarfBuzz run wherever the script changes. In an
 * event with no real-script letter nothing resolves them, so the text is cut at every change between Common
 * (emoji, digits, `#`) and Inherited (U+200D ZWJ, variation selectors, U+20E3). A ligature never forms across
 * a run, so an emoji-only event draws a ZWJ sequence as its separate pictures (👩‍💻 as 👩 and 💻) and a
 * keycap as its digit and a free-standing U+20E3 box, each with its own advance. One real-script letter
 * anywhere in the event resolves them all and the same text draws as one picture. Skin tones, flags and tag
 * sequences are Common throughout and stay whole either way.
 *
 * Changes between two real scripts also cut runs in libass; they are not listed here (a space or the
 * bidi level nearly always separates them already, and the shaper measures them with that run).
 */

const COMMON = /^\p{Script=Common}$/u;
const INHERITED = /^\p{Script=Inherited}$/u;
const UNKNOWN = /^\p{Script=Unknown}$/u;

type Unresolved = "common" | "inherited" | "unknown";

function unresolved(character: string): Unresolved | null {
  if (COMMON.test(character)) return "common";
  if (INHERITED.test(character)) return "inherited";
  // An unassigned code point is not context for its neighbours either (libass: "unknown is not a valid context").
  if (UNKNOWN.test(character)) return "unknown";
  return null;
}

/**
 * UTF-16 offsets in `text` (one ASS event's text) where libass starts a new shaping run because the
 * script changes and no real-script letter resolves it; empty when the event has one.
 */
export function libassScriptBreaks(text: string): number[] {
  const scripts: { at: number; script: Unresolved }[] = [];
  let at = 0;
  for (const character of text) {
    const script = unresolved(character);
    if (!script) return [];
    scripts.push({ at, script });
    at += character.length;
  }
  const breaks: number[] = [];
  for (let index = 1; index < scripts.length; index++) {
    if (scripts[index]!.script !== scripts[index - 1]!.script) breaks.push(scripts[index]!.at);
  }
  return breaks;
}

const ZWNJ = "‌";

/**
 * `text` as a browser must be given it to draw what libass draws: U+200C at every `libassScriptBreaks` offset.
 * HarfBuzz (and so Chrome) forms no ligature across a ZWNJ and draws it as nothing, so the Studio paints and
 * measures the same separate pictures. Unchanged when the text has a real-script letter.
 */
export function libassDrawnText(text: string): string {
  const breaks = libassScriptBreaks(text);
  if (breaks.length === 0) return text;
  let out = "";
  let from = 0;
  for (const at of breaks) {
    out += text.slice(from, at) + ZWNJ;
    from = at;
  }
  return out + text.slice(from);
}
