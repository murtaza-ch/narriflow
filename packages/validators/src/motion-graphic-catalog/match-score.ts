import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["score", "match", "game", "sports", "versus", "esports", "scoreboard"];
const PLACEMENT = { centerX: 50, centerY: 12, scale: 1 } as const;

/** Two sides, their scores and the period, for gaming and sports highlights (families-2.md §69). */
export const matchScore: MotionGraphicFamilyEntry = {
  family: {
    id: "match-score",
    fields: [
      { key: "sideA", label: "Side 1", kind: "text", maxChars: 16, default: "Blue" },
      { key: "scoreA", label: "Score 1", kind: "text", maxChars: 4, default: "2" },
      { key: "sideB", label: "Side 2", kind: "text", maxChars: 16, default: "Red" },
      { key: "scoreB", label: "Score 2", kind: "text", maxChars: 4, default: "1" },
      { key: "period", label: "Period", kind: "text", maxChars: 16, default: "Round 3" },
      { key: "status", label: "Status", kind: "text", maxChars: 12, default: "" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#111827" },
      { key: "text", label: "Text", default: "#FFFFFF" },
      { key: "accent", label: "Accent", default: "#EF4444" },
      { key: "secondary", label: "Secondary", default: "#3B82F6" },
    ],
    defaultDurationSec: 5,
  },
  templates: [
    {
      id: "match-score-score-bug",
      family: "match-score",
      variant: "match-score-score-bug",
      name: "Score bug",
      category: "data",
      palette: "paper-noir",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "match-score-versus-panel",
      family: "match-score",
      variant: "match-score-versus-panel",
      name: "Versus panel",
      category: "data",
      palette: "night-lime",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "match-score-result-card",
      family: "match-score",
      variant: "match-score-result-card",
      name: "Result card",
      category: "data",
      palette: "peach-punch",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
