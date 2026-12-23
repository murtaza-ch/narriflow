/** `GET /api/workspace/notices`: what staff publish, as one Workspace sees it. */
import { z } from "zod";

export const ANNOUNCEMENT_TONES = ["info", "warning", "danger"] as const;
export type AnnouncementTone = (typeof ANNOUNCEMENT_TONES)[number];

export const workspaceAnnouncementSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  tone: z.enum(ANNOUNCEMENT_TONES),
  linkLabel: z.string().nullable(),
  linkUrl: z.string().nullable(),
  dismissible: z.boolean(),
});
export type WorkspaceAnnouncement = z.infer<typeof workspaceAnnouncementSchema>;

export const workspaceNoticesSchema = z.object({
  /** Every declared flag, resolved for this Workspace. */
  flags: z.record(z.string(), z.boolean()),
  announcements: z.array(workspaceAnnouncementSchema),
});
export type WorkspaceNotices = z.infer<typeof workspaceNoticesSchema>;
