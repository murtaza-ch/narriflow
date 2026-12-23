import { describe, expect, test } from "bun:test";
import { ALL_TEXT_OUTPUT_TYPES, type ContentBrief, type TextOutputType, type TranscriptUtterance, type WrittenContent } from "@narriflow/validators";
import { OpenAiResponsesError } from "./openai-responses";
import { UnusableAnswerError, writeContentSuite, type ContentModelCall, type ContentSuiteInput } from "./content-suite-writer";

/** Forty lines, each its own passage: the host asks on the odd ones, Dana answers on the even ones. */
const line = (number: number) => (number % 2 ? `Question ${number} goes here?` : `Answer ${number} is that we cooked ${number} plates before the oven died again.`);
const utterances: TranscriptUtterance[] = Array.from({ length: 40 }, (_, index) => ({
  index, speaker: index % 2, speakerLabel: `Speaker ${(index % 2) + 1}`, startSec: index * 30, endSec: index * 30 + 29, text: line(index + 1), confidence: null, words: [],
}));

const story = (first: number, last: number): ContentBrief["stories"][number] => ({ first, last, what: `Story from ${first}`, hook: "A hook", context: "" });
const brief: ContentBrief = {
  kind: "conversation",
  people: [{ labels: ["S1"], name: "Raj", role: "host" }, { labels: ["S2"], name: "Dana Ruiz", role: "guest, runs a kitchen" }],
  names: ["Ovenly"],
  stories: [story(2, 4), story(10, 12), story(20, 22), story(30, 32), story(38, 39)],
  assign: { blog_post: ["story_1", "story_2"], x_thread: ["story_3"], linkedin_post: ["story_4"], newsletter: ["story_5"] },
};
const answers: Record<string, unknown> = {
  content_editor: brief,
  content_quotes: { quotes: [{ text: "Answer 4 is that we cooked 4 plates before the oven died again", passage: 4, speaker: "S2" }] },
  blog_post: { title: "The oven died", body: "# The oven died\n\nIt went cold at noon." },
  x_thread: { posts: ["The oven died twice.", " ", "She kept cooking."] },
  linkedin_post: { body: "She cooked anyway." },
  newsletter: { subject: "A cold oven", preview: "And forty covers", body: "It went cold at noon." },
  show_notes: {
    title: "A night with no oven", summary: "Dana Ruiz cooks.",
    chapters: [{ passage: 2, opening: "Answer 2", title: "First plates" }, { passage: 11, opening: "Question 11", title: "The oven dies" }, { passage: 5, opening: "Question 5", title: "Out of order" }, { passage: 99, opening: "", title: "Not there" }],
    takeaways: ["Cook first.", ""], mentioned: ["Ovenly", "Ovenly"],
  },
};

