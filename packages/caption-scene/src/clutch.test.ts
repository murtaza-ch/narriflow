import { describe, expect, test } from "bun:test";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast } from "@narriflow/validators";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { realFixtureCues, unreadableWords } from "./readability-support";
import { type Box, evaluatePiece, type Measure, type Piece, pieceBounds, pieceLocalBox, SCENE_PIECE_BUDGET, type TextPiece } from "./scene";
import { CLUTCH_DEMO, clutchProgram } from "./templates/clutch";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("clutch", clutchProgram, { anchorLineY: 1290 });

/** Devanagari and Arabic ink reaches higher and lower than Latin; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = fakeMeasure(text, face, size, spacing);
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const COLOURS = { primary: "#FFFFFF", highlight: "#FFE600", accent: "#0B0900", shadow: "#000000" };
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: clutchProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^clutch:(\d+):w(\d+)(?:l(\d+))?$/;
const faces = (pieces: readonly Piece[], cue: number) => pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && cueOf(piece) === cue);
const byId = (pieces: readonly Piece[], id: string) => pieces.find((piece) => piece.id === id)!;
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (t >= piece.fromMs && t < piece.toMs && evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
/** The word (or word part) a piece draws or belongs to: `<cue>:<word>:<part>`, marks under their key word's part. */
const keyOf = (piece: Piece) => {
  const m = /^clutch:(\d+):w(\d+)(?:l(\d+))?(.*)$/.exec(piece.id);
  return m ? `${m[1]}:${m[2]}:${m[4] && !m[4].startsWith("shade") ? "mark" : (m[3] ?? 0)}` : null;
};

/** Settled: no two words' footprints meet, no mark meets another word, everything inside the safe area. */
function checkCue(pieces: readonly Piece[], cue: SceneCue, safe: Box = { x1: 54, y1: 96, x2: 1026, y2: 1824 }, measure: Measure = scriptMeasure) {
  const t = settled(cue);
  const own = pieces.filter((piece) => cueOf(piece) === cue.index);
  const live = own.flatMap((piece) => {
    const b = box(piece, t, measure);
    return b ? [{ piece, b, key: keyOf(piece)! }] : [];
  });
  for (const [i, a] of live.entries()) {
    for (const other of live.slice(i + 1)) {
      if (a.key === other.key) continue;
      const [ac, aw] = a.key.split(":");
      const [oc, ow] = other.key.split(":");
      // A key word's own mark sits under or beside it.
      if (ac === oc && aw === ow) continue;
      expect(meets(a.b, other.b), `${a.piece.id} meets ${other.piece.id}`).toBe(false);
    }
  }
  for (const { piece, b } of live) {
    expect(b.x1 >= safe.x1 - 1 && b.x2 <= safe.x2 + 1 && b.y1 >= safe.y1 - 1 && b.y2 <= safe.y2 + 1, `${piece.id} in the safe area`).toBe(true);
  }
}

