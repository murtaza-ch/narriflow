import { z } from "zod";
import { adminListQuery, adminPage } from "./list";

/** What staff can write notes and tags on. */
export const ADMIN_SUBJECT_TYPES = ["user", "workspace"] as const;
export type AdminSubjectType = (typeof ADMIN_SUBJECT_TYPES)[number];
const subjectType = z.enum(ADMIN_SUBJECT_TYPES);

export const adminSubjectParams = z.object({ targetType: subjectType, targetId: z.uuid() });
export type AdminSubject = z.infer<typeof adminSubjectParams>;

export const ADMIN_NOTE_MAX = 4000;
export const ADMIN_TAG_MAX = 32;

const body = z
  .string()
  .trim()
  .min(1, "Write the note first.")
  .max(ADMIN_NOTE_MAX, `Keep the note under ${ADMIN_NOTE_MAX} characters.`);

/** Plain text. */
export const adminNoteCreateCommand = z.strictObject({ body, pinned: z.boolean().default(false) });
export type AdminNoteCreateCommand = z.input<typeof adminNoteCreateCommand>;

export const adminNoteUpdateCommand = z
  .strictObject({ body: body.optional(), pinned: z.boolean().optional() })
  .refine((command) => command.body !== undefined || command.pinned !== undefined, "Nothing to change.");
export type AdminNoteUpdateCommand = z.infer<typeof adminNoteUpdateCommand>;

/** Stored lowercase. No commas: list filters join labels with them. */
export const adminTagLabelSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, "Write a tag first.")
  .max(ADMIN_TAG_MAX, `Keep the tag under ${ADMIN_TAG_MAX} characters.`)
  .regex(/^[^,]*$/, "A tag cannot contain a comma.");

export const adminTagCommand = z.strictObject({ label: adminTagLabelSchema });
export type AdminTagCommand = z.infer<typeof adminTagCommand>;

/** A list filter of several tags, written `a,b` in the URL. */
export function adminTagFilter() {
  return z.preprocess(
    (input) => (typeof input === "string" ? input.split(",").filter(Boolean) : input),
    z.array(adminTagLabelSchema).min(1).max(20),
  );
}

export const adminNotesListQuery = adminListQuery({
  sorts: ["createdAt"],
  defaultSort: "createdAt:desc",
});
export type AdminNotesListQuery = z.output<typeof adminNotesListQuery>;

export const adminNoteSchema = z.object({
  id: z.string(),
  body: z.string(),
  pinned: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  author: z.object({ userId: z.string(), email: z.string().nullable(), name: z.string().nullable() }),
});
export type AdminNote = z.infer<typeof adminNoteSchema>;

/** `pinned` holds every pinned note and comes with each page; `items` are the others. */
export const adminNotesSchema = adminPage(adminNoteSchema).extend({ pinned: z.array(adminNoteSchema) });
export type AdminNotes = z.infer<typeof adminNotesSchema>;
