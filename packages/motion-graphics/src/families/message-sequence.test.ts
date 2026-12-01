import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece } from "@narriflow/caption-scene";
import { cutGraphemes, motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";

/**
 * message-sequence rules the conformance suite cannot express: the whole exchange (typing pauses
 * included) is the intro, so every track holds still through the reading hold, also compressed to one
 * second; long text keeps all four messages; an empty slot collapses; a right-to-left exchange puts
 * the first message on the right.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "message-sequence");
const LONG = cutGraphemes("Extraordinary editing tips for every creator ".repeat(4), 80);

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 5000): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const ids = (list: readonly Piece[]) => list.map((piece) => piece.id.replace(/^mg:g:/, ""));
/** The slots whose bubble is drawn (the forwarded excerpt draws message 1 as its quote). */
const slots = (list: readonly Piece[]) => [0, 1, 2, 3].filter((slot) => ids(list).some((id) => id === `message:${slot}` || (slot === 0 && id.startsWith("excerpt:0"))));

describe("message-sequence", () => {
  test("seven templates, one per variant", () => {
    expect(TEMPLATES.map((template) => template.variant)).toEqual(TEMPLATES.map((template) => template.id));
    expect(TEMPLATES).toHaveLength(7);
  });

  test("every track and clip holds still from the intro's end to the outro, for sparse exchanges too, also compressed", () => {
    const MESSAGES = ["message1Text", "message2Text", "message3Text", "message4Text"] as const;
    const only = (keep: readonly number[]) => Object.fromEntries(MESSAGES.map((key, index) => [key, keep.includes(index) ? LONG.slice(0, 30) : ""]));
    const pairs = [0, 1, 2, 3].flatMap((a) => [0, 1, 2, 3].filter((b) => b > a).map((b) => [a, b]));
    const fieldSets: Record<string, string>[] = [
      {},
      Object.fromEntries([...MESSAGES, "title", "attachment", "duration", "status"].map((key) => [key, ""])),
      only([]),
      ...[0, 1, 2, 3].map((index) => only([index])),
      ...pairs.map((pair) => only(pair)),
      { message1Text: LONG, message2Text: LONG, message3Text: LONG, message4Text: LONG },
    ];
    const problems: string[] = [];
    for (const toMs of [1000, 1200, 2000, 4000]) {
      const ph = phases(0, toMs, { introMs: 2200, outroMs: 320 });
      const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
      const probes = [ph.introEnd + 0.01, (ph.introEnd + ph.outroStart) / 2, ph.outroStart - 0.01];
      for (const template of TEMPLATES) {
        fieldSets.forEach((fields, setIndex) => {
          for (const piece of pieces(template.id, fields, toMs)) {
            const where = `${template.id} ${toMs}ms set ${setIndex} ${piece.id}`;
            const channels = { ...piece.track, ...Object.fromEntries(Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse").map(([key, frames]) => [`clip.${key}`, frames])) };
            for (const [channel, frames] of Object.entries(channels)) {
              for (const [t] of frames as readonly (readonly [number, unknown])[]) if (inHold(t)) problems.push(`${where} ${channel} key @${t.toFixed(2)}`);
            }
            // Present for the whole hold or not at all: no piece is born or dies inside it.
            if (inHold(piece.fromMs) || inHold(piece.toMs)) problems.push(`${where} window ${piece.fromMs.toFixed(2)}..${piece.toMs.toFixed(2)}`);
            const poses = probes.map((t) => JSON.stringify(evaluatePiece(piece, t)));
            if (poses.some((pose) => pose !== poses[0])) problems.push(`${where} pose changes in the hold`);
          }
        });
      }
    }
    expect(problems).toEqual([]);
  });

  test("long messages keep all four slots; an empty slot collapses", () => {
    for (const template of TEMPLATES) {
      expect(slots(pieces(template.id, { message1Text: LONG, message2Text: LONG, message3Text: LONG, message4Text: LONG }))).toEqual([0, 1, 2, 3]);
      expect(slots(pieces(template.id, { message3Text: "" }))).toEqual([0, 1, 3]);
    }
  });

  test("with no message at all, one bubble holds three still dots", () => {
    for (const template of TEMPLATES.filter((candidate) => candidate.id !== "message-sequence-forwarded-excerpt")) {
      const list = ids(pieces(template.id, { message1Text: "", message2Text: "", message3Text: "", message4Text: "" }));
      expect(list).toContain("message:0:dots");
    }
  });

  test("a right-to-left exchange puts the first message on the right", () => {
    const rtl = { message1Text: "من أين أبدأ؟", message2Text: "اختر فكرة مفيدة", message3Text: "ثم اصنع مقطعا", message4Text: "شكرا" };
    for (const template of TEMPLATES.filter((candidate) => candidate.id !== "message-sequence-forwarded-excerpt")) {
      const first = (list: readonly Piece[]) => list.find((piece) => piece.id === "mg:g:message:0")!;
      // The bubble's pivot is its tail corner: the outer side of its speaker.
      expect(first(pieces(template.id, rtl)).track.x!.at(-1)![1]).toBeGreaterThan(540);
      expect(first(pieces(template.id)).track.x!.at(-1)![1]).toBeLessThan(540);
    }
  });
});