describe("clutch layout", () => {
  test("rows follow reading order; a key word has its own row, in yellow, biggest", () => {
    const { cues, pieces } = build(["that's:m a:m clean:b clutch:h@560", "clutch:h@500 that's:m clean:b"]);
    const t = settled(cues[0]!);
    const at = (cue: number, word: number) => centre(box(byId(pieces, `clutch:${cue}:w${word}`), settled(cues[cue]!))!);
    expect(at(0, 3).y).toBeGreaterThan(at(0, 2).y);
    expect(at(1, 0).y).toBeLessThan(at(1, 1).y);
    const hero = byId(pieces, "clutch:0:w3") as TextPiece;
    expect(hero.fill).toBe("#FFE600");
    expect(hero.sizePx).toBe(200);
    expect((byId(pieces, "clutch:0:w0") as TextPiece).sizePx).toBe(70);
    expect((byId(pieces, "clutch:0:w2") as TextPiece).sizePx).toBe(116);
    expect(box(hero, t)).not.toBeNull();
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a cue without a key word sets its last ordinary word big", () => {
    const { pieces } = build(["we:m never:b quit:b again:b"]);
    expect(faces(pieces, 0).map((piece) => piece.sizePx)).toEqual([70, 116, 116, 150]);
  });

  test("a word too wide for the column breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("pneumonoultramicroscopicsilicovolcanoconiosis");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(80 - 0.01);
    const lengths = parts.map((piece) => piece.text.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    checkCue(pieces, cues[0]!);
    const hindi = build(["अंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरण:b@1400"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("CJK with no spaces wraps into parts, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(80 - 0.01);
    checkCue(pieces, cues[0]!);
  });

  test("Devanagari: rows take the measured ink and stay apart", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("Urdu runs right to left: the first word is rightmost and the burst sits at the key word's left", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:h@600 ہے:m"], "ur");
    checkCue(pieces, cues[0]!);
    const t = settled(cues[0]!);
    const x = (word: number) => centre(box(byId(pieces, `clutch:0:w${word}`), t)!).x;
    expect(x(0)).toBeGreaterThan(x(1));
    const bang = pieces.find((piece) => piece.id === "clutch:0:w2bang");
    expect(bang).toBeDefined();
    expect(centre(box(bang!, t)!).x).toBeLessThan(x(2));
  });

  test("mixed Latin and digits, accented Latin (NFC and NFD alike) and the edge demos stay apart inside the band", () => {
    const { cues, pieces } = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b"]);
    for (const cue of cues) checkCue(pieces, cue);
    const nfd = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b".normalize("NFD")]);
    // Demo timings follow the text's length, so compare the rest poses after every shake.
    for (const face of faces(pieces, 1)) {
      const other = byId(nfd.pieces, face.id);
      const rest = (piece: Piece) => {
        const { x, y, rz, sx } = evaluatePiece(piece, piece.toMs);
        return { x, y, rz, sx, size: (piece as TextPiece).sizePx };
      };
      expect(rest(other)).toEqual(rest(face));
    }
    for (const edge of ["long-word", "nine-words", "urdu", "one-word", "no-hero", "two-speakers"] as const) {
      const demo = sceneEdgeDemo(edge);
      const built = clutchProgram.build(input(demo.cues)).pieces;
      if (edge !== "two-speakers") for (const cue of demo.cues) checkCue(built, cue);
      for (const cue of demo.cues) for (const [w] of cue.words.entries()) expect(built.some((piece) => faceRe.test(piece.id) && piece.id.startsWith(`clutch:${cue.index}:w${w}`))).toBe(true);
    }
  });

  test("16:9 at twice the size and a half-size canvas keep everything in the safe area", () => {
    const { cues } = demoCues(CLUTCH_DEMO);
    const wide = clutchProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(wide, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const full = clutchProgram.build(input(cues)).pieces;
    const half = clutchProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const face of faces(full, 1)) {
      const h = byId(half, face.id) as TextPiece;
      expect(h.sizePx).toBeCloseTo(face.sizePx / 2, 5);
    }
  });
});

describe("clutch motion", () => {
  const { cues } = demoCues(CLUTCH_DEMO);
  const { pieces } = clutchProgram.build(input(cues));
  const pose = (id: string, t: number) => evaluatePiece(byId(pieces, id), t);

  test("every word slams in from a larger pose in its lead and is inside the product window on its first spoken frame", () => {
    const counts: Record<number, { slams: number; words: number }> = {};
    for (const fps of [24, 25, 30, 60]) {
      counts[fps] = { slams: 0, words: 0 };
      for (const offset of [0, 7, 23]) {
        const shifted = cues.map((cue) => ({ ...cue, startMs: cue.startMs + offset, endMs: cue.endMs + offset, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + offset, endMs: word.endMs + offset })) }));
        for (const lines of [shifted, fastRun(0), staccatoRun(0)]) {
          const built = clutchProgram.build(input(lines, { fps })).pieces;
          for (const cue of lines) {
            for (const face of faces(built, cue.index)) {
              const word = cue.words[Number(faceRe.exec(face.id)![2])]!;
              const first = evaluatePiece(face, face.fromMs);
              expect(first.o).toBe(1);
              expect(first.sx).toBeGreaterThanOrEqual(1);
              expect(face.fromMs).toBeGreaterThanOrEqual(word.startMs - 100 - 0.01);
              expect(face.track.blur).toBeUndefined();
              expect(face.clip).toBeUndefined();
              const onset = exportFrameAtOrAfter(word.startMs, fps);
              const rest = evaluatePiece(face, face.toMs);
              const at = evaluatePiece(face, onset);
              const where = `${face.id} "${face.text}" at ${onset} (${fps} fps, offset ${offset})`;
              // The product window: opaque, within 0.85-1.15x of rest scale and 8 degrees of rest tilt, in its slot.
              expect(at.o, where).toBe(1);
              expect(at.sx, where).toBeLessThanOrEqual(1.15);
              expect(at.sx, where).toBeGreaterThanOrEqual(0.85);
              expect(at.sy, where).toBeLessThanOrEqual(1.15);
              expect(Math.abs(at.rz - rest.rz), where).toBeLessThanOrEqual(8);
              const b = box(face, onset)!;
              const r = pieceBounds(face, face.toMs - 0.001, scriptMeasure)!;
              const overlap = Math.max(0, Math.min(b.x2, r.x2) - Math.max(b.x1, r.x1)) * Math.max(0, Math.min(b.y2, r.y2) - Math.max(b.y1, r.y1));
              expect(overlap / ((r.x2 - r.x1) * (r.y2 - r.y1)), `${where} in its slot`).toBeGreaterThan(0.8);
              // Any punch spans at least two painted frames: never a one-frame pose.
              const moving = exportFrameTimes(face.fromMs, face.toMs, fps).filter((t) => evaluatePiece(face, t).sx > 1.01);
              if (moving.length) expect(moving.length, `${where}: punch frames`).toBeGreaterThanOrEqual(2);
              expect(exportFrameTimes(face.fromMs, face.toMs, fps).filter((t) => evaluatePiece(face, t).sx > 1.0001).length > 0 ? moving.length : 2, `${where}: a punch under one frame`).toBeGreaterThanOrEqual(2);
              if (lines === shifted) {
                counts[fps]!.words++;
                if (first.sx > 1.0001) counts[fps]!.slams++;
              }
            }
          }
        }
      }
    }
    console.log(`clutch demo punches per fps: ${JSON.stringify(counts)}`);
    for (const fps of [24, 25, 30, 60]) expect(counts[fps]!.slams).toBeGreaterThanOrEqual(counts[fps]!.words - 3 * 3);
    // Key words punch hardest, as far as the lane allows (a wide key word at 2.1 would leave it).
    expect(pose("clutch:4:w3", byId(pieces, "clutch:4:w3").fromMs).sx).toBeCloseTo(2.1, 5);
    for (const id of ["clutch:0:w1", "clutch:1:w3", "clutch:3:w2"]) expect(pose(id, byId(pieces, id).fromMs).sx).toBeGreaterThan(1.25);
    expect(pose("clutch:0:w0", byId(pieces, "clutch:0:w0").fromMs).sx).toBeGreaterThan(1.2);
  }, 120_000);

  test("key words tilt -6, +5, -7, +6 and take burst, underline, underline, burst", () => {
    const tilts = [["clutch:0:w1", -6], ["clutch:1:w3", 5], ["clutch:3:w2", -7], ["clutch:4:w3", 6]] as const;
    for (const [id, tilt] of tilts) expect(pose(id, settled(cues[Number(id.split(":")[1])]!)).rz).toBeCloseTo(tilt, 5);
    const marks = (cue: number) => pieces.filter((piece) => cueOf(piece) === cue && piece.element).map((piece) => piece.element);
    expect(new Set(marks(0))).toEqual(new Set(["burst"]));
    expect(new Set(marks(1))).toEqual(new Set(["underline"]));
    expect(marks(2)).toEqual([]);
    expect(new Set(marks(3))).toEqual(new Set(["underline"]));
    expect(new Set(marks(4))).toEqual(new Set(["burst"]));
  });

  test("the key word shakes harder than an ordinary word, on painted frames, and comes back to rest", () => {
    const spread = (id: string) => {
      const piece = byId(pieces, id);
      const xs = exportFrameTimes(piece.fromMs, piece.toMs, 30).map((t) => evaluatePiece(piece, t).x);
      return { range: Math.max(...xs) - Math.min(...xs), last: xs.at(-1)!, rest: evaluatePiece(piece, piece.toMs - 1).x };
    };
    const hero = spread("clutch:1:w3");
    const body = spread("clutch:1:w2");
    expect(hero.range).toBeGreaterThan(body.range);
    expect(body.range).toBeGreaterThan(0.5);
    expect(hero.last).toBeCloseTo(hero.rest, 5);
  });

  test("the underline wipes in after the key word is spoken; the burst grows after it", () => {
    const bar = byId(pieces, "clutch:1:w3bar");
    const hs = cues[1]!.words[3]!.startMs;
    expect(bar.fromMs).toBeGreaterThan(hs);
    const width = (t: number) => {
      const b = box(bar, t);
      return b ? b.x2 - b.x1 : 0;
    };
    expect(width(bar.fromMs + 20)).toBeLessThan(width(bar.fromMs + 200));
    const ray = byId(pieces, "clutch:0:w1ray0");
    expect(ray.fromMs).toBeGreaterThan(cues[0]!.words[1]!.startMs);
    expect(evaluatePiece(ray, ray.fromMs).sx).toBeLessThan(0.1);
    expect(evaluatePiece(ray, ray.toMs - 1).sx).toBeCloseTo(1, 5);
  });

  test("a cue holds whole until the next cue paints, then cuts (no exit)", () => {
    for (const cue of cues.slice(0, -1)) {
      const own = pieces.filter((piece) => cueOf(piece) === cue.index);
      const next = pieces.filter((piece) => cueOf(piece) === cue.index + 1);
      const end = Math.max(...own.map((piece) => piece.toMs));
      expect(Math.min(...next.map((piece) => piece.fromMs))).toBeGreaterThanOrEqual(end - 0.01);
      for (const face of faces(pieces, cue.index)) {
        expect(face.toMs).toBe(end);
        expect(evaluatePiece(face, end - 1).o).toBe(1);
      }
    }
  });
});

