import { describe, expect, test } from "bun:test";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast } from "@narriflow/validators";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { realFixtureCues, unreadableWords } from "./readability-support";
import { type Box, evaluatePiece, type Measure, type Piece, pieceBounds, SCENE_PIECE_BUDGET, type TextPiece } from "./scene";
import { HEADSHOT_DEMO, headshotProgram } from "./templates/headshot";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("headshot", headshotProgram, { anchorLineY: 1290 });

/** Devanagari and Arabic ink reaches higher and lower than Latin; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = fakeMeasure(text, face, size, spacing);
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const COLOURS = { primary: "#FFFFFF", highlight: "#FF2B2B", accent: "#0B0D10", shadow: "#000000" };
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: headshotProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^headshot:(\d+):w(\d+)(?:l(\d+))?$/;
const faces = (pieces: readonly Piece[], cue?: number) =>
  pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && Number(faceRe.exec(piece.id)![3] ?? 0) < 80 && (cue === undefined || cueOf(piece) === cue));
const byId = (pieces: readonly Piece[], id: string) => pieces.find((piece) => piece.id === id)!;
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (t >= piece.fromMs && t < piece.toMs && evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
/** What a piece belongs to: `<cue>:<word>` for a word's own pieces (face, parts, drop, smoked copy), `<cue>:mark` for the reticle and hit marker. */
const keyOf = (piece: Piece) => {
  const m = /^headshot:(\d+):w(\d+)(?:l\d+)?(.*)$/.exec(piece.id);
  if (!m) return null;
  return /^(ret|hit)/.test(m[3]!) ? `${m[1]}:mark` : `${m[1]}:${m[2]}`;
};
const markers = (pieces: readonly Piece[], cue: number, prefix: "ret" | "hit") => pieces.filter((piece) => cueOf(piece) === cue && piece.kind === "shape" && new RegExp(`:w\\d+${prefix}$`).test(piece.id));

/** No two words meet and the reticle meets no word (its own key word included) at `t`; everything is in the safe area. */
function checkAt(pieces: readonly Piece[], cue: number, t: number, safe: Box = { x1: 54, y1: 96, x2: 1026, y2: 1824 }, measure: Measure = scriptMeasure) {
  const live = pieces.filter((piece) => cueOf(piece) === cue).flatMap((piece) => {
    const b = box(piece, t, measure);
    return b ? [{ piece, b, key: keyOf(piece)! }] : [];
  });
  let pairs = 0;
  for (const [i, a] of live.entries()) {
    for (const other of live.slice(i + 1)) {
      if (a.key === other.key) continue;
      pairs++;
      expect(meets(a.b, other.b), `${a.piece.id} meets ${other.piece.id} at ${t}`).toBe(false);
    }
  }
  for (const { piece, b } of live) {
    expect(b.x1 >= safe.x1 - 1 && b.x2 <= safe.x2 + 1 && b.y1 >= safe.y1 - 1 && b.y2 <= safe.y2 + 1, `${piece.id} in the safe area at ${t}`).toBe(true);
  }
  return pairs;
}
const checkCue = (pieces: readonly Piece[], cue: SceneCue, safe?: Box, measure?: Measure) => checkAt(pieces, cue.index, settled(cue), safe, measure);

