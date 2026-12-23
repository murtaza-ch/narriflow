/** The announcement form as text fields, and the input it saves. Times are typed in UTC. */
import {
  type AdminAnnouncementInput,
  type AdminAnnouncementRow,
  adminAnnouncementInputSchema,
} from "@narriflow/validators/admin/announcements";
import { fromUtcField, toUtcField } from "../../lib/format";

export interface AnnouncementForm {
  title: string;
  body: string;
  tone: AdminAnnouncementInput["tone"];
  linkLabel: string;
  linkUrl: string;
  audienceTiers: AdminAnnouncementInput["audienceTiers"];
  /** `datetime-local` text, read as UTC. Empty means no bound. */
  startsAt: string;
  endsAt: string;
  dismissible: boolean;
}

export const EMPTY_ANNOUNCEMENT: AnnouncementForm = {
  title: "",
  body: "",
  tone: "info",
  linkLabel: "",
  linkUrl: "",
  audienceTiers: [],
  startsAt: "",
  endsAt: "",
  dismissible: true,
};

/** Text that is no time goes to the schema as it is, which refuses it. */
const toTime = (value: string) => (value ? (fromUtcField(value) ?? value) : null);

export function announcementForm(row: AdminAnnouncementRow): AnnouncementForm {
  return {
    title: row.title,
    body: row.body,
    tone: row.tone,
    linkLabel: row.linkLabel ?? "",
    linkUrl: row.linkUrl ?? "",
    audienceTiers: row.audienceTiers,
    startsAt: toUtcField(row.startsAt),
    endsAt: toUtcField(row.endsAt),
    dismissible: row.dismissible,
  };
}

export function readAnnouncementForm(
  form: AnnouncementForm,
): { input: AdminAnnouncementInput; problem: null } | { input: null; problem: string } {
  const parsed = adminAnnouncementInputSchema.safeParse({
    ...form,
    linkLabel: form.linkLabel.trim() || null,
    linkUrl: form.linkUrl.trim() || null,
    startsAt: toTime(form.startsAt),
    endsAt: toTime(form.endsAt),
  });
  return parsed.success
    ? { input: parsed.data, problem: null }
    : { input: null, problem: parsed.error.issues[0]?.message ?? "Check the fields." };
}
