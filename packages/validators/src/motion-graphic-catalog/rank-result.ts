import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** Three named results with a selected rank and a winner treatment. */
export const rankResult: MotionGraphicFamilyEntry = {
  family: {
    id: "rank-result",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "This week's top picks" },
      { key: "selected", label: "Selected rank", kind: "number", maxChars: 2, default: "1" },
      { key: "rank1Name", label: "Name 1", kind: "text", maxChars: 24, default: "Hook A" },
      { key: "rank1Score", label: "Score 1", kind: "number", maxChars: 12, default: "98" },
      { key: "rank2Name", label: "Name 2", kind: "text", maxChars: 24, default: "Hook B" },
      { key: "rank2Score", label: "Score 2", kind: "number", maxChars: 12, default: "86" },
      { key: "rank3Name", label: "Name 3", kind: "text", maxChars: 24, default: "Hook C" },
      { key: "rank3Score", label: "Score 3", kind: "number", maxChars: 12, default: "75" },
      { key: "detail", label: "Context", kind: "text", maxChars: 40, default: "Based on watch time" },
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
      id: "rank-result-top-three-podium",
      family: "rank-result",
      variant: "rank-result-top-three-podium",
      name: "Top three podium",
      category: "proof",
      palette: "mint-studio",
      keywords: ["rank", "winner", "leaderboard", "award"],
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "rank-result-moving-leaderboard",
      family: "rank-result",
      variant: "rank-result-moving-leaderboard",
      name: "Moving leaderboard",
      category: "proof",
      palette: "plum-electric",
      keywords: ["rank", "winner", "leaderboard", "award"],
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "rank-result-split-rank-number",
      family: "rank-result",
      variant: "rank-result-split-rank-number",
      name: "Split rank number",
      category: "proof",
      palette: "peach-punch",
      keywords: ["rank", "winner", "leaderboard", "award"],
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "rank-result-winner-stamp",
      family: "rank-result",
      variant: "rank-result-winner-stamp",
      name: "Winner stamp",
      category: "proof",
      palette: "sunflower",
      keywords: ["rank", "winner", "leaderboard", "award"],
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
  ],
};
