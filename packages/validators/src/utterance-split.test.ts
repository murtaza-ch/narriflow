import { describe, expect, test } from "bun:test";
import type { TranscriptUtterance, TranscriptWord } from "./transcript";
import { splitUtterancesIntoSentences } from "./utterance-split";

function makeWords(
  sentences: string[][],
  options?: { startSec?: number; wordSec?: number; gapSec?: number },
): TranscriptWord[] {
  const wordSec = options?.wordSec ?? 0.3;
  const gapSec = options?.gapSec ?? 0.05;
  let cursor = options?.startSec ?? 0;
  const words: TranscriptWord[] = [];

  for (const sentence of sentences) {
    for (const word of sentence) {
      words.push({
        word,
        startSec: Math.round(cursor * 1000) / 1000,
        endSec: Math.round((cursor + wordSec) * 1000) / 1000,
        confidence: 0.95,
      });
      cursor += wordSec + gapSec;
    }
  }

  return words;
}

function makeTurn(words: TranscriptWord[]): TranscriptUtterance {
  return {
    index: 0,
    speaker: 0,
    speakerLabel: "Speaker 1",
    startSec: words[0]!.startSec,
    endSec: words[words.length - 1]!.endSec,
    text: words.map((w) => w.word).join(" "),
    confidence: 0.95,
    words,
  };
}

describe("splitUtterancesIntoSentences", () => {
  test("splits a monologue speaker turn into sentence-level utterances", () => {
    const words = makeWords([
      ["What's", "up", "everybody?"],
      ["Check", "this", "design", "out."],
      ["I'm", "going", "to", "show", "you."],
    ]);
    const result = splitUtterancesIntoSentences([makeTurn(words)]);

    expect(result).toHaveLength(3);
    expect(result[0]!.text).toBe("What's up everybody?");
    expect(result[1]!.text).toBe("Check this design out.");
    expect(result[2]!.text).toBe("I'm going to show you.");
    expect(result.map((u) => u.index)).toEqual([0, 1, 2]);
    // Timing comes from the sentence's own words, not the source turn.
    expect(result[1]!.startSec).toBe(result[1]!.words[0]!.startSec);
    expect(result[1]!.endSec).toBe(result[1]!.words.at(-1)!.endSec);
    // Speaker identity is preserved.
    expect(result.every((u) => u.speaker === 0)).toBe(true);
  });

  test("force-splits a long unpunctuated stretch at the largest pause", () => {
    const words: TranscriptWord[] = [];
    // 40 words, one per second, no punctuation — with a 3s pause after word 17.
    let cursor = 0;
    for (let i = 0; i < 40; i++) {
      words.push({
        word: `w${i}`,
        startSec: cursor,
        endSec: cursor + 0.5,
        confidence: 0.9,
      });
      cursor += i === 17 ? 3.5 : 1;
    }

    const result = splitUtterancesIntoSentences([makeTurn(words)], {
      maxSentenceDurationSec: 25,
    });

    expect(result.length).toBeGreaterThan(1);
    // The first forced split lands at the 3.5s pause (after w17), not at an
    // arbitrary word.
    expect(result[0]!.words.at(-1)!.word).toBe("w17");
  });

  test("is idempotent on already sentence-sized utterances", () => {
    const words = makeWords([["Hello", "there."], ["Great", "stuff."]]);
    const once = splitUtterancesIntoSentences([makeTurn(words)]);
    const twice = splitUtterancesIntoSentences(once);

    expect(twice).toEqual(once);
  });

  test("passes through utterances without word timings", () => {
    const utterance: TranscriptUtterance = {
      index: 0,
      speaker: 0,
      speakerLabel: "Speaker 1",
      startSec: 0,
      endSec: 10,
      text: "No words here. Two sentences though.",
      confidence: null,
      words: [],
    };

    const result = splitUtterancesIntoSentences([utterance]);
    expect(result).toHaveLength(1);
    expect(result[0]!.text).toBe(utterance.text);
  });
});