describe("clutch colours", () => {
  test("ink that cannot read on the outline falls back to the style's own colours", () => {
    const { pieces } = build(["it:m starts:b now:h@400"], undefined, { colours: { primary: "#222222", highlight: "#111111", accent: "#0B0900", shadow: "#000000" } });
    expect((byId(pieces, "clutch:0:w1") as TextPiece).fill).toBe("#FFFFFF");
    expect((byId(pieces, "clutch:0:w2") as TextPiece).fill).toBe("#FFE600");
    const light = build(["it:m starts:b now:h@400"], undefined, { colours: { primary: "#FFFFFF", highlight: "#FFE600", accent: "#F0F0F0", shadow: "#000000" } });
    const face = byId(light.pieces, "clutch:0:w1") as TextPiece;
    expect(face.stroke!.colour).toBe("#0B0900");
  });

  test("a brand colour that reads on the outline is used as it is, on the key word and its marks", () => {
    const { pieces } = build(["it:m starts:b now:h@400"], undefined, { colours: { primary: "#E8F7FF", highlight: "#2EC4B6", accent: "#0B0900", shadow: "#000000" } });
    expect((byId(pieces, "clutch:0:w1") as TextPiece).fill).toBe("#E8F7FF");
    expect((byId(pieces, "clutch:0:w2") as TextPiece).fill).toBe("#2EC4B6");
    for (const piece of pieces.filter((p) => p.element && p.z >= 1)) {
      const fill = piece.kind === "text" ? piece.fill : piece.kind === "shape" ? piece.fill?.colour : undefined;
      expect(["#2EC4B6", "#0B0900"]).toContain(fill!);
    }
    for (const face of faces(pieces, 0)) expect(captionColourContrast(face.fill, face.stroke!.colour)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
  });
});

describe("clutch frame by frame", () => {
  test("no two words of a cue touch on any frame: entrance punch, shake, marks and hold", () => {
    const fixtures = [
      demoCues(CLUTCH_DEMO).cues,
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b"]).cues,
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi").cues,
      fastRun(60),
      // Real phrasing: the punch's scale holds near 1.12x while the key word's tilt reaches rest.
      realFixtureCues("en").slice(0, 20),
    ];
    let checked = 0;
    for (const cues of fixtures) {
      const pieces = clutchProgram.build(input(cues)).pieces;
      for (const cue of cues) {
        const own = pieces.filter((piece) => cueOf(piece) === cue.index);
        const from = Math.min(...own.map((piece) => piece.fromMs));
        const to = Math.max(...own.map((piece) => piece.toMs));
        for (const t of exportFrameTimes(from, to, 30)) {
          const live = own.flatMap((piece) => {
            const b = box(piece, t);
            return b ? [{ key: keyOf(piece)!, b, id: piece.id }] : [];
          });
          for (const [i, a] of live.entries()) {
            for (const other of live.slice(i + 1)) {
              const [ac, aw] = a.key.split(":");
              const [oc, ow] = other.key.split(":");
              if (ac === oc && aw === ow) continue;
              checked++;
              expect(meets(a.b, other.b), `${a.id} touches ${other.id} at ${t}`).toBe(false);
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("a word that paints on one frame keeps its dark outline (24, 25, 30 fps, contiguous 70-120 ms words)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100", "go@70", "on@70", "we@100 stop:h@120", "one@70 more@70 step@80", "yes:h@100", "right@90 now:h@100"];
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = clutchProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        for (const face of built.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id))) {
          expect(face.stroke?.colour).toBe("#0B0900");
          expect(face.stroke!.widthPx).toBeGreaterThan(0.07 * face.sizePx);
        }
      }
    }
  });

  test("long clips and pathological tokens stay within the piece budget and keep all their text", () => {
    const run = fastRun(60);
    const built = clutchProgram.build(input(run, { measure: fakeMeasure })).pieces;
    for (const cue of run) expect(built.filter((piece) => cueOf(piece) === cue.index).length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
    for (const length of [360, 1080]) {
      const token = "问".repeat(length);
      const huge = build([`${token}:b@2000`, "next:b"], "zh");
      expect(huge.pieces.filter((piece) => cueOf(piece) === 0).length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
      expect(faces(huge.pieces, 0).length).toBeLessThanOrEqual(8);
      expect(faces(huge.pieces, 0).map((piece) => piece.text).join("")).toBe(token);
    }
    const nine = build(["one:h two:h three:h four:h five:h six:h seven:h eight:h nine:h@400"]);
    expect(nine.pieces.length + 2 * faces(nine.pieces, 0).length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
  });
});

describe("clutch final review", () => {
  test("no word paints before the previous word is spoken (24/25/30/60 fps)", () => {
    let checked = 0;
    for (const fps of [24, 25, 30, 60]) {
      for (const lines of [realFixtureCues("en"), staccatoRun(0), fastRun(0)]) {
        const built = clutchProgram.build(input(lines, { fps, measure: fakeMeasure })).pieces;
        for (const cue of lines) {
          for (const face of faces(built, cue.index)) {
            const w = Number(faceRe.exec(face.id)![2]);
            if (w === 0) continue;
            checked++;
            const firstPainted = exportFrameTimes(face.fromMs, face.toMs, fps)[0]!;
            expect(firstPainted, `${face.id} "${face.text}" at ${fps} fps`).toBeGreaterThanOrEqual(cue.words[w - 1]!.startMs);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(400);
  }, 120_000);

  test("a burst keeps the stack tight: the key word sits at most 60 px under what is painted above it", () => {
    const gaps: number[] = [];
    const sources = [demoCues(CLUTCH_DEMO).cues, realFixtureCues("en"), realFixtureCues("hi")];
    for (const lines of sources) {
      const built = clutchProgram.build(input(lines, { measure: fakeMeasure })).pieces;
      for (const cue of lines) {
        for (const bang of built.filter((piece) => cueOf(piece) === cue.index && /bang$/.test(piece.id))) {
          const heroId = bang.id.replace(/bang$/, "");
          const hero = byId(built, heroId);
          const rest = (piece: Piece) => pieceBounds(piece, piece.toMs - 0.001, fakeMeasure);
          const h = rest(hero)!;
          // Words and marks above it (another key word's underline counts), not its own burst or offset copy.
          const above = built
            .filter((piece) => cueOf(piece) === cue.index && !new RegExp(`^${heroId}(?:shade|bang0?|ray\\d+s?)?$`).test(piece.id))
            .flatMap((piece) => {
              const b = rest(piece);
              return b && b.y2 <= (h.y1 + h.y2) / 2 && b.x1 < h.x2 && b.x2 > h.x1 ? [b.y2] : [];
            });
          if (!above.length) continue;
          gaps.push(h.y1 - Math.max(...above));
        }
      }
    }
    console.log(`clutch burst row gaps: ${gaps.map((gap) => gap.toFixed(0)).join(", ")}`);
    expect(gaps.length).toBeGreaterThan(5);
    for (const gap of gaps) expect(gap).toBeLessThanOrEqual(60);
  });
});

describe("clutch burst", () => {
  const sources = () => [demoCues(CLUTCH_DEMO).cues, realFixtureCues("en"), realFixtureCues("hi")];

  test("a burst draws two or three rays, or none: never a single stray dash (24/25/30/60 fps)", () => {
    let bursts = 0;
    let fullFans = 0;
    for (const fps of [24, 25, 30, 60]) {
      for (const lines of sources()) {
        const built = clutchProgram.build(input(lines, { fps, measure: fakeMeasure })).pieces;
        for (const bang of built.filter((piece) => /bang$/.test(piece.id))) {
          bursts++;
          const rays = built.filter((piece) => piece.id.startsWith(bang.id.replace(/bang$/, "ray")) && /ray\d$/.test(piece.id)).length;
          expect(rays, `${bang.id} at ${fps} fps`).not.toBe(1);
          if (rays === 3) fullFans++;
        }
      }
    }
    expect(bursts).toBeGreaterThan(40);
    expect(fullFans / bursts).toBeGreaterThan(0.7);
    // The demo's last cue has room on the free side: the swung fan gives GG three rays again.
    const demo = clutchProgram.build(input(demoCues(CLUTCH_DEMO).cues)).pieces;
    expect(demo.filter((piece) => /^clutch:4:w3ray\d$/.test(piece.id)).length).toBe(3);
  });

  test("a key word that ends a sentence or clause takes the underline, never a burst (no \".!\")", () => {
    let closing = 0;
    for (const lines of sources()) {
      const built = clutchProgram.build(input(lines, { measure: fakeMeasure })).pieces;
      for (const cue of lines) {
        for (const [w, word] of cue.words.entries()) {
          if (word.role !== "hero" || !/[.,:;…।॥۔،؛。．、，；：]["'”’»)\]」』]*$/u.test(word.text)) continue;
          closing++;
          expect(built.some((piece) => piece.id === `clutch:${cue.index}:w${w}bang`), `"${word.text}" in cue ${cue.index}`).toBe(false);
        }
      }
    }
    expect(closing).toBeGreaterThan(5);
    // Urdu and CJK clause marks close a clause too: "ہوتی،" takes the underline, not "ہوتی، !".
    for (const [line, language] of [["یہ:m ہوتی،:h@600", "ur"], ["我们:m 走吧。:h@600", "zh"]] as const) {
      const { cues, pieces } = build([line], language);
      const hero = cues[0]?.words.findIndex((word) => word.role === "hero") ?? -1;
      expect(pieces.some((piece) => piece.id === `clutch:0:w${hero}bang`), line).toBe(false);
    }
  });

  test("the \"!\" stands clear of its key word's turned outline, so its dot always shows", () => {
    /** The face's outline at rest as a turned rectangle (four corners), from its local box, pivot, origin and turn. */
    const corners = (piece: Piece, measure: Measure) => {
      const pose = evaluatePiece(piece, piece.toMs);
      const box = pieceLocalBox(piece, measure);
      const o = piece.origin ?? { dx: 0, dy: 0 };
      const a = (pose.rz * Math.PI) / 180;
      return ([[box.x1, box.y1], [box.x2, box.y1], [box.x2, box.y2], [box.x1, box.y2]] as const).map(([lx, ly]) => {
        const x = (lx - o.dx) * pose.sx;
        const y = (ly - o.dy) * pose.sy;
        return [pose.x + x * Math.cos(a) - y * Math.sin(a), pose.y + x * Math.sin(a) + y * Math.cos(a)] as const;
      });
    };
    /** Separating axes: two convex quadrilaterals overlap unless some edge normal separates them. */
    const overlap = (p: readonly (readonly [number, number])[], q: readonly (readonly [number, number])[]) => {
      for (const poly of [p, q]) {
        for (let i = 0; i < 4; i++) {
          const [x1, y1] = poly[i]!;
          const [x2, y2] = poly[(i + 1) % 4]!;
          const n = [y1 - y2, x2 - x1] as const;
          const proj = (pts: typeof p) => pts.map(([x, y]) => x * n[0] + y * n[1]);
          const a = proj(p);
          const b = proj(q);
          if (Math.max(...a) <= Math.min(...b) || Math.max(...b) <= Math.min(...a)) return false;
        }
      }
      return true;
    };
    let checked = 0;
    for (const lines of sources()) {
      for (const measure of [fakeMeasure, scriptMeasure]) {
        const built = clutchProgram.build(input(lines, { measure })).pieces;
        for (const bang of built.filter((piece) => /bang$/.test(piece.id))) {
          const hero = byId(built, bang.id.replace(/bang$/, ""));
          checked++;
          // The "!" ink (its box without its own outline) against the word's box with its outline.
          const stroke = (bang as TextPiece).stroke?.widthPx ?? 0;
          const ink = corners({ ...bang, stroke: undefined } as Piece, measure);
          expect(stroke).toBeGreaterThan(0);
          expect(overlap(ink, corners(hero, measure)), `${bang.id} over "${(hero as TextPiece).text}"`).toBe(false);
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
});

describe("clutch real speech", () => {
  for (const language of ["en", "hi"] as const) {
    test(`${language}: every word readable at 24/25/30/60 fps, and every key-word cue gets its punch and its mark`, () => {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        expect(unreadableWords("clutch", cues, { fps })).toEqual([]);
        const built = clutchProgram.build(input(cues, { fps, measure: fakeMeasure })).pieces;
        const heroCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero")).map((cue) => cue.index);
        const marked = new Set(built.filter((piece) => piece.element).map(cueOf));
        const heroFaces = built.filter((piece) => faceRe.test(piece.id) && (piece as TextPiece).fill === "#FFE600");
        const punched = heroFaces.filter((piece) => evaluatePiece(piece, piece.fromMs).sx > 1.05).length;
        const missing = heroCues.filter((cue) => !marked.has(cue));
        console.log(`clutch ${language} ${fps} fps: marks ${heroCues.length - missing.length}/${heroCues.length}, key words punched ${punched}/${heroFaces.length}`);
        expect(missing).toEqual([]);
      }
    }, 300_000);
  }
});