/** Answers each call by its name; a list answers in turn, and an error is thrown. */
function model(changes: Record<string, unknown> = {}) {
  const calls: ContentModelCall[] = [], given = { ...answers, ...changes };
  const ask = async (call: ContentModelCall) => {
    const turn = calls.filter(({ name }) => name === call.name).length;
    calls.push(call);
    const answer = given[call.name], now = Array.isArray(answer) ? answer[Math.min(turn, answer.length - 1)] : answer;
    if (now instanceof Error) throw now;
    return typeof now === "string" ? now : JSON.stringify(now);
  };
  return { ask, calls, of: (name: string) => calls.filter((call) => call.name === name) };
}
const input = (changes: Partial<ContentSuiteInput> = {}): ContentSuiteInput => ({ title: "Kitchen talk", durationSec: 1200, languageCode: "en", utterances, types: ALL_TEXT_OUTPUT_TYPES, rewrite: null, ...changes });
const piece = <T extends TextOutputType>(written: WrittenContent[], type: T) => written.find((asset) => asset.type === type)!.content as Extract<WrittenContent, { type: T }>["content"];
const passagesIn = (call: ContentModelCall) => [...call.user.matchAll(/^\[(\d+) \|/gm)].map((match) => Number(match[1]));

describe("writing a whole set", () => {
  test("the editor reads everything and each writer only the story it was handed", async () => {
    const { ask, calls, of } = model();
    const { written, failed } = await writeContentSuite(input(), ask);
    expect(failed).toEqual([]);
    expect(written.map(({ type }) => type)).toEqual([...ALL_TEXT_OUTPUT_TYPES]);
    expect(calls).toHaveLength(7);
    expect(passagesIn(of("content_editor")[0]!)).toHaveLength(40);
    expect(passagesIn(of("show_notes")[0]!)).toHaveLength(40);
    // One passage before the story and three after it.
    expect(passagesIn(of("x_thread")[0]!)).toEqual([19, 20, 21, 22, 23, 24, 25]);
    expect(passagesIn(of("blog_post")[0]!)).toEqual([1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15]);
    expect(of("newsletter")[0]!.user).toContain("S2: Dana Ruiz, guest, runs a kitchen");
  });

  test("drafts are stored clean: no repeated title, no empty post", async () => {
    const { written } = await writeContentSuite(input(), model().ask);
    expect(piece(written, "blog_post").body).toBe("It went cold at noon.");
    expect(piece(written, "x_thread").posts).toEqual(["The oven died twice.", "She kept cooking."]);
  });

  test("chapter times come from the transcript, start at zero and only move forward", async () => {
    const { written } = await writeContentSuite(input(), model().ask);
    expect(piece(written, "show_notes")).toMatchObject({
      chapters: [{ startSec: 0, title: "First plates" }, { startSec: 300, title: "The oven dies" }],
      takeaways: ["Cook first."],
      mentioned: ["Ovenly"],
    });
  });

  test("two writers never lead with one story while another is left", async () => {
    const { ask, of } = model({ content_editor: { ...brief, assign: { blog_post: ["story_1", "story_2"], x_thread: ["story_1"], linkedin_post: ["story_2"], newsletter: ["story_4"] } } });
    await writeContentSuite(input(), ask);
    expect(of("x_thread")[0]!.user).toContain("Story from 20");
    expect(of("linkedin_post")[0]!.user).toContain("Story from 38");
    expect(of("newsletter")[0]!.user).toContain("Story from 30");
  });

  test("a story told in short lines keeps its ending; one longer than fifteen minutes of talk is cut", async () => {
    const whole = model({ content_editor: { ...brief, stories: [story(1, 40)] } });
    await writeContentSuite(input({ types: ["linkedin_post"] }), whole.ask);
    expect(passagesIn(whole.of("linkedin_post")[0]!)).toHaveLength(40);

    const wordy = utterances.map((utterance) => ({ ...utterance, text: Array.from({ length: 90 }, () => "word").join(" ") }));
    const cut = model({ content_editor: { ...brief, stories: [story(1, 40)] } });
    await writeContentSuite(input({ types: ["linkedin_post"], utterances: wordy }), cut.ask);
    expect(passagesIn(cut.of("linkedin_post")[0]!)).toHaveLength(30);
  });
});

describe("quote cards", () => {
  const card = async (speaker: string, passage: number, text: string, people = brief.people, lines = utterances) =>
    piece((await writeContentSuite(input({ types: ["quote_cards"], utterances: lines }), model({ content_editor: { ...brief, people }, content_quotes: { quotes: [{ text, passage, speaker }] } }).ask)).written, "quote_cards").quotes[0]!;

  test("carry the speaker's own words, name and time", async () => {
    expect(await card("S2", 4, "Answer 4 is that we cooked 4 plates before the oven died again")).toEqual({ text: "Answer 4 is that we cooked 4 plates before the oven died again.", speaker: "Dana Ruiz", startSec: 90 });
  });

  test("go unsigned when the transcript has the line under another label", async () => {
    expect((await card("S1", 4, "Answer 4 is that we cooked 4 plates before the oven died again")).speaker).toBeNull();
  });

  test("go unsigned under a label with little of the talk, which often holds several people", async () => {
    const lines = [...utterances, { ...utterances[0]!, index: 40, speaker: 6, speakerLabel: "Speaker 7", startSec: 1200, endSec: 1210, text: "There is only one way to live together." }];
    expect((await card("S7", 41, "There is only one way to live together", [...brief.people, { labels: ["S7"], name: "Jeff", role: "contestant" }], lines)).speaker).toBeNull();
  });

  test("a set where nobody said any of the lines fails", async () => {
    const { written, failed } = await writeContentSuite(input({ types: ["quote_cards"] }), model({ content_quotes: { quotes: [{ text: "Success is a journey we take together", passage: 4, speaker: "S2" }] } }).ask);
    expect(written).toEqual([]);
    expect(failed[0]!.error).toBeInstanceOf(UnusableAnswerError);
  });
});

describe("a draft with a fault", () => {
  test("is written once more with the fault named", async () => {
    const { ask, of } = model({ linkedin_post: [{ body: 'She said "money never mattered to me at all" and left.' }, { body: "She cooked anyway." }] });
    const { written } = await writeContentSuite(input({ types: ["linkedin_post"] }), ask);
    expect(of("linkedin_post")).toHaveLength(2);
    expect(of("linkedin_post")[1]!.user).toContain('Nobody in the recording said "money never mattered to me at all"');
    expect(piece(written, "linkedin_post").body).toBe("She cooked anyway.");
  });

  test("a post over X's limit is one", async () => {
    const { ask, of } = model({ x_thread: [{ posts: ["x".repeat(281)] }, { posts: ["Short."] }] });
    expect(piece((await writeContentSuite(input({ types: ["x_thread"] }), ask)).written, "x_thread").posts).toEqual(["Short."]);
    expect(of("x_thread")).toHaveLength(2);
  });

  test("so is a creator who calls themselves by name, but only in their own video", async () => {
    const people = [{ labels: ["S1", "S2"], name: "Dana Ruiz", role: "creator" }];
    const body = [{ body: "Dana Ruiz cooked anyway." }, { body: "I cooked anyway." }];
    const alone = utterances.map((utterance) => ({ ...utterance, speakerLabel: "Speaker 1" }));
    const solo = model({ content_editor: { ...brief, kind: "solo", people }, linkedin_post: body });
    expect(piece((await writeContentSuite(input({ types: ["linkedin_post"], utterances: alone }), solo.ask)).written, "linkedin_post").body).toBe("I cooked anyway.");
    const guest = model({ linkedin_post: body });
    expect(piece((await writeContentSuite(input({ types: ["linkedin_post"] }), guest.ask)).written, "linkedin_post").body).toBe("Dana Ruiz cooked anyway.");
  });

  test("the first draft stays when the second cannot be had", async () => {
    const { ask } = model({ x_thread: [{ posts: ["x".repeat(281)] }, new OpenAiResponsesError("openai_rejected")] });
    expect(piece((await writeContentSuite(input({ types: ["x_thread"] }), ask)).written, "x_thread").posts).toHaveLength(1);
  });
});

describe("when a model fails", () => {
  test("one format failing leaves the others written", async () => {
    const { written, failed } = await writeContentSuite(input(), model({ newsletter: "not json" }).ask);
    expect(written).toHaveLength(5);
    expect(failed.map(({ type }) => type)).toEqual(["newsletter"]);
  });

  test("an unreadable answer is asked for once more, a refused request is not", async () => {
    const unreadable = model({ linkedin_post: ["not json", answers.linkedin_post] });
    expect((await writeContentSuite(input({ types: ["linkedin_post"] }), unreadable.ask)).failed).toEqual([]);
    const refused = model({ linkedin_post: new OpenAiResponsesError("openai_rejected") });
    expect((await writeContentSuite(input({ types: ["linkedin_post"] }), refused.ask)).failed).toHaveLength(1);
    expect(refused.of("linkedin_post")).toHaveLength(1);
  });

  test("without an editor there is nothing to write from", async () => {
    await expect(writeContentSuite(input(), model({ content_editor: new OpenAiResponsesError("openai_rejected") }).ask)).rejects.toBeInstanceOf(OpenAiResponsesError);
  });
});

describe("writing one format again", () => {
  const current: WrittenContent = { type: "newsletter", content: { subject: "Old subject", preview: "", body: "Old body." } };

  test("the editor and the writer both see the old piece and what to change", async () => {
    const { ask, calls, of } = model();
    await writeContentSuite(input({ types: ["newsletter"], rewrite: { current, note: "Tell the fire story" } }), ask);
    expect(calls).toHaveLength(2);
    for (const name of ["content_editor", "newsletter"]) {
      expect(of(name)[0]!.user).toContain("Old body.");
      expect(of(name)[0]!.user).toContain("<request>Tell the fire story</request>");
      expect(of(name)[0]!.system).toContain("# This is a rewrite");
    }
  });

  test("it keeps the story the editor chose for it, even one another writer has", async () => {
    const { ask, of } = model({ content_editor: { ...brief, assign: { ...brief.assign, newsletter: ["story_1"] } } });
    await writeContentSuite(input({ types: ["newsletter"], rewrite: { current, note: null } }), ask);
    expect(of("newsletter")[0]!.user).toContain("Story from 2\n");
    expect(of("newsletter")[0]!.user).not.toContain("<request>");
  });
});
