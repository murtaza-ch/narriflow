import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["steps", "timeline", "roadmap", "milestone"];

/** Four named checkpoints connected as a timeline, route or roadmap. */
export const milestonePath: MotionGraphicFamilyEntry = {
  family: {
    id: "milestone-path",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "From idea to launch" },
      { key: "activeStep", label: "Current step", kind: "number", maxChars: 2, default: "3" },
      { key: "step1Label", label: "Step label 1", kind: "text", maxChars: 18, default: "Plan" },
      { key: "step1Detail", label: "Step detail 1", kind: "text", maxChars: 24, default: "Day 1" },
      { key: "step2Label", label: "Step label 2", kind: "text", maxChars: 18, default: "Create" },
      { key: "step2Detail", label: "Step detail 2", kind: "text", maxChars: 24, default: "Day 2" },
      { key: "step3Label", label: "Step label 3", kind: "text", maxChars: 18, default: "Share" },
      { key: "step3Detail", label: "Step detail 3", kind: "text", maxChars: 24, default: "Day 3" },
      { key: "step4Label", label: "Step label 4", kind: "text", maxChars: 18, default: "Learn" },
      { key: "step4Detail", label: "Step detail 4", kind: "text", maxChars: 24, default: "Day 4" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    {
      id: "milestone-path-four-milestones",
      family: "milestone-path",
      variant: "milestone-path-four-milestones",
      name: "Four milestones",
      category: "steps",
      keywords: KEYWORDS,
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "milestone-path-winding-journey",
      family: "milestone-path",
      variant: "milestone-path-winding-journey",
      name: "Winding journey",
      category: "steps",
      keywords: KEYWORDS,
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "milestone-path-diamond-checkpoints",
      family: "milestone-path",
      variant: "milestone-path-diamond-checkpoints",
      name: "Diamond checkpoints",
      category: "steps",
      keywords: KEYWORDS,
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "milestone-path-plan-in-lanes",
      family: "milestone-path",
      variant: "milestone-path-plan-in-lanes",
      name: "Plan in lanes",
      category: "steps",
      keywords: KEYWORDS,
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "milestone-path-joined-steps",
      family: "milestone-path",
      variant: "milestone-path-joined-steps",
      name: "Joined steps",
      category: "steps",
      keywords: KEYWORDS,
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
  ],
};
