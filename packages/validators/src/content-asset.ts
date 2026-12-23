import { z } from "zod";

/** The written pieces a Project's transcript can be turned into, in the order they are shown. */
export const textOutputTypeSchema = z.enum([
  "blog_post",
  "x_thread",
  "linkedin_post",
  "newsletter",
  "show_notes",
  "quote_cards",
]);
export type TextOutputType = z.infer<typeof textOutputTypeSchema>;

export const ALL_TEXT_OUTPUT_TYPES: readonly TextOutputType[] = textOutputTypeSchema.options;

export const TEXT_OUTPUT_TYPE_LABELS: Record<TextOutputType, string> = {
  blog_post: "Blog post",
  x_thread: "X thread",
  linkedin_post: "LinkedIn post",
  newsletter: "Newsletter",
  show_notes: "Show notes",
  quote_cards: "Quote cards",
};

/** The most characters X counts in one post (`xWeightedLength`). */
export const X_POST_LIMIT = 280;

const written = z.string().min(1);
const seconds = z.number().nonnegative();

export const contentAssetContentSchemas = {
  /** `body` is Markdown: paragraphs and `##` headings. */
  blog_post: z.strictObject({ title: written, body: written }),
  x_thread: z.strictObject({ posts: z.array(written).min(1) }),
  linkedin_post: z.strictObject({ body: written }),
  newsletter: z.strictObject({ subject: written, preview: z.string(), body: written }),
  show_notes: z.strictObject({
    title: written,
    summary: written,
    chapters: z.array(z.strictObject({ startSec: seconds, title: written })),
    takeaways: z.array(written),
    mentioned: z.array(written),
  }),
  /** `text` is the speaker's own words; `speaker` is null when nobody could be named for certain. */
  quote_cards: z.strictObject({
    quotes: z.array(z.strictObject({ text: written, speaker: z.string().nullable(), startSec: seconds })).min(1),
  }),
} as const;

const stored = {
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
};

/** A stored piece: one per format and Project. Writing it again replaces it. */
export const contentAssetSchema = z.discriminatedUnion("type", [
  z.object({ ...stored, type: z.literal("blog_post"), content: contentAssetContentSchemas.blog_post }),
  z.object({ ...stored, type: z.literal("x_thread"), content: contentAssetContentSchemas.x_thread }),
  z.object({ ...stored, type: z.literal("linkedin_post"), content: contentAssetContentSchemas.linkedin_post }),
  z.object({ ...stored, type: z.literal("newsletter"), content: contentAssetContentSchemas.newsletter }),
  z.object({ ...stored, type: z.literal("show_notes"), content: contentAssetContentSchemas.show_notes }),
  z.object({ ...stored, type: z.literal("quote_cards"), content: contentAssetContentSchemas.quote_cards }),
]);
export type ContentAsset = z.infer<typeof contentAssetSchema>;
/** A piece's format and content, before it is stored. */
export type WrittenContent = { [T in TextOutputType]: { type: T; content: z.infer<(typeof contentAssetContentSchemas)[T]> } }[TextOutputType];

export const CONTENT_REWRITE_NOTE_MAX = 300;

/** The written formats of a Project and when each was last written. A format left out has nothing written. */
export const contentVersionsSchema = z.partialRecord(textOutputTypeSchema, z.string().datetime());
export type ContentVersions = z.infer<typeof contentVersionsSchema>;

export const contentVersions = (assets: readonly Pick<ContentAsset, "type" | "updatedAt">[]): ContentVersions =>
  Object.fromEntries(assets.map(({ type, updatedAt }) => [type, updatedAt]));

export const generateContentSuiteRequestSchema = z.strictObject({
  types: z
    .array(textOutputTypeSchema)
    .min(1)
    .refine((types) => new Set(types).size === types.length, { message: "Content asset types must be unique" })
    .default([...ALL_TEXT_OUTPUT_TYPES]),
  /** What to change about the one format being written again. */
  note: z.string().trim().max(CONTENT_REWRITE_NOTE_MAX).optional(),
  /**
   * The pieces the person was looking at (`contentVersions`). The call is refused, free, when one of the formats
   * asked for has changed since, so a repeated or out-of-date request can't charge twice or replace unseen work.
   */
  replaces: contentVersionsSchema,
}).refine(({ types, note }) => !note || types.length === 1, { message: "A note applies to one content asset type", path: ["note"] });
export type GenerateContentSuiteRequest = z.infer<typeof generateContentSuiteRequestSchema>;

/** What a generate call answers: the pieces it wrote, the formats it could not, and the credits it cost. */
export const generatedContentSchema = z.object({
  assets: z.array(contentAssetSchema).min(1),
  failed: z.array(textOutputTypeSchema),
  credits: z.number().int().nonnegative(),
});
export type GeneratedContent = z.infer<typeof generatedContentSchema>;

/** `9:05`, or `1:02:07` past the hour. The form YouTube reads as a chapter mark. */
export function contentClock(totalSeconds: number): string {
  const whole = Math.floor(totalSeconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

export const contentChapterLines = (chapters: readonly { startSec: number; title: string }[]) =>
  chapters.map((chapter) => `${contentClock(chapter.startSec)} ${chapter.title}`).join("\n");

export const contentQuoteText = (quote: { text: string; speaker: string | null }) =>
  quote.speaker ? `"${quote.text}"\n${quote.speaker}` : `"${quote.text}"`;

/** The whole piece as text to paste where it will be published. */
export function contentAssetText(asset: WrittenContent): string {
  switch (asset.type) {
    case "blog_post":
      return `# ${asset.content.title}\n\n${asset.content.body}`;
    case "x_thread":
      return asset.content.posts.join("\n\n");
    case "linkedin_post":
      return asset.content.body;
    case "newsletter":
      return [`Subject: ${asset.content.subject}`, asset.content.preview && `Preview: ${asset.content.preview}`, `\n${asset.content.body}`].filter(Boolean).join("\n");
    case "show_notes": {
      const { title, summary, chapters, takeaways, mentioned } = asset.content;
      return [
        title,
        summary,
        chapters.length > 0 && `Chapters\n${contentChapterLines(chapters)}`,
        takeaways.length > 0 && `Takeaways\n${takeaways.map((takeaway) => `- ${takeaway}`).join("\n")}`,
        mentioned.length > 0 && `Mentioned\n${mentioned.join(", ")}`,
      ].filter(Boolean).join("\n\n");
    }
    case "quote_cards":
      return asset.content.quotes.map(contentQuoteText).join("\n\n");
  }
}
