/**
 * The Features section's sample: one long source video and the five clips the
 * cut makes from it. Every score, title and time range is sample data. Footage lives in
 * `public/landing/v6/` (licensed stock, see `.scratch/landing-v6/footage/`).
 *
 * Pure data, safe on the server and the client.
 */

export type HeroWord = { text: string; startMs: number; endMs: number };

export type HeroClip = {
  /** Stable key. */
  id: string;
  /** Product clip-card label: `Clip 01 · Surprise`. */
  label: string;
  title: string;
  /** The title as Publish prints it: two whole lines in a calendar day. */
  shortTitle: string;
  /** Source position, read out to screen readers. */
  range: string;
  /** Source start, seconds: "Timeline order" sorts by it. */
  startSec: number;
  durationSec: number;
  score: number;
  /** "Hook strength" (0–100). */
  hook: number;
  /** A modern (Dynamic or Motion) caption preset id. */
  presetId: string;
  /** Vertical 9:16 video and its poster. */
  video?: string;
  poster: string;
  alt: string;
  /** What the caption says, timed in clip time over `CLIP_LOOP_MS`. */
  words: readonly HeroWord[];
  /** Caption centre, percent of frame height: clear of the face and the virality badge. */
  anchorYPct: number;
  /** Caption size over true frame scale (the preset cards draw at 1.55). */
  boost: number;
};

/** Each clip's caption loops on this period. */
export const CLIP_LOOP_MS = 4200;

/**
 * Spoken quickly, then held: the words land `stepMs` apart from `leadMs`, and the last one stays until `holdUntilMs`, so
 * the whole phrase is on screen, complete, for most of the loop.
 */
export function speakWords(phrase: string, loopMs: number, leadMs = 140, stepMs = 200, holdUntilMs = loopMs - 260): HeroWord[] {
  const words = phrase.split(/\s+/).filter(Boolean);
  return words.map((text, index) => ({
    text,
    startMs: leadMs + index * stepMs,
    endMs: index === words.length - 1 ? holdUntilMs : leadMs + (index + 1) * stepMs,
  }));
}

export const SOURCE = {
  video: "/landing/v6/studio-conversation.mp4",
  /** The first 6 s, light (≈0.4 MB): what the frame plays before the cut. */
  intro: "/landing/v6/studio-conversation-intro.mp4",
  poster: "/landing/v6/studio-conversation.webp",
  alt: "Two podcast hosts talking at a studio desk",
  length: "58:40",
} as const;

/**
 * Timeline order: the order the cut slices them, left to right. All five are the two hosts of the source episode,
 * cut from the same booth recording (medium and close crops, and the stacked two-speaker layout), so the wall reads
 * as one episode. Each caption preset differs in colour and shape from its neighbours, since the five frames share
 * one teal background.
 */
export const HERO_CLIPS: readonly HeroClip[] = [
  {
    id: "c1",
    label: "Clip 01 · Surprise",
    title: "Nobody warned us about year one",
    shortTitle: "Nobody warned us",
    range: "04:12 – 04:51",
    startSec: 252,
    durationSec: 39,
    score: 91,
    hook: 84,
    presetId: "brute",
    video: "/landing/v6/studio-red-angle.mp4",
    poster: "/landing/v6/studio-red-angle.webp",
    alt: "The red-mic host, close, telling the story",
    words: speakWords("Nobody warned us", CLIP_LOOP_MS),
    anchorYPct: 78,
    boost: 1.55,
  },
  {
    id: "c2",
    label: "Clip 02 · Story",
    title: "We recorded the pilot on a phone",
    shortTitle: "Filmed on a phone",
    range: "11:38 – 12:20",
    startSec: 698,
    durationSec: 42,
    score: 86,
    hook: 79,
    presetId: "keycap",
    video: "/landing/v6/studio-yellow-angle.mp4",
    poster: "/landing/v6/studio-yellow-angle.webp",
    alt: "The yellow-mic host, close, turning to her co-host",
    words: speakWords("Filmed on a phone", CLIP_LOOP_MS),
    anchorYPct: 76,
    boost: 1.55,
  },
  {
    id: "c3",
    label: "Clip 03 · Surprise",
    title: "One email bought us another year",
    shortTitle: "One email changed it",
    range: "17:01 – 17:43",
    startSec: 1021,
    durationSec: 42,
    score: 97,
    hook: 95,
    presetId: "boom",
    // The best clip is the left host's own 9:16 crop of the source (`CROPS.left` in features/reframe-layouts.ts): the
    // picture Reframe's result starts on, so the clip that carries the story becomes that result without a change of
    // shot.
    video: "/landing/v6/studio-conversation-left.mp4",
    poster: "/landing/v6/studio-conversation-left.webp",
    alt: "The red-mic host laughing at the studio desk",
    words: speakWords("One email changed it", CLIP_LOOP_MS),
    anchorYPct: 74,
    boost: 1.55,
  },
  {
    id: "c4",
    label: "Clip 04 · Advice",
    title: "Post before you feel ready",
    shortTitle: "Post it anyway",
    range: "29:47 – 30:15",
    startSec: 1787,
    durationSec: 28,
    score: 94,
    hook: 91,
    presetId: "tape",
    video: "/landing/v6/studio-stacked.mp4",
    poster: "/landing/v6/studio-stacked.webp",
    alt: "Both hosts stacked, one above the other, in the two-speaker layout",
    words: speakWords("Post it anyway", CLIP_LOOP_MS),
    anchorYPct: 50,
    boost: 1.55,
  },
  {
    id: "c5",
    label: "Clip 05 · Emotional",
    title: "The week we almost stopped",
    shortTitle: "We almost quit",
    range: "41:09 – 41:44",
    startSec: 2469,
    durationSec: 35,
    score: 88,
    hook: 82,
    presetId: "hype",
    video: "/landing/v6/studio-conversation-right.mp4",
    poster: "/landing/v6/studio-conversation-right.webp",
    alt: "The yellow-mic host smiling across the desk",
    words: speakWords("Show up again", CLIP_LOOP_MS),
    anchorYPct: 76,
    boost: 1.55,
  },
];

/** "Clips out." spoken fast (used by `app/prototype/landing-lines`). */
export const HEADLINE_WORDS: readonly HeroWord[] = [
  { text: "Clips", startMs: 60, endMs: 420 },
  { text: "out.", startMs: 420, endMs: 1500 },
];
