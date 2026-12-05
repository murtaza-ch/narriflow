/**
 * The Caption styles gallery's tiles: one source of truth for the page
 * (`styles-gallery.tsx`) and the renderer (`apps/media/scripts/landing-gallery-render.ts`),
 * which burns each tile's caption into its footage with the export's own ASS writer and writes
 * `public/landing/v6/gallery/<id>.mp4` + `<id>.webp`. Plain data only: no package imports.
 *
 * Footage licences. Every source is stock that is free for commercial use and editing, with no
 * attribution required:
 *  - Pexels (`pexels-<id>`): https://www.pexels.com/license/
 *  - Mixkit (`mixkit-<id>`): https://mixkit.co/license/#videoFree
 * Usable windows and crops come from the round 3 stock folder's README.
 */

export type GalleryAspect = "9:16" | "4:5" | "1:1" | "16:9";

/** Encoded size of a tile's clip and poster, px. Height is the same for every aspect. */
export const GALLERY_SIZES: Record<GalleryAspect, { width: number; height: number }> = {
  "9:16": { width: 226, height: 400 },
  "4:5": { width: 320, height: 400 },
  "1:1": { width: 400, height: 400 },
  "16:9": { width: 712, height: 400 },
};

/** Loop length, seconds (the spec's ceiling is 5). */
export const GALLERY_CLIP_SECONDS = 3.5;

/** The longest dissolve a tile may use to hide its loop seam, seconds. */
export const GALLERY_MAX_DISSOLVE_SECONDS = 0.5;

export interface GalleryTile {
  /** File stem in `public/landing/v6/gallery/`. */
  readonly id: string;
  /** A Scene Style id (`CAPTION_SCENE_NAMES`). One per tile, no repeats. */
  readonly preset: string;
  readonly aspect: GalleryAspect;
  /**
   * The phrase, one string per caption cue (2 to 3 cues, 4 to 8 words in all; each cue reads as a whole thought alone, since a poster shows just one). `*word*` marks the
   * hero word. Word timings are synthetic: the footage is silent.
   */
  readonly cues: readonly string[];
  /** Who and where, for the poster's alt text. The page adds the style name. */
  readonly alt: string;
  /** Stock file stem in the source folder. */
  readonly source: string;
  /**
   * Where in the source the clip starts, seconds. Chosen by `landing-gallery-seams.ts`: the start whose footage
   * one loop later (`start + 3.5`) looks most like the footage at `start`, so the loop seam is hidden.
   */
  readonly start: number;
  /**
   * Seconds of tail-into-head dissolve that hide the loop seam, 0.15 to `GALLERY_MAX_DISSOLVE_SECONDS`; 0 is a plain
   * cut, used when the footage already matches across the seam. The renderer cuts the footage this much longer than the loop.
   */
  readonly dissolve: number;
  /** Centre of the crop in the source, 0 to 1 on each axis. */
  readonly focus: { readonly x: number; readonly y: number };
  /** Zoom into the crop around `focus`, 1 (the widest crop of the aspect) and up. */
  readonly zoom?: number;
  /** The caption's centre as a percent of the frame, when the style's own position covers the face (preset override). */
  readonly captionY?: number;
  readonly captionX?: number;
  /** Caption size against the style's own, when its text is marginal at phone size (preset override). */
  readonly captionScale?: number;
}

