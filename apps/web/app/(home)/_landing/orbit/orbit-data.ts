/**
 * The ring's 17 cards, in ring order (index 0 starts at the front centre, index 1 to its right). The four wide cards are
 * long videos a visitor would paste; the portrait cards are the clips Narriflow cuts from them. Bright, white-background
 * clips are kept apart so no stretch of the ring glares on the black page. A person appears at most
 * twice (once wide, once as a clip), on opposite sides of the ring. Footage: `public/landing/v6/orbit/` (light ring
 * encodes; sources and licences in `.scratch/landing-v6/footage/README.md`).
 *
 * Pure data, safe on the server and the client.
 */

import { ROUTES } from "../routes";

export type OrbitWord = { text: string; startMs: number; endMs: number };

type CardBase = {
  id: string;
  /** Shown above the card: what kind of long video it is, or what Narriflow did to make the clip. */
  label: string;
  icon: "film" | "clip";
  video: string;
  poster: string;
  alt: string;
  /** One of the 10 cards kept under 700 px wide. */
  onPhones: boolean;
  /** Where the card leads. `null`: the sign-up route (or the upload page when signed in). */
  href: string | null;
  /** Vertical crop position of the footage, percent (keeps the face in view). */
  focusY: number;
};

export type OrbitSourceCard = CardBase & { kind: "source" };
export type OrbitClipCard = CardBase & {
  kind: "clip";
  /** A modern caption preset id (`CAPTION_PRESETS`). */
  presetId: string;
  /** What the caption says, timed over `ORBIT_CAPTION_LOOP_MS`. */
  words: readonly OrbitWord[];
  /** Caption size over true frame scale. */
  boost: number;
};

export type OrbitCard = OrbitSourceCard | OrbitClipCard;

/** Each caption loops on this period. */
export const ORBIT_CAPTION_LOOP_MS = 4200;

/** Spoken quickly, then held: the whole phrase stays on screen, complete, for most of the loop. */
function say(phrase: string): OrbitWord[] {
  const words = phrase.split(/\s+/).filter(Boolean);
  return words.map((text, index) => ({
    text,
    startMs: 160 + index * 220,
    endMs: index === words.length - 1 ? ORBIT_CAPTION_LOOP_MS - 260 : 160 + (index + 1) * 220,
  }));
}

const DIR = "/landing/v6/orbit";
const wide = (name: string) => ({ video: `${DIR}/${name}-w.mp4`, poster: `${DIR}/${name}-w.webp` });
const tall = (name: string) => ({ video: `${DIR}/${name}-p.mp4`, poster: `${DIR}/${name}-p.webp` });

const BOOST = 2.3;

