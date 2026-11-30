import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["notification", "comment", "message", "thread"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

const row = (id: string, name: string, fields?: Record<string, string>) => ({
  id,
  family: "notification-stack",
  variant: id,
  name,
  category: "social" as const,
  keywords: KEYWORDS,
  defaults: { ...(fields ? { fields } : {}), ...PLACEMENT },
});

/** Three sender messages revealed as push banners, live comments or a pinned thread. */
export const notificationStack: MotionGraphicFamilyEntry = {
  family: {
    id: "notification-stack",
    fields: [
      { key: "title", label: "Thread or app", kind: "text", maxChars: 32, default: "New messages" },
      { key: "message1Sender", label: "Sender 1", kind: "text", maxChars: 24, default: "Alex" },
      { key: "message1Body", label: "Message 1", kind: "multiline", maxChars: 90, default: "How did you make this?" },
      { key: "message1Meta", label: "Metadata 1", kind: "text", maxChars: 16, default: "Now" },
      { key: "message2Sender", label: "Sender 2", kind: "text", maxChars: 24, default: "Maya" },
      { key: "message2Body", label: "Message 2", kind: "multiline", maxChars: 90, default: "Start with one clear idea." },
      { key: "message2Meta", label: "Metadata 2", kind: "text", maxChars: 16, default: "1m" },
      { key: "message3Sender", label: "Sender 3", kind: "text", maxChars: 24, default: "Sam" },
      { key: "message3Body", label: "Message 3", kind: "multiline", maxChars: 90, default: "Saving this for later." },
      { key: "message3Meta", label: "Metadata 3", kind: "text", maxChars: 16, default: "2m" },
      { key: "avatar1", label: "Avatar 1", kind: "image", default: "", imageShape: "circle" },
      { key: "avatar2", label: "Avatar 2", kind: "image", default: "", imageShape: "circle" },
      { key: "avatar3", label: "Avatar 3", kind: "image", default: "", imageShape: "circle" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#171717" },
      { key: "text", label: "Text", default: "#FFFFFF" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
    ],
    defaultDurationSec: 5,
  },
  templates: [
    row("notification-stack-three-incoming-notes", "Three incoming notes"),
    row("notification-stack-notify-preferences", "Notify preferences", {
      title: "Notification options",
      message1Sender: "All",
      message1Body: "Every new episode",
      message1Meta: "Selected",
      message2Sender: "Highlights",
      message2Body: "Just the key moments",
      message2Meta: "",
      message3Sender: "Off",
      message3Body: "No reminders",
      message3Meta: "",
    }),
    row("notification-stack-live-comment-stack", "Live comment stack"),
    row("notification-stack-saved-comment-window", "Saved comment window"),
    row("notification-stack-pinned-comment-card", "Pinned comment card"),
    row("notification-stack-new-message-banner", "New message banner"),
    row("notification-stack-incoming-guest-call", "Incoming guest call"),
    row("notification-stack-comment-speech-hook", "Comment speech hook"),
    row("notification-stack-discussion-card", "Discussion card", {
      title: "Creator discussion",
      message1Sender: "Maya",
      message1Body: "What makes a useful clip?",
      message1Meta: "Today",
      message2Sender: "Alex",
      message2Body: "A clear promise.",
      message2Meta: "Reply",
      message3Sender: "Jordan",
      message3Body: "And a practical next step.",
      message3Meta: "Reply",
    }),
  ],
};
