import {
  answerJsonSchema,
  CONTENT_STORY_POSITIONS,
  contentAssetText,
  contentBriefSchema,
  contentDraftSchemas,
  TEXT_OUTPUT_TYPE_LABELS,
  X_POST_LIMIT,
  xWeightedLength,
  type ContentBrief,
  type ContentDraft,
  type TextOutputType,
  type TranscriptUtterance,
  type WrittenContent,
} from "@narriflow/validators";
import {
  castBlock,
  correctionBlock,
  editorPrompt,
  quotesPrompt,
  recordingBlock,
  rewriteBlock,
  storyBlock,
  writerPrompt,
  type StoryFormat,
} from "./content-suite-prompts";
import {
  countWords,
  hasBrokenWord,
  mixesScriptsInAWord,
  plainPunctuation,
  quoteForCard,
  speakerShare,
  staysInScript,
  toPassages,
  withTrueQuotations,
  writingLanguage,
  type Passage,
} from "./content-suite-recording";
import { CONTENT_SUITE_MODELS, type ContentSuiteModel } from "./openai-models";
import { OpenAiResponsesError } from "./openai-responses";

/** One structured call to a model. Answers with the JSON text, or throws `OpenAiResponsesError`. */
export type ContentModelCall = ContentSuiteModel & { name: string; system: string; user: string; answer: Record<string, unknown>; maxOutputTokens: number; timeoutMs: number };
export type AskContentModel = (call: ContentModelCall) => Promise<string>;

export type ContentSuiteInput = {
  title: string;
  durationSec: number;
  languageCode: string | null;
  utterances: readonly TranscriptUtterance[];
  types: readonly TextOutputType[];
  /** Set when one format is written again over the piece that exists. */
  rewrite: { current: WrittenContent; note: string | null } | null;
};
export type ContentSuiteOutcome = { written: WrittenContent[]; failed: Array<{ type: TextOutputType; error: unknown }> };

/** A second try is worth its wait only when the first one failed fast. */
const RETRY_WITHIN_MS = 20_000;
/** Past this, a draft with a fault is kept rather than written again: someone is watching the page. */
const CORRECT_WITHIN_MS = 60_000;
const RATE_LIMIT_PAUSE_MS = 1_500;
/** About fifteen minutes of talk: what the editor may hand over as one story. */
const STORY_WORDS_MAX = 2_700;
/** Passages handed on either side of a story, in case the editor cut it a line short. */
const LEAD_IN = 1, RUN_ON = 3;
const CARDS_MAX = 8, CARD_CHARACTERS_MAX = 230, MENTIONED_MAX = 8;
const CHAPTER_GAP_SEC = 10;
/** A label with less of the talk than this often holds several people, so a card under it goes unsigned. */
const SIGNED_SHARE_MIN = 0.1;

const STORY_FORMATS: readonly StoryFormat[] = ["blog_post", "x_thread", "linkedin_post", "newsletter"];
const isStoryFormat = (type: TextOutputType): type is StoryFormat => type !== "show_notes" && type !== "quote_cards";

/** A model answered, but not with anything a piece can be made from. */
export class UnusableAnswerError extends Error {
  constructor(what: string, options?: ErrorOptions) {
    super(`content_suite_unusable_${what}`, options);
    this.name = "UnusableAnswerError";
  }
}

function read<Answer>(what: string, schema: { parse(value: unknown): Answer }, text: string): Answer {
  try {
    return schema.parse(JSON.parse(text));
  } catch (cause) {
    throw new UnusableAnswerError(what, { cause });
  }
}

async function askFor<Answer>(ask: AskContentModel, call: Omit<ContentModelCall, "answer">, schema: Parameters<typeof answerJsonSchema>[0] & { parse(value: unknown): Answer }): Promise<Answer> {
  const request = { ...call, answer: answerJsonSchema(schema) }, startedAt = Date.now();
  for (let attempt = 1; ; attempt += 1) {
    try {
      return read(call.name, schema, await ask(request));
    } catch (error) {
      const refused = error instanceof OpenAiResponsesError && error.code === "openai_rejected";
      if (refused || attempt > 1 || Date.now() - startedAt > RETRY_WITHIN_MS) throw error;
      if (error instanceof OpenAiResponsesError && error.code === "openai_rate_limited") await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_PAUSE_MS));
    }
  }
}

type Stories = ContentBrief["stories"];

/**
 * The stories each writer was assigned. The editor is asked for four different
 * leads and still repeats one now and then; when all four pieces may be posted
 * in one week, the later writer gets the best story nobody has.
 */
