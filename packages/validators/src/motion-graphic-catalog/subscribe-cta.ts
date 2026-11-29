import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** One subscription action with a label change and an optional bell treatment. */
export const subscribeCta: MotionGraphicFamilyEntry = {
  family: {
    id: "subscribe-cta",
    fields: [
      { key: "channel", label: "Channel", kind: "text", maxChars: 32, default: "Maya makes" },
      { key: "action", label: "Action", kind: "text", maxChars: 20, default: "Subscribe" },
      { key: "completed", label: "Completed label", kind: "text", maxChars: 20, default: "Subscribed" },
      { key: "detail", label: "Detail", kind: "text", maxChars: 40, default: "New tips every week" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#171717" },
      { key: "text", label: "Text", default: "#FFFFFF" },
      { key: "accent", label: "Accent", default: "#EF4444" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    {
      id: "subscribe-card-classic",
      family: "subscribe-cta",
      variant: "subscribe-card-classic",
      name: "Subscribe card",
      category: "social",
      keywords: ["subscribe", "youtube", "bell", "action"],
      defaults: { centerX: 50, centerY: 68, scale: 1 },
    },
    {
      id: "like-subscribe-classic",
      family: "subscribe-cta",
      variant: "like-subscribe-classic",
      name: "Like & subscribe",
      category: "social",
      keywords: ["subscribe", "youtube", "bell", "action"],
      defaults: { centerX: 50, centerY: 68, scale: 1 },
    },
    {
      id: "subscribe-action-bar-classic",
      family: "subscribe-cta",
      variant: "subscribe-action-bar-classic",
      name: "Subscribe action bar",
      category: "social",
      keywords: ["subscribe", "youtube", "bell", "action"],
      defaults: { centerX: 50, centerY: 68, scale: 1 },
    },
    {
      id: "red-subscribe-button-classic",
      family: "subscribe-cta",
      variant: "red-subscribe-button-classic",
      name: "Red subscribe button",
      category: "social",
      keywords: ["subscribe", "youtube", "bell", "action"],
      defaults: { centerX: 50, centerY: 68, scale: 1 },
    },
    {
      id: "subscribe-cta-smile-seal-subscribe",
      family: "subscribe-cta",
      variant: "subscribe-cta-smile-seal-subscribe",
      name: "Smile seal subscribe",
      category: "social",
      keywords: ["subscribe", "youtube", "bell", "action"],
      defaults: { fields: { action: "Subscribe", completed: "You're subscribed", detail: "Fresh ideas every week" }, centerX: 50, centerY: 68, scale: 1 },
    },
    {
      id: "subscribe-cta-outline-subscribe",
      family: "subscribe-cta",
      variant: "subscribe-cta-outline-subscribe",
      name: "Outline subscribe",
      category: "social",
      keywords: ["subscribe", "youtube", "bell", "action"],
      defaults: { fields: { action: "Subscribe", completed: "Subscribed", detail: "Turn on new episode alerts" }, centerX: 50, centerY: 68, scale: 1 },
    },
  ],
};
