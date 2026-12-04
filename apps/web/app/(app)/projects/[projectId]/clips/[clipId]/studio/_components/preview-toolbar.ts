/**
 * Shared look of the controls bar above the preview (Background · ratio · Layout): a borderless pill trigger
 * and a flat studio-surface menu with soft row highlights, so every menu there reads the same.
 */

export const PREVIEW_TOOLBAR_PILL = {
  alignItems: "center",
  gap: "8px",
  px: "12px",
  h: "36px",
  bg: "transparent",
  borderWidth: "0",
  borderRadius: "l2",
  color: "studio.fg",
  fontSize: "14px",
  fontWeight: "500",
  cursor: "pointer",
  transition: "background 120ms ease, border-color 120ms ease, color 120ms ease",
  userSelect: "none",
  _hover: { bg: "studio.raised", color: "studio.fg" },
  _expanded: { bg: "studio.raised" },
} as const;

export const PREVIEW_TOOLBAR_MENU = {
  minW: "220px",
  p: "1",
  bg: "studio.surface",
  borderWidth: "0",
  borderRadius: "12px",
  boxShadow: "none",
} as const;

export const PREVIEW_TOOLBAR_MENU_ITEM = {
  gap: "2.5",
  h: "36px",
  px: "2.5",
  borderRadius: "8px",
  color: "studio.fg",
  bg: "transparent",
  cursor: "pointer",
  _hover: { bg: "studio.raised" },
  _highlighted: { bg: "studio.raised" },
} as const;