function assignedStories(brief: ContentBrief, keepRepeats: boolean): Record<StoryFormat, Stories> {
  const given = (format: StoryFormat) => [...new Set(brief.assign[format])].flatMap((position) => brief.stories[CONTENT_STORY_POSITIONS.indexOf(position)] ?? []);
  const spare = brief.stories.filter((story) => !STORY_FORMATS.some((format) => given(format).includes(story)));
  const told = new Set<Stories[number]>();
  return Object.fromEntries(STORY_FORMATS.map((format) => {
    const own = given(format);
    const other = own.length === 0 || (!keepRepeats && told.has(own[0]!)) ? spare.shift() : undefined;
    const stories = other ? [other] : own.length > 0 ? own : brief.stories.slice(0, 1);
    for (const story of stories) told.add(story);
    return [format, stories];
  })) as Record<StoryFormat, Stories>;
}

function upToWords(passages: readonly Passage[]): Passage[] {
  let words = 0;
  return passages.filter((passage) => {
    words += countWords(passage.text);
    return words <= STORY_WORDS_MAX;
  });
}

function handedPassages(stories: Stories, passages: readonly Passage[]): Passage[] {
  const handed = new Set(stories.flatMap((story) => upToWords(passages.slice(Math.max(0, story.first - LEAD_IN - 1), Math.max(0, story.last + RUN_ON)))));
  return handed.size > 0 ? passages.filter((passage) => handed.has(passage)) : upToWords(passages);
}

/**
 * Turns one recording into the pieces asked for. An editor reads all of it and
 * hands each writer a story; the writers run side by side. Quotes are picked
 * from the transcript while the editor reads. Each format succeeds or fails on
 * its own; only an editor failure fails them all.
 */
