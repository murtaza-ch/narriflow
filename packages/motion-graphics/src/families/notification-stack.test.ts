import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece } from "@narriflow/caption-scene";
import { cutGraphemes, motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { NOTIFICATION_STACK_TIMING } from "./notification-stack";

/**
 * notification-stack rules the conformance suite cannot state: every arrival, push, unfold, pop and
 * text fade finishes inside the intro, so every track, clip and window holds still through the reading
 * hold, for every sparse field set (all blank, each single slot, gaps such as rows 1 + 3) and also
 * compressed to one second; an empty row collapses while a fully empty stack keeps three skeleton rows;
 * right-to-left text mirrors the layout.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });

const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "notification-stack");
const SLOTS = ["Sender", "Body", "Meta"] as const;
const KEYS = [1, 2, 3].flatMap((n) => SLOTS.map((slot) => `message${n}${slot}`));
const BLANK: Record<string, string> = Object.fromEntries([...KEYS, "title"].map((key) => [key, ""]));
const LONG = cutGraphemes("Extraordinary editing tips for every creator ".repeat(4), 90);
const UPLOAD = { kind: "visual_asset" as const, id: "00000000-0000-4000-8000-000000000001", fingerprint: "ab".repeat(32) };

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 5000, measureWith: Measure = measure, canvas = { width: 1080, height: 1920 }, images: Record<string, typeof UPLOAD> = {}): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images, fonts: {}, colours: {} },
    { canvas, measure: measureWith, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const local = (piece: Piece) => piece.id.replace(/^mg:g:/, "");
/** Rows 1..3 present in `keep`, each with every text slot filled; everything else blank. */
const rows = (keep: readonly number[], extra: Record<string, string> = {}) => ({
  ...BLANK,
  ...Object.fromEntries(keep.flatMap((n) => [[`message${n}Sender`, `Person ${n}`], [`message${n}Body`, `Message number ${n}`], [`message${n}Meta`, `${n}m`]])),
  ...extra,
});

describe("notification-stack", () => {
  test("three templates, one per variant, each with its timing", () => {
    expect(TEMPLATES.map((template) => template.variant)).toEqual(TEMPLATES.map((template) => template.id));
    expect(TEMPLATES).toHaveLength(3);
    for (const template of TEMPLATES) expect(NOTIFICATION_STACK_TIMING[template.id]).toBeDefined();
  });

  test("every track, clip and window holds still from the intro's end to the outro, for sparse fields too, also compressed", () => {
    const singles = KEYS.map((key) => ({ ...BLANK, [key]: "Only this" }));
    const fieldSets: Record<string, string>[] = [
      {},
      BLANK,
      { ...BLANK, title: "Just a title" },
      ...singles,
      rows([1]),
      rows([2]),
      rows([3]),
      rows([1, 3]),
      rows([2, 3]),
      rows([1, 2]),
      rows([1, 2, 3], { message1Body: LONG, message2Body: LONG, message3Body: LONG }),
      { ...BLANK, message1Body: LONG, message2Meta: "Now" },
    ];
    const problems: string[] = [];
    for (const toMs of [1000, 1400, 4000]) {
      for (const template of TEMPLATES) {
        const ph = phases(0, toMs, NOTIFICATION_STACK_TIMING[template.id]!);
        const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
        const probes = [ph.introEnd + 0.01, (ph.introEnd + ph.outroStart) / 2, ph.outroStart - 0.01];
        fieldSets.forEach((fields, setIndex) => {
          for (const piece of pieces(template.id, fields, toMs)) {
            const where = `${template.id} ${toMs}ms set ${setIndex} ${local(piece)}`;
            const channels = { ...piece.track, ...Object.fromEntries(Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse").map(([key, frames]) => [`clip.${key}`, frames])) };
            for (const [channel, frames] of Object.entries(channels)) {
              for (const [t] of frames as readonly (readonly [number, unknown])[]) if (inHold(t)) problems.push(`${where} ${channel} key @${t.toFixed(2)}`);
            }
            if (inHold(piece.fromMs) || inHold(piece.toMs)) problems.push(`${where} window ${piece.fromMs.toFixed(2)}..${piece.toMs.toFixed(2)}`);
            const poses = probes.map((t) => JSON.stringify(evaluatePiece(piece, t)));
            if (poses.some((pose) => pose !== poses[0])) problems.push(`${where} pose changes in the hold`);
            // Every piece that shows in the hold is fully settled: no half-faded text or shape.
            const o = evaluatePiece(piece, probes[1]!).o;
            if (o > 0.002 && o < 0.999) problems.push(`${where} opacity ${o.toFixed(3)} in the hold`);
          }
        });
      }
    }
    expect(problems).toEqual([]);
  });

  test("an empty row collapses; an empty stack keeps three skeleton rows (the hook: a dotted bubble and two); an uploaded avatar alone keeps its row", () => {
    for (const template of TEMPLATES) {
      const ids = (fields: Record<string, string>, images = {}) => pieces(template.id, fields, 5000, measure, undefined, images).map(local);
      const texts = (fields: Record<string, string>) => pieces(template.id, fields).filter((piece) => piece.kind === "text").map((piece) => (piece as { text: string }).text);
      const twoRows = texts(rows([1, 3]));
      expect([template.id, twoRows.some((text) => text.includes("Person 2") || text.includes("number 2"))]).toEqual([template.id, false]);
      expect([template.id, twoRows.some((text) => text.includes("number 3"))]).toEqual([template.id, true]);
      // The speech hook's empty lead is its bubble holding three still dots, above two skeleton comments.
      const hook = template.id === "notification-stack-comment-speech-hook";
      expect([template.id, ids(BLANK).filter((id) => id.endsWith(":skeleton")).length]).toEqual([template.id, hook ? 2 : 3]);
      if (hook) expect(ids(BLANK)).toContain("hook:dots");
      expect([template.id, ids(rows([1])).some((id) => id.endsWith(":skeleton"))]).toEqual([template.id, false]);
      const withAvatar = pieces(template.id, rows([1]), 5000, measure, undefined, { avatar3: UPLOAD });
      expect([template.id, withAvatar.some((piece) => piece.kind === "image" && piece.slot === "avatar3")]).toEqual([template.id, true]);
    }
  });

  test("right-to-left text puts the avatars on the right", () => {
    const rtl = { title: "رسائل جديدة", message1Sender: "سارة", message1Body: "كيف صنعت هذا؟", message2Sender: "مايا", message2Body: "ابدأ بفكرة واضحة", message3Sender: "سام", message3Body: "سأحفظ هذا" };
    for (const template of TEMPLATES) {
      const avatarX = (fields: Record<string, string>) => {
        const avatar = pieces(template.id, fields).find((piece) => /avatar$/.test(local(piece)) && piece.kind === "shape")!;
        return avatar.track.x!.at(-1)![1];
      };
      expect([template.id, avatarX(rtl) > 540]).toEqual([template.id, true]);
      expect([template.id, avatarX({}) < 540]).toEqual([template.id, true]);
    }
  });
});
