import type { CaptionFontName } from "./caption-font";

/**
 * Scene Styles (ADR 0021): caption looks drawn by a program
 * that builds a Caption Scene across a clip's cues. This file is the data side that the preset
 * catalogue, the plan and the panel read without importing the programs themselves
 * (`@narriflow/caption-scene` holds those). Every number here is the sample's own.
 */

export const CAPTION_SCENE_NAMES = [
  "lyrics",
  "dialogue",
  "dossier",
  "hollow",
  "signal",
  "track",
  "bulletin",
  "ticker",
  "flap",
  "index",
  "punchline",
  "doodle",
  "velocity",
  "wordform",
  "chrome",
  "reveal",
  "spine",
  "boom",
  "aura",
  "wonky",
  "verified",
  "cursor",
  "premiere",
  "tape",
  "beat",
  "stretch",
  "hype",
  "wallpaper",
  "slice",
  "arthouse",
  "heft",
  "popup",
  "trail",
  "ransom",
  "ledge",
  "cascade",
  "orbit",
  "shuffle",
  "squash",
  "slab",
  "labels",
  "googly",
  "bubble",
  "strike",
  "seventies",
  "thermal",
  "slot",
  "inkup",
  "primer",
  "manifesto",
  "swipe",
  "match",
  "scribble",
  "barrel",
  "pills",
  "pixel",
  "diecut",
  "sticky",
  "brute",
  "mdrn",
  "crosstape",
  "gumdrop",
  "flowing",
  "trace",
  "snipsnap",
  "anime",
  "tunnel",
  "broadway",
  "ripple",
  "bento",
  "liquid",
  "blinds",
  "receipt",
  "chronicle",
  "combo",
  "rainbow",
  "tilt",
  "vibes",
  "pixelpop",
  "funky",
  "glint",
  "marquee",
  "horizon",
  "halftone",
  "swoosh",
  "keycap",
  "splat",
  "sketch",
  "handheld",
  "helium",
  "capsule",
  "pentool",
  "toon",
  "drip",
  "controller",
  "arcade",
  "clutch",
  "momentum",
  "scoreboard",
  "headshot",
  "bitmap",
  "rift",
  "overdrive",
  "alloy",
  "popout",
  "filament",
  "fracture",
  "ruckus",
  "prism",
] as const;

export type CaptionSceneName = (typeof CAPTION_SCENE_NAMES)[number];

/** The three colour slots of a preset that a Scene Style reads. */
export type CaptionSceneColourSlot = "primaryColor" | "highlightColor" | "accentColor";

/**
 * Where one brand colour goes in a Scene Style: the preset slot that takes it, and what that slot's colour is drawn on or under.
 * A slot a style draws as ink on a fixed plate (Dialogue's dark text on its light bubble, Dossier's ink on its paper) is
 * never a target, and a slot that is a plate under fixed ink or over a plate (Bulletin's hero plate under white text, Dossier's
 * stamp on its paper) takes the brand colour only when it reads against that (`readsOn`, contrast of at least 3:1 with every entry):
 * a white brand on a white-ink plate would otherwise draw invisible text.
 */
export interface CaptionSceneBrandTarget {
  readonly slot: CaptionSceneColourSlot;
  /** `#RRGGBB` constants or slots of the same preset that the brand colour is drawn against. */
  readonly readsOn?: readonly (string | CaptionSceneColourSlot)[];
}

/** Which slots the brand template's two colours colour: its primary (text, the main colour) and its secondary (the accent or highlight). */
export interface CaptionSceneBrand {
  readonly primary: CaptionSceneBrandTarget | null;
  readonly secondary: CaptionSceneBrandTarget | null;
}

/**
 * Where a Scene Style puts an added emoji when the preset's `emojiPosition` is auto (Add Emojis spec D4).
 * `above` (the default) centres it over the cue, or under it when the caption sits in the top 30%; `below`
 * under the cue; `beside-end` level with the cue at its reading end (right in LTR, left in RTL), for a style
 * whose neighbour cues stay on screen above and below.
 */
export type CaptionSceneEmojiSlot = "above" | "below" | "beside-end";

export interface CaptionSceneMeta {
  /** Picker label. */
  readonly name: string;
  /** The sample's body size in px of its 1080 x 1920 frame; the preset's `fontSize` over this is the user's size scale. */
  readonly bodyPx: number;
  /** The sample's anchor line, px from the top of its 1920 px frame: the preset's `positionY` puts this line. */
  readonly anchorLineY: number;
  /** Words per cue, from the sample's cue lengths. */
  readonly wordsPerCue: number;
  /** "never": the template draws no hero, so the scorer assigns none. */
  readonly emphasis: "auto" | "never";
  /** Brand-swappable colours as the sample names them. `highlight` is the hero or tape colour, `accent` the third. */
  readonly colours: { readonly primary: string; readonly highlight: string; readonly accent: string };
  /** What the brand template's colours colour in this style: never ink on a fixed plate, see `CaptionSceneBrandTarget`. */
  readonly brand: CaptionSceneBrand;
  /** The face the picker shows for the preset (the template draws its own). */
  readonly fontName: CaptionFontName;
  /** The still the sample was judged on. */
  readonly backdrop: "dark" | "bright" | "busy";
  /** Where an added emoji sits; absent = `above`. Every style draws emojis. */
  readonly emojiSlot?: CaptionSceneEmojiSlot;
}

