import { describe, expect, test } from "bun:test";
import { deriveCaptionCues, formatSubtitles, planClipComposition, type CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import { CAPTION_PRESETS, captionPresetSchema, editorDocumentSchema, getCaptionPresetById, studioEditsSchema } from "@narriflow/validators";
import { renderCaptionTrack } from "./caption-ass";

test("a classic caption ends at its cue boundary even when the final word overlaps the next cue", () => {
  const layer: CompositionCaptionVisualLayer = {
    id: "caption:0", kind: "caption", emojis: [], cueIndex: 0,
    activeRange: { startSec: 0, endSec: 0.6 },
    anchor: { xPct: 50, yPct: 72 },
    destination: { x: 0, y: 0, width: 1080, height: 1920 },
    rotationDeg: 0, opacity: 1, zIndex: 40,
    preset: getCaptionPresetById("flip")!.preset,
    language: "ur",
    words: [{ text: "نہیں", startSec: 0, endSec: 0.8 }],
  };
  const { ass } = renderCaptionTrack({ layers: [layer], canvas: { width: 1080, height: 1920 } });
  const dialogue = ass.split("\n").filter((line) => line.startsWith("Dialogue:"));
  expect(dialogue.length).toBeGreaterThan(0);
  expect(dialogue.every((line) => line.split(",")[2] === "0:00:00.60")).toBe(true);
  const short = { ...layer, activeRange: { startSec: 0, endSec: 0.04 } };
  const shortAss = renderCaptionTrack({ layers: [short], canvas: { width: 1080, height: 1920 } }).ass;
  expect(shortAss).not.toContain("\\frx");
  expect(shortAss).not.toContain("\\fad");
});

function render(id: string, texts = ["READY", "TO", "GO"]) {
  const preset = getCaptionPresetById(id)!.preset;
  const cue: CompositionCaptionVisualLayer = {
    id: "caption:0", kind: "caption", emojis: [], cueIndex: 0,
    activeRange: { startSec: 0, endSec: 1.5 },
    anchor: { xPct: 50, yPct: 72 },
    destination: { x: 0, y: 0, width: 1080, height: 1920 },
    rotationDeg: 0, opacity: 1, zIndex: 40, preset,
    words: texts.map((text, index) => ({ text, startSec: index * 0.5, endSec: (index + 1) * 0.5 })),
  };
  return renderCaptionTrack({ layers: [cue], canvas: { width: 1080, height: 1920 } }).ass;
}

function track(id: string, words: Array<{ text: string }>) {
  const preset = getCaptionPresetById(id)!.preset;
  const cue: CompositionCaptionVisualLayer = {
    id: "caption:0", kind: "caption", emojis: [], cueIndex: 0,
    activeRange: { startSec: 0, endSec: words.length * 0.5 },
    anchor: { xPct: 50, yPct: 72 },
    destination: { x: 0, y: 0, width: 1080, height: 1920 },
    rotationDeg: 0, opacity: 1, zIndex: 40, preset,
    words: words.map((word, index) => ({ ...word, startSec: index * 0.5, endSec: (index + 1) * 0.5 })),
  };
  return renderCaptionTrack({ layers: [cue], canvas: { width: 1080, height: 1920 } });
}

function cue(id: string, words: Array<string | { text: string; spaceBefore?: boolean }>, options: { language?: string | null; yPct?: number } = {}) {
  const preset = getCaptionPresetById(id)!.preset;
  const layer: CompositionCaptionVisualLayer = {
    id: "caption:0", kind: "caption", emojis: [], cueIndex: 0,
    activeRange: { startSec: 0, endSec: words.length * 0.5 },
    anchor: { xPct: 50, yPct: options.yPct ?? 72 },
    destination: { x: 0, y: 0, width: 1080, height: 1920 },
    rotationDeg: 0, opacity: 1, zIndex: 40, preset,
    words: words.map((word, index) => ({ ...(typeof word === "string" ? { text: word } : word), startSec: index * 0.5, endSec: (index + 1) * 0.5 })),
    language: options.language ?? null,
  };
  return renderCaptionTrack({ layers: [layer], canvas: { width: 1080, height: 1920 } });
}

function events(ass: string) {
  return ass.split("\n").filter((line) => line.startsWith("Dialogue:")).map((line) => {
    const fields = line.split(",");
    return { layer: Number(fields[0]!.slice(10)), style: fields[3], text: fields.slice(9).join(",") };
  });
}

describe("caption ASS paint contract", () => {
  test("every catalog preset serializes without invalid numeric tags", () => {
    for (const preset of CAPTION_PRESETS) {
      const ass = render(preset.id);
      expect(ass).toContain("PlayResX: 1080");
      expect(ass).toContain("PlayResY: 1920");
      expect(ass).toContain("READY");
      expect(ass).not.toMatch(/NaN|Infinity|undefined/);
      expect(events(ass).length).toBeGreaterThan(0);
    }
  });

  test("Electric pills cover the active shadow and stay below its text", () => {
    const stack = events(render("electric"));
    const pill = stack.find((event) => event.style === "Shape")!;
    const active = stack.filter((event) => event.text.endsWith("READY") && event.layer > 5);
    expect(pill.layer).toBeGreaterThan(Math.min(...active.map((event) => event.layer)));
    expect(pill.layer).toBeLessThan(Math.max(...active.map((event) => event.layer)));
  });

  test("retains the sweep, letter reveal, flip, and glow export effects", () => {
    expect(render("karaoke")).toContain("\\kf50");
    expect(render("typewriter")).toContain("\\ko");
    expect(render("flip")).toContain("\\frx");
    expect(render("neon")).toContain("\\blur");
    expect(render("candy")).toContain("\\bord12");
    const block = events(render("block"));
    const extrusions = block.filter((event) => event.layer === 1);
    expect(extrusions.length).toBeGreaterThan(3);
    expect(new Set(extrusions.map((event) => event.text.match(/\\pos\(([^)]+)\)/)?.[1])).size)
      .toBeGreaterThan(1);
  });

  test("text drawn by a fallback face is measured like any other: pill and overlay stay", () => {
    const result = track("electric", [{ text: "READY💰" }, { text: "TO" }, { text: "GO" }]);
    expect(result.geometryUnavailable).toEqual([]);
    expect(events(result.ass).some((event) => event.style === "Shape")).toBe(true);
    // The money bag is not in Montserrat: it is drawn by the pinned monochrome emoji face, switched in and out explicitly.
    expect(events(result.ass).some((event) => /READY\{\\fnNoto Emoji Regular\\fs[\d.]+\}💰\{\\fnAnton Regular\\fs[\d.]+\}/.test(event.text))).toBe(true);
  });

  test("Latin text carries no font overrides and fallback runs name pinned faces", () => {
    expect(events(render("electric", ["READY", "TO", "GO"])).some((event) => event.text.includes("\\fn", event.text.indexOf("}")))).toBe(false);
    const arabic = render("electric", ["مرحبا"]);
    expect(arabic).toContain("{\\fnNoto Sans Arabic Regular\\fs");
    expect(arabic).not.toMatch(/Geeza|Nastaliq/);
    const mixed = render("electric", ["Hi你好"]);
    expect(mixed).toContain("{\\fnNoto Sans SC\\fs");
    expect(render("electric", ["안녕"])).toContain("{\\fnNoto Sans KR\\fs");
  });

  test("a long cue drawn by fallback faces still fits the frame", () => {
    const size = (ass: string) => Number(/\\fs([\d.]+)\\fsp/.exec(ass)![1]);
    const short = size(render("electric", ["你好"]));
    const long = size(render("electric", ["你好世界你好世界", "こんにちはこんにちは", "안녕하세요안녕하세요"]));
    expect(long).toBeLessThan(short);
  });

  test("a code point no pinned face has is left out alone and recorded, the cue still renders", () => {
    const result = track("electric", [{ text: "hel\u{13000}lo" }, { text: "world" }]);
    expect(result.omitted).toEqual([{ codePoint: "U+13000", cueIndex: 0 }]);
    expect(result.ass).not.toContain("\u{13000}");
    expect(result.ass).toContain("hello");
    expect(result.ass).toContain("world");
  });

  test("libass-reported code points are forced out of the text on a re-render", () => {
    const preset = getCaptionPresetById("electric")!.preset;
    const cue: CompositionCaptionVisualLayer = {
      id: "caption:0", kind: "caption", emojis: [], cueIndex: 2, activeRange: { startSec: 0, endSec: 1 }, anchor: { xPct: 50, yPct: 72 },
      destination: { x: 0, y: 0, width: 1080, height: 1920 }, rotationDeg: 0, opacity: 1, zIndex: 40, preset,
      words: [{ text: "AB\u2605", startSec: 0, endSec: 1 }],
    };
    const retried = renderCaptionTrack({ layers: [cue], canvas: { width: 1080, height: 1920 }, omitCodePoints: new Set([0x2605]) });
    expect(retried.ass).not.toContain("\u2605");
    expect(retried.ass).toContain("AB");
    expect(retried.omitted).toEqual([{ codePoint: "U+2605", cueIndex: 2 }]);
  });

  test("ZWJ, flag and skin-tone clusters are one typewriter letter", () => {
    const { ass, notices } = track("typewriter", [{ text: "👨\u200d👩\u200d👧" }]);
    for (const event of events(ass).filter((candidate) => candidate.text.includes("\\ko"))) expect(event.text.match(/\\ko\d+/g)).toHaveLength(1);
    expect(notices.some((notice) => notice.code === "glyph_fallback_used" && notice.sequenceSplit)).toBe(true);
  });

  test("transcript text cannot inject ASS override tags", () => {
    expect(render("karaoke", ["{\\pos(0,0)}READY"])).not.toContain("{\\pos(0,0)}");
    expect(renderCaptionTrack({ layers: [], canvas: { width: 1080, height: 1920 } }).ass).toBe("");
  });
});

