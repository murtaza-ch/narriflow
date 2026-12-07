/**
 * Props for the Tooltip.Positioner of a hint rendered next to its trigger (no Portal).
 *
 * The positioner places the hint one frame after it opens, so its first frame paints at the top-left of the trigger's
 * box, on top of the trigger. Under a moving pointer that fires pointerleave on the trigger, which closes the hint; the
 * next move reopens it, so it flickered (owner's recording, 2026-12-08). Until the positioner writes --x and --y inline,
 * these defaults hold the hint off-screen, and it never takes the pointer from its trigger.
 */
export const HINT_POSITIONER = {
  pointerEvents: "none",
  css: { "--x": "0px", "--y": "-100vh" },
} as const;
