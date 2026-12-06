import {
  emailShell,
  escapeHtml,
  type NotificationEmailTemplate,
} from "./shared";

const DATE_FORMAT = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

export function projectExpiring(input: {
  projectTitle: string;
  expiresAt: string;
  upgradeLink: string;
}): NotificationEmailTemplate {
  const deadline = new Date(input.expiresAt);
  const deadlineText = Number.isFinite(deadline.getTime())
    ? `${DATE_FORMAT.format(deadline)}, ${String(deadline.getUTCHours()).padStart(2, "0")}:${String(deadline.getUTCMinutes()).padStart(2, "0")} UTC`
    : input.expiresAt;
  const subject = `${input.projectTitle} expires in about 24 hours`;
  const body = `Projects on the Free plan are kept for 3 days. <strong>${escapeHtml(input.projectTitle)}</strong> expires on ${escapeHtml(deadlineText)}. Upgrade before then to keep it. After that it can't be recovered.`;

  return {
    subject,
    html: emailShell({
      eyebrow: "Free-plan retention",
      heading: "Your project expires soon",
      bodyHtml: `<p style="margin:0">${body}</p>`,
      actionLabel: "Upgrade to keep projects",
      actionUrl: input.upgradeLink,
    }),
    text: `${subject}\n\nProjects on the Free plan are kept for 3 days. ${input.projectTitle} expires on ${deadlineText}. Upgrade before then to keep it. After that it can't be recovered.\n\nUpgrade: ${input.upgradeLink}`,
  };
}