describe("burn-in and subtitle parity", () => {
  const scene = { schemaVersion: 1, id: "10000000-0000-4000-8000-000000000009", anchorSec: 0.7, durationSec: 2,
    content: { kind: "color", color: "#112233" }, motion: { entrance: "fade", exit: "fade", durationSec: 0.5 }, templateSnapshot: null };
  test.each([["without inserted scenes", []], ["with a scene splitting a cue", [scene]]] as const)("serialized caption text events cover exactly the subtitle cues %s", (_label, sceneBlocks) => {
    const word = (text: string, startSec: number, endSec: number) => ({ word: text, startSec, endSec, confidence: 0.9 });
    const document = editorDocumentSchema.parse({
      version: 1, clipStartSec: 0, clipEndSec: 12,
      captionPreset: captionPresetSchema.parse({ wordsPerCue: 3 }),
      transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "Speaker 1", confidence: 0.9, startSec: 0.5, endSec: 6.2, text: "Ready to go. Then we ship it.",
        words: [word("Ready", 0.5, 0.9), word("to", 1, 1.04), word("go.", 1.1, 1.13), word("Then", 3, 3.4), word("we", 3.5, 3.7), word("ship", 3.8, 4.4), word("it.", 6, 6.02)] }],
      studioEdits: studioEditsSchema.parse({ framing: { mode: "center" } }),
      brollUrl: null, deletedRanges: [{ startSec: 4.6, endSec: 5.5 }], sceneBlocks,
    });
    const planned = planClipComposition({
      document, source: { identity: "source:ass-parity", kind: "video", width: 1920, height: 1080 },
      evidence: { automaticLayout: { state: "missing" } }, assets: { backgroundImage: { state: "missing" } },
      capabilities: { automaticSpeakerLayout: true, automaticSpeakerEngineVersion: "shot-layout-v1" },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });
    if (planned.status === "invalid") throw new Error(planned.error.code);
    const layers = planned.plan.targets[0]!.visualLayers.filter((layer): layer is CompositionCaptionVisualLayer => layer.kind === "caption");
    const ass = renderCaptionTrack({ layers, canvas: { width: 1080, height: 1920 } }).ass;
    const seconds = (value: string) => { const [h, m, s] = value.split(":"); return Number(h) * 3600 + Number(m) * 60 + Number(s); };
    const spans = ass.split("\n").filter((line) => line.startsWith("Dialogue:") && line.split(",")[3] === "Caption")
      .map((line) => ({ startSec: seconds(line.split(",")[1]!), endSec: seconds(line.split(",")[2]!) }))
      .sort((left, right) => left.startSec - right.startSec)
      .reduce<Array<{ startSec: number; endSec: number }>>((merged, span) => {
        const last = merged.at(-1);
        if (last && span.startSec <= last.endSec + 0.001) last.endSec = Math.max(last.endSec, span.endSec);
        else merged.push({ ...span });
        return merged;
      }, []);
    const cues = deriveCaptionCues(document);
    expect(cues.length).toBe(3 + sceneBlocks.length);
    expect(spans).toEqual(cues.map((cue) => ({ startSec: Math.round(cue.startSec * 100) / 100, endSec: Math.round(cue.endSec * 100) / 100 })));
  });
});