export const ORBIT_CARDS: readonly OrbitCard[] = [
  {
    id: "interview-clip",
    kind: "clip",
    label: "Auto clip",
    icon: "clip",
    ...tall("interview"),
    alt: "A guest in headphones answering a question",
    onPhones: true,
    href: ROUTES.clips,
    focusY: 30,
    presetId: "brute",
    words: say("So what happened next?"),
    boost: BOOST,
  },
  {
    id: "gold-mic-clip",
    kind: "clip",
    label: "Hook title",
    icon: "clip",
    ...tall("gold-mic"),
    alt: "A podcaster in a mustard shirt talking beside a gold microphone",
    onPhones: false,
    href: ROUTES.features,
    focusY: 26,
    presetId: "keycap",
    words: say("Best decision I made"),
    boost: BOOST,
  },
  {
    id: "podcast-source",
    kind: "source",
    label: "Podcast · 58:40",
    icon: "film",
    ...wide("studio-conversation"),
    alt: "Two podcast hosts talking at red and yellow microphones",
    onPhones: true,
    href: null,
    focusY: 50,
  },
  {
    id: "livestream-clip",
    kind: "clip",
    label: "Captions",
    icon: "clip",
    ...tall("livestream"),
    alt: "A streamer in headphones reacting on a live stream",
    onPhones: true,
    href: ROUTES.captions,
    focusY: 24,
    presetId: "boom",
    words: say("Chat, look at this"),
    boost: BOOST,
  },
  {
    id: "terracotta-clip",
    kind: "clip",
    label: "Dubbed · Spanish",
    icon: "clip",
    ...tall("terracotta-story"),
    alt: "A speaker in a headwrap telling a story against a terracotta wall",
    onPhones: false,
    href: ROUTES.features,
    focusY: 28,
    presetId: "tape",
    words: say("Y entonces me llamó"),
    boost: BOOST,
  },
  {
    id: "webinar-source",
    kind: "source",
    label: "Webinar · 1:12:04",
    icon: "film",
    ...wide("webinar"),
    alt: "A presenter giving a webinar from her desk",
    onPhones: true,
    href: null,
    focusY: 40,
  },
  {
    id: "lecture-clip",
    kind: "clip",
    label: "Reframed 9:16",
    icon: "clip",
    ...tall("lecture"),
    alt: "A lecturer with white hair explaining a point",
    onPhones: true,
    href: ROUTES.reframe,
    focusY: 26,
    presetId: "hype",
    words: say("Here's the key idea"),
    boost: BOOST,
  },
  {
    id: "studio-right-clip",
    kind: "clip",
    label: "Scheduled",
    icon: "clip",
    ...tall("studio-right"),
    alt: "A podcast host at a yellow microphone",
    onPhones: false,
    href: ROUTES.publish,
    focusY: 30,
    presetId: "liquid",
    words: say("I didn't expect that"),
    boost: BOOST,
  },
  {
    id: "interview-source",
    kind: "source",
    label: "Interview · 42:18",
    icon: "film",
    ...wide("interview"),
    alt: "An interviewer and her guest talking in a studio",
    onPhones: true,
    href: null,
    focusY: 40,
  },
  {
    id: "kitchen-clip",
    kind: "clip",
    label: "Auto clip",
    icon: "clip",
    ...tall("kitchen-intro"),
    alt: "A cook holding a green grocery bag in his kitchen",
    onPhones: true,
    href: ROUTES.clips,
    focusY: 22,
    presetId: "match",
    words: say("First, the onions"),
    boost: BOOST,
  },
  {
    id: "teacher-clip",
    kind: "clip",
    label: "Clean cut",
    icon: "clip",
    ...tall("teacher"),
    alt: "A teacher in glasses leaning in to explain a point",
    onPhones: false,
    href: ROUTES.cleanup,
    focusY: 24,
    presetId: "velocity",
    words: say("Ask the simple question"),
    boost: BOOST,
  },
  {
    id: "livestream-source",
    kind: "source",
    label: "Livestream · 2:05:30",
    icon: "film",
    ...wide("livestream"),
    alt: "A streamer at his desk with headphones and lights",
    onPhones: true,
    href: null,
    focusY: 40,
  },
  {
    id: "street-clip",
    kind: "clip",
    label: "Captions",
    icon: "clip",
    ...tall("street-vlog"),
    alt: "A vlogger talking to her handheld camera on a street",
    onPhones: true,
    href: ROUTES.captions,
    focusY: 24,
    presetId: "cutout",
    words: say("Come with me today"),
    boost: BOOST,
  },
  {
    id: "webinar-clip",
    kind: "clip",
    label: "Hook title",
    icon: "clip",
    ...tall("webinar"),
    alt: "A presenter smiling at her laptop",
    onPhones: false,
    href: ROUTES.features,
    focusY: 30,
    presetId: "inkup",
    words: say("Let me show you"),
    boost: BOOST,
  },
  {
    id: "floral-clip",
    kind: "clip",
    label: "Dubbed · French",
    icon: "clip",
    ...tall("floral-story"),
    alt: "A speaker in a floral shirt talking to the camera in a bright room",
    onPhones: true,
    href: ROUTES.features,
    focusY: 26,
    presetId: "combo",
    words: say("Et là, tout change"),
    boost: BOOST,
  },
  {
    id: "warm-podcast-clip",
    kind: "clip",
    label: "Reframed 9:16",
    icon: "clip",
    ...tall("warm-podcast"),
    alt: "A podcast guest talking in a warmly lit room",
    onPhones: false,
    href: ROUTES.reframe,
    focusY: 30,
    presetId: "track",
    words: say("That's the whole story"),
    boost: BOOST,
  },
  {
    id: "keynote-clip",
    kind: "clip",
    label: "Captions",
    icon: "clip",
    ...tall("keynote"),
    alt: "A speaker on stage during a keynote",
    onPhones: false,
    href: ROUTES.captions,
    focusY: 28,
    presetId: "strike",
    words: say("We built it anyway"),
    boost: BOOST,
  },
];