describe("headshot layout", () => {
  test("a key word has its own row at 176 px with the reticle at its reading end; the other words stack around it at 80 px", () => {
    const { cues, pieces } = build(["aim:b for:m the:m head:h@600", "boss:h@560 down:b"]);
    const t = settled(cues[0]!);
    const at = (cue: number, id: string) => box(byId(pieces, `headshot:${cue}:${id}`), settled(cues[cue]!))!;
    const hero = byId(pieces, "headshot:0:w3") as TextPiece;
    expect(hero.text).toBe("HEAD");
    expect(hero.sizePx).toBe(176);
    for (const w of [0, 1, 2]) {
      expect((byId(pieces, `headshot:0:w${w}`) as TextPiece).sizePx).toBeLessThanOrEqual(80);
      expect(at(0, `w${w}`).y2).toBeLessThan(at(0, "w3").y1);
    }
    // Reading order on one row; the reticle to the right of the key word, vertically on its caps, right of every word.
    expect(centre(at(0, "w0")).x).toBeLessThan(centre(at(0, "w1")).x);
    const ret = box(byId(pieces, "headshot:0:w3ret"), t)!;
    expect(ret.x1).toBeGreaterThan(at(0, "w3").x2);
    expect(Math.abs(centre(ret).y - centre(at(0, "w3")).y)).toBeLessThan(0.1 * 176);
    for (const w of [0, 1, 2]) expect(at(0, `w${w}`).x2).toBeLessThan(ret.x1);
    // The word after the key word sits below it.
    expect(at(1, "w1").y1).toBeGreaterThan(at(1, "w0").y2);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a cue without a key word sets its words at 128 px in centred rows; small words are hollow rims over a smoked copy", () => {
    const { cues, pieces } = build(["never:b stop:b moving:b", "stay:b sharp:b out:m there:b"]);
    expect(faces(pieces, 0).map((piece) => piece.sizePx)).toEqual([128, 128, 128]);
    const out = byId(pieces, "headshot:1:w2") as TextPiece;
    expect(out.fillAlpha).toBe(0);
    expect(out.stroke!.colour).toBe("#FFFFFF");
    const smoke = byId(pieces, "headshot:1:w2in") as TextPiece;
    expect(smoke.copy).toBe(true);
    expect(smoke.stroke!.colour).toBe("#0B0D10");
    expect(captionColourContrast("#FFFFFF", smoke.fill)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
    const solid = byId(pieces, "headshot:1:w1") as TextPiece;
    expect(solid.fillAlpha).toBeUndefined();
    expect(solid.stroke!.colour).toBe("#0B0D10");
    // Rows centred on the anchor.
    const rows = faces(pieces, 0).map((piece) => box(piece, settled(cues[0]!))!);
    const span = { x1: Math.min(...rows.map((b) => b.x1)), x2: Math.max(...rows.map((b) => b.x2)) };
    expect(Math.abs((span.x1 + span.x2) / 2 - 540)).toBeLessThan(2);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("words around a key word step down a little before they wrap an orphan, and never reach the reticle's column", () => {
    const { cues, pieces } = build(["so:m the:m real:b reason:b most:b people:b never:b get:b win:h@500", "aim:b for:m the:m head:h@600"]);
    for (const cue of cues) {
      const ret = box(byId(pieces, `headshot:${cue.index}:w${cue.words.length - 1}ret`), settled(cue))!;
      for (const face of faces(pieces, cue.index)) expect(box(face, settled(cue))!.x2).toBeLessThan(ret.x1);
      checkCue(pieces, cue);
    }
    // AIM FOR THE stays on one row above HEAD.
    const ys = [0, 1, 2].map((w) => centre(box(byId(pieces, `headshot:1:w${w}`), settled(cues[1]!))!).y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(2);
  });

  test("a word too wide breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400", "contemporaneousness:h@1200"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    const lengths = parts.map((piece) => piece.text.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    for (const part of faces(pieces, 1)) expect(part.sizePx).toBeGreaterThanOrEqual(96 - 0.01);
    expect(markers(pieces, 1, "ret").length).toBe(1);
    for (const cue of cues) checkCue(pieces, cue);
    const hindi = build(["अंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरण:b@1400"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("CJK with no spaces wraps into parts, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400", "这是:b 重点:h@500"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("Devanagari: rows take the measured ink, the reticle sits on the key word's ink and nothing meets", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("Urdu runs right to left: the first word is rightmost and the reticle sits at the key word's left", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:b", "یہ:m Studio:b 18:b بہت:h@600"], "ur");
    for (const cue of cues) checkCue(pieces, cue);
    const at = (cue: number, word: number) => centre(box(byId(pieces, `headshot:${cue}:w${word}`), settled(cues[cue]!))!);
    const x = (cue: number, word: number) => at(cue, word).x;
    // Words of one row run right to left; a second row starts below.
    for (const [a, b] of [[0, 1], [1, 2]] as const) {
      if (Math.abs(at(0, a).y - at(0, b).y) < 2) expect(x(0, a)).toBeGreaterThan(x(0, b));
      else expect(at(0, b).y).toBeGreaterThan(at(0, a).y);
    }
    expect(x(0, 0)).toBeGreaterThan(x(0, 1));
    const ret = box(byId(pieces, "headshot:1:w3ret"), settled(cues[1]!))!;
    const hero = box(byId(pieces, "headshot:1:w3"), settled(cues[1]!))!;
    expect(ret.x2).toBeLessThan(hero.x1);
    // The Latin run keeps its order inside the right-to-left row.
    expect(x(1, 1)).toBeLessThan(x(1, 2));
  });

  test("small words in Arabic script are drawn solid (Nastaliq cannot carry a rim); Latin and Devanagari small words stay hollow", () => {
    const urdu = build(["تو:m یہ:m ہے:m", "یہ:m Studio:m بہت:h@600"], "ur");
    for (const face of faces(urdu.pieces)) {
      if (/\p{Script=Arabic}/u.test(face.text)) expect(face.fillAlpha, `${face.id} ${face.text}`).toBeUndefined();
    }
    expect((byId(urdu.pieces, "headshot:1:w1") as TextPiece).fillAlpha).toBe(0);
    for (const cue of urdu.cues) checkCue(urdu.pieces, cue);
    const hindi = build(["और:m अगर:b इसे:m सीधा:h@400"], "hi");
    expect((byId(hindi.pieces, "headshot:0:w0") as TextPiece).fillAlpha).toBe(0);
  });

  test("with the crosshair hidden the key-word cue drops the reticle's column, centres in the lane and flashes no hit marker", () => {
    const { cues } = demoCues(HEADSHOT_DEMO);
    for (const fps of [24, 30, 60]) {
      const built = headshotProgram.build(input(cues, { fps, hidden: ["reticle"] })).pieces;
      expect(built.filter((piece) => piece.element !== undefined)).toEqual([]);
      for (const cue of cues) {
        const t = settled(cue);
        const boxes = faces(built, cue.index).map((face) => box(face, t)!);
        const span = { x1: Math.min(...boxes.map((b) => b.x1)), x2: Math.max(...boxes.map((b) => b.x2)) };
        expect(Math.abs((span.x1 + span.x2) / 2 - 540), `cue ${cue.index} centred at ${fps} fps`).toBeLessThan(4);
        checkCue(built, cue);
      }
      // The key word still shakes after its onset.
      const head = byId(built, "headshot:0:w3");
      const xs = exportFrameTimes(head.fromMs, head.toMs, fps).map((t) => evaluatePiece(head, t).x);
      expect(new Set(xs.map((x) => x.toFixed(2))).size).toBeGreaterThan(3);
    }
  });

  test("mixed Latin and digits, accented Latin (NFC and NFD alike) and the edge demos stay apart inside the band", () => {
    const { cues, pieces } = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b"]);
    for (const cue of cues) checkCue(pieces, cue);
    const nfd = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b".normalize("NFD")]);
    for (const face of faces(pieces, 1)) {
      const other = byId(nfd.pieces, face.id);
      expect(other.text).toBe(face.text);
      expect(box(other, other.toMs - 1)).toEqual(box(face, face.toMs - 1));
    }
    for (const edge of ["long-word", "nine-words", "urdu", "one-word", "no-hero", "two-speakers"] as const) {
      const demo = sceneEdgeDemo(edge);
      const built = headshotProgram.build(input(demo.cues)).pieces;
      if (edge !== "two-speakers") for (const cue of demo.cues) checkCue(built, cue);
      for (const cue of demo.cues) for (const [w] of cue.words.entries()) expect(built.some((piece) => faceRe.test(piece.id) && piece.id.startsWith(`headshot:${cue.index}:w${w}`))).toBe(true);
    }
  });

  test("16:9 at twice the size and a half-size canvas keep everything in the safe area", () => {
    const { cues } = demoCues(HEADSHOT_DEMO);
    const wide = headshotProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(wide, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const full = headshotProgram.build(input(cues)).pieces;
    const half = headshotProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const face of faces(full)) {
      const h = byId(half, face.id) as TextPiece;
      expect(h.sizePx).toBeCloseTo(face.sizePx / 2, 5);
      expect(box(h, h.toMs - 1, scriptMeasure)!.x1).toBeCloseTo(box(face, face.toMs - 1)!.x1 / 2, 3);
    }
  });
});

describe("headshot motion", () => {
  const { cues } = demoCues(HEADSHOT_DEMO);
  const { pieces } = headshotProgram.build(input(cues));
  const rest = (piece: Piece) => evaluatePiece(piece, piece.toMs - 1).x;

  test("every word is opaque, unscaled and at rest on its first spoken frame (24/25/30/60 fps, sub-frame onsets)", () => {
    const runs = [cues, fastRun(0), staccatoRun(60), realFixtureCues("en").slice(0, 20)];
    let checked = 0;
    for (const fps of [24, 25, 30, 60]) {
      for (const offset of [0, 7.3, 16.9, 29.4]) {
        for (const run of runs) {
          const shifted = run.map((cue) => ({ ...cue, startMs: cue.startMs + offset, endMs: cue.endMs + offset, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + offset, endMs: word.endMs + offset })) }));
          const built = headshotProgram.build(input(shifted, { fps, measure: fakeMeasure })).pieces;
          for (const face of faces(built)) {
            const m = faceRe.exec(face.id)!;
            const word = shifted[Number(m[1])]!.words[Number(m[2])]!;
            const onset = exportFrameAtOrAfter(word.startMs, fps);
            if (onset >= face.toMs) continue;
            const pose = evaluatePiece(face, onset);
            expect(pose.o, `${face.id} at ${onset}`).toBe(1);
            expect(pose.sx).toBe(1);
            expect(pose.sy).toBe(1);
            expect(pose.x, `${face.id} rests on its onset frame ${onset} (${fps} fps, +${offset})`).toBeCloseTo(rest(face), 5);
            expect(face.fromMs).toBeGreaterThanOrEqual(word.startMs - 100 - 0.01);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });

  test("a word with two lead frames jolts toward the words to come, kicks back a hair, then rests; the key word jolts away from the reticle", () => {
    const at = (id: string) => {
      const piece = byId(pieces, id);
      const frames = exportFrameTimes(piece.fromMs, piece.toMs, 30);
      return { first: evaluatePiece(piece, frames[0]!).x - rest(piece), second: evaluatePiece(piece, frames[1]!).x - rest(piece), third: evaluatePiece(piece, frames[2]!).x - rest(piece) };
    };
    const stop = at("headshot:1:w1");
    expect(stop.first).toBeCloseTo(0.2 * 128, 3);
    expect(stop.second).toBeCloseTo(-0.22 * 0.2 * 128, 3);
    expect(stop.third).toBeCloseTo(0, 5);
    // A cue's first word paints from the window's first frame, holding its jolted pose until the kick back.
    const never = byId(pieces, "headshot:1:w0");
    const onset = exportFrameAtOrAfter(cues[1]!.words[0]!.startMs, 30);
    const frames = exportFrameTimes(never.fromMs, onset, 30).map((t) => evaluatePiece(never, t).x - rest(never));
    expect(frames.at(-1)).toBeCloseTo(-0.22 * 0.2 * 128, 3);
    for (const x of frames.slice(0, -1)) expect(x).toBeCloseTo(0.2 * 128, 3);
    const head = at("headshot:0:w3");
    expect(head.first).toBeCloseTo(-30, 3);
    expect(head.second).toBeCloseTo(0.22 * 30, 3);
  });

  test("the reticle slides in from above at 1.25x and a spin 260 ms before the key word, locks on, squeezes into the hit and springs back", () => {
    const ret = byId(pieces, "headshot:0:w3ret");
    const head = cues[0]!.words[3]!;
    expect(ret.fromMs).toBeCloseTo(head.startMs - 260, 5);
    const start = evaluatePiece(ret, ret.fromMs);
    const lockedAt = ret.fromMs + 260;
    const locked = evaluatePiece(ret, lockedAt);
    expect(start.sx).toBeCloseTo(1.25, 2);
    expect(start.y).toBeLessThan(locked.y - 100);
    expect(start.x).toBeGreaterThan(locked.x);
    expect(start.rz).toBeCloseTo(70, 1);
    expect(locked.rz).toBeCloseTo(0, 1);
    expect(locked.sx).toBeCloseTo(1, 2);
    const hit = byId(pieces, "headshot:0:w3hit");
    expect(hit.fromMs).toBeCloseTo(ret.fromMs + 340, 5);
    expect(evaluatePiece(ret, hit.fromMs).sx).toBeCloseTo(0.86, 2);
    expect(evaluatePiece(ret, hit.fromMs + 100).sx).toBeCloseTo(1, 2);
    // The hit marker holds at least 167 ms of painted frames and pops from 1.35.
    expect(exportFrameTimes(hit.fromMs, hit.toMs, 30).length).toBeGreaterThanOrEqual(5);
    expect(evaluatePiece(hit, hit.fromMs).sx).toBeCloseTo(1.35, 2);
    // The key word shakes 7 px toward the reticle and back on the frames after the hit, then rests.
    const face = byId(pieces, "headshot:0:w3");
    const shake = exportFrameTimes(hit.fromMs, hit.fromMs + 120, 30).map((t) => evaluatePiece(face, t).x - rest(face));
    expect(shake.slice(0, 3)).toEqual([7, -7, 0]);
  });

  test("a cue that opens on its key word starts the reticle with its window and still hits after the word is spoken", () => {
    const ret = byId(pieces, "headshot:2:w0ret");
    const boss = cues[2]!.words[0]!;
    const hit = byId(pieces, "headshot:2:w0hit");
    expect(ret.fromMs).toBeLessThan(boss.startMs);
    expect(ret.fromMs).toBeGreaterThanOrEqual(boss.startMs - 100);
    expect(hit.fromMs).toBeGreaterThan(exportFrameAtOrAfter(boss.startMs, 30));
  });

  test("cues hand over with no blank frame and no overlap at 24/25/30/60 fps", () => {
    for (const fps of [24, 25, 30, 60]) {
      for (const run of [cues, fastRun(0), fastRun(60), realFixtureCues("en")]) {
        const built = headshotProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        const painted = (cue: number) => {
          const frames = new Set<number>();
          for (const piece of built.filter((p) => cueOf(p) === cue)) for (const t of exportFrameTimes(piece.fromMs, piece.toMs, fps)) if (box(piece, t, fakeMeasure)) frames.add(t);
          return [...frames].sort((a, b) => a - b);
        };
        for (const cue of run.slice(0, -1)) {
          const a = painted(cue.index);
          const b = painted(cue.index + 1);
          if (!a.length || !b.length) continue;
          const gap = exportFrameTimes(a.at(-1)! + 1, b[0]!, fps);
          // A pause in speech longer than the reading hold may leave the screen empty; back-to-back cues never blink.
          if (run[cue.index + 1]!.words[0]!.startMs - Math.max(...cue.words.map((w) => w.endMs)) <= 250) expect(gap, `blank frames between cue ${cue.index} and ${cue.index + 1} at ${fps} fps`).toEqual([]);
          expect(b[0]!).toBeGreaterThan(a.at(-1)!);
        }
      }
    }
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

describe("headshot colours", () => {
  test("ink that cannot read on the edge falls back to the style's own colours", () => {
    const { pieces } = build(["aim:b for:m head:h@500"], undefined, { colours: { primary: "#222222", highlight: "#111111", accent: "#0B0D10", shadow: "#000000" } });
    expect((byId(pieces, "headshot:0:w0") as TextPiece).fill).toBe("#FFFFFF");
    expect((byId(pieces, "headshot:0:w2ret") as Extract<Piece, { kind: "shape" }>).fill!.colour).toBe("#FFFFFF");
    expect((byId(pieces, "headshot:0:w2hit") as Extract<Piece, { kind: "shape" }>).fill!.colour).toBe("#FF2B2B");
    const light = build(["aim:b for:m head:h@500"], undefined, { colours: { primary: "#FFFFFF", highlight: "#FF2B2B", accent: "#F0F0F0", shadow: "#000000" } });
    expect((byId(light.pieces, "headshot:0:w0") as TextPiece).stroke!.colour).toBe("#0B0D10");
  });

  test("a middle-grey edge that the default red cannot read on resets the edge, so every drawn pair keeps 3:1", () => {
    for (const colours of [
      { primary: "#FFFFFF", highlight: "#777777", accent: "#777777", shadow: "#000000" },
      { primary: "#FFFFFF", highlight: "#FF2B2B", accent: "#777777", shadow: "#000000" },
      { primary: "#FFFFFF", highlight: "#E8E8E8", accent: "#8A8A8A", shadow: "#000000" },
    ]) {
      const { pieces } = build(["aim:b for:m head:h@500"], undefined, { colours });
      const shape = (id: string) => byId(pieces, id) as Extract<Piece, { kind: "shape" }>;
      const pairs: [string, string][] = [
        [shape("headshot:0:w2hit").fill!.colour, shape("headshot:0:w2hit0").fill!.colour],
        [shape("headshot:0:w2ret").fill!.colour, shape("headshot:0:w2ret0").fill!.colour],
      ];
      for (const face of faces(pieces)) {
        if (face.fillAlpha === 0) {
          const smoke = byId(pieces, `${face.id}in`) as TextPiece;
          pairs.push([face.stroke!.colour, smoke.fill], [face.stroke!.colour, smoke.stroke!.colour]);
        } else pairs.push([face.fill, face.stroke!.colour]);
      }
      for (const [ink, rim] of pairs) expect(captionColourContrast(ink, rim), `${ink} on ${rim} (${JSON.stringify(colours)})`).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
    }
    // White on the grey edge passes, red does not: the edge resets to the style's own and the grey highlight reads on it.
    const { pieces } = build(["aim:b for:m head:h@500"], undefined, { colours: { primary: "#FFFFFF", highlight: "#777777", accent: "#777777", shadow: "#000000" } });
    expect((byId(pieces, "headshot:0:w2hit0") as Extract<Piece, { kind: "shape" }>).fill!.colour).toBe("#0B0D10");
    expect((byId(pieces, "headshot:0:w2hit") as Extract<Piece, { kind: "shape" }>).fill!.colour).toBe("#777777");
  });

  test("a brand colour that reads on the edge is used as it is, and the hollow interior is cut back until the rim reads on it", () => {
    const { pieces } = build(["aim:b for:m head:h@500"], undefined, { colours: { primary: "#9BE7FF", highlight: "#FFD60A", accent: "#0B0D10", shadow: "#000000" } });
    expect((byId(pieces, "headshot:0:w0") as TextPiece).fill).toBe("#9BE7FF");
    expect((byId(pieces, "headshot:0:w2ret") as Extract<Piece, { kind: "shape" }>).fill!.colour).toBe("#9BE7FF");
    expect((byId(pieces, "headshot:0:w2hit") as Extract<Piece, { kind: "shape" }>).fill!.colour).toBe("#FFD60A");
    const smoke = byId(pieces, "headshot:0:w1in") as TextPiece;
    expect(captionColourContrast("#9BE7FF", smoke.fill)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
    const grey = build(["aim:b for:m head:h@500"], undefined, { colours: { primary: "#8A8A8A", highlight: "#FF2B2B", accent: "#0B0D10", shadow: "#000000" } });
    const greySmoke = byId(grey.pieces, "headshot:0:w1in") as TextPiece;
    expect(captionColourContrast((byId(grey.pieces, "headshot:0:w1") as TextPiece).stroke!.colour, greySmoke.fill)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
    for (const face of faces(pieces)) expect(captionColourContrast(face.fillAlpha === 0 ? face.stroke!.colour : face.fill, "#0B0D10")).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
  });
});

describe("headshot frame by frame", () => {
  test("no two words touch and the reticle touches no word on any frame: jolts, slide, lock, hit, shake and hold", () => {
    const fixtures = [
      demoCues(HEADSHOT_DEMO).cues,
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b"]).cues,
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi").cues,
      build(["یہ:m Studio:b 18:b بہت:h@600"], "ur").cues,
      fastRun(60),
    ];
    let checked = 0;
    for (const cues of fixtures) {
      for (const fps of [24, 30, 60]) {
        const pieces = headshotProgram.build(input(cues, { fps })).pieces;
        for (const cue of cues) {
          const own = pieces.filter((piece) => cueOf(piece) === cue.index);
          if (!own.length) continue;
          const from = Math.min(...own.map((piece) => piece.fromMs));
          const to = Math.max(...own.map((piece) => piece.toMs));
          for (const t of exportFrameTimes(from, to, fps)) checked += checkAt(pieces, cue.index, t);
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("a word that paints on one frame keeps its dark edge, and a hollow one its smoked copy as a still word part (24, 25, 30 fps)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100", "go@70", "on:m@70", "we@100 stop:h@120", "one@70 more:m@70 step@80", "yes:h@100", "right@90 now:h@100"];
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = headshotProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        for (const face of faces(built)) {
          if (face.fillAlpha === 0) {
            const copy = built.find((piece) => piece.kind === "text" && piece.text === face.text && cueOf(piece) === cueOf(face) && (piece.id === `${face.id}in` || /l8\d$/.test(piece.id))) as TextPiece | undefined;
            expect(copy, `${face.id} keeps its smoked copy`).toBeDefined();
            expect(copy!.stroke!.colour).toBe("#0B0D10");
          } else {
            expect(face.stroke?.colour).toBe("#0B0D10");
            expect(face.stroke!.widthPx).toBeGreaterThanOrEqual(0.05 * face.sizePx - 1e-6);
          }
        }
      }
    }
  });

  test("long clips and pathological tokens stay within the piece budget and keep all their text", () => {
    const run = fastRun(60);
    const built = headshotProgram.build(input(run, { measure: fakeMeasure })).pieces;
    for (const cue of run) expect(built.filter((piece) => cueOf(piece) === cue.index).length + 2 * faces(built, cue.index).length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
    for (const length of [360, 1080]) {
      const token = "问".repeat(length);
      const huge = build([`${token}:b@2000`, `${token}:h@2000`, "next:b"], "zh");
      for (const cue of [0, 1]) {
        expect(huge.pieces.filter((piece) => cueOf(piece) === cue).length + 2 * faces(huge.pieces, cue).length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
        expect(faces(huge.pieces, cue).length).toBeLessThanOrEqual(8);
        expect(faces(huge.pieces, cue).map((piece) => piece.text).join("")).toBe(token);
      }
    }
    const nine = build(["one:h two:h three:h four:h five:h six:h seven:h eight:h nine:h@400"]);
    expect(nine.pieces.length + 2 * faces(nine.pieces, 0).length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
    checkCue(nine.pieces, nine.cues[0]!);
  });
});

describe("headshot real speech", () => {
  for (const language of ["en", "hi"] as const) {
    test(`${language}: every word readable at 24/25/30/60 fps, and every key-word cue gets its reticle and its hit`, () => {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        expect(unreadableWords("headshot", cues, { fps })).toEqual([]);
        const built = headshotProgram.build(input(cues, { fps, measure: fakeMeasure })).pieces;
        const heroCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero")).map((cue) => cue.index);
        const locked = heroCues.filter((cue) => markers(built, cue, "ret").length === 1);
        const hit = heroCues.filter((cue) => markers(built, cue, "hit").length === 1);
        // The hit marker needs 167 ms of painted frames from the key word's first spoken frame to the cue's end, else it is dropped.
        const roomy = heroCues.filter((cue) => {
          const word = cues[cue]!.words.find((w) => w.role === "hero")!;
          const end = markers(built, cue, "ret")[0]!.toMs;
          return exportFrameTimes(exportFrameAtOrAfter(word.startMs, fps), end, fps).length >= Math.ceil((166 * Math.min(fps, 60)) / 1000);
        });
        // Every drawn hit pops from 1.35 on its first painted frame and is still settling on its second.
        const hits = built.filter((piece) => /:w\d+hit$/.test(piece.id));
        const popped = hits.filter((hitPiece) => {
          const [f0, f1] = exportFrameTimes(hitPiece.fromMs, hitPiece.toMs, fps);
          const s0 = evaluatePiece(hitPiece, f0!).sx;
          const s1 = evaluatePiece(hitPiece, f1!).sx;
          return Math.abs(s0 - 1.35) < 1e-6 && s1 < s0 && s1 > 1;
        });
        console.log(`headshot ${language} ${fps} fps: pops ${popped.length}/${hits.length}`);
        expect(popped.length).toBe(hits.length);
        console.log(`headshot ${language} ${fps} fps: reticle ${locked.length}/${heroCues.length}, hit ${hit.length}/${heroCues.length} (${roomy.length} with 167 ms after the key word)`);
        expect(locked).toEqual(heroCues);
        expect(hit).toEqual(roomy);
      }
    });
  }
});