describe("multilingual burn-in", () => {
  const pos = (text: string) => {
    const match = /\\pos\(([\d.]+),([\d.]+)\)/.exec(text)!;
    return { x: Number(match[1]), y: Number(match[2]) };
  };
  const firstPill = (ass: string) => events(ass).filter((event) => event.style === "Shape").map((event) => ({ ...pos(event.text), event }))
    .find((candidate) => candidate.event.text.includes("\\p1"));

  test("the Caption style asks libass for automatic base direction", () => {
    expect(cue("electric", ["READY"]).ass).toMatch(/^Style: Caption,.*,-1$/m);
  });

  test("the cue's language picks Noto Sans JP, Noto Sans TC and Nastaliq before the generic faces", () => {
    const faces = (ass: string) => [...new Set([...ass.matchAll(/\\fn(Noto[^\\}]*)/g)].map((match) => match[1]))];
    expect(faces(cue("electric", ["今日は"], { language: "ja" }).ass)).toEqual(["Noto Sans JP"]);
    expect(faces(cue("electric", ["今日は"], { language: "zh" }).ass)).toEqual(["Noto Sans SC"]);
    expect(faces(cue("electric", ["我哋"], { language: "yue" }).ass)).toEqual(["Noto Sans TC"]);
    expect(faces(cue("electric", ["زبان"], { language: "ur" }).ass)).toEqual(["Noto Nastaliq Urdu Regular"]);
    expect(faces(cue("electric", ["زبان"], { language: "ar" }).ass)).toEqual(["Noto Sans Arabic Regular"]);
    expect(faces(cue("electric", ["زبان"]).ass)).toEqual(["Noto Sans Arabic Regular"]);
  });

  test("an RTL cue puts the first word rightmost and its pill on the word the viewer sees", () => {
    const first = firstPill(cue("electric", ["مرحبا", "بالعالم", "في"]).ass)!;
    const second = events(cue("electric", ["مرحبا", "بالعالم", "في"]).ass).filter((event) => event.style === "Shape" && event.text.includes("\\p1"));
    expect(first.x).toBeGreaterThan(540);
    const xs = second.map((event) => pos(event.text).x);
    expect(xs).toHaveLength(3);
    expect(xs[0]!).toBeGreaterThan(xs[1]!);
    expect(xs[1]!).toBeGreaterThan(xs[2]!);
  });

  test("an LTR cue still walks left to right", () => {
    const xs = events(cue("electric", ["READY", "TO", "GO"]).ass).filter((event) => event.style === "Shape" && event.text.includes("\\p1")).map((event) => pos(event.text).x);
    expect(xs[0]!).toBeLessThan(xs[1]!);
    expect(xs[1]!).toBeLessThan(xs[2]!);
  });

  test("words without a space before them abut; a provider space is kept", () => {
    const base = events(cue("karaoke", [{ text: "今日" }, { text: "は", spaceBefore: false }, { text: "天気", spaceBefore: false }], { language: "ja" }).ass).find((event) => event.layer === 5)!;
    expect(base.text).not.toMatch(/[}ぁ-んー今日天気] +[{ぁ-ん今日天気]/);
    const spaced = events(cue("karaoke", [{ text: "สวัสดี" }, { text: "ครับ", spaceBefore: true }]).ass).find((event) => event.layer === 5)!;
    expect(spaced.text).toContain("} {");
  });

  test("cursive and complex scripts reveal typewriter text by word; Latin keeps per-letter reveal", () => {
    for (const text of ["مرحبا", "क्षत्रिय", "สวัสดี", "বাংলা"]) {
      expect(cue("typewriter", [text]).ass).not.toContain("\\ko");
    }
    expect(cue("typewriter", ["READY"]).ass).toContain("\\ko");
  });

  test("an RTL karaoke word sweeps with a clip growing from its right edge; an LTR word keeps libass's \\kf", () => {
    const rtl = cue("karaoke", ["مرحبا", "بالعالم"]).ass;
    expect(rtl).not.toContain("\\kf");
    const sweep = events(rtl).filter((event) => event.text.includes("\\clip("));
    expect(sweep.length).toBeGreaterThan(0);
    for (const event of sweep) {
      const [, startRight, , endLeft, endRight] = /\\clip\(([\d.]+),0,([\d.]+),\d+\)\\t\(0,500,\\clip\(([\d.]+),0,([\d.]+),\d+\)\)/.exec(event.text)!.slice(0, 5).map(Number) as [number, number, number, number, number];
      expect(endLeft).toBeLessThan(startRight);
      expect(endRight).toBeCloseTo(startRight, 1);
    }
    const ltr = cue("karaoke", ["READY", "GO"]).ass;
    expect(ltr).toContain("\\kf50");
    expect(ltr).not.toContain("\\clip(");
  });

  test("a Latin word in an RTL line sweeps with \\kf, an Arabic word in a Latin line with the clip", () => {
    expect(cue("karaoke", ["مرحبا", "Narriflow"]).ass).toContain("\\kf50");
    expect(cue("karaoke", ["Hello", "مرحبا"]).ass).toContain("\\clip(");
  });

  test("complex-script gaps take no letter spacing; Latin gaps keep it", () => {
    const text = (words: string[]) => events(cue("karaoke", words).ass).find((event) => event.layer === 5)!.text;
    expect(text(["مرحبا", "بالعالم"])).toContain("{\\fsp0} {");
    expect(text(["READY", "GO"])).not.toContain("{\\fsp0}");
  });

  test("an overlay holding one word sits at its own baseline when its faces' metrics differ from the line's", () => {
    const result = cue("electric", ["زبان", "READY"]);
    const overlay = events(result.ass).filter((event) => event.layer === 11);
    const latinOverlay = overlay.find((event) => event.text.endsWith("READY"))!;
    const line = events(result.ass).find((event) => event.layer === 5)!;
    expect(pos(latinOverlay.text).y).not.toBeCloseTo(pos(line.text).y, 1);
  });
});

