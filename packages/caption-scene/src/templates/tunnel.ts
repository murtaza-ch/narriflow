import { sceneCueLook } from "../input";
import type { DemoScript } from "../demo";
import { EASES, type Frames, clamp, lerp, prog } from "../ease";
import { sampleFrames } from "../frames";
import type { Piece, PathCmd, TextPiece } from "../scene";
import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { balancedRows } from "../layout";
import { type SceneCapabilities, sceneElements } from "../look";
import { galleryScene, rowsOf } from "./gallery-layout";

/**
 * Tunnel (`samples/templates/m64-tunnel.js`, gallery 5): a cue flies in from deep behind the last one, small, blurred and
 * dim, and snaps into place; words appear as they are spoken and the stack re-centres around what is visible; the key word
 * lands in acid lime with a spring overshoot; the cue leaves by zooming through the camera.
 *
 * Changes from the sample, and why:
 * - **No rushing frames (owner, 2026-11-25).** The three rounded white frames that rush past are gone; nothing box-shaped is
 *   drawn. Their sense of speed is replaced by thin speed streaks that radiate from the vanishing point around the block as
 *   every cue arrives (fatter and brighter at the far end, they accelerate outward), and by short lime speed dashes that
 *   shoot out beside the key word (white beside the last word of a cue with no key word).
 * - **The exit waits for the speech.** The sample starts the zoom 230 ms before the cue's end, so the last word is already
 *   fading while it is spoken. Here it starts once the last word has been readable for 150 ms, and it is the visible part of
 *   the sample's exit only (the sample's zoom to 2.5x happens at opacity 0): a blur-dissolve with a zoom as far as the safe
 *   area allows (at most 1.28x). When the next cue arrives sooner the exit is compressed, then dropped (a hard cut): the
 *   outgoing cue always gives way, so it never covers the incoming words (cue handoff rule).
 * - **The arrival is locked to speech.** The cue's depth fly-in (0.3x to 1x, outExpo) is shortened for fast first words so
 *   the first word is at full size by its spoken end; every word's fade and pop are compressed into its own time.
 * - **Rows come from the words, fitted.** The sample bakes nothing per cue index; sizes are the sample's (104 body, x0.82
 *   minor, x1.42 for a cue with no key word, key word up to 280 fitted to 860) and rows wrap at 760 (balanced); a cue wider
 *   or taller than the safe area shrinks as a whole. A second key word gets its own row like the first.
 * - **Continuous re-centring.** The stack slides to its new centre with a 300 ms outExpo ease as in the sample, but each slide
 *   starts from where the word actually is, so fast speech never jumps.
 * - **Cheap text shadow.** The sample's two drop shadows become one centred black halo (blur and alpha only).
 * - Speed streaks and dashes vary by a hash of the cue (count, angle offset, lengths); every fourth streak of a key-word cue is lime.
 */
export const TUNNEL_DEMO: DemoScript = {
  lines: [
    "most:m people:b quit:b",
    "right:m before:m the:m breakthrough:h@720",
    "so:m keep:b going:b",
    "deeper:h@640 every:b day:b",
    "that's:m how:m you:m win:h@620",
  ],
  options: { rate: 270, cueGap: 150, tail: 850, lead: 380 },
};

const FACE: TextPiece["face"] = "Bricolage Grotesque";

const ELEMENTS = sceneElements([
  { id: "streaks", label: "Speed streaks" },
  { id: "dashes", label: "Speed dashes" },
]);
const { element } = ELEMENTS;

export const TUNNEL_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Text", highlight: "Key word and its streaks", accent: "Speed streaks", shadow: "Text glow" },
};
const SPACING = -0.02;
const BODY = 104;
const HERO_MAX = 280;
const MAX_ROW = 760;
const HERO_ROW = 860;
const SLIDE = 300;
const WORD_LEAD = 70;
const ZOOM_MAX = 1.4;

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A deterministic 0..1 from a cue key and a salt. */
const rand = (key: number, salt: number) => hash(`${key}:${salt}`) / 4294967296;

