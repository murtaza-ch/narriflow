import { describe, expect, test } from "bun:test";

import { speechCleanupWords } from "./speech-cleanup";
import { detectRuleCleanupItems, isHesitationToken } from "./speech-cleanup-rules";
import type { TranscriptUtterance, TranscriptWord } from "./transcript";

/** One utterance per line; words 0.3 s long with 0.1 s gaps; "{0.8}" adds a pause. */
function transcript(lines: [speaker: number, text: string][], joined = false): TranscriptUtterance[] {
  let t = 0;
  return lines.map(([speaker, text], index) => {
    const words: TranscriptWord[] = [];
    const tokens = joined ? [...text] : text.split(/\s+/).filter(Boolean);
    for (const token of tokens) {
      const pause = /^\{([\d.]+)\}$/.exec(token);
      if (pause) {
        t += Number(pause[1]);
        continue;
      }
      words.push({ word: token, startSec: Math.round(t * 1000) / 1000, endSec: Math.round((t + 0.3) * 1000) / 1000, confidence: null });
      t += 0.4;
    }
    return { index, speaker, speakerLabel: `S${speaker + 1}`, startSec: words[0]!.startSec, endSec: words.at(-1)!.endSec, text, confidence: null, words };
  });
}

function items(lines: [number, string][], languageCode: string | null = "en", joined = false) {
  const utterances = transcript(lines, joined);
  const words = speechCleanupWords(utterances, { startSec: 0, endSec: 1_000 });
  return detectRuleCleanupItems(words, languageCode).map((item) => `${item.category}:${item.text}`);
}

describe("hesitations", () => {
  test("English list, with the acronym guard", () => {
    for (const text of ["um", "Um,", "uh...", "Uhm", "erm.", "Uhhh", "er"]) expect(isHesitationToken(text, "en")).toBe(true);
    for (const text of ["UM", "ER", "uh-huh", "err", "hmm", "umbrella", "Um?"]) expect(isHesitationToken(text, "en")).toBe(false);
  });

  test("each language has its own list", () => {
    const yes: [string, string][] = [
      ["eh,", "es"], ["ehm", "es"], ["euh", "fr"], ["äh", "de"], ["Ähm,", "de"], ["ahn", "pt"], ["hã", "pt"], ["ehm", "it"],
      ["em", "id"], ["अ", "hi"], ["हम्म", "hi"], ["ممم", "ur"], ["آآ", "ar"], ["um", "en-US"], ["äh", "deu"],
    ];
    for (const [text, lang] of yes) expect(isHesitationToken(text, lang)).toBe(true);
  });

  test("ambiguity guard: words that are hesitations elsewhere stay", () => {
    const no: [string, string][] = [
      ["um", "pt"], ["Um", "pt"], ["é", "pt"], ["em", "pt"], ["er", "de"], ["um", "de"], ["este", "es"], ["e", "es"], ["eh", "fr"],
      ["eh", "it"], ["eh", "id"], ["आ", "hi"], ["هم", "ur"], ["آ", "ur"], ["ام", "ar"], ["يعني", "ar"], ["mhm", "de"], ["uhum", "pt"], ["¿eh?", "es"],
    ];
    for (const [text, lang] of no) expect(isHesitationToken(text, lang)).toBe(false);
  });

  test("never applies the English list to another or unknown language", () => {
    expect(isHesitationToken("um", "hi")).toBe(false);
    expect(isHesitationToken("uh", "ur")).toBe(false);
    expect(isHesitationToken("um", null)).toBe(false);
    expect(items([[0, "so um we went"]], "hi")).toEqual([]);
    expect(items([[0, "so um we went"]], null)).toEqual([]);
  });

  test("Japanese matches a whole run between punctuation, character tokens", () => {
    expect(items([[0, "そうです。えー、主権"]], "ja", true)).toEqual(["hesitation:えー"]);
    expect(items([[0, "そうです。あの、国産"]], "ja", true)).toEqual(["hesitation:あの"]);
    expect(items([[0, "あの人は来た。"]], "ja", true)).toEqual([]);
  });

  test("a turn of only hesitations may go", () => {
    expect(items([[0, "Did you go?"], [1, "Um."], [0, "Okay."]])).toEqual(["hesitation:Um."]);
  });
});

describe("stutters", () => {
  test("English function words are stutters; content words are stutter_content", () => {
    expect(items([[0, "I, I think the- the plan was very, very good"]])).toEqual([
      "stutter:I,",
      "stutter:the-",
      "stutter_content:very,",
    ]);
  });

  test("a chain removes every copy but the last", () => {
    expect(items([[0, "I, I, I think so"]])).toEqual(["stutter:I,", "stutter:I,"]);
  });

  test("needs a break mark, a short gap and the same speaker", () => {
    expect(items([[0, "that that is fine"]])).toEqual([]);
    expect(items([[0, "I, {0.6} I think so"]])).toEqual([]);
    expect(items([[0, "and I,"], [1, "I agree"]])).toEqual([]);
  });

  test("other languages offer content stutters only", () => {
    expect(items([[0, "el, el problema es grande"]], "es")).toEqual(["stutter_content:el,"]);
  });
});

describe("English phrases", () => {
  test("offered with their guards", () => {
    expect(items([[0, "and, you know, the plan was, like, very good"]])).toEqual(["you_know:you know,", "like:like,"]);
    expect(items([[0, "Do you know, what it is"]])).toEqual([]);
    expect(items([[1, "So what?"], [0, "I mean, it works."]])).toEqual([]);
    expect(items([[0, "It works. I mean, it really does."]])).toEqual(["i_mean:I mean,"]);
    expect(items([[0, "it was kind of an example of that"]])).toEqual(["kind_of_sort_of:kind of"]);
    expect(items([[0, "what kind of example is that"]])).toEqual([]);
    expect(items([[0, "I was like, wow."]])).toEqual([]);
    expect(items([[0, "it was, like, 75 bucks"]])).toEqual([]);
    expect(items([[0, "so yeah, total"]])).toEqual(["yeah:yeah,"]);
  });

  test("a reply turn is never a candidate", () => {
    expect(items([[1, "Did that bother you?"], [0, "Sort of."], [1, "Okay."]])).toEqual([]);
    expect(items([[1, "Same."], [0, "Yeah."], [1, "Right."]])).toEqual([]);
    expect(items([[1, "Really?"], [0, "Yeah, um."]])).toEqual(["hesitation:um."]);
  });
});