describe("classic preset snapshot", () => {
  // Locks today's classic ASS output so dynamic-caption work cannot change it by accident (spec 4.5).
  const fixture: Array<{ language: string; words: Array<{ text: string; spaceBefore?: boolean }> }> = [
    { language: "en", words: [{ text: "Ready" }, { text: "to" }, { text: "go" }] },
    { language: "ur", words: [{ text: "یہ" }, { text: "بہت" }, { text: "اچھا" }] },
    { language: "ja", words: [{ text: "今日は" }, { text: "天気が", spaceBefore: false }, { text: "いい", spaceBefore: false }] },
  ];

  function classicTrack(preset: (typeof CAPTION_PRESETS)[number]["preset"]) {
    const layers = fixture.map((entry, cueIndex): CompositionCaptionVisualLayer => {
      const cueStartSec = cueIndex * 2;
      return {
        id: `caption:${cueIndex}`, kind: "caption", emojis: [], cueIndex,
        activeRange: { startSec: cueStartSec, endSec: cueStartSec + 1.5 },
        anchor: { xPct: 50, yPct: 72 },
        destination: { x: 0, y: 0, width: 1080, height: 1920 },
        rotationDeg: 0, opacity: 1, zIndex: 40, preset,
        words: entry.words.map((word, index) => ({ ...word, startSec: cueStartSec + index * 0.5, endSec: cueStartSec + (index + 1) * 0.5 })),
        language: entry.language,
      };
    });
    return renderCaptionTrack({ layers, canvas: { width: 1080, height: 1920 } }).ass;
  }

  // Dynamic Style presets draw Caption Blocks and are not part of this lock.
  const classicPresets = CAPTION_PRESETS.filter((entry) => entry.preset.dynamic === undefined && entry.preset.scene === undefined);
  test.each(classicPresets.map((entry) => [entry.id, entry.preset] as const))("%s keeps its ASS output", (_id, preset) => {
    const ass = classicTrack(preset);
    expect(classicTrack(preset)).toBe(ass);
    expect(ass).toMatchSnapshot();
  });
});

