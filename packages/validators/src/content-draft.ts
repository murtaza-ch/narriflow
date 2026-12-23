import { z } from "zod";
import type { TextOutputType } from "./content-asset";

/**
 * What the content suite's models answer. A writer names a passage of the
 * transcript by number; the service turns that into a time and checks quotes,
 * so these are drafts, not `contentAssetContentSchemas`.
 */
const passage = z.number().int();

/** A story by its place in the list. Words, because the editor sometimes gave passage numbers when this took a number. */
export const CONTENT_STORY_POSITIONS = ["story_1", "story_2", "story_3", "story_4", "story_5", "story_6", "story_7", "story_8"] as const;
const storyPosition = z.enum(CONTENT_STORY_POSITIONS);

/** The editor's reading of the whole recording, which every writer works from. */
export const contentBriefSchema = z.strictObject({
  kind: z.enum(["solo", "conversation", "footage"]),
  people: z.array(z.strictObject({ labels: z.array(z.string()), name: z.string(), role: z.string() })),
  names: z.array(z.string()),
  stories: z.array(z.strictObject({ first: passage, last: passage, what: z.string(), hook: z.string(), context: z.string() })),
  assign: z.strictObject({ blog_post: z.array(storyPosition), x_thread: z.array(storyPosition), linkedin_post: z.array(storyPosition), newsletter: z.array(storyPosition) }),
});
export type ContentBrief = z.infer<typeof contentBriefSchema>;

export const contentDraftSchemas = {
  blog_post: z.strictObject({ title: z.string(), body: z.string() }),
  x_thread: z.strictObject({ posts: z.array(z.string()) }),
  linkedin_post: z.strictObject({ body: z.string() }),
  newsletter: z.strictObject({ subject: z.string(), preview: z.string(), body: z.string() }),
  show_notes: z.strictObject({
    title: z.string(),
    summary: z.string(),
    /** `opening` is copied from the passage before the title is written, which keeps the title on what is said there. */
    chapters: z.array(z.strictObject({ passage, opening: z.string(), title: z.string() })),
    takeaways: z.array(z.string()),
    mentioned: z.array(z.string()),
  }),
  quote_cards: z.strictObject({ quotes: z.array(z.strictObject({ text: z.string(), passage, speaker: z.string() })) }),
} as const satisfies Record<TextOutputType, z.ZodType>;
export type ContentDraft<T extends TextOutputType> = z.infer<(typeof contentDraftSchemas)[T]>;

/** A schema in the form a strict JSON answer format takes. */
export function answerJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema);
  return rest;
}
