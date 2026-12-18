import { describe, expect, it } from "bun:test";
import type { TranscriptUtterance } from "@narriflow/validators";
import {
  analyzeShot,
  assignSeatsToSpeakers,
  buildSpeakerTurns,
  filterAutomaticFaceSamples,
  segmentShots,
  speechWordsFromUtterances,
  type SpeechWord,
} from "./layout-engine";
import type { MultiFaceSample } from "./two-up";


function utterance(
  speaker: string,
  startSec: number,
  endSec: number,
  wordCount = 4,
): TranscriptUtterance {
  const words = Array.from({ length: wordCount }, (_, i) => {
    const step = (endSec - startSec) / wordCount;
    return {
      word: `w${i}`,
      startSec: startSec + i * step,
      endSec: startSec + (i + 1) * step,
      confidence: null,
    };
  });
  return {
    index: 0,
    speaker: null,
    speakerLabel: speaker,
    startSec,
    endSec,
    text: "x",
    confidence: null,
    words,
  };
}

/** A face at cx with plausible size and optional mouth/upper-face motion. */
function face(cx: number, cy = 0.4, h = 0.2, m?: number, fm?: number) {
  return { cx, cy, w: h * 0.75, h, score: 0.9, m: m ?? null, fm: fm ?? null };
}

/** A talking face (mouth churns much more than upper face). */
const talking = (cx: number) => face(cx, 0.4, 0.13, 0.08, 0.03);
/** A quietly listening face. */
const listening = (cx: number) => face(cx, 0.42, 0.13, 0.02, 0.03);

/** Samples at `fps` over [0, duration): every sample gets faces from `at`. */
function samplesOver(
  duration: number,
  at: (t: number) => ReturnType<typeof face>[],
  fps = 4,
): MultiFaceSample[] {
  const out: MultiFaceSample[] = [];
  for (let t = 0; t < duration; t += 1 / fps) {
    out.push({ t: Math.round(t * 1000) / 1000, faces: at(t), seams: [] });
  }
  return out;
}

describe("speechWordsFromUtterances", () => {
  it("converts source-absolute word times to clip-relative on an uncut clip", () => {
    const words = speechWordsFromUtterances(
      [utterance("A", 110, 112)],
      100,
      160,
    );
    expect(words.length).toBe(4);
    expect(words[0]!.startSec).toBeCloseTo(10, 5);
    expect(words[3]!.endSec).toBeCloseTo(12, 5);
    expect(words[0]!.speaker).toBe("A");
  });

  it("drops words outside the clip window and clamps stragglers", () => {
    const words = speechWordsFromUtterances(
      [utterance("A", 90, 95), utterance("B", 158, 165, 2)],
      100,
      160,
    );
    expect(words.every((w) => w.startSec >= 0 && w.endSec <= 60)).toBe(true);
    expect(words.some((w) => w.speaker === "A")).toBe(false);
    expect(words.some((w) => w.speaker === "B")).toBe(true);
  });

  it("keeps words where they were said, whatever the clip cuts", () => {
    const words = speechWordsFromUtterances(
      [utterance("A", 118, 122, 4), utterance("B", 135, 137, 2)],
      100,
      160,
    );
    // Evidence is about the footage: nothing is retimed or dropped for a cut.
    expect(Math.max(...words.filter((w) => w.speaker === "A").map((w) => w.endSec))).toBeCloseTo(22, 3);
    expect(words.filter((w) => w.speaker === "B")[0]!.startSec).toBeCloseTo(35, 3);
  });

  it("uses the utterance span when word timings are missing", () => {
    const u = { ...utterance("A", 105, 108), words: [] };
    const words = speechWordsFromUtterances([u], 100, 160);
    expect(words.length).toBe(1);
    expect(words[0]!.startSec).toBeCloseTo(5, 5);
    expect(words[0]!.endSec).toBeCloseTo(8, 5);
  });
});

describe("buildSpeakerTurns", () => {
  it("merges consecutive same-speaker words and drops backchannels", () => {
    const words: SpeechWord[] = [
      { startSec: 0, endSec: 0.5, speaker: "A" },
      { startSec: 0.7, endSec: 1.4, speaker: "A" },
      { startSec: 1.6, endSec: 1.9, speaker: "B" }, // 0.3s backchannel
      { startSec: 2.0, endSec: 3.5, speaker: "A" },
    ];
    const turns = buildSpeakerTurns(words);
    // B's 0.3s "mm-hmm" is dropped; A's words split at B? No — A's words are
    // within maxGap of each other (2.0 - 1.4 = 0.6 <= 1.0), so one turn.
    expect(turns.length).toBe(1);
    expect(turns[0]!.speaker).toBe("A");
    expect(turns[0]!.endSec).toBeCloseTo(3.5, 5);
  });

  it("starts a new turn after a long same-speaker gap", () => {
    const words: SpeechWord[] = [
      { startSec: 0, endSec: 1, speaker: "A" },
      { startSec: 3, endSec: 4, speaker: "A" },
    ];
    const turns = buildSpeakerTurns(words);
    expect(turns.length).toBe(2);
  });
});