/** Classic captions, one word per cue, planned and written as ASS; every Dialogue event with its plain text. */
function tiedCaptions(
  lines: Array<Array<[string, number, number]>>,
  options: { clipEndSec: number; sceneAnchors?: number[]; animation?: string; wordsPerCue?: number; cuts?: Array<[number, number]> },
) {
  const document = editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: options.clipEndSec,
    captionPreset: captionPresetSchema.parse({ wordsPerCue: options.wordsPerCue ?? 1, textTransform: "none", ...(options.animation ? { animation: options.animation } : {}) }),
    transcriptSlice: lines.map((words, index) => ({
      index, speaker: index, speakerLabel: `Speaker ${index + 1}`, startSec: words[0]![1], endSec: Math.max(...words.map(([, , end]) => end)),
      text: words.map(([word]) => word).join(" "), confidence: 1,
      words: words.map(([word, startSec, endSec]) => ({ word, startSec, endSec, confidence: 1 })),
    })),
    studioEdits: studioEditsSchema.parse({ framing: { mode: "center" } }), brollUrl: null,
    deletedRanges: (options.cuts ?? []).map(([startSec, endSec]) => ({ startSec, endSec })),
    sceneBlocks: (options.sceneAnchors ?? []).map((anchorSec, at) => ({
      schemaVersion: 1, id: `8ab9d330-688f-4574-932c-27ac6612450${at}`, anchorSec, durationSec: 1,
      content: { kind: "color", color: "#000000" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
    })),
  });
  const planned = planClipComposition({
    document, source: { identity: "source:ass-ties", kind: "video", width: 1920, height: 1080 },
    evidence: { automaticLayout: { state: "missing" } }, assets: { backgroundImage: { state: "missing" } },
    capabilities: { automaticSpeakerLayout: false, automaticSpeakerEngineVersion: "shot-layout-v1" },
    targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
  });
  if (planned.status === "invalid") throw new Error(planned.error.code);
  const layers = planned.plan.targets[0]!.visualLayers.filter((layer): layer is CompositionCaptionVisualLayer => layer.kind === "caption");
  const ass = renderCaptionTrack({ layers, canvas: { width: 1080, height: 1920 } }).ass;
  const seconds = (value: string) => { const [h, m, s] = value.split(":"); return Number(h) * 3600 + Number(m) * 60 + Number(s); };
  const events = ass.split("\n").filter((line) => line.startsWith("Dialogue:"))
    .map((line) => ({ startSec: seconds(line.split(",")[1]!), endSec: seconds(line.split(",")[2]!), text: line.split(",").slice(9).join(",").replace(/\{[^}]*\}/g, "").trim() }));
  return { events, cues: deriveCaptionCues(document) };
}