describe("abbreviation-aware terminal detection", () => {
  test("does not split on Dr. / U.S. / list markers", () => {
    const words = makeWords([
      ["Dr.", "Smith", "went", "to", "the", "U.S.", "in", "1999."],
      ["He", "stayed."],
    ]);
    const result = splitUtterancesIntoSentences([makeTurn(words)]);

    expect(result.map((u) => u.text)).toEqual([
      "Dr. Smith went to the U.S. in 1999.",
      "He stayed.",
    ]);
  });

  test("list markers like '1.' do not close a sentence", () => {
    const words = makeWords([["1.", "Set", "up", "the", "design", "system."]]);
    const result = splitUtterancesIntoSentences([makeTurn(words)]);
    expect(result).toHaveLength(1);
    expect(result[0]!.text).toBe("1. Set up the design system.");
  });

  test("unsorted or invalid word timings are sorted/filtered, never emitting endSec < startSec", () => {
    const words = makeWords([["Hello", "there."], ["Great", "stuff."]]);
    const shuffled = [words[2]!, words[0]!, words[3]!, words[1]!];
    const result = splitUtterancesIntoSentences([makeTurn(shuffled)]);

    for (const utterance of result) {
      expect(utterance.endSec).toBeGreaterThanOrEqual(utterance.startSec);
    }
    expect(result.map((u) => u.text)).toEqual(["Hello there.", "Great stuff."]);
  });

  test("sentence terminals of other scripts close a sentence", () => {
    const cases: Array<[string, string, string]> = [
      ["ideographic stop", "今天天气很好。", "。"],
      ["fullwidth exclamation", "太好了！", "！"],
      ["fullwidth question", "你好吗？", "？"],
      ["fullwidth full stop", "ありがとう．", "．"],
      ["Arabic question mark", "كيف حالك؟", "؟"],
      ["Urdu full stop", "یہ اچھا ہے۔", "۔"],
      ["danda", "यह अच्छा है।", "।"],
      ["double danda", "ॐ शान्तिः॥", "॥"],
      ["Ethiopic full stop", "ሰላም ነው።", "።"],
      ["Myanmar sentence mark", "ကောင်းပါတယ်။", "။"],
      ["Armenian full stop", "լավ է։", "։"],
      ["Greek question mark", "τι κάνεις\u037E", "\u037E"],
    ];
    for (const [name, text, terminal] of cases) {
      expect(text.endsWith(terminal), name).toBe(true);
      const words = makeWords([[text], ["next"]]);
      const result = splitUtterancesIntoSentences([makeTurn(words)]);
      expect(result.map((u) => u.text), name).toEqual([text, "next"]);
    }
  });

  test("closing quotes and brackets after a script terminal stay with the sentence", () => {
    for (const text of ["他说「好。」", "(یہ ہے۔)", "«सही है।»", "他说（好！）"]) {
      const words = makeWords([[text], ["next"]]);
      const result = splitUtterancesIntoSentences([makeTurn(words)]);
      expect(result.map((u) => u.text), text).toEqual([text, "next"]);
    }
  });

  test("ASCII semicolon is not a terminal", () => {
    const words = makeWords([["First", "clause;", "second", "clause."]]);
    const result = splitUtterancesIntoSentences([makeTurn(words)]);
    expect(result.map((u) => u.text)).toEqual(["First clause; second clause."]);
  });

  test("decimals and abbreviations stay unchanged", () => {
    const words = makeWords([["Pi", "is", "3.14", "roughly", "said", "Dr.", "Smith", "of", "the", "U.S.", "today."]]);
    const result = splitUtterancesIntoSentences([makeTurn(words)]);
    expect(result).toHaveLength(1);
  });

  test("CJK tokens rebuild text without spaces and keep spaceBefore", () => {
    const tokens = [..."今天天气很好。明天会下雨。"];
    const words = tokens.map((word, i) => ({
      word,
      startSec: i * 0.2,
      endSec: i * 0.2 + 0.2,
      confidence: 0.9,
    }));
    const result = splitUtterancesIntoSentences([makeTurn(words)]);
    expect(result.map((u) => u.text)).toEqual(["今天天气很好。", "明天会下雨。"]);
    expect(result[0]!.words).toHaveLength(7);
  });
});