describe("segmentShots", () => {
  it("keeps adjacent source cuts", () => {
    const shots = segmentShots([5, 5.2, 12], 20);
    expect(shots.map((s) => [s.startSec, s.endSec])).toEqual([
      [0, 5],
      [5, 5.2],
      [5.2, 12],
      [12, 20],
    ]);
  });

  it("keeps a short tail after a source cut", () => {
    const shots = segmentShots([19.8], 20);
    expect(shots).toEqual([
      { startSec: 0, endSec: 19.8 },
      { startSec: 19.8, endSec: 20 },
    ]);
  });

  it("returns one full shot with no cuts", () => {
    expect(segmentShots([], 30)).toEqual([{ startSec: 0, endSec: 30 }]);
  });
});

describe("filterAutomaticFaceSamples", () => {
  it("rejects a lower-confidence static false positive while retaining a real face", () => {
    const samples: MultiFaceSample[] = [
      { t: 0, faces: [face(0.46, 0.39, 0.36), { ...face(0.74, 0.7, 0.41), score: 0.76 }], seams: [] },
      { t: 0.25, faces: [face(0.45, 0.4, 0.35), { ...face(0.74, 0.7, 0.41), score: 0.82 }], seams: [] },
    ];
    const admitted = filterAutomaticFaceSamples(samples);
    expect(admitted.map((sample) => sample.faces.length)).toEqual([1, 1]);
    expect(admitted.flatMap((sample) => sample.faces).every((candidate) => candidate.cx < 0.6)).toBe(true);
  });

  it("allows a weaker detection only as a continuation of a recent strong track", () => {
    const admitted = filterAutomaticFaceSamples([
      { t: 0, faces: [face(0.3)], seams: [] },
      { t: 0.25, faces: [{ ...face(0.32), score: 0.7 }], seams: [] },
      { t: 0.5, faces: [{ ...face(0.8), score: 0.7 }], seams: [] },
    ]);
    expect(admitted.map((sample) => sample.faces.length)).toEqual([1, 1, 0]);
  });
});

describe("analyzeShot", () => {
  const shot = { startSec: 0, endSec: 10 };

  it("classifies a stable single face as solo", () => {
    const samples = samplesOver(10, () => [face(0.52, 0.42, 0.3)]);
    const analysis = analyzeShot(shot, samples);
    expect(analysis.kind).toBe("solo");
    expect(analysis.seats.length).toBe(1);
    expect(analysis.seats[0]!.cx).toBeCloseTo(0.52, 2);
    expect(analysis.subjectSeats).toHaveLength(1);
  });

  it("classifies two laterally distinct faces as multi with two seats", () => {
    const samples = samplesOver(10, () => [face(0.25, 0.4, 0.14), face(0.72, 0.42, 0.13)]);
    const analysis = analyzeShot(shot, samples);
    expect(analysis.kind).toBe("multi");
    expect(analysis.seats.length).toBe(2);
    expect(analysis.subjectSeats).toHaveLength(2);
  });

  it("discards a low-presence walk-through face", () => {
    const samples = samplesOver(10, (t) =>
      t < 1 ? [face(0.3), face(0.9, 0.5, 0.1)] : [face(0.3)],
    );
    const analysis = analyzeShot(shot, samples);
    expect(analysis.kind).toBe("solo");
  });

  it("classifies faceless footage as none", () => {
    const samples = samplesOver(10, () => []);
    expect(analyzeShot(shot, samples).kind).toBe("none");
  });

  it("C1 regression: alternating one-face close-ups are NOT a two-shot", () => {
    // A missed camera cut: the "shot" alternates between a close-up at cx
    // 0.30 and one at cx 0.72, never both at once. Two seats would render
    // a two-up of one person's face and their empty chair.
    const samples = samplesOver(10, (t) =>
      Math.floor(t / 2) % 2 === 0 ? [face(0.3, 0.4, 0.3)] : [face(0.72, 0.42, 0.3)],
    );
    const analysis = analyzeShot(shot, samples);
    expect(analysis.kind).toBe("solo");
    // Both seats stay listed for the caller's missed-cut check; only one is a subject.
    expect(analysis.seats.length).toBe(2);
    expect(analysis.subjectSeats).toHaveLength(1);
  });

  it("keeps a moving person as one subject when positions never co-occur", () => {
    const samples = samplesOver(10, (t) => [
      face(0.2 + 0.6 * (t / 10), 0.4, 0.2),
    ]);
    const analysis = analyzeShot(shot, samples);
    expect(analysis.subjectSeats).toHaveLength(1);
  });

  it("derives four distinct anchors only when four faces co-occur", () => {
    const samples = samplesOver(10, () => [
      face(0.14),
      face(0.38),
      face(0.62),
      face(0.86),
    ]);
    const analysis = analyzeShot(shot, samples);
    expect(analysis.subjectSeats).toHaveLength(4);
    expect(analysis.subjectSeats.map((subject) => subject.cx)).toEqual([
      0.14, 0.38, 0.62, 0.86,
    ]);
  });

  it("keeps four co-occurring subjects when Automatic seat clustering merges them", () => {
    const samples = samplesOver(10, () => [
      face(0.35),
      face(0.45),
      face(0.55),
      face(0.65),
    ]);
    const analysis = analyzeShot(shot, samples);
    expect(analysis.kind).toBe("solo");
    expect(analysis.seats).toHaveLength(1);
    expect(analysis.subjectSeats.map((subject) => subject.cx)).toEqual([
      0.35, 0.45, 0.55, 0.65,
    ]);
  });

  it("keeps multi for a genuine two-shot with occasional single-face dropouts", () => {
    const samples = samplesOver(10, (t) =>
      Math.floor(t * 4) % 5 === 0
        ? [face(0.28, 0.4, 0.14)]
        : [face(0.28, 0.4, 0.14), face(0.7, 0.42, 0.13)],
    );
    expect(analyzeShot(shot, samples).kind).toBe("multi");
  });
});