test("a classic caption after cues that start together stays inside the clip", () => {
  // A zero-length "Yeah" and "Go" start together in two utterances; the clip ends 10 ms after "on".
  const { events } = tiedCaptions([[["Yeah", 8, 8]], [["Go", 8, 8.04], ["on", 8.04, 8.08]]], { clipEndSec: 8.09 });
  for (const word of ["Yeah", "Go", "on"]) expect(events.some((event) => event.text.split(" ").includes(word))).toBe(true);
  // Every event starts inside the clip (the last cue's minimum window may run past its end, as before).
  for (const event of events) {
    expect(event.startSec).toBeLessThan(8.09);
    expect(event.endSec).toBeGreaterThan(event.startSec);
  }
  // No room for turns before the clip end: "Yeah" takes the time before the tie, "Go" joins "on".
  expect(events.some((event) => event.text === "Yeah")).toBe(true);
  expect(events.some((event) => event.text === "Go on")).toBe(true);
  expect(Math.min(...events.map((event) => event.startSec))).toBe(7.94);
});

/** The 30 fps frames (k / 30 s) on which an ASS event showing `word` is painted. */
const framesAt30 = (events: ReturnType<typeof tiedCaptions>["events"], word: string) =>
  Array.from({ length: 30 * 5 }, (_, frame) => frame).filter((frame) =>
    events.some((event) => event.text.split(" ").includes(word) && event.startSec <= frame / 30 && frame / 30 < event.endSec));

test("a tied word and the word after it 62 ms later are both painted at 30 fps", () => {
  // Not enough for two 60 ms turns before "now": "Yeah" and "Go" share a cue rather than split 62 ms.
  const { events } = tiedCaptions([[["Yeah", 2.006, 2.006]], [["Go", 2.006, 2.09], ["now", 2.068, 2.28]]], { clipEndSec: 4, animation: "none" });
  for (const word of ["Yeah", "Go", "now"]) expect([word, framesAt30(events, word).length > 0]).toEqual([word, true]);
});

test("a tied pair the next word follows 4 ms later is painted at 30 fps", () => {
  // "Yeah" and "Go" start together and "now" 4 ms later: "Yeah" takes the time before the tie, and
  // "Go", with no free time, joins "now".
  const { events, cues } = tiedCaptions([[["Yeah", 2, 2]], [["Go", 2, 2.3], ["now", 2.004, 2.28]]], { clipEndSec: 4, animation: "none" });
  expect(cues.map((cue) => cue.text)).toEqual(["Yeah", "Go now"]);
  for (const word of ["Yeah", "Go", "now"]) expect([word, framesAt30(events, word).length > 0]).toEqual([word, true]);
});

