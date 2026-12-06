import {
  emailShell,
  escapeHtml,
  type NotificationEmailTemplate,
} from "./shared";

export type RetentionNoticeMilestone = "start" | "days_7" | "days_1";

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

/** "Feb 1, 2027, 10:00 UTC". Built by hand so the wording never depends on the ICU version. */
function dateTimeUtc(value: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dateFormat.format(value)}, ${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())} UTC`;
}

function count(value: number, noun: string) {
  return `${value} ${noun}${value === 1 ? "" : "s"}`;
}

/** The three Workspace warnings after paid access ended: one when the 28 days
 * start, one about 7 days ahead, one about a day ahead. `planName` is null when
 * the ended plan cannot be recovered, and the copy then says "paid". */
export function retentionNotice(input: {
  milestone: RetentionNoticeMilestone;
  planName: string | null;
  workspaceName: string;
  projectCount: number;
  deadline: string;
  postCount: number;
  billingLink: string;
}): NotificationEmailTemplate {
  const at = new Date(input.deadline);
  const valid = Number.isFinite(at.getTime());
  const deadlineDate = valid ? dateFormat.format(at) : input.deadline;
  const deadlineText = valid ? dateTimeUtc(at) : input.deadline;
  const projects = count(input.projectCount, "project");
  const plural = input.projectCount === 1;
  const plan = input.planName ?? "paid";

  let subject: string;
  let heading: string;
  let sentences: string[];
  if (input.milestone === "start") {
    subject = `Your ${plan} plan has ended. Your projects stay until ${deadlineDate}`;
    heading = `Your ${plan} plan has ended`;
    sentences = [
      `Your workspace ${input.workspaceName} is now on the Free plan.`,
      `The ${projects} from your paid plan ${plural ? "stays" : "stay"} until ${deadlineText}, then ${plural ? "expires" : "expire"}.`,
      ...(input.postCount > 0 ? [`${count(input.postCount, "scheduled post")} won't be sent.`] : []),
      `Subscribe again before ${deadlineText} to keep ${plural ? "this project" : "these projects"}.`,
    ];
  } else if (input.milestone === "days_7") {
    subject = `7 days left to keep ${projects}`;
    heading = "7 days left to keep your projects";
    sentences = [
      `${projects} in ${input.workspaceName} ${plural ? "expires" : "expire"} on ${deadlineText}.`,
      `Download what you need, or subscribe again to keep ${plural ? "it" : "them"}.`,
    ];
  } else {
    subject = `${projects} ${plural ? "expires" : "expire"} tomorrow`;
    heading = "Your projects expire tomorrow";
    sentences = [
      `${projects} in ${input.workspaceName} ${plural ? "expires" : "expire"} tomorrow, ${deadlineText}.`,
      `Download what you need, or subscribe again to keep ${plural ? "it" : "them"}.`,
    ];
  }

  return {
    subject,
    html: emailShell({
      eyebrow: "Project retention",
      heading,
      bodyHtml: `<p style="margin:0">${sentences.map(escapeHtml).join(" ")}</p>`,
      actionLabel: "Keep my projects",
      actionUrl: input.billingLink,
    }),
    text: `${subject}\n\n${sentences.join(" ")}\n\nSubscribe: ${input.billingLink}`,
  };
}