// \p{M} keeps decomposed (NFD) Latin and Cyrillic text splittable; Devanagari and other complex scripts are excluded by their letters.
const SIMPLE = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}\p{P}\p{S}\p{M}]+$/u;
/** The key word's true landing peak: its scale is lerp(0.45, 1, spring), and the spring overshoots once. */
const HERO_OVERSHOOT = (() => {
  let peak = 1;
  for (let i = 0; i <= 1000; i++) peak = Math.max(peak, EASES.spring(i / 1000));
  return lerp(0.45, 1, peak) + 0.002;
})();
/** A word that would have to shrink below this size (sample px, about two thirds of the body size) breaks over several rows instead. */
const MIN_SIZE = 70;
/** Bricolage's baseline sits this far below the middle of its 1 em line box (the face's ascent and descent, never a renderer's metrics). */
const BASELINE_BELOW_CENTRE = 0.41;

interface Unit {
  readonly word: number;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
  readonly w100: number;
  /** Sample px, fitted to its row. */
  readonly size: number;
}

export const tunnelProgram = galleryScene("tunnel", 1290, (ctx) => {
  const { cue, to } = ctx.window;
  const c = ctx.input.colours;
  const measure = ctx.input.measure;
  const hasHero = cue.words.some((word) => word.role === "hero");
  const body = hasHero ? BODY : BODY * 1.42;
  const safe = ctx.space.safe;
  const margin = 3;
  // The caption band: from 22 % of the canvas above the anchor line to 19 % below it (860 to 1650 of 1920 at the default position).
  const anchorY = ctx.space.y(1290);
  const bandTop = Math.max(safe.y1 + margin, anchorY - (430 * ctx.space.canvas.height) / 1920);
  const bandBottom = Math.min(safe.y2 - margin, anchorY + (360 * ctx.space.canvas.height) / 1920);
  const width100 = cue.words.map((word) => measure(word.text, FACE, 100, SPACING).advance);
  // When each word appears (the stack's slides are timed by these).
  const enters = cue.words.map((word, at) => ctx.enter(word, word.role === "hero" ? 420 : at === 0 ? 600 : 260, WORD_LEAD));
  const steps = enters.map((enter) => enter.from);

  /** The whole layout at text scale `f` (1 = the sample's sizes): units, rows, every visible stack and the block's size. */
  const plan = (f: number) => {
    const gapSample = body * 0.24 * f;
    // Sample-px sizes: key word fitted to 860, the rest to 760, as the sample does. A word that would shrink below
    // MIN_SIZE breaks over rows (never a hyphen: every piece is spoken text).
    const units = cue.words.flatMap((word, wi): Unit[] => {
      const hero = word.role === "hero";
      const natural = (hero ? HERO_MAX : word.role === "minor" ? body * 0.82 : body) * f;
      const rowMax = hero ? HERO_ROW : MAX_ROW;
      const clusters = SIMPLE.test(word.text) ? captionTextClusters(word.text) : [word.text];
      const floor = Math.min(natural, MIN_SIZE);
      const parts = clusters.length > 1 && (rowMax / Math.max(1, width100[wi]!)) * 100 < floor ? Math.min(clusters.length, Math.ceil((floor * width100[wi]!) / (100 * rowMax))) : 1;
      const per = Math.ceil(clusters.length / parts);
      return Array.from({ length: Math.ceil(clusters.length / per) }, (_, part) => {
        const text = parts === 1 ? word.text : clusters.slice(part * per, (part + 1) * per).join("");
        const w100 = parts === 1 ? width100[wi]! : measure(text, FACE, 100, SPACING).advance;
        return { word: wi, part, parts: Math.ceil(clusters.length / per), text, w100, size: Math.min(natural, (rowMax / Math.max(1, w100)) * 100) };
      });
    });
    const widths = units.map((unit) => (unit.w100 * unit.size) / 100);
    // Key words stand alone; the words between them wrap into balanced rows of at most 760.
    const groups: number[][] = [];
    let run: number[] = [];
    const flush = () => {
      for (const row of balancedRows(run.map((at) => widths[at]!), gapSample, MAX_ROW)) groups.push(row.map((k) => run[k]!));
      run = [];
    };
    units.forEach((unit, at) => {
      if (cue.words[unit.word]!.role === "hero" || unit.parts > 1) {
        flush();
        groups.push([at]);
      } else run.push(at);
    });
    flush();

    const { cells, unit: px } = ctx.layout({
      column: HERO_ROW, gap: gapSample, padding: 30, groups,
      words: units.map((unit) => ({ text: unit.text, face: FACE, size: unit.size, spacing: SPACING })),
    });
    const rows = rowsOf(cells);
    const cellAt = new Map(cells.map((cell) => [cell.at, cell]));
    const rowOfUnit = new Map<number, number>();
    rows.forEach((row, r) => { for (const cell of row) rowOfUnit.set(cell.at, r); });
    const rowSize = rows.map((row) => Math.max(...row.map((cell) => cell.size)));
    const gapPx = gapSample * px;
    const pitch = 4 * px * f;
    const metricAt = new Map(cells.map((cell) => {
      const m = measure(cell.text, cell.face, cell.size, cell.spacing);
      return [cell.at, { top: m.inkTop, bottom: m.inkBottom, mid: (m.inkTop + m.inkBottom) / 2, lift: BASELINE_BELOW_CENTRE * cell.size }] as const;
    }));
    // How far a row's ink reaches above and below its centre line (never less than half its size, as the sample's 1 em box).
    // A key word is counted at its landing overshoot, scaled about its ink centre, so a bounce never reaches the next row.
    const reach = rows.map((row, r) => {
      const edges = row.map((cell) => {
        const m = metricAt.get(cell.at)!;
        const s = cue.words[units[cell.at]!.word]!.role === "hero" ? HERO_OVERSHOOT : 1;
        return { top: m.lift + m.mid + (m.top - m.mid) * s, bottom: m.lift + m.mid + (m.bottom - m.mid) * s };
      });
      return { up: Math.max(rowSize[r]! / 2, ...edges.map((edge) => -edge.top)), down: Math.max(rowSize[r]! / 2, ...edges.map((edge) => edge.bottom)) };
    });
    // Rows stack top to bottom in word order. The visible rows re-centre on the anchor as rows arrive, but each stack's top is
    // clamped so that this cue's own rows (and the next row that joins them) stay inside the caption band: a row never
    // starts, or slides, below it, and nothing depends on the previous cue.
    const rowTopRel: number[] = [];
    let stackHeight = -pitch;
    rows.forEach((_, r) => {
      rowTopRel.push(stackHeight + pitch);
      stackHeight += pitch + reach[r]!.up + reach[r]!.down;
    });
    const last = cue.words.length - 1;
    const heightAt = cue.words.map((_, k) => {
      const shown = rows.filter((row) => row.some((cell) => units[cell.at]!.word <= k)).length;
      return shown === 0 ? 0 : rowTopRel[shown - 1]! + reach[shown - 1]!.up + reach[shown - 1]!.down;
    });
    const lowest = bandTop - anchorY;
    const bottom = bandBottom - anchorY;
    // Walk the slides in order. A stack's top is the centred one, held high enough that the next row, which appears where
    // the slide has got to by then, still ends inside the band: solve that against the slide's actual progress.
    const tops: number[] = [];
    let startTop = 0;
    cue.words.forEach((_, k) => {
      const next = heightAt[Math.min(k + 1, last)]!;
      const e = k < last ? EASES.outExpo(prog(steps[k + 1]!, steps[k]!, SLIDE)) : 1;
      const begin = k === 0 ? -heightAt[0]! / 2 : startTop;
      const limit = e > 0.05 ? (bottom - next - (1 - e) * begin) / e : bottom - next;
      const top = clamp(-heightAt[k]! / 2, lowest, Math.max(lowest, k === 0 ? Math.min(limit, bottom - next) : limit));
      tops.push(top);
      startTop = lerp(k === 0 ? top : startTop, top, e);
    });
    // The final stack's centre, relative to the anchor line: every position below is relative to it.
    const centreRel = tops[last]! + stackHeight / 2;
    // The visible stack once word k has appeared, centred sideways on 0: pivot offsets of every unit spoken so far.
    const target = cue.words.map((_, k) => {
      const out = new Map<number, { x: number; y: number }>();
      rows.forEach((full, r) => {
        const row = full.filter((cell) => units[cell.at]!.word <= k);
        if (row.length === 0) return;
        const total = row.reduce((sum, cell) => sum + cell.width, 0) + gapPx * (row.length - 1);
        let x = -total / 2;
        for (const cell of row) {
          const m = metricAt.get(cell.at)!;
          out.set(cell.at, { x: x + cell.width / 2, y: tops[k]! - centreRel + rowTopRel[r]! + reach[r]!.up + m.lift + m.mid });
          x += cell.width + gapPx;
        }
      });
      return out;
    });
    const blockW = Math.max(...rows.map((row) => row.reduce((sum, cell) => sum + cell.width, 0) + gapPx * (row.length - 1)));
    const blockH = stackHeight;
    return { units, cells, px, rows, cellAt, rowOfUnit, rowSize, gapPx, metricAt, target, blockW, blockH, cy: anchorY + centreRel };
  };

  // Fit the stack to the caption band (with the key word's 7 % landing overshoot): a tall cue shrinks as a whole and, with
  // smaller text, wraps into fewer rows, so every word stays readable.
  let fit = 1;
  let P = plan(fit);
  for (let tries = 0; tries < 5 && P.blockH * 1.06 > bandBottom - bandTop; tries++) {
    fit *= Math.max(0.3, ((bandBottom - bandTop) / (P.blockH * 1.06)) * 0.985);
    P = plan(fit);
  }
  const { units, rows, cellAt, rowOfUnit, rowSize, gapPx, metricAt, target, blockW, blockH, cy } = P;
  const u = P.px * fit;
  const final = target[cue.words.length - 1]!;
  const cx = clamp(ctx.space.x(540), safe.x1 + margin + blockW / 2, Math.max(safe.x1 + margin + blockW / 2, safe.x2 - margin - blockW / 2));
  // The exit zoom grows about the block centre, as far as the safe area allows: nothing else is on screen while the cue leaves.
  const zoom = clamp(Math.min((safe.x2 - safe.x1 - 2 * margin) / blockW, (safe.y2 - margin - cy) / (blockH / 2), (cy - safe.y1 - margin) / (blockH / 2)) * 0.985, 1, ZOOM_MAX);

  // When each word appears, and where it slides from. Everything already shown slides by one displacement, and a word that
  // arrives starts that same displacement away from its final place, so words never move relative to one another within a
  // row: nothing arriving overlaps a word already readable. Each slide starts from where the word actually is.
  const startPos: Map<number, { x: number; y: number }>[] = [];
  cue.words.forEach((_, k) => {
    const out = new Map<number, { x: number; y: number }>();
    const old: number[] = [];
    if (k > 0) {
      const e = EASES.outExpo(prog(steps[k]!, steps[k - 1]!, SLIDE));
      for (const [i] of target[k - 1]!) {
        const before = startPos[k - 1]!.get(i)!;
        const was = target[k - 1]!.get(i)!;
        out.set(i, { x: lerp(before.x, was.x, e), y: lerp(before.y, was.y, e) });
        old.push(i);
      }
    }
    for (const [i, at] of target[k]!) {
      if (out.has(i)) continue;
      const ref = old.find((j) => rowOfUnit.get(j) === rowOfUnit.get(i)) ?? old[0];
      if (ref === undefined) out.set(i, at);
      else {
        const sameRow = rowOfUnit.get(ref) === rowOfUnit.get(i);
        out.set(i, { x: sameRow ? at.x - target[k]!.get(ref)!.x + out.get(ref)!.x : at.x, y: at.y - target[k]!.get(ref)!.y + out.get(ref)!.y });
      }
    }
    startPos.push(out);
  });
  const position = (i: number, t: number) => {
    const first = units[i]!.word;
    let k = first;
    for (let s = first; s < steps.length; s++) if (t >= steps[s]!) k = s;
    const from = startPos[k]!.get(i)!;
    const to2 = target[k]!.get(i)!;
    const e = EASES.outExpo(prog(t, steps[k]!, SLIDE));
    return { x: lerp(from.x, to2.x, e), y: lerp(from.y, to2.y, e) };
  };

  // The cue's depth: arrives from far behind (0.3x, blurred) and, when there is room, leaves through the camera.
  // Entrances are timed from each word's lead (70 ms before it) even when the window opens later (a cue on the previous one's end):
  // such a word joins its pop, fade and the cue's arrival part-way, sharp and solid enough to read on its first painted frame.
  const first = enters[0]!;
  const arriveAt = Math.min(first.from, cue.words[0]!.startMs - WORD_LEAD) - WORD_LEAD;
  const arriveFor = clamp(2 * (first.settled - arriveAt), 134, 600);
  const arrive = (t: number) => EASES.outExpo(prog(t, arriveAt, arriveFor));
  const exitFor = Math.max(1, to - ctx.exitAt);
  const leave = (t: number) => (ctx.exit ? prog(t, ctx.exitAt, exitFor) : 0);
  const depth = (t: number) => lerp(0.3, 1, arrive(t)) * (1 + (zoom - 1) * EASES.out(leave(t)));
  const fade = (t: number) => 1 - leave(t) ** 1.4;

  const pieces: Piece[] = [];
  for (const [at, unit] of units.entries()) {
    const word = cue.words[unit.word]!;
    const cell = cellAt.get(at)!;
    const m = metricAt.get(at)!;
    const hero = word.role === "hero";
    const { from, settled } = enters[unit.word]!;
    const motionFrom = Math.min(from, word.startMs - WORD_LEAD);
    const room = Math.max(1, settled - motionFrom);
    const ramp = Math.min(hero ? 105 : 65, room);
    const popFor = hero ? clamp(room / 0.15, 100, 420) : clamp(2 * room, 100, 260);
    const pop = (t: number) => prog(t, motionFrom, popFor);
    const scaleOf = (t: number) => (hero ? lerp(0.45, 1, EASES.spring(pop(t))) : lerp(0.86, 1, EASES.outExpo(pop(t)))) * depth(t);
    const opacity = (t: number) => lerp(0.3, 1, clamp(prog(t, motionFrom, ramp))) * fade(t);
    const blur = (t: number) => Math.hypot((1 - EASES.outExpo(pop(t))) * (hero ? 10 : 5), (1 - arrive(t)) * 16, 6 * leave(t) ** 1.4) * u;
    const edges = [from, motionFrom + ramp, motionFrom + popFor, motionFrom + popFor * 0.3, arriveAt, arriveAt + arriveFor, ctx.exitAt, to, ...steps, ...steps.map((s) => s + SLIDE)];
    const frames = (fn: (t: number) => number, tolerance: number) => sampleFrames(fn, edges, tolerance, { range: [from, Math.max(to, from + 1)], simplify: true });
    const x = (t: number) => cx + position(at, t).x * depth(t);
    const y = (t: number) => cy + position(at, t).y * depth(t);
    const scale = frames(scaleOf, 0.006);
    const piece = ctx.face(cell, from, hero ? c.highlight : c.primary, {
      x: frames(x, 0.5), y: frames(y, 0.5), sx: scale, sy: scale, o: frames(opacity, 0.02), blur: frames(blur, 0.25),
    });
    piece.id = `${ctx.id}:w${unit.word}${unit.parts > 1 ? `l${unit.part}` : ""}`;
    piece.origin = { dx: 0, dy: m.mid };
    piece.shadows = [{ dx: 0, dy: 0, blur: 9 * u, colour: c.shadow, alpha: 0.6 }];
    pieces.push(piece);
  }

  // Beat 1, every cue: speed streaks radiate from the vanishing point around the block as the cue arrives.
  const key = hash(`${sceneCueLook(cue)}:${cue.words.map((word) => word.text).join(" ")}`);
  const streakFrom = first.from;
  const streakFor = Math.min(380, to - streakFrom);
  const count = 10 + (key & 1);
  const offset = (rand(key, 1) * Math.PI * 2) / count;
  for (let j = 0; j < count; j++) {
    const angle = offset + (j + (rand(key, 10 + j) - 0.5) * 0.5) * ((Math.PI * 2) / count);
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const inBlock = Math.min(Math.abs(dx) < 1e-6 ? Infinity : blockW / 2 / Math.abs(dx), Math.abs(dy) < 1e-6 ? Infinity : blockH / 2 / Math.abs(dy));
    const r0 = inBlock * 1.1 + 36 * u + rand(key, 30 + j) * 30 * u;
    const edge = 8 * u;
    const reach = Math.min(
      dx > 0 ? (safe.x2 - edge - cx) / dx : dx < 0 ? (safe.x1 + edge - cx) / dx : Infinity,
      dy > 0 ? (safe.y2 - edge - cy) / dy : dy < 0 ? (safe.y1 + edge - cy) / dy : Infinity,
    );
    const length = (56 + rand(key, 50 + j) * 64) * u;
    const travel = Math.min((100 + rand(key, 70 + j) * 90) * u, reach - r0 - length);
    if (streakFor < 67 || travel < 40 * u) continue;
    const thick = (3.2 + rand(key, 90 + j) * 2) * u;
    const lime = hasHero && j % 4 === 3;
    const path: PathCmd[] = [["M", 0, thick * 0.4], ["L", length, 0], ["L", length, thick], ["L", 0, thick * 0.6], ["Z"]];
    // Few keyframes with named eases: a streak is the cheapest piece of the cue to draw and to evaluate.
    const end = streakFrom + streakFor;
    const shape = ctx.shape(`streak${j}`, streakFrom, path, {
      x: [[streakFrom, cx + dx * r0], [end, cx + dx * (r0 + travel), "in"]],
      y: [[streakFrom, cy + dy * r0], [end, cy + dy * (r0 + travel), "in"]],
      sx: [[streakFrom, 0.3], [streakFrom + streakFor * 0.6, 1, "out"], [end, 1]], sy: [[streakFrom, 1]], rz: [[streakFrom, (angle * 180) / Math.PI]],
      o: [[streakFrom, 0], [streakFrom + streakFor * 0.2, 1, "out"], [streakFrom + streakFor * 0.45, 1], [end, 0, "in"]],
    }, lime ? c.highlight : c.accent);
    pieces.push({ ...shape, element: element("streaks"), toMs: streakFrom + streakFor, origin: { dx: 0, dy: thick / 2 }, fill: { colour: lime ? c.highlight : c.accent, alpha: 0.55 } });
  }

  // Beat 2, every cue: speed dashes shoot out beside the key word (or the last word of a cue without one). A row that fills
  // the width leaves no room beside it, so its dashes shoot out above and below the block instead, inside the band.
  const dashWord = hasHero ? cue.words.findIndex((word) => word.role === "hero") : cue.words.length - 1;
  const dashUnit = units.map((unit) => unit.word).lastIndexOf(dashWord);
  const dashRow = rows[rowOfUnit.get(dashUnit)!]!;
  const rowW = dashRow.reduce((sum, cell) => sum + cell.width, 0) + gapPx * (dashRow.length - 1);
  const dashEnter = enters[dashWord]!;
  const dashFrom = Math.min(Math.max(dashEnter.from, cue.words[dashWord]!.startMs - 20), Math.max(dashEnter.from, to - 100));
  const dashFor = Math.min(300, to - dashFrom);
  const dashSize = rowSize[rowOfUnit.get(dashUnit)!]!;
  const dashY = cy + final.get(dashUnit)!.y - metricAt.get(dashUnit)!.mid;
  const dashPad = Math.max(rowW * 0.035, 8 * u) + 18 * u;
  const colour = hasHero ? c.highlight : c.primary;
  const thick = Math.max(4 * u, dashSize * 0.03);
  const dash = (id: string, x: number, y: number, length: number, side: number, along: "x" | "y", travel: number, delay: number) => {
    const path: PathCmd[] = [["M", 0, 0], ["L", length, 0], ["L", length, thick], ["L", 0, thick], ["Z"]];
    const end = dashFrom + dashFor;
    const start = dashFrom + delay * dashFor;
    const span = end - start;
    const held = (value: number): Frames => (start > dashFrom ? [[dashFrom, value], [start, value]] : [[dashFrom, value]]);
    const origin = along === "x" ? x : y;
    const move: Frames = [...held(origin), [end, origin + side * travel, "out"]];
    const shape = ctx.shape(id, dashFrom, path, {
      x: along === "x" ? move : [[dashFrom, x]], y: along === "y" ? move : [[dashFrom, y]],
      sx: [...held(0.25), [start + span * 0.6, 1, "out"], [end, 1]],
      o: [...held(0), [start + span * 0.15, 1, "out"], [start + span * 0.4, 1], [end, 0, "in"]],
    }, colour);
    pieces.push({ ...shape, element: element("dashes"), toMs: dashFrom + dashFor, fill: { colour, alpha: hasHero ? 0.95 : 0.6 }, origin: { dx: side > 0 || along === "y" ? 0 : length, dy: thick / 2 } });
  };
  if (dashFor >= 67) {
    let beside = 0;
    for (const side of [-1, 1]) {
      const edge = cx + side * (rowW / 2 + dashPad);
      const room = side > 0 ? safe.x2 - 6 * u - edge : edge - (safe.x1 + 6 * u);
      const length = Math.min((70 + rand(key, 200) * 50) * u, room * 0.55);
      const travel = Math.min((50 + rand(key, 201) * 40) * u, room - length);
      if (length < 24 * u || travel < 16 * u) continue;
      beside++;
      for (const [n, lift] of [-1, 1].entries()) dash(`dash${side > 0 ? "r" : "l"}${n}`, edge, dashY + lift * dashSize * 0.2, length, side, "x", travel, n * 0.12);
    }
    if (beside === 0) {
      // Above the block and below it, centred, inside the band: two short dashes each way when there is room.
      for (const side of [-1, 1]) {
        const start = side < 0 ? cy - blockH / 2 - 14 * u - thick : cy + blockH / 2 + 14 * u;
        const room = side < 0 ? start - (bandTop + 4 * u) : bandBottom - 4 * u - start - thick;
        const travel = Math.min((26 + rand(key, 202) * 22) * u, room);
        if (travel < 10 * u) continue;
        const length = Math.min((60 + rand(key, 203) * 40) * u, blockW * 0.4);
        for (const [n, lift] of [-1, 1].entries()) dash(`dash${side < 0 ? "t" : "b"}${n}`, cx + lift * length * 0.6 - length / 2, start + thick / 2, length, side, "y", travel, n * 0.12);
      }
    }
  }
  return pieces;
});