test("tied cues with less than a centisecond each before a scene are each painted", () => {
  // 8 ms before the scene for two turns: 4 ms each would round to one centisecond. "Yeah" takes the
  // time before the tie instead; "Go" shows 8 ms before the scene and its whole cue after it.
  const { events, cues } = tiedCaptions([[["Yeah", 2, 2]], [["Go", 2, 2.3]]], { clipEndSec: 4, sceneAnchors: [2.008] });
  for (const word of ["Yeah", "Go"]) {
    const drawn = events.filter((event) => event.text.split(" ").includes(word));
    expect(drawn.length).toBeGreaterThan(0);
    for (const event of drawn) expect(event.endSec).toBeGreaterThan(event.startSec);
    const listed = cues.filter((cue) => cue.text.split(" ").includes(word));
    expect(listed.length).toBeGreaterThan(0);
    for (const cue of listed) expect(Math.round(cue.endSec * 100)).toBeGreaterThan(Math.round(cue.startSec * 100));
  }
  expect(cues.map((cue) => [cue.text, cue.startSec, cue.endSec])).toEqual([["Yeah", 1.94, 2], ["Go", 2, 2.008], ["Go", 3.008, 3.3]]);
  const srt = formatSubtitles(cues, "srt");
  expect(srt).toContain("00:00:01,940 --> 00:00:02,000\nYeah");
  expect(formatSubtitles(cues, "vtt")).toContain("00:00:01.940 --> 00:00:02.000\nYeah");
});

/** The frames (k / fps s) on which an ASS event showing `word` is painted. */
const framesAt = (events: ReturnType<typeof tiedCaptions>["events"], word: string, fps: number) =>
  Array.from({ length: fps * 8 }, (_, frame) => frame / fps).filter((at) =>
    events.some((event) => event.text.split(" ").includes(word) && event.startSec <= at && at < event.endSec));