export const GALLERY_TILES: readonly GalleryTile[] = [
  // 9:16
  {
    id: "tan-overshirt",
    preset: "dossier",
    aspect: "9:16",
    cues: ["*Pause* here.", "Watch this."],
    alt: "Young man in a tan overshirt and earbuds talking to camera in a warm interior",
    source: "pexels-8136210",
    start: 7,
    dissolve: 0.17,
    focus: { x: 0.5, y: 0.5 },
    captionY: 78,
    captionScale: 1.6,
  },
  {
    id: "pink-booth",
    preset: "tilt",
    aspect: "9:16",
    cues: ["Record *once*.", "Post everywhere."],
    alt: "Woman in a sage blazer and headphones in a pink recording booth",
    source: "pexels-8135208",
    start: 3.208,
    dissolve: 0.17,
    focus: { x: 0.5, y: 0.5 },
  },
  {
    id: "yellow-hoodie",
    preset: "momentum",
    aspect: "9:16",
    cues: ["One clip.", "Five *posts*."],
    alt: "Man in a yellow hoodie explaining with open hands in a control room",
    source: "pexels-8134919",
    start: 3.917,
    dissolve: 0.17,
    focus: { x: 0.5, y: 0.5 },
  },
  {
    id: "light-blazer",
    preset: "premiere",
    aspect: "9:16",
    cues: ["Three *seconds*.", "That's your hook."],
    alt: "Man in a light blazer explaining over papers in an art-filled room",
    source: "pexels-8688204",
    start: 4.042,
    dissolve: 0.17,
    focus: { x: 0.5, y: 0.55 },
    zoom: 2,
  },
  {
    id: "desk-headphones",
    preset: "diecut",
    aspect: "9:16",
    cues: ["Mic *check*.", "One, two."],
    alt: "Man in glasses and headphones speaking into a microphone at a dark desk",
    source: "pexels-6892735",
    start: 16.792,
    dissolve: 0.17,
    focus: { x: 0.5, y: 0.3 },
    zoom: 1.3,
    captionY: 72,
  },
  {
    id: "headphones",
    preset: "prism",
    aspect: "9:16",
    cues: ["Hey, listen *up*.", "This is good."],
    alt: "Woman in white headphones talking to camera in front of green plants",
    source: "pexels-8048443",
    start: 3,
    dissolve: 0.17,
    focus: { x: 0.5, y: 0.5 },
  },
  {
    id: "copper-mic",
    preset: "broadway",
    aspect: "9:16",
    cues: ["Never *quit*.", "It's about to work."],
    alt: "Man with long curls speaking at a copper microphone in a dark red studio",
    source: "mixkit-44048",
    start: 11.375,
    dissolve: 0.17,
    focus: { x: 0.37, y: 0.5 },
    captionY: 78,
  },
  {
    id: "round-glasses",
    preset: "glint",
    aspect: "9:16",
    cues: ["Day *one*.", "No excuses."],
    alt: "Man in round wire glasses and an open white shirt smiling among sunlit leaves",
    source: "pexels-8048481",
    start: 4.958,
    dissolve: 0.17,
    focus: { x: 0.5, y: 0.42 },
    zoom: 1.5,
  },
  // 4:5
  {
    id: "workout-selfie",
    preset: "seventies",
    aspect: "4:5",
    cues: ["Morning *reset*.", "Three easy steps."],
    alt: "Woman in a workout top and towel filming herself on a phone in a loft",
    source: "pexels-8171434",
    start: 4.917,
    dissolve: 0.17,
    focus: { x: 0.3, y: 0.45 },
    captionY: 80,
  },
  {
    id: "camel-blazer",
    preset: "flap",
    aspect: "4:5",
    cues: ["Let me *explain*.", "It matters."],
    alt: "Bearded man in a camel blazer addressing the camera in a warm interior",
    source: "pexels-8688091",
    start: 3.958,
    dissolve: 0.17,
    focus: { x: 0.5, y: 0.35 },
    captionY: 85,
  },
  {
    id: "hijab-vlog",
    preset: "capsule",
    aspect: "4:5",
    cues: ["Real *life*.", "No filter."],
    alt: "Woman in a pale hijab filming a handheld vlog in a bright home",
    source: "pexels-8993469",
    start: 3.5,
    dissolve: 0.17,
    focus: { x: 0.5, y: 0.35 },
    zoom: 1.3,
    captionY: 86,
    captionX: 28,
  },
  {
    id: "beige-blazer",
    preset: "verified",
    aspect: "4:5",
    cues: ["Keep it *simple*.", "Tell the story."],
    alt: "Woman in a beige blazer talking at a microphone in a wood podcast studio",
    source: "mixkit-52181",
    start: 3.792,
    dissolve: 0.17,
    focus: { x: 0.47, y: 0.45 },
    captionY: 82,
  },
  {
    id: "gold-mic-profile",
    preset: "swipe",
    aspect: "4:5",
    cues: ["First, *listen*.", "Then act."],
    alt: "Man in headphones in profile beside a gold studio microphone",
    source: "mixkit-44036",
    start: 0.667,
    dissolve: 0.17,
    focus: { x: 0.66, y: 0.45 },
    captionX: 68,
    captionY: 22,
  },
  // 1:1
  {
    id: "green-kitchen",
    preset: "manifesto",
    aspect: "1:1",
    cues: ["Fresh *ingredients*.", "Big flavour."],
    alt: "Young chef talking to camera in a green kitchen with fresh produce",
    source: "pexels-12691778",
    start: 2.292,
    dissolve: 0.17,
    focus: { x: 0.54, y: 0.5 },
  },
  {
    id: "white-tee",
    preset: "keycap",
    aspect: "1:1",
    cues: ["Be *yourself*.", "Every day."],
    alt: "Young man in a white T-shirt smiling to camera against a soft grey wall",
    source: "pexels-9709787",
    start: 2.625,
    dissolve: 0.17,
    focus: { x: 0.58, y: 0.45 },
    captionY: 80,
  },
  {
    id: "ring-light",
    preset: "bulletin",
    aspect: "1:1",
    cues: ["Plan your *content*.", "Then film."],
    alt: "Woman with an auburn ponytail and glasses beside a ring light on a grey couch",
    source: "pexels-6617452",
    start: 4.083,
    dissolve: 0.17,
    focus: { x: 0.5, y: 0.5 },
  },
  {
    id: "green-overshirt",
    preset: "filament",
    aspect: "1:1",
    cues: ["Wait, *what*?", "You said that?"],
    alt: "Man in a green overshirt beside a camera on a tripod in a home vlog setup",
    source: "pexels-6617459",
    start: 3.333,
    dissolve: 0.17,
    focus: { x: 0.55, y: 0.5 },
  },
  // 16:9
  {
    id: "fashion-vlog",
    preset: "ticker",
    aspect: "16:9",
    cues: ["New *drop*!", "Try it on."],
    alt: "Woman gesturing in front of a ring light and a pastel clothes rail",
    source: "pexels-6599130",
    start: 13.167,
    dissolve: 0.17,
    focus: { x: 0.5, y: 0.5 },
  },
  {
    id: "red-studio",
    preset: "marquee",
    aspect: "16:9",
    cues: ["Try this *trick*.", "It's simple."],
    alt: "Man in headphones gesturing in a red-lit studio with gold microphones",
    source: "mixkit-44028",
    start: 2.875,
    dissolve: 0.17,
    focus: { x: 0.5, y: 0.5 },
    captionX: 22,
  },
  {
    id: "headwrap-lounge",
    preset: "hype",
    aspect: "16:9",
    cues: ["Welcome *back*.", "Let's *talk*."],
    alt: "Woman in a patterned headwrap relaxing in an armchair in a warm living room",
    source: "pexels-7450039",
    start: 10.167,
    dissolve: 0.25,
    focus: { x: 0.5, y: 0.5 },
  },
];