describe("assignSeatsToSpeakers", () => {
  const seats = [
    { cx: 0.25, cy: 0.4, h: 0.13, presence: 1 },
    { cx: 0.75, cy: 0.42, h: 0.13, presence: 1 },
  ];
  const shot = { startSec: 0, endSec: 16 };

  it("maps each speaker to the seat whose mouth activity tracks their turns", () => {
    const samples = samplesOver(16, (t) =>
      t < 8
        ? [talking(0.25), listening(0.75)]
        : [listening(0.25), talking(0.75)],
    );
    const turns = [
      { speaker: "A", startSec: 0, endSec: 7.8 },
      { speaker: "B", startSec: 8.1, endSec: 16 },
    ];
    const map = assignSeatsToSpeakers(seats, shot, samples, turns);
    expect(map.get("A")).toBe(0);
    expect(map.get("B")).toBe(1);
  });

  it("refuses to map when the signal is ambiguous", () => {
    // Both seats churn identically regardless of who is diarized.
    const samples = samplesOver(16, () => [
      face(0.25, 0.4, 0.13, 0.05, 0.03),
      face(0.75, 0.42, 0.13, 0.05, 0.03),
    ]);
    const turns = [
      { speaker: "A", startSec: 0, endSec: 7.8 },
      { speaker: "B", startSec: 8.1, endSec: 16 },
    ];
    expect(assignSeatsToSpeakers(seats, shot, samples, turns).size).toBe(0);
  });

  it("ignores crosstalk samples and refuses on thin evidence", () => {
    const samples = samplesOver(3, (_t) => [talking(0.25), listening(0.75)]);
    // Entire window is overlapping speech -> zero usable evidence.
    const overlap = [
      { speaker: "A", startSec: 0, endSec: 3 },
      { speaker: "B", startSec: 0, endSec: 3 },
    ];
    expect(assignSeatsToSpeakers(seats, shot, samples, overlap).size).toBe(0);
  });
});

describe("assignSeatsToSpeakers liveness floor", () => {
  const seats = [
    { cx: 0.25, cy: 0.4, h: 0.13, presence: 1 },
    { cx: 0.75, cy: 0.42, h: 0.13, presence: 1 },
  ];
  const shot = { startSec: 0, endSec: 16 };
  const narration = [{ speaker: "N", startSec: 0, endSec: 16 }];
  /** A face whose mean activity `m / (fm + 0.01)` is `activity`. */
  const withActivity = (cx: number, activity: number) => face(cx, 0.4, 0.13, activity * 0.04, 0.03);

  it("maps no speaker to a still face (a photo) during narration", () => {
    // Narrator off screen: the photo's face edges out the other by margin,
    // but neither face is talking (activity 0.3 vs 0.2, as on MEMÓRIA).
    const samples = samplesOver(16, () => [withActivity(0.25, 0.3), withActivity(0.75, 0.2)]);
    expect(assignSeatsToSpeakers(seats, shot, samples, narration).size).toBe(0);
  });

  it("still maps a moving face just above the floor", () => {
    const samples = samplesOver(16, () => [withActivity(0.25, 0.52), withActivity(0.75, 0.2)]);
    expect(assignSeatsToSpeakers(seats, shot, samples, narration).get("N")).toBe(0);
  });

  it("gives the seat with the most activity between two live seats", () => {
    const samples = samplesOver(16, () => [withActivity(0.25, 0.7), withActivity(0.75, 1.4)]);
    expect(assignSeatsToSpeakers(seats, shot, samples, narration).get("N")).toBe(1);
  });

  it("refuses only the speaker whose best seat is still", () => {
    // A talks on seat 0; B narrates over a still photo on seat 1.
    const samples = samplesOver(16, (t) =>
      t < 8
        ? [withActivity(0.25, 1.2), withActivity(0.75, 0.2)]
        : [withActivity(0.25, 0.1), withActivity(0.75, 0.3)],
    );
    const turns = [
      { speaker: "A", startSec: 0, endSec: 7.8 },
      { speaker: "B", startSec: 8.1, endSec: 16 },
    ];
    const map = assignSeatsToSpeakers(seats, shot, samples, turns);
    expect(map.get("A")).toBe(0);
    expect(map.has("B")).toBe(false);
  });
});
