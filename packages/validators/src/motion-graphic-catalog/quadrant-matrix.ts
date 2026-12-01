import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["quadrant", "matrix", "2x2", "axes", "priority", "diagram"];
const PLACEMENT = { centerX: 50, centerY: 45, scale: 1 } as const;

/** Two axes, four regions and one marked example (families-2.md §62). */
export const quadrantMatrix: MotionGraphicFamilyEntry = {
  family: {
    id: "quadrant-matrix",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "" },
      { key: "xAxis", label: "Horizontal axis", kind: "text", maxChars: 20, default: "Effort" },
      { key: "yAxis", label: "Vertical axis", kind: "text", maxChars: 20, default: "Impact" },
      { key: "marker", label: "Marker label", kind: "text", maxChars: 24, default: "Better hooks" },
      { key: "markerX", label: "Marker across (0–100)", kind: "number", maxChars: 5, default: "25" },
      { key: "markerY", label: "Marker up (0–100)", kind: "number", maxChars: 5, default: "80" },
      { key: "quadrant", label: "Quadrant label", kind: "text", maxChars: 20, default: "Quick wins" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#111827" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
      { key: "secondary", label: "Secondary", default: "#F472B6" },
    ],
    defaultDurationSec: 6,
  },
  templates: [
    {
      id: "quadrant-matrix-cross-axes",
      family: "quadrant-matrix",
      variant: "quadrant-matrix-cross-axes",
      name: "Cross axes",
      category: "diagrams",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "quadrant-matrix-tile-grid",
      family: "quadrant-matrix",
      variant: "quadrant-matrix-tile-grid",
      name: "Tile grid",
      category: "diagrams",
      palette: "sunflower",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "quadrant-matrix-corner-axes",
      family: "quadrant-matrix",
      variant: "quadrant-matrix-corner-axes",
      name: "Corner axes",
      category: "diagrams",
      palette: "peach-punch",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