export async function writeContentSuite(input: ContentSuiteInput, ask: AskContentModel): Promise<ContentSuiteOutcome> {
  const { types, rewrite } = input, startedAt = Date.now();
  const passages = toPassages(input.utterances);
  const language = writingLanguage(input.languageCode, input.utterances.map((utterance) => utterance.text).join(" "));
  const facts = { title: input.title || "Untitled", durationSec: input.durationSec, passages };
  const recording = recordingBlock(facts);
  const revision = rewrite ? `\n${rewriteBlock(TEXT_OUTPUT_TYPE_LABELS[rewrite.current.type], contentAssetText(rewrite.current), rewrite.note)}` : "";
  const rewritesStory = rewrite !== null && isStoryFormat(rewrite.current.type);

  const quotes = types.includes("quote_cards")
    ? askFor(ask, { ...CONTENT_SUITE_MODELS.quote_cards, name: "content_quotes", system: quotesPrompt(rewrite !== null), user: recording + revision, maxOutputTokens: 12_000, timeoutMs: 75_000 }, contentDraftSchemas.quote_cards)
    : null;
  // Read after the editor answers; a failure before then must not go unhandled.
  quotes?.catch(() => undefined);

  const brief = await askFor(ask, {
    ...CONTENT_SUITE_MODELS.editor, name: "content_editor", system: editorPrompt(language, rewritesStory),
    user: recording + (rewritesStory ? revision : ""), maxOutputTokens: 12_000, timeoutMs: 75_000,
  }, contentBriefSchema);
  /** Whose video it is when one person leads it: their pieces say "I", never their name. */
  const creator = brief.kind === "solo" ? brief.people.filter((person) => person.name).find((person) => person.labels.some((label) => speakerShare(passages, label) > 0.5))?.name : undefined;
  const cast = castBlock(brief), storiesFor = assignedStories(brief, rewrite !== null);

  /** Asks for a draft and, when code finds fault with it, once more with the faults named. */
  async function checked<T extends Exclude<TextOutputType, "quote_cards">>(
    type: T, request: { system: string; user: string }, finish: (draft: ContentDraft<T>) => { content: Extract<WrittenContent, { type: T }>["content"]; problems: string[] },
  ) {
    const call = { ...CONTENT_SUITE_MODELS[type], name: type, system: request.system, maxOutputTokens: 8_000, timeoutMs: 60_000 };
    const schema = contentDraftSchemas[type] as unknown as Parameters<typeof answerJsonSchema>[0] & { parse(value: unknown): ContentDraft<T> };
    const first = finish(await askFor(ask, { ...call, user: request.user }, schema));
    if (first.problems.length === 0 || Date.now() - startedAt > CORRECT_WITHIN_MS) return first.content;
    const second = await askFor(ask, { ...call, user: `${request.user}\n${correctionBlock([...new Set(first.problems)])}` }, schema).then(finish, () => null);
    return second && second.problems.length <= first.problems.length ? second.content : first.content;
  }

  /** Prose as it is stored: true quotations, plain punctuation, and what was wrong with it. */
  function prose(problems: string[]) {
    return (text: string, what: string): string => {
      const { text: checkedText, unsaid, broken } = withTrueQuotations(plainPunctuation(text), passages, language);
      problems.push(...unsaid.map((quote) => `Nobody in the recording said "${quote}" in one unbroken stretch. Quote the exact words, or say it in your own without quotation marks.`));
      problems.push(...broken.map((quote) => `The quotation "${quote}" has a word broken off in it. Quote a cleaner stretch, or say it in your own words.`));
      if (creator && checkedText.includes(creator)) problems.push(`It calls ${creator} by name. ${creator} is the "I" of this piece: write it as them, or leave the name out.`);
      if (!checkedText) throw new UnusableAnswerError(what);
      return checkedText;
    };
  }

  async function write(type: TextOutputType): Promise<WrittenContent> {
    if (type === "quote_cards") {
      const named = (label: string) => {
        if (speakerShare(passages, label) < SIGNED_SHARE_MIN) return null;
        const names = new Set(brief.people.filter((person) => person.labels.includes(label)).map((person) => person.name));
        return names.size === 1 ? [...names][0] || null : null;
      };
      const cards = (await quotes!).quotes.flatMap((quote) => {
        const said = quoteForCard(quote.text, quote.passage, passages, language);
        const usable = said && said.text.length <= CARD_CHARACTERS_MAX && !hasBrokenWord(said.text) && staysInScript(said.text, language.script);
        return usable ? [{ text: said.text, speaker: quote.speaker === said.passage.speaker ? named(quote.speaker) : null, startSec: said.passage.startSec }] : [];
      });
      const distinct = cards.filter((card, index) => cards.findIndex((other) => other.text === card.text) === index).slice(0, CARDS_MAX);
      if (distinct.length === 0) throw new UnusableAnswerError(type);
      return { type, content: { quotes: distinct } };
    }
    if (type === "show_notes") {
      const request = { system: writerPrompt(type, { kind: brief.kind, assignedWords: 0, language, rewrite: rewrite !== null }), user: `${cast}\n${recording}${revision}` };
      return { type, content: await checked(type, request, (draft) => {
        const problems: string[] = [], say = prose(problems);
        const chapters: Array<{ startSec: number; title: string }> = [];
        for (const chapter of draft.chapters) {
          const startSec = chapters.length === 0 ? 0 : passages[chapter.passage - 1]?.startSec, last = chapters.at(-1);
          if (startSec !== undefined && chapter.title.trim() && (!last || startSec >= last.startSec + CHAPTER_GAP_SEC)) chapters.push({ startSec, title: plainPunctuation(chapter.title) });
        }
        return { problems, content: {
          title: say(draft.title, type), summary: say(draft.summary, type), chapters,
          takeaways: draft.takeaways.filter((takeaway) => takeaway.trim()).map((takeaway) => say(takeaway, type)),
          mentioned: [...new Set(draft.mentioned.map(plainPunctuation))].filter((name) => name && !mixesScriptsInAWord(name)).slice(0, MENTIONED_MAX),
        } };
      }) };
    }

    const stories = storiesFor[type], handed = handedPassages(stories, passages);
    const request = {
      system: writerPrompt(type, { kind: brief.kind, assignedWords: countWords(handed.map((passage) => passage.text).join(" ")), language, rewrite: rewrite !== null }),
      user: [cast, ...(stories.length > 0 ? [storyBlock(stories)] : []), recordingBlock(facts, handed)].join("\n") + revision,
    };
    switch (type) {
      case "blog_post":
        return { type, content: await checked(type, request, (draft) => {
          const problems: string[] = [], say = prose(problems);
          return { problems, content: { title: say(draft.title, type), body: say(draft.body.replace(/^\s*#\s[^\n]*\n+/, ""), type) } };
        }) };
      case "x_thread":
        return { type, content: await checked(type, request, (draft) => {
          const problems: string[] = [], say = prose(problems);
          const posts = draft.posts.filter((post) => post.trim()).map((post) => say(post, type));
          if (posts.length === 0) throw new UnusableAnswerError(type);
          problems.push(...posts.filter((post) => xWeightedLength(post) > X_POST_LIMIT).map((post) => `This post is over ${X_POST_LIMIT} characters: ${post}`));
          return { problems, content: { posts } };
        }) };
      case "linkedin_post":
        return { type, content: await checked(type, request, (draft) => {
          const problems: string[] = [];
          return { problems, content: { body: prose(problems)(draft.body, type) } };
        }) };
      case "newsletter":
        return { type, content: await checked(type, request, (draft) => {
          const problems: string[] = [], say = prose(problems);
          return { problems, content: { subject: say(draft.subject, type), preview: plainPunctuation(draft.preview), body: say(draft.body, type) } };
        }) };
    }
  }

  const settled = await Promise.allSettled(types.map(write));
  return {
    written: settled.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])),
    failed: settled.flatMap((result, index) => (result.status === "rejected" ? [{ type: types[index]!, error: result.reason as unknown }] : [])),
  };
}