describe("a 1-2 digit number with a dot", () => {
  const splitTexts = (...sentences: string[]) => {
    const words = makeWords([sentences.join(" ").split(" ")]);
    const result = splitUtterancesIntoSentences([makeTurn(words)]);
    expect(splitUtterancesIntoSentences(result)).toEqual(result);
    return result.map((u) => u.text);
  };

  test("ends a sentence when the number closes it", () => {
    const cases: Array<[string, string]> = [
      ["On va de plus 13 et plus 14.", "Concrètement, rien ne change."],
      ["He started with 21.", "Jesus, that is early."],
      ["We were waiting for GTA 6.", "I've played the rest."],
    ];
    for (const [first, second] of cases) {
      expect(splitTexts(first, second)).toEqual([first, second]);
    }
  });

  test("stays inside the sentence after a German article or preposition", () => {
    for (const sentence of [
      "Im 19. Jahrhundert wurde sie gebaut.",
      "Ende des 15. Jahrhunderts, sagt man, stand sie leer.",
    ]) {
      expect(splitTexts(sentence)).toEqual([sentence]);
    }
  });

  test("is a list marker when it opens a sentence", () => {
    expect(splitTexts("1. First step.", "2. Second step.")).toEqual([
      "1. First step.",
      "2. Second step.",
    ]);
  });
});

describe("forced split at a clause mark", () => {
  /** One token per character, as Scribe returns Japanese, with silences after
   *  the given token positions. */
  function characterWords(text: string, gaps: Record<number, number>) {
    let cursor = 0;
    return [...text].map((word, i) => {
      const startSec = Math.round(cursor * 1000) / 1000;
      cursor += 0.1;
      const endSec = Math.round(cursor * 1000) / 1000;
      cursor += gaps[i] ?? 0;
      return { word, startSec, endSec, confidence: 0.9 };
    });
  }
  const split = (text: string, gaps: Record<number, number>) => {
    const result = splitUtterancesIntoSentences([makeTurn(characterWords(text, gaps))]);
    expect(splitUtterancesIntoSentences(result)).toEqual(result);
    return result.map((u) => u.text);
  };

  test("splits after 、 rather than at a larger gap inside a word", () => {
    const head = `${"あ".repeat(59)}、`;
    const tail = `${"い".repeat(10)}経済産業省${"う".repeat(25)}`;
    // The largest silence falls after 経, the 71st token.
    expect(split(head + tail, { 70: 0.5 })).toEqual([head, tail]);
  });

  test("takes the clause mark with the largest following gap", () => {
    const text = `${"あ".repeat(44)}、${"い".repeat(14)}、${"う".repeat(40)}`;
    expect(split(text, { 44: 0.3, 59: 0.1, 70: 0.5 })[0]).toBe(`${"あ".repeat(44)}、`);
  });

  test("keeps splitting until the remainder is under the duration cap", () => {
    // The clause split leaves えおか spanning 6–40.25 s, still over 30 s; it must
    // be cut now, or re-splitting the stored sentences would cut it and shift ids.
    const words = ["あ", "い", "う、", "え", "お", "か", "き。"].map((word, i) => {
      const startSec = [0, 2, 4, 6, 8, 40, 41][i]!;
      return { word, startSec, endSec: startSec + 0.25, confidence: 0.9 };
    });
    const result = splitUtterancesIntoSentences([makeTurn(words)]);
    expect(result.map((u) => u.words.map((w) => w.word))).toEqual([
      ["あ", "い", "う、"],
      ["え", "お"],
      ["か", "き。"],
    ]);
    expect(splitUtterancesIntoSentences(result)).toEqual(result);
  });

  test("keeps the largest gap when no clause mark is past the midpoint", () => {
    const head = `${"あ".repeat(10)}、${"い".repeat(60)}経`;
    const tail = `済${"う".repeat(27)}`;
    expect(split(head + tail, { 71: 0.5 })).toEqual([head, tail]);
  });
});
