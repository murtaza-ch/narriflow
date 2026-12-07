/**
 * The preview's stacking order, one number per canvas object, in the composition plan's visual
 * order (`zIndex` on the plan's layers: B-roll 20, inserted scene 25, Media Overlays 28, text 30, motion graphics 35,
 * captions 40, logo 50, output treatment 70), so the Studio stacks what the export burns. Media Overlays paint over
 * B-roll and inserted scenes and under text, graphics, captions and the logo; among themselves, in document order.
 * Interactive extras sit above the picture: a selected text layer's, motion graphic's or Media Overlay's frame and
 * grips over everything drawn (the logo and watermark take no pointer), status and snap guides on top.
 */
export const PREVIEW_Z = {
  /** Video B-roll (its own element over the source layers). */
  videoBroll: 3,
  imageBroll: 20,
  insertedScene: 24,
  /** Media Overlays (images, videos, animated images) and their placeholders. */
  mediaOverlay: 28,
  text: 30,
  motionGraphic: 35,
  caption: 40,
  captionEmoji: 41,
  captionFrame: 42,
  logo: 50,
  watermark: 70,
  /** The selected text layer's frame and grips. */
  textFrame: 75,
  /** The selected motion graphic's frame and grips (one selection at a time: never shown with a text frame). */
  motionGraphicFrame: 75,
  /** The selected Media Overlay's frame, grips and Crop button (one selection at a time, as above). */
  mediaOverlayFrame: 75,
  /** The selected (or hovered) layout tile's frame and Crop button: above every overlay, below status. */
  tileFrame: 76,
  status: 80,
  snapGuides: 90,
} as const;
