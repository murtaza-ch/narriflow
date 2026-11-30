import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["handle", "account", "profile", "link"];

const template = (id: string, name: string, fields?: Readonly<Record<string, string>>): GraphicTemplateSpec => ({
  id,
  family: "handle-tag",
  variant: id,
  name,
  category: "social",
  keywords: KEYWORDS,
  defaults: { ...(fields ? { fields } : {}), centerX: 50, centerY: 68, scale: 1 },
});

/** Three account identifiers exposed through a compact handle tag program. */
export const handleTag: MotionGraphicFamilyEntry = {
  family: {
    id: "handle-tag",
    fields: [
      { key: "account1Platform", label: "Platform 1", kind: "text", maxChars: 12, default: "Instagram" },
      { key: "account1Handle", label: "Handle 1", kind: "text", maxChars: 32, default: "@mayamakes" },
      { key: "account2Platform", label: "Platform 2", kind: "text", maxChars: 12, default: "" },
      { key: "account2Handle", label: "Handle 2", kind: "text", maxChars: 32, default: "" },
      { key: "account3Platform", label: "Platform 3", kind: "text", maxChars: 12, default: "" },
      { key: "account3Handle", label: "Handle 3", kind: "text", maxChars: 32, default: "" },
      { key: "action", label: "Action", kind: "text", maxChars: 40, default: "Find the full guide" },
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
    defaultDurationSec: 4,
  },
  templates: [
    template("handle-tag-handle-ribbon", "Handle ribbon"),
    template("handle-tag-handle-tab-snap", "Handle tab snap"),
    template("handle-tag-split-colour-handle", "Split colour handle"),
    template("handle-tag-handle-square-tile", "Handle square tile"),
    template("handle-tag-account-directory", "Account directory", {
      account1Platform: "Instagram",
      account1Handle: "@mayamakes",
      account2Platform: "YouTube",
      account2Handle: "@mayamakes",
      account3Platform: "LinkedIn",
      account3Handle: "Maya Chen",
      action: "Find me here",
    }),
    template("handle-tag-link-in-bio-capsule", "Link in bio capsule", { action: "Link in bio" }),
    template("handle-tag-handle-thought", "Handle thought"),
    template("handle-tag-find-my-handle", "Find my handle", { action: "Search my handle" }),
    template("handle-tag-clear-follow-chip", "Clear follow chip"),
  ],
};
