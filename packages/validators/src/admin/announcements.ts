import { z } from "zod";
import { ANNOUNCEMENT_TONES } from "../api/notices";
import { pricingTierSchema, type PricingTier } from "../pricing";
import { adminReasonSchema } from "./audit";
import { adminListQuery, adminMultiSelect, adminPage } from "./list";

export const ADMIN_ANNOUNCEMENT_STATES = ["draft", "scheduled", "live", "ended"] as const;
export type AdminAnnouncementState = (typeof ADMIN_ANNOUNCEMENT_STATES)[number];

export const ANNOUNCEMENT_TITLE_MAX = 120;
export const ANNOUNCEMENT_BODY_MAX = 500;
export const ANNOUNCEMENT_LINK_LABEL_MAX = 40;

const tiers = pricingTierSchema.options as [PricingTier, ...PricingTier[]];

/** `q` takes an id or part of the title or body. `tier` includes announcements for every plan. */
export const adminAnnouncementsListQuery = adminListQuery({
  filters: {
    state: adminMultiSelect(ADMIN_ANNOUNCEMENT_STATES),
    tone: adminMultiSelect(ANNOUNCEMENT_TONES),
    tier: adminMultiSelect(tiers),
  },
  sorts: ["updatedAt", "createdAt", "startsAt", "endsAt"],
  defaultSort: "updatedAt:desc",
});
export type AdminAnnouncementsListQuery = z.output<typeof adminAnnouncementsListQuery>;

export function announcementState(
  row: { status: "draft" | "published"; startsAt: Date | null; endsAt: Date | null; archivedAt: Date | null },
  now: Date,
): AdminAnnouncementState {
  if (row.archivedAt) return "ended";
  if (row.status === "draft") return "draft";
  if (row.endsAt && row.endsAt <= now) return "ended";
  return row.startsAt && row.startsAt > now ? "scheduled" : "live";
}

/**
 * A banner link is followed by customers: an `https` URL or a path in the app.
 * `//host` and backslashes, which browsers read as another host, are refused.
 */
export function isAnnouncementLink(value: string): boolean {
  if (/[\s\\\p{Cc}]/u.test(value)) return false;
  if (value.startsWith("/")) return !value.startsWith("//");
  if (!value.startsWith("https://")) return false;
  return URL.canParse(value);
}

export const adminAnnouncementRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  tone: z.enum(ANNOUNCEMENT_TONES),
  linkLabel: z.string().nullable(),
  linkUrl: z.string().nullable(),
  /** Empty means every plan. */
  audienceTiers: z.array(pricingTierSchema),
  startsAt: z.string().nullable(),
  endsAt: z.string().nullable(),
  dismissible: z.boolean(),
  state: z.enum(ADMIN_ANNOUNCEMENT_STATES),
  publishedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AdminAnnouncementRow = z.infer<typeof adminAnnouncementRowSchema>;

export const adminAnnouncementPageSchema = adminPage(adminAnnouncementRowSchema);

const time = z.iso.datetime({ offset: true }).nullable();

/** A draft's whole content. Saving replaces all of it. */
export const adminAnnouncementInputSchema = z
  .strictObject({
    title: z.string().trim().min(1, "Write a title.").max(ANNOUNCEMENT_TITLE_MAX),
    body: z.string().trim().min(1, "Write the message.").max(ANNOUNCEMENT_BODY_MAX),
    tone: z.enum(ANNOUNCEMENT_TONES),
    linkLabel: z.string().trim().min(1).max(ANNOUNCEMENT_LINK_LABEL_MAX).nullable(),
    linkUrl: z
      .string()
      .trim()
      .max(500)
      .refine(isAnnouncementLink, "Use an https address or a path that starts with /.")
      .nullable(),
    audienceTiers: z.array(pricingTierSchema).transform((selected) => [...new Set(selected)]),
    startsAt: time,
    endsAt: time,
    dismissible: z.boolean(),
  })
  .refine((input) => (input.linkLabel === null) === (input.linkUrl === null), {
    message: "A link needs both a label and an address.",
    path: ["linkUrl"],
  })
  .refine((input) => !input.startsAt || !input.endsAt || Date.parse(input.endsAt) > Date.parse(input.startsAt), {
    message: "The end must be after the start.",
    path: ["endsAt"],
  });
export type AdminAnnouncementInput = z.output<typeof adminAnnouncementInputSchema>;

/** The row's `updatedAt` as the staff member saw it; a later change is a conflict. */
const seenAt = z.iso.datetime();

export const adminAnnouncementUpdateSchema = adminAnnouncementInputSchema.safeExtend({ updatedAt: seenAt });
export type AdminAnnouncementUpdate = z.output<typeof adminAnnouncementUpdateSchema>;

/** Publishing and ending. */
export const adminAnnouncementCommandSchema = z.strictObject({ reason: adminReasonSchema, updatedAt: seenAt });
export type AdminAnnouncementCommand = z.output<typeof adminAnnouncementCommandSchema>;
