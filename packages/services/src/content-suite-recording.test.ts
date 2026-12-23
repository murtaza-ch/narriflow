import { describe, expect, test } from "bun:test";
import {
  hasBrokenWord,
  mixesScriptsInAWord,
  passageLines,
  plainPunctuation,
  quoteForCard,
  speakerShare,
  speakerShares,
  staysInScript,
  toPassages,
  withoutStumbles,
  withTrueQuotations,
  writingLanguage,
  type Passage,
} from "./content-suite-recording";

const said = (speakerLabel: string, startSec: number, text: string) => ({ speakerLabel, startSec, text });
const passage = (number: number, text: string, speaker = "S1"): Passage => ({ number, startSec: number * 10, speaker, text });
const english = writingLanguage("en", "Plain English words");
const german = writingLanguage("de", "Einfache deutsche Worte");
const urdu = writingLanguage("ur", "یہ اردو ہے");

describe("passages", () => {
  test("join one speaker's lines, and start anew for another speaker or past 90 words", () => {
    const long = Array.from({ length: 80 }, () => "word").join(" ");
    const passages = toPassages([said("Speaker 1", 0, "Hello."), said("Speaker 1", 2, "Come in."), said("Speaker 2", 4, "Thanks."), said("Speaker 2", 5, long), said("Speaker 2", 40, "And twelve more words that push it past the ninety word limit."), said("Speaker 2", 50, "  ")]);
    expect(passages.map(({ number, startSec, speaker }) => [number, startSec, speaker])).toEqual([[1, 0, "S1"], [2, 4, "S2"], [3, 40, "S2"]]);
    expect(passages[0]!.text).toBe("Hello. Come in.");
  });

  test("as text they carry their number and clock, and a mark where some are left out", () => {
    expect(passageLines([passage(1, "One."), passage(2, "Two."), passage(7, "Seven.")])).toBe("[1 | 0:10] S1: One.\n[2 | 0:20] S1: Two.\n[...]\n[7 | 1:10] S1: Seven.");
  });

  test("shares count the words said under each label", () => {
    const passages = [passage(1, "one two three", "S1"), passage(2, "four", "S2")];
    expect(speakerShare(passages, "S2")).toBe(0.25);
    expect(speakerShare(passages, "S9")).toBe(0);
    expect(speakerShares(passages)).toBe("S1 75% of the words, S2 25% of the words");
  });
});

describe("the language to write in", () => {
  test("Urdu stays in Urdu script when some of it was transcribed in Devanagari", () => {
    expect(writingLanguage("ur", "یہ ایک اچھی کہانی ہے यह एक बहुत लंबी और अच्छी कहानी है जो")).toMatchObject({ name: "Urdu", script: "Arabic" });
  });

  test("Hindi typed in Latin letters stays in Latin letters", () => {
    expect(writingLanguage("hi", "yeh ek bahut achchi kahani hai").script).toBe("Latin");
  });

  test("a line may mix in Latin words, but no third script", () => {
    expect(staysInScript("یہ content ہے", "Arabic")).toBe(true);
    expect(staysInScript("یہ कहानी ہے", "Arabic")).toBe(false);
    expect(mixesScriptsInAWord("Claude کوڈ")).toBe(false);
    expect(mixesScriptsInAWord("Claudeکوڈ")).toBe(true);
  });
});

describe("speech cleaned of its stumbles", () => {
  test("loses um, doubled words and fillers between commas, and nothing else", () => {
    expect(withoutStumbles("Um, I I think it's, like, the the best thing.", english)).toBe("I think it's the best thing.");
    expect(withoutStumbles("It was very, very good.", english)).toBe("It was very, very good.");
    expect(withoutStumbles("You know, we lost.", english)).toBe("We lost.");
  });

  test("other Latin-script languages are left as spoken, because um is a word there", () => {
    expect(withoutStumbles("Es geht um um die Sache.", german)).toBe("Es geht um um die Sache.");
  });

  test("a word broken off is told from a hyphenated one", () => {
    expect(hasBrokenWord("I was go-- going")).toBe(true);
    expect(hasBrokenWord("I was go- going")).toBe(true);
    expect(hasBrokenWord("a well-known name")).toBe(false);
  });
});

describe("a quote for a card", () => {
  const passages = [passage(1, "So I told him, the last five percent is ninety-five percent of the work. Then we left."), passage(2, "iPhone batteries are fine.", "S2")];

  test("is the speaker's own words with the sentence's closing mark, found even under a wrong number", () => {
    const quote = quoteForCard("the last 5 percent is ninety-five percent of the work", 2, passages, english);
    expect(quote).toMatchObject({ text: "The last five percent is ninety-five percent of the work.", passage: { number: 1 } });
  });

  test("a name keeps its own small first letter", () => {
    expect(quoteForCard("iPhone batteries are fine", 2, passages, english)?.text).toBe("iPhone batteries are fine.");
  });

  test("a line nobody said is refused", () => {
    expect(quoteForCard("Success is a journey we take together", 1, passages, english)).toBeNull();
  });

  test("an inner quotation is closed, and a French question keeps its mark", () => {
    expect(quoteForCard("He said I like people", 1, [passage(1, 'He said "I like people." Then he left.')], english)?.text).toBe("He said 'I like people.'");
    expect(quoteForCard("Pourquoi Paris et pas Londres", 1, [passage(1, "Pourquoi Paris et pas Londres ? On verra.")], writingLanguage("fr", "Pourquoi Paris"))?.text).toBe("Pourquoi Paris et pas Londres ?");
  });
});

describe("quotations inside a text", () => {
  const passages = [passage(1, "I held this check and I, I stared at it, and then I ripped it up. We were terri-- terribly broke that year.")];
  const check = (text: string) => withTrueQuotations(text, passages, english);

  test("a smoothed line goes back to the words that were said", () => {
    expect(check('He laughed. "I held the check and I stared at it." Then he left.').text).toBe('He laughed. "I held this check and I stared at it." Then he left.');
  });

  test("a line nobody said loses its marks and is reported", () => {
    expect(check('He said "money never mattered to me at all" and left.')).toEqual({ text: "He said money never mattered to me at all and left.", unsaid: ["money never mattered to me at all"], broken: [] });
  });

  test("a line with a broken word is reported", () => {
    expect(check('"We were terri-- terribly broke that year," he said.').broken).toHaveLength(1);
  });

  test("titles and short turns of phrase keep their marks, and text between two quotations is not one", () => {
    const text = 'She read "Dune" that summer and then a book called "The Stand" after it.';
    expect(check(text)).toEqual({ text, unsaid: [], broken: [] });
  });
});

describe("punctuation", () => {
  test("dashes become commas, ranges keep a hyphen, curly marks go straight", () => {
    expect(plainPunctuation("It broke \u2014 again. From 5\u201310 people, \u201cat least\u201d. It\u2019s fine.")).toBe('It broke, again. From 5-10 people, "at least". It\'s fine.');
  });

  test("Urdu gets its own comma and Hindi keeps the plain one", () => {
    expect(plainPunctuation("پہلے, پھر")).toBe("پہلے، پھر");
    expect(plainPunctuation("पहले, फिर")).toBe("पहले, फिर");
    expect(urdu.script).toBe("Arabic");
  });
});