export const CAPTION_SCENES: Readonly<Record<CaptionSceneName, CaptionSceneMeta>> = {
  lyrics: { name: "Lyrics", bodyPx: 92, anchorLineY: 1226, wordsPerCue: 5, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#A5EBC5", accent: "#A5EBC5" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor" } }, fontName: "Inter Tight Bold", backdrop: "dark", emojiSlot: "beside-end" },
  dialogue: { name: "Dialogue", bodyPx: 58, anchorLineY: 1560, wordsPerCue: 5, emphasis: "auto", colours: { primary: "#111111", highlight: "#FFE14A", accent: "#2F6BFF" }, brand: { primary: { slot: "accentColor", readsOn: ["#FFFFFF"] }, secondary: { slot: "highlightColor", readsOn: ["primaryColor"] } }, fontName: "Inter SemiBold", backdrop: "bright", emojiSlot: "below" },
  dossier: { name: "Dossier", bodyPx: 72, anchorLineY: 1300, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#111111", highlight: "#D7263D", accent: "#F4EFE6" }, brand: { primary: null, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Courier Prime", backdrop: "bright" },
  hollow: { name: "Hollow", bodyPx: 124, anchorLineY: 1268, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#D7FF3E", accent: "#D7FF3E" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor" } }, fontName: "Anton", backdrop: "busy" },
  signal: { name: "Signal", bodyPx: 52, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#D8FFE9", highlight: "#FFFFFF", accent: "#39FF9C" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "accentColor" } }, fontName: "JetBrains Mono Medium", backdrop: "dark" },
  track: { name: "Track", bodyPx: 84, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#F5F7FA", highlight: "#6CF0FF", accent: "#FFFFFF" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor" } }, fontName: "Inter SemiBold", backdrop: "busy" },
  bulletin: { name: "Bulletin", bodyPx: 60, anchorLineY: 1320, wordsPerCue: 5, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF4B2B", accent: "#141519" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["#FFFFFF"] } }, fontName: "Inter Tight Bold", backdrop: "bright" },
  ticker: { name: "Ticker", bodyPx: 66, anchorLineY: 1300, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFD400", accent: "#0A0A0A" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Archivo Black", backdrop: "busy" },
  flap: { name: "Flap", bodyPx: 92, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#F4F1E6", highlight: "#FFB000", accent: "#16181C" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor" } }, fontName: "Oswald", backdrop: "dark" },
  index: { name: "Index", bodyPx: 64, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#B9F227", accent: "#0E0E10" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Inter", backdrop: "bright" },
  punchline: { name: "Punchline", bodyPx: 80, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF4FA3", accent: "#FFD400" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor" } }, fontName: "Lilita One", backdrop: "busy" },
  doodle: { name: "Doodle", bodyPx: 100, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFF36B", accent: "#FFFFFF" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor" } }, fontName: "Caveat Brush", backdrop: "dark" },
  velocity: { name: "Velocity", bodyPx: 96, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF4D1A", accent: "#0B0B0B" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Anton", backdrop: "busy" },
  wordform: { name: "Wordform", bodyPx: 64, anchorLineY: 1330, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFC9A8", accent: "#FFFFFF" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor" } }, fontName: "Bricolage Grotesque", backdrop: "dark" },
  chrome: { name: "Chrome", bodyPx: 52, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#B4CEF2", accent: "#2F6BFF" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "accentColor" } }, fontName: "Unbounded Black", backdrop: "dark" },
  spine: { name: "Spine", bodyPx: 58, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#0E0E0E", highlight: "#FF3B1F", accent: "#FFFFFF" }, brand: { primary: null, secondary: { slot: "highlightColor", readsOn: ["#141414"] } }, fontName: "Archivo Black", backdrop: "bright" },
  boom: { name: "Boom", bodyPx: 86, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE600", accent: "#FF3D7F" }, brand: { primary: { slot: "primaryColor", readsOn: ["#000000"] }, secondary: { slot: "highlightColor", readsOn: ["#000000"] } }, fontName: "Luckiest Guy", backdrop: "busy" },
  aura: { name: "Aura", bodyPx: 58, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#22123C", highlight: "#FF8ADB", accent: "#8B9BFF" }, brand: { primary: { slot: "primaryColor", readsOn: ["highlightColor", "accentColor", "#FFC27A"] }, secondary: { slot: "highlightColor", readsOn: ["primaryColor"] } }, fontName: "Inter Tight Medium", backdrop: "dark" },
  wonky: { name: "Wonky", bodyPx: 128, anchorLineY: 1280, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#4CF59A", accent: "#FF7AD9" }, brand: { primary: { slot: "primaryColor", readsOn: ["#7B2FF7"] }, secondary: { slot: "highlightColor", readsOn: ["#7B2FF7"] } }, fontName: "Rubik Black", backdrop: "busy" },
  verified: { name: "Verified", bodyPx: 84, anchorLineY: 1280, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE53B", accent: "#1E4FD8" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor" } }, fontName: "Archivo Expanded Black Italic", backdrop: "dark" },
  cursor: { name: "Cursor", bodyPx: 76, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#F5C518", accent: "#111111" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Inter Tight ExtraBold", backdrop: "bright" },
  premiere: { name: "Premiere", bodyPx: 172, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#F5A623", highlight: "#FFF1D6", accent: "#FFF1D6" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor", readsOn: ["#140E06"] } }, fontName: "Anton", backdrop: "dark" },
  tape: { name: "Tape", bodyPx: 92, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#402EEC", accent: "#D4FF3A" }, brand: { primary: { slot: "primaryColor", readsOn: ["highlightColor"] }, secondary: { slot: "highlightColor", readsOn: ["primaryColor"] } }, fontName: "Archivo Expanded Black", backdrop: "dark" },
  beat: { name: "Beat", bodyPx: 120, anchorLineY: 1300, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#5CF542", accent: "#0D0D0D" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["primaryColor"] } }, fontName: "Archivo Black", backdrop: "busy" },
  stretch: { name: "Stretch", bodyPx: 66, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFFFFF", accent: "#FFFFFF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#080A0E"] }, secondary: { slot: "highlightColor", readsOn: ["#080A0E"] } }, fontName: "Dela Gothic One", backdrop: "busy" },
  hype: { name: "Hype", bodyPx: 148, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFF2D6", highlight: "#3EE06B", accent: "#FFC22E" }, brand: { primary: { slot: "primaryColor", readsOn: ["#1E1411"] }, secondary: { slot: "highlightColor", readsOn: ["#1E1411"] } }, fontName: "Barlow Condensed Black Italic", backdrop: "bright" },
  wallpaper: { name: "Wallpaper", bodyPx: 70, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#F6F1E9", highlight: "#FF6B43", accent: "#25222A" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Archivo Expanded ExtraBold", backdrop: "dark" },
  slice: { name: "Slice", bodyPx: 106, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#8FE51E", accent: "#0C0F08" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Inter Tight ExtraBold", backdrop: "busy" },
  arthouse: { name: "Arthouse", bodyPx: 168, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF2B2B", accent: "#D9FF2E" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor" } }, fontName: "Big Shoulders Display Black", backdrop: "dark" },
  heft: { name: "Heft", bodyPx: 74, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFFFFF", accent: "#9BF03A" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "accentColor" } }, fontName: "Unbounded Black", backdrop: "dark" },
  popup: { name: "Popup", bodyPx: 92, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE24B", accent: "#FF8FA3" }, brand: { primary: { slot: "primaryColor", readsOn: ["#2A1A5E"] }, secondary: { slot: "accentColor", readsOn: ["#2A1A5E"] } }, fontName: "Chango", backdrop: "bright" },
  trail: { name: "Trail", bodyPx: 116, anchorLineY: 1270, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#F6F04A", accent: "#F0524F" }, brand: { primary: { slot: "primaryColor", readsOn: ["#1D2152"] }, secondary: { slot: "highlightColor", readsOn: ["#1D2152"] } }, fontName: "Lilita One", backdrop: "busy" },
  ransom: { name: "Ransom", bodyPx: 118, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#F7F2E6", highlight: "#F39A1E", accent: "#1D2A7A" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor", readsOn: ["#1D2A7A"] } }, fontName: "Alfa Slab One", backdrop: "bright" },
  ledge: { name: "Ledge", bodyPx: 80, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFD83A", accent: "#FFFFFF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#111111", "#E82D37"] }, secondary: { slot: "highlightColor", readsOn: ["#111111"] } }, fontName: "Anton", backdrop: "busy" },
  cascade: { name: "Cascade", bodyPx: 84, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF2D55", accent: "#1FE3FF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#0B0B0B"] }, secondary: { slot: "highlightColor", readsOn: ["#0B0B0B"] } }, fontName: "Archivo Black", backdrop: "dark" },
  orbit: { name: "Orbit", bodyPx: 124, anchorLineY: 1290, wordsPerCue: 5, emphasis: "auto", colours: { primary: "#F3ECDC", highlight: "#FF7A1A", accent: "#FF5FA8" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor" } }, fontName: "Inter Tight Regular", backdrop: "dark" },
  shuffle: { name: "Shuffle", bodyPx: 50, anchorLineY: 1290, wordsPerCue: 5, emphasis: "auto", colours: { primary: "#F3EAD8", highlight: "#FFC93C", accent: "#141210" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Montserrat", backdrop: "dark" },
  squash: { name: "Squash", bodyPx: 168, anchorLineY: 1470, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE600", accent: "#0B0B0C" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["primaryColor"] } }, fontName: "Anton", backdrop: "bright" },
  slab: { name: "Slab", bodyPx: 100, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#E8197A", accent: "#F5E642" }, brand: { primary: { slot: "primaryColor", readsOn: ["#101014"] }, secondary: { slot: "highlightColor" } }, fontName: "Montserrat ExtraBold", backdrop: "busy" },
  labels: { name: "Labels", bodyPx: 100, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE600", accent: "#F4E9C3" }, brand: { primary: { slot: "primaryColor", readsOn: ["#0C0C10"] }, secondary: { slot: "highlightColor", readsOn: ["#0C0C10"] } }, fontName: "Montserrat ExtraBold", backdrop: "busy" },
  googly: { name: "Googly", bodyPx: 108, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#F5C342", accent: "#F7B8D8" }, brand: { primary: { slot: "primaryColor", readsOn: ["#2A1740"] }, secondary: { slot: "highlightColor", readsOn: ["#2A1740"] } }, fontName: "Luckiest Guy", backdrop: "bright" },
  bubble: { name: "Bubble", bodyPx: 100, anchorLineY: 1300, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF3AA0", accent: "#FF8A1E" }, brand: { primary: { slot: "primaryColor", readsOn: ["#131019"] }, secondary: { slot: "highlightColor", readsOn: ["#131019"] } }, fontName: "Rubik ExtraBold", backdrop: "dark" },
  strike: { name: "Strike", bodyPx: 92, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#3A2BE0", accent: "#FF3B4E" }, brand: { primary: { slot: "primaryColor", readsOn: ["#15111D"] }, secondary: { slot: "highlightColor", readsOn: ["#FFFFFF"] } }, fontName: "Montserrat ExtraBold", backdrop: "dark" },
  seventies: { name: "Seventies", bodyPx: 76, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#EF5849", highlight: "#F4B33D", accent: "#FBEFE3" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["#3A1C13"] } }, fontName: "Shrikhand", backdrop: "bright" },
  thermal: { name: "Thermal", bodyPx: 124, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF6A1A", accent: "#4C5BFF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#080A0E"] }, secondary: { slot: "highlightColor", readsOn: ["#080A0E"] } }, fontName: "Inter Tight Bold", backdrop: "dark" },
  slot: { name: "Slot", bodyPx: 106, anchorLineY: 1280, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#F4F2EB", highlight: "#FFD93B", accent: "#F4F2EB" }, brand: { primary: { slot: "primaryColor", readsOn: ["#16161B"] }, secondary: { slot: "highlightColor", readsOn: ["#16161B"] } }, fontName: "Anton", backdrop: "busy" },
  inkup: { name: "Inkup", bodyPx: 86, anchorLineY: 1300, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#9C7BFF", accent: "#7C5CFF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#191628"] }, secondary: { slot: "highlightColor", readsOn: ["#191628"] } }, fontName: "Inter Tight Light", backdrop: "dark" },
  primer: { name: "Primer", bodyPx: 78, anchorLineY: 1300, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#F5C211", accent: "#3F73EE" }, brand: { primary: { slot: "primaryColor", readsOn: ["#15151A"] }, secondary: { slot: "highlightColor" } }, fontName: "Archivo Black", backdrop: "bright" },
  manifesto: { name: "Manifesto", bodyPx: 150, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#DCD0F6", highlight: "#5233C2", accent: "#2A1966" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor", readsOn: ["primaryColor"] } }, fontName: "Anton", backdrop: "busy" },
  swipe: { name: "Swipe", bodyPx: 88, anchorLineY: 1300, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#D6F23A", accent: "#3A3AE0" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["#101014"] } }, fontName: "Barlow Condensed Medium", backdrop: "busy" },
  match: { name: "Match", bodyPx: 100, anchorLineY: 1290, wordsPerCue: 5, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE23A", accent: "#0E0E0E" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Inter Tight Bold", backdrop: "dark" },
  scribble: { name: "Scribble", bodyPx: 68, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#1A1033", highlight: "#3B2BFF", accent: "#C8F031" }, brand: { primary: { slot: "primaryColor", readsOn: ["#B79CFF"] }, secondary: { slot: "highlightColor", readsOn: ["#FFFFFF"] } }, fontName: "DM Sans Bold", backdrop: "bright" },
  barrel: { name: "Barrel", bodyPx: 156, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#39FF14", accent: "#141414" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Archivo Black", backdrop: "dark" },
  pills: { name: "Pills", bodyPx: 64, anchorLineY: 1290, wordsPerCue: 5, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#C8F53A", accent: "#0B0B0E" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Manrope Bold", backdrop: "dark" },
  pixel: { name: "Pixel", bodyPx: 62, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#C8F53A", accent: "#8B6CFF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#0A0A0C"] }, secondary: { slot: "highlightColor", readsOn: ["#0A0A0C"] } }, fontName: "Space Mono Bold", backdrop: "busy" },
  diecut: { name: "Diecut", bodyPx: 108, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFA63F", accent: "#1C1A5E" }, brand: { primary: { slot: "primaryColor", readsOn: ["#1C1A5E"] }, secondary: { slot: "highlightColor", readsOn: ["#1C1A5E"] } }, fontName: "Titan One", backdrop: "bright" },
  sticky: { name: "Sticky", bodyPx: 60, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#DDE86A", accent: "#5B6BB5" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor", readsOn: ["#1B1D26"] } }, fontName: "Space Mono Bold", backdrop: "busy" },
  brute: { name: "Brute", bodyPx: 56, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#F0143C", accent: "#0B0B0D" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor" } }, fontName: "Unbounded", backdrop: "busy" },
  mdrn: { name: "Mdrn", bodyPx: 134, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#F6F3EC", highlight: "#FF5A36", accent: "#F6F3EC" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor" } }, fontName: "Archivo Expanded Black", backdrop: "dark" },
  crosstape: { name: "Crosstape", bodyPx: 62, anchorLineY: 1296, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#111113", highlight: "#F8BE0E", accent: "#DCDCDC" }, brand: { primary: { slot: "primaryColor", readsOn: ["highlightColor"] }, secondary: { slot: "highlightColor", readsOn: ["primaryColor"] } }, fontName: "Inter Tight SemiBold", backdrop: "bright" },
  gumdrop: { name: "Gumdrop", bodyPx: 150, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFBEF", highlight: "#FFD21E", accent: "#101012" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Bagel Fat One", backdrop: "bright" },
  flowing: { name: "Flowing", bodyPx: 62, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#D6FF3A", accent: "#1A1AE6" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Inter Tight SemiBold", backdrop: "dark" },
  trace: { name: "Trace", bodyPx: 150, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFFFFF", accent: "#0A0A0C" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: null }, fontName: "Barlow Condensed ExtraBold Italic", backdrop: "busy" },
  snipsnap: { name: "Snip Snap", bodyPx: 112, anchorLineY: 1285, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFD928", highlight: "#FF5FAE", accent: "#3DE3EA" }, brand: { primary: { slot: "primaryColor", readsOn: ["#3B2BD9"] }, secondary: { slot: "highlightColor", readsOn: ["#1E1280"] } }, fontName: "Londrina Solid Black", backdrop: "busy" },
  anime: { name: "Anime", bodyPx: 128, anchorLineY: 1275, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#B9F1EE", accent: "#1A2123" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Pixelify Sans Bold", backdrop: "busy" },
  tunnel: { name: "Tunnel", bodyPx: 104, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#D6FF3F", accent: "#FFFFFF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#0B0B0B"] }, secondary: { slot: "highlightColor", readsOn: ["#0B0B0B"] } }, fontName: "Bricolage Grotesque", backdrop: "dark" },
  broadway: { name: "Broadway", bodyPx: 138, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFF3D6", highlight: "#FFD060", accent: "#FFEBB0" }, brand: { primary: { slot: "primaryColor", readsOn: ["#33101B", "#3C3C3C"] }, secondary: { slot: "highlightColor", readsOn: ["#33101B", "#3C3C3C"] } }, fontName: "Bebas Neue", backdrop: "busy" },
  ripple: { name: "Ripple", bodyPx: 92, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF6FB8", accent: "#6EF2FF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#12141A"] }, secondary: { slot: "highlightColor", readsOn: ["#12141A"] } }, fontName: "Fredoka Bold", backdrop: "dark" },
  bento: { name: "Bento", bodyPx: 112, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#F4F0E7", highlight: "#3B5BFF", accent: "#1A1D25" }, brand: { primary: { slot: "primaryColor", readsOn: ["#17181C"] }, secondary: { slot: "highlightColor", readsOn: ["#FFFFFF"] } }, fontName: "Plus Jakarta Sans ExtraBold", backdrop: "busy" },
  liquid: { name: "Liquid", bodyPx: 86, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#5E9BFF", accent: "#FF8BD0" }, brand: { primary: { slot: "primaryColor", readsOn: ["#7F8594", "#5D7BB1"] }, secondary: { slot: "highlightColor", readsOn: ["#0B1226"] } }, fontName: "Inter SemiBold", backdrop: "dark" },
  blinds: { name: "Blinds", bodyPx: 124, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF2E7E", accent: "#0A0A0E" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Anton", backdrop: "busy" },
  receipt: { name: "Receipt", bodyPx: 52, anchorLineY: 1390, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#17171C", highlight: "#E8452B", accent: "#FFFFFF" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor", "#FBE1DD"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor", "#FBE1DD"] } }, fontName: "Space Mono Bold", backdrop: "bright" },
  chronicle: { name: "Chronicle", bodyPx: 72, anchorLineY: 1370, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#F4F1EA", highlight: "#F2C14E", accent: "#F4F1EA" }, brand: { primary: { slot: "primaryColor", readsOn: ["#101010"] }, secondary: { slot: "highlightColor", readsOn: ["#101010"] } }, fontName: "Newsreader Medium", backdrop: "dark" },
  combo: { name: "Combo", bodyPx: 76, anchorLineY: 1320, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE600", accent: "#0A0A12" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Archivo Black", backdrop: "busy" },
  rainbow: { name: "Rainbow", bodyPx: 150, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE23F", accent: "#3A1E80" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Fredoka Bold", backdrop: "bright" },
  tilt: { name: "Tilt", bodyPx: 150, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#F4172B", highlight: "#FFD21F", accent: "#FF5CB6" }, brand: { primary: { slot: "primaryColor", readsOn: ["#11112B"] }, secondary: { slot: "highlightColor", readsOn: ["#11112B"] } }, fontName: "Lilita One", backdrop: "dark" },
  vibes: { name: "Vibes", bodyPx: 132, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFA9D2", accent: "#17111F" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Oleo Script Bold", backdrop: "bright" },
  pixelpop: { name: "Pixelpop", bodyPx: 128, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFEF3A", accent: "#2BE4FF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#14093F"] }, secondary: { slot: "highlightColor", readsOn: ["#14093F"] } }, fontName: "Pixelify Sans Bold", backdrop: "dark" },
  funky: { name: "Funky", bodyPx: 142, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE11A", accent: "#FF3DA8" }, brand: { primary: { slot: "primaryColor", readsOn: ["#1B0F3B"] }, secondary: { slot: "highlightColor", readsOn: ["#1B0F3B"] } }, fontName: "Luckiest Guy", backdrop: "busy" },
  glint: { name: "Glint", bodyPx: 142, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFD320", highlight: "#FF2F8B", accent: "#FFFFFF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#2B0F45"] }, secondary: { slot: "highlightColor", readsOn: ["#2B0F45"] } }, fontName: "Titan One", backdrop: "busy" },
  marquee: { name: "Marquee", bodyPx: 150, anchorLineY: 1280, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#F5E0B6", highlight: "#D8382B", accent: "#2A7A6C" }, brand: { primary: { slot: "primaryColor", readsOn: ["#222838", "highlightColor", "accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["primaryColor"] } }, fontName: "Oleo Script Bold", backdrop: "dark" },
  horizon: { name: "Horizon", bodyPx: 104, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#F7EEFF", highlight: "#FF52D6", accent: "#7DF3FF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#13072E"] }, secondary: { slot: "highlightColor", readsOn: ["#13072E"] } }, fontName: "Racing Sans One", backdrop: "dark" },
  halftone: { name: "Halftone", bodyPx: 140, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFD23F", highlight: "#FFF1CF", accent: "#E8402A" }, brand: { primary: { slot: "primaryColor", readsOn: ["#581718"] }, secondary: { slot: "highlightColor", readsOn: ["#581718"] } }, fontName: "Pacifico", backdrop: "bright" },
  swoosh: { name: "Swoosh", bodyPx: 100, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE21A", accent: "#FF4672" }, brand: { primary: { slot: "primaryColor", readsOn: ["#15110E"] }, secondary: { slot: "highlightColor", readsOn: ["#15110E"] } }, fontName: "Kaushan Script", backdrop: "busy" },
  keycap: { name: "Keycap", bodyPx: 72, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#17171C", highlight: "#FF5A12", accent: "#F6F1E4" }, brand: { primary: { slot: "highlightColor", readsOn: ["primaryColor"] }, secondary: null }, fontName: "Space Grotesk Bold", backdrop: "bright" },
  splat: { name: "Splat", bodyPx: 118, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE11A", accent: "#FF4FC3" }, brand: { primary: { slot: "primaryColor", readsOn: ["#2A0C5E"] }, secondary: { slot: "highlightColor", readsOn: ["#2A0C5E"] } }, fontName: "Chewy", backdrop: "busy" },
  sketch: { name: "Sketch", bodyPx: 132, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFF1D2", highlight: "#FFC93C", accent: "#FFF1D2" }, brand: { primary: { slot: "primaryColor", readsOn: ["#2B2623"] }, secondary: { slot: "highlightColor", readsOn: ["#2B2623"] } }, fontName: "Caveat Bold", backdrop: "dark" },
  handheld: { name: "Handheld", bodyPx: 88, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#2B4220", highlight: "#223719", accent: "#B8D18B" }, brand: { primary: { slot: "primaryColor", readsOn: ["accentColor"] }, secondary: { slot: "highlightColor", readsOn: ["accentColor"] } }, fontName: "Silkscreen Bold", backdrop: "busy" },
  helium: { name: "Helium", bodyPx: 120, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#2456F5", highlight: "#FF5A48", accent: "#0FBF94" }, brand: { primary: { slot: "primaryColor", readsOn: ["#070A1C"] }, secondary: { slot: "highlightColor", readsOn: ["#070A1C"] } }, fontName: "Fredoka Bold", backdrop: "bright" },
  capsule: { name: "Capsule", bodyPx: 86, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#16286E", highlight: "#F2472F", accent: "#FFD42E" }, brand: { primary: { slot: "primaryColor", readsOn: ["#FFFFFF"] }, secondary: { slot: "highlightColor", readsOn: ["#FFFFFF"] } }, fontName: "Gabarito ExtraBold", backdrop: "bright" },
  pentool: { name: "Pen Tool", bodyPx: 92, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF6B57", accent: "#C3C8D2" }, brand: { primary: { slot: "primaryColor", readsOn: ["#15121F"] }, secondary: { slot: "highlightColor", readsOn: ["#15121F"] } }, fontName: "Sora ExtraBold", backdrop: "busy" },
  toon: { name: "Toon", bodyPx: 140, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#4DF5B8", highlight: "#C99BFF", accent: "#1FA3F2" }, brand: { primary: { slot: "primaryColor", readsOn: ["#1A1250"] }, secondary: { slot: "accentColor", readsOn: ["#1A1250"] } }, fontName: "Bangers", backdrop: "dark" },
  drip: { name: "Drip", bodyPx: 104, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#1FE6B4", accent: "#FF3B4E" }, brand: { primary: { slot: "primaryColor", readsOn: ["#16090D"] }, secondary: { slot: "highlightColor", readsOn: ["#16090D"] } }, fontName: "Knewave", backdrop: "busy" },
  controller: { name: "Controller", bodyPx: 92, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#2F5BFF", accent: "#0A0E1F" }, brand: { primary: { slot: "primaryColor", readsOn: ["#0A0E1F"] }, secondary: { slot: "highlightColor", readsOn: ["primaryColor"] } }, fontName: "Archivo Expanded ExtraBold", backdrop: "busy" },
  arcade: { name: "Arcade", bodyPx: 100, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF2EA6", accent: "#12D6FF" }, brand: { primary: { slot: "accentColor", readsOn: ["#0B0612"] }, secondary: { slot: "highlightColor", readsOn: ["#0B0612"] } }, fontName: "Silkscreen Bold", backdrop: "dark" },
  clutch: { name: "Clutch", bodyPx: 116, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE600", accent: "#0B0900" }, brand: { primary: { slot: "primaryColor", readsOn: ["#0B0900"] }, secondary: { slot: "highlightColor", readsOn: ["#0B0900"] } }, fontName: "Permanent Marker", backdrop: "busy" },
  momentum: { name: "Momentum", bodyPx: 112, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#39FF14", accent: "#FFE600" }, brand: { primary: { slot: "primaryColor", readsOn: ["#0B0B14"] }, secondary: { slot: "highlightColor", readsOn: ["#0A0A0C"] } }, fontName: "Anton", backdrop: "dark" },
  scoreboard: { name: "Scoreboard", bodyPx: 144, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFF0D4", highlight: "#FFAE12", accent: "#FF3A3A" }, brand: { primary: { slot: "primaryColor", readsOn: ["#0B0A10"] }, secondary: { slot: "highlightColor", readsOn: ["#0B0A10"] } }, fontName: "Silkscreen Bold", backdrop: "dark" },
  headshot: { name: "Headshot", bodyPx: 128, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF2B2B", accent: "#0B0D10" }, brand: { primary: { slot: "primaryColor", readsOn: ["#0B0D10"] }, secondary: { slot: "highlightColor", readsOn: ["#0B0D10"] } }, fontName: "Chakra Petch", backdrop: "busy" },
  bitmap: { name: "Bitmap", bodyPx: 104, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#E2A0B6", accent: "#B8647F" }, brand: { primary: { slot: "primaryColor", readsOn: ["#0B0910"] }, secondary: { slot: "highlightColor", readsOn: ["#0B0910"] } }, fontName: "Jersey 15", backdrop: "busy" },
  rift: { name: "Rift", bodyPx: 122, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#F7FAFF", highlight: "#FF395D", accent: "#00E5FF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#080B13"] }, secondary: { slot: "highlightColor", readsOn: ["#080B13"] } }, fontName: "Russo One", backdrop: "dark" },
  overdrive: { name: "Overdrive", bodyPx: 124, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FF442F", accent: "#090A10" }, brand: { primary: { slot: "primaryColor", readsOn: ["#090A10"] }, secondary: { slot: "highlightColor", readsOn: ["#090A10"] } }, fontName: "Fugaz One", backdrop: "bright" },
  alloy: { name: "Alloy", bodyPx: 104, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#F5F7FF", highlight: "#FF83BF", accent: "#5FB6FF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#0A0B1C"] }, secondary: { slot: "highlightColor", readsOn: ["#0A0B1C"] } }, fontName: "Orbitron Black", backdrop: "dark" },
  popout: { name: "Popout", bodyPx: 112, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFF6DB", highlight: "#06C9EF", accent: "#FFDD00" }, brand: { primary: { slot: "primaryColor", readsOn: ["#17181D"] }, secondary: { slot: "highlightColor", readsOn: ["#17181D"] } }, fontName: "Rubik Mono One", backdrop: "bright" },
  filament: { name: "Filament", bodyPx: 118, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#F4F1E8", highlight: "#68F4EC", accent: "#8272FA" }, brand: { primary: { slot: "primaryColor", readsOn: ["#10121B"] }, secondary: { slot: "highlightColor", readsOn: ["#10121B"] } }, fontName: "Audiowide", backdrop: "dark" },
  fracture: { name: "Fracture", bodyPx: 150, anchorLineY: 1270, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#F0EEE4", highlight: "#F0EEE4", accent: "#A5323E" }, brand: { primary: { slot: "primaryColor", readsOn: ["#100D14"] }, secondary: { slot: "accentColor", readsOn: ["primaryColor", "highlightColor"] } }, fontName: "Barlow Condensed Bold", backdrop: "dark" },
  ruckus: { name: "Ruckus", bodyPx: 190, anchorLineY: 1290, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FF3152", highlight: "#FF3152", accent: "#FFF1DC" }, brand: { primary: { slot: "primaryColor", readsOn: ["#09070D"] }, secondary: { slot: "accentColor", readsOn: ["#09070D"] } }, fontName: "Teko Bold", backdrop: "dark" },
  prism: { name: "Prism", bodyPx: 150, anchorLineY: 1290, wordsPerCue: 3, emphasis: "auto", colours: { primary: "#C4FFE3", highlight: "#FFF7F5", accent: "#B583FF" }, brand: { primary: { slot: "primaryColor", readsOn: ["#17162F"] }, secondary: { slot: "accentColor", readsOn: ["#17162F"] } }, fontName: "Goldman Bold", backdrop: "dark" },
  reveal: { name: "Reveal", bodyPx: 72, anchorLineY: 1300, wordsPerCue: 4, emphasis: "auto", colours: { primary: "#FFFFFF", highlight: "#FFE9A8", accent: "#FFFFFF" }, brand: { primary: { slot: "primaryColor" }, secondary: { slot: "highlightColor" } }, fontName: "Inter Tight SemiBold", backdrop: "dark" },
};

export function captionSceneMeta(name: CaptionSceneName): CaptionSceneMeta {
  return CAPTION_SCENES[name];
}

/** Where a Scene Style puts an added emoji when the preset leaves it to the style. */
export function captionSceneEmojiSlot(name: CaptionSceneName): CaptionSceneEmojiSlot {
  return CAPTION_SCENES[name].emojiSlot ?? "above";
}

/** Default `positionY` (percent of frame height) of a Scene Style: its sample's anchor line. */
export function captionSceneDefaultPositionY(name: CaptionSceneName): number {
  return Math.round((CAPTION_SCENES[name].anchorLineY / 1920) * 10_000) / 100;
}

const channelOf = (hex: string, at: number) => Number.parseInt(hex.slice(1 + 2 * at, 3 + 2 * at), 16) / 255;
const linear = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);

/** WCAG relative luminance of `#RRGGBB`. */
function relativeLuminance(hex: string): number {
  return 0.2126 * linear(channelOf(hex, 0)) + 0.7152 * linear(channelOf(hex, 1)) + 0.0722 * linear(channelOf(hex, 2));
}

/** WCAG contrast ratio of two `#RRGGBB` colours, 1 to 21. */
export function captionColourContrast(a: string, b: string): number {
  const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

/** The least contrast a brand colour keeps against what it is drawn on. */
export const CAPTION_SCENE_BRAND_MIN_CONTRAST = 3;

/**
 * The preset's colours with a brand template's two colours put where `CaptionSceneMeta.brand` says. A target whose
 * colour would not read against its `readsOn` keeps the preset's own.
 */
export function applyBrandColorsToScene(
  name: CaptionSceneName,
  preset: { readonly primaryColor: string; readonly highlightColor: string; readonly accentColor?: string | undefined },
  brand: { readonly primaryColor: string; readonly secondaryColor: string },
): Partial<Record<CaptionSceneColourSlot, string>> {
  const meta = CAPTION_SCENES[name];
  const slotColour = (slot: CaptionSceneColourSlot) => (slot === "primaryColor" ? preset.primaryColor : slot === "highlightColor" ? preset.highlightColor : (preset.accentColor ?? meta.colours.accent));
  const result: Partial<Record<CaptionSceneColourSlot, string>> = {};
  for (const [target, colour] of [[meta.brand.primary, brand.primaryColor], [meta.brand.secondary, brand.secondaryColor]] as const) {
    if (!target) continue;
    const readable = (target.readsOn ?? []).every((against) => captionColourContrast(colour, against.startsWith("#") ? against : slotColour(against as CaptionSceneColourSlot)) >= CAPTION_SCENE_BRAND_MIN_CONTRAST);
    if (readable) result[target.slot] = colour;
  }
  return result;
}

/** The brand colours a Scene Style preset implies, the inverse of `applyBrandColorsToScene`: its slots, or the preset's text and highlight colours for a role the style leaves out. */
export function brandColorsFromScene(
  name: CaptionSceneName,
  preset: { readonly primaryColor: string; readonly highlightColor: string; readonly accentColor?: string | undefined },
): { primaryColor: string; secondaryColor: string } {
  const { brand, colours } = CAPTION_SCENES[name];
  const slotColour = (slot: CaptionSceneColourSlot) => (slot === "primaryColor" ? preset.primaryColor : slot === "highlightColor" ? preset.highlightColor : (preset.accentColor ?? colours.accent));
  return {
    primaryColor: brand.primary ? slotColour(brand.primary.slot) : preset.primaryColor,
    secondaryColor: brand.secondary ? slotColour(brand.secondary.slot) : preset.highlightColor,
  };
}
