import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["hierarchy", "tree", "org chart", "structure", "parent", "diagram"];
const PLACEMENT = { centerX: 50, centerY: 45, scale: 1 } as const;

/** One parent with two or three children (families-2.md §61). */
export const hierarchyTree: MotionGraphicFamilyEntry = {
  family: {
    id: "hierarchy-tree",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "" },
      { key: "parent", label: "Parent", kind: "text", maxChars: 24, default: "Content" },
      { key: "child1", label: "Child 1", kind: "text", maxChars: 20, default: "Hooks" },
      { key: "child2", label: "Child 2", kind: "text", maxChars: 20, default: "Story" },
      { key: "child3", label: "Child 3", kind: "text", maxChars: 20, default: "" },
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
      id: "hierarchy-tree-top-down",
      family: "hierarchy-tree",
      variant: "hierarchy-tree-top-down",
      name: "Top-down tree",
      category: "diagrams",
      palette: "night-lime",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "hierarchy-tree-indented-list",
      family: "hierarchy-tree",
      variant: "hierarchy-tree-indented-list",
      name: "Indented outline",
      category: "diagrams",
      palette: "lilac-pop",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "hierarchy-tree-nested-boxes",
      family: "hierarchy-tree",
      variant: "hierarchy-tree-nested-boxes",
      name: "Nested boxes",
      category: "diagrams",
      palette: "coral-club",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
