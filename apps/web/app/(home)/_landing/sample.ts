/**
 * The one sample the whole landing page tells its story with (spec 1, rule 4):
 * "Episode 112 · Second albums" and its three cuts. Every score, timecode and
 * transcript here is sample data.
 *
 * Pure data with no imports, safe on the server and the client. `page.tsx`
 * passes it to sections as the `sample` prop and derives caption cues from
 * the cuts' timed words on the server (see `prepare.ts`).
 *
 * Times: a cut's `startSec`/`endSec` are positions in the source episode. Its
 * words, silences and `durationMs` are in clip time (ms from the cut's start),
 * the same timebase as a demo's media `time`.
 */

export type SampleWord = {
  text: string;
  /** Clip time, ms. */
  startMs: number;
  endMs: number;
  /** An English filler word ("um", "like", "you know") that "Remove filler words" takes out. */
  filler?: true;
};

/** A silent interval in clip time that "Remove silences" takes out. */
export type SampleSilence = { startMs: number; endMs: number };

export type SampleCutId = "quitting" | "ship-it" | "audience";

export type SampleCut = {
  id: SampleCutId;
  /** The clip's title (hook), shown on cards. */
  title: string;
  /** The first caption line the clip speaks; separate from the title. */
  caption: string;
  score: number;
  /** Source position, seconds. */
  startSec: number;
  endSec: number;
  durationMs: number;
  /** Vertical still for this cut. */
  src: string;
  alt: string;
  /** Every spoken word in order, clip time. */
  words: readonly SampleWord[];
  /** Silent gaps, clip time. Only cut 1 has any. */
  silences: readonly SampleSilence[];
};

export type Sample = {
  episode: {
    title: string;
    /** Display length, `58:40` (inside the Free plan's 60-minute source limit). */
    length: string;
    lengthSec: number;
    /** Wide two-host frame. */
    src: string;
    alt: string;
    /** Placeholder link text: display only, never submitted through the real field. */
    link: string;
  };
  /** In rank order. `cuts[0]` is the featured clip everywhere. */
  cuts: readonly [SampleCut, SampleCut, SampleCut];
};

/*
 * Transcripts are written as scripts and timed by `timeWords` below:
 * `~word` is a filler word, `|1400` is 1400 ms of silence. Speech fills the
 * rest of the cut's length at an even pace weighted by word length, so the
 * timing is deterministic and every word sits inside the cut.
 */
const SCRIPTS: Record<SampleCutId, string> = {
  quitting:
    "I almost quit the show in year one. We had maybe forty listeners, and ~um, half of them were family. " +
    "I remember sitting in the car after a recording, ~like, just staring at the wheel. |1400 " +
    "And then one email came in. A teacher in Ohio said she played our episode for her whole class. " +
    "That was it. That one note bought us another year. |1100 " +
    "So ~um, I tell people now, you do not need a big audience. You need one person who, ~you ~know, actually shows up every week.",
  "ship-it":
    "Ship it before it feels ready. Every episode we sat on for an extra week got worse. " +
    "We would add one more segment, fix one more line, and the energy just drained out of it. " +
    "The ones people still write to us about were recorded on a Tuesday and out on Wednesday. " +
    "Rough edges and all. Listeners forgive a bad cut. They do not forgive silence for a month.",
  audience:
    "The audience always knows. We tried a sponsor read once that we did not believe in, and the comments called it out within an hour. " +
    "Nobody was angry. They just said, this does not sound like you. " +
    "And they were right. Since then we only read ads for things we already use, and the numbers went up. " +
    "People can hear when you mean it. They can hear when you are tired, too. " +
    "So the best thing you can do for the show is to keep caring about it, even on the weeks when nobody seems to be listening.",
};

const LEAD_MS = 300;
const TAIL_MS = 400;

/** Times a script across `durationMs`. Exported for tests and for demos that want a custom line. */
export function timeWords(script: string, durationMs: number): { words: SampleWord[]; silences: SampleSilence[] } {
  type Token = { kind: "word"; text: string; filler: boolean; weight: number } | { kind: "gap"; ms: number };
  const tokens: Token[] = script
    .trim()
    .split(/\s+/)
    .map((raw) => {
      if (raw.startsWith("|")) return { kind: "gap", ms: Number(raw.slice(1)) };
      const filler = raw.startsWith("~");
      const text = filler ? raw.slice(1) : raw;
      // Sentence ends breathe a little longer.
      const weight = 1 + text.replace(/[^\p{L}\p{N}]/gu, "").length * 0.14 + (/[.,]$/.test(text) ? 0.5 : 0);
      return { kind: "word", text, filler, weight };
    });
  const gapMs = tokens.reduce((sum, token) => sum + (token.kind === "gap" ? token.ms : 0), 0);
  const weight = tokens.reduce((sum, token) => sum + (token.kind === "word" ? token.weight : 0), 0);
  const perWeight = (durationMs - LEAD_MS - TAIL_MS - gapMs) / weight;
  const words: SampleWord[] = [];
  const silences: SampleSilence[] = [];
  let at = LEAD_MS;
  for (const token of tokens) {
    if (token.kind === "gap") {
      silences.push({ startMs: Math.round(at), endMs: Math.round(at + token.ms) });
      at += token.ms;
      continue;
    }
    const slot = token.weight * perWeight;
    words.push({
      text: token.text,
      startMs: Math.round(at),
      endMs: Math.round(at + slot * 0.86),
      ...(token.filler ? { filler: true as const } : {}),
    });
    at += slot;
  }
  return { words, silences };
}

function cut(
  id: SampleCutId,
  fields: Omit<SampleCut, "id" | "durationMs" | "words" | "silences">,
): SampleCut {
  const durationMs = Math.round((fields.endSec - fields.startSec) * 1000);
  return { id, ...fields, durationMs, ...timeWords(SCRIPTS[id], durationMs) };
}

const at = (minutes: number, seconds: number) => minutes * 60 + seconds;

export const SAMPLE: Sample = {
  episode: {
    title: "Episode 112 · Second albums",
    length: "58:40",
    lengthSec: at(58, 40),
    src: "/landing/source-podcast-wide.webp",
    alt: "Two podcast hosts recording an episode at a wooden table",
    link: "youtube.com/watch?v=episode-112",
  },
  cuts: [
    cut("quitting", {
      title: "Nearly quitting in year one",
      caption: "I almost quit the show in year one",
      score: 97,
      startSec: at(8, 14),
      endSec: at(8, 56),
      src: "/landing/moment-podcast-1.webp",
      alt: "A podcast host speaking into a microphone, framed vertically",
    }),
    cut("ship-it", {
      title: "Ship it before it feels ready",
      caption: "Ship it before it feels ready",
      score: 95,
      startSec: at(31, 52),
      endSec: at(32, 28),
      src: "/landing/moment-podcast-2.webp",
      alt: "The second podcast host laughing at the table, framed vertically",
    }),
    cut("audience", {
      title: "The audience always knows",
      caption: "The audience always knows",
      score: 91,
      startSec: at(47, 9),
      endSec: at(48, 0),
      src: "/landing/moment-podcast-3.webp",
      alt: "A podcast host leaning toward the microphone, framed vertically",
    }),
  ],
};