describe("a caption never joins or shows across a cut or a scene", () => {
  // "old" ends before the boundary at 2.000 s and "new" starts after it: "new" takes over there, and
  // "old", too short alone, joins "Before" on its own side.
  const before: Array<[string, number, number]> = [["Before", 1.75, 1.98], ["old", 1.98, 1.995]];
  const cases: Array<{ label: string; next: [string, number, number]; cuts?: Array<[number, number]>; sceneAnchors?: number[]; takeover: number }> = [
    { label: "a cut from 2 s to 3 s", next: ["new", 3.021, 3.3], cuts: [[2, 3]], takeover: 2.021 },
    { label: "a one-second scene at 2 s", next: ["new", 2.021, 2.3], sceneAnchors: [2], takeover: 3.021 },
  ];
  for (const { label, next, cuts, sceneAnchors, takeover } of cases) {
    test(label, () => {
      const { events, cues } = tiedCaptions([before, [next]], { clipEndSec: 4, cuts, sceneAnchors, animation: "none" });
      const ms = (sec: number) => Math.round(sec * 1000) / 1000;
      expect(cues.map((cue) => [cue.text, ms(cue.startSec), ms(cue.endSec)])).toEqual([["Before old", 1.75, 2], ["new", takeover, ms(takeover + 0.279)]]);
      for (const fps of [24, 25, 30, 60]) {
        expect(framesAt(events, "old", fps).every((at) => at < 2)).toBe(true);
        for (const word of ["Before", "old", "new"]) expect([word, fps, framesAt(events, word, fps).length > 0]).toEqual([word, fps, true]);
      }
    });
  }

  test("a speaker who cuts in hands off, and a word kept after a cut paints after it", () => {
    // "Wait" starts inside the first speaker's speech; the cut keeps 157 ms of "closely" after it (1.274 s edited).
    const { events, cues } = tiedCaptions([[["Look", 1, 1.145], ["closely", 1.286, 1.644]], [["Wait", 1.176, 1.7]]], {
      clipEndSec: 15, wordsPerCue: 2, cuts: [[1.274, 1.487]], animation: "none",
    });
    expect(cues.map((cue) => [cue.text, cue.startSec, cue.endSec])).toEqual([["Look", 1, 1.176], ["Wait", 1.176, 1.274], ["closely", 1.274, 1.431]]);
    for (const fps of [24, 25, 30, 60]) {
      for (const word of ["Look", "Wait", "closely"]) expect([word, fps, framesAt(events, word, fps).length > 0]).toEqual([word, fps, true]);
      // One caption at a time: no frame paints two cues' texts.
      const doubled = Array.from({ length: fps * 3 }, (_, frame) => frame / fps)
        .filter((at) => new Set(events.filter((event) => event.startSec <= at && at < event.endSec).map((event) => event.text)).size > 1);
      expect([fps, doubled]).toEqual([fps, []]);
      expect(framesAt(events, "closely", fps).every((at) => at >= 1.27)).toBe(true);
    }
  });

  test("a speaker who cuts in takes over, and the interrupted word never crosses a cut", () => {
    // "today" starts 20 ms after "Wait" interrupts; the cut (2.8 s to 2.94 s) runs through "listen".
    const { events, cues } = tiedCaptions([[["We", 1.45, 1.65], ["can", 1.66, 1.85], ["still", 1.86, 2.1], ["leave", 2.11, 2.43], ["today", 2.44, 2.65]], [["Wait", 2.42, 2.72], ["listen", 2.77, 3.18]]], {
      clipEndSec: 15, wordsPerCue: 4, cuts: [[2.8, 2.94]], animation: "none",
    });
    expect(cues.map((cue) => [cue.text, cue.startSec, cue.endSec])).toEqual([["We can still leave today", 1.45, 2.42], ["Wait listen", 2.42, 3.04]]);
    for (const fps of [24, 25, 30, 60]) {
      for (const word of ["We", "today", "Wait", "listen"]) expect([word, fps, framesAt(events, word, fps).length > 0]).toEqual([word, fps, true]);
      expect([fps, framesAt(events, "today", fps).filter((at) => at > 2.8)]).toEqual([fps, []]);
      const doubled = Array.from({ length: fps * 4 }, (_, frame) => frame / fps)
        .filter((at) => new Set(events.filter((event) => event.startSec <= at && at < event.endSec).map((event) => event.text)).size > 1);
      expect([fps, doubled]).toEqual([fps, []]);
    }
  });

  test("a word after a Scene Block stays with the word before it rather than in a piece too short to paint", () => {
    // After the scene (2.31 s, one second), "Earlier point" has 43 ms before "Wait" takes over: parting
    // "point" at the scene would leave it 4 ms, which rounds to nothing in the burn-in.
    const { events, cues } = tiedCaptions([[["Earlier", 2.159, 2.397], ["point", 2.349, 2.472]], [["Wait", 2.353, 2.694], ["here", 2.544, 2.833]]], {
      clipEndSec: 15, wordsPerCue: 2, cuts: [[2.445, 2.635]], sceneAnchors: [2.31], animation: "none",
    });
    expect(cues.map((cue) => [cue.text, cue.startSec, cue.endSec])).toEqual([["Earlier", 2.159, 2.31], ["Earlier point", 3.31, 3.353], ["Wait here", 3.353, 3.643]]);
    for (const fps of [24, 25, 30, 60]) {
      for (const word of ["Earlier", "point", "Wait", "here"]) expect([word, fps, framesAt(events, word, fps).length > 0]).toEqual([word, fps, true]);
    }
  });

  test("a word kept after a cut keeps its side of the joint and paints at every frame rate", () => {
    // The cut keeps 164 ms of "finished"; it and "Fine" both start on the joint (0.493 s edited), after a scene at 0.479 s.
    const { events, cues } = tiedCaptions([[["We", 0.488, 0.55], ["finished", 0.595, 0.8]], [["Fine", 0.625, 0.83]]], {
      clipEndSec: 2, wordsPerCue: 2, cuts: [[0.493, 0.636]], sceneAnchors: [0.479], animation: "none",
    });
    // "We" has 5 ms before the joint: it shows with "finished", its own utterance, across the joint (one
    // utterance's cue may span a cut). "Fine", another utterance's, is drawn from the joint on, never before it.
    expect(cues.map((cue) => [cue.text, cue.startSec, cue.endSec])).toEqual([["We finished", 1.488, 1.553], ["Fine", 1.553, 1.687]]);
    const fine = cues.find((cue) => cue.text.split(" ").includes("Fine"))!;
    expect(fine.startSec).toBeGreaterThanOrEqual(1.493 - 1e-9);
    for (const fps of [24, 25, 30, 60]) {
      for (const word of ["We", "finished", "Fine"]) expect([word, fps, framesAt(events, word, fps).length > 0]).toEqual([word, fps, true]);
    }
  });
});
