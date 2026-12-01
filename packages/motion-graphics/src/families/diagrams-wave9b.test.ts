import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { DRAWN_PATH_MAX_CHUNKS, phases } from "../kit";
import { DECISION_FORK_TIMING } from "./decision-fork";
import { FEEDBACK_LOOP_TIMING } from "./feedback-loop";
import { HIERARCHY_TREE_TIMING } from "./hierarchy-tree";
import { OVERLAP_VENN_TIMING } from "./overlap-venn";

/**
 * overlap-venn, decision-fork, feedback-loop and hierarchy-tree rules the conformance suite cannot
 * state (families-2.md §C): every track, clip and window holds still from the intro's end to the
 * outro for sparse and long fields at one second and the default duration; the rest box stays within
 * the diagram budget of 860u × 760u on every aspect; every drawn connector is cut into at most 24
 * chunks; the optional title, centre and third child appear only when filled.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const ASPECTS = [
  { width: 1080, height: 1920 },
  { width: 1080, height: 1080 },
  { width: 1920, height: 1080 },
] as const;
const LONG = "Extraordinary editing tips for every creator who posts daily";

const FAMILIES = {
  "overlap-venn": { timing: OVERLAP_VENN_TIMING, keys: ["title", "left", "right", "both"] },
  "decision-fork": { timing: DECISION_FORK_TIMING, keys: ["title", "question", "yesLabel", "yesOutcome", "noLabel", "noOutcome"] },
  "feedback-loop": { timing: FEEDBACK_LOOP_TIMING, keys: ["title", "step1", "step2", "step3", "center"] },
  "hierarchy-tree": { timing: HIERARCHY_TREE_TIMING, keys: ["title", "parent", "child1", "child2", "child3"] },
} as const;

type Family = keyof typeof FAMILIES;

function build(templateId: string, fields: Record<string, string> = {}, toMs = 6000, canvas: { width: number; height: number } = ASPECTS[0]) {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 45, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result;
}

const local = (piece: Piece) => piece.id.slice("mg:g:".length);

/** Sparse and long field sets: all blank, each single field, gaps, and every field at its maximum. */
function fieldSets(keys: readonly string[]): Record<string, string>[] {
  const blank = Object.fromEntries(keys.map((key) => [key, ""]));
  return [
    {},
    blank,
    ...keys.map((key) => ({ ...blank, [key]: "Changed" })),
    { ...blank, [keys[1]!]: "First", [keys[3]!]: "Third" },
    Object.fromEntries(keys.map((key) => [key, LONG.slice(0, key === "title" ? 40 : 24)])),
    Object.fromEntries(keys.map((key) => [key, "مرحبا بكم"])),
  ];
}

for (const [family, spec] of Object.entries(FAMILIES) as [Family, (typeof FAMILIES)[Family]][]) {
  const templates = motionGraphicTemplates.filter((template) => template.family === family);

  describe(`${family} programs`, () => {
    test("has its three templates", () => {
      expect(templates.length).toBe(3);
    });

    test("every track, clip and window holds still from the intro's end to the outro, sparse and long, at one second and six", () => {
      for (const toMs of [1000, 6000]) {
        const ph = phases(0, toMs, spec.timing);
        const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
        for (const template of templates) {
          for (const fields of fieldSets(spec.keys)) {
            for (const piece of build(template.id, fields, toMs).pieces) {
              const channels = [...Object.entries(piece.track), ...Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse")];
              for (const [channel, frames] of channels) {
                expect((frames as readonly (readonly [number, unknown])[]).filter(([t]) => inHold(t)).map(([t]) => `${template.id} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
              }
              expect([template.id, piece.id, inHold(piece.fromMs) || inHold(piece.toMs)]).toEqual([template.id, piece.id, false]);
            }
          }
        }
      }
    });

    test("the rest box stays within 860u × 760u on every aspect, long fields included", () => {
      for (const template of templates) {
        for (const canvas of ASPECTS) {
          const u = Math.min(canvas.width, canvas.height) / 1080;
          for (const fields of fieldSets(spec.keys)) {
            const { box } = build(template.id, fields, 6000, canvas);
            const size = [Math.round((box.x2 - box.x1) / u), Math.round((box.y2 - box.y1) / u)];
            expect([template.id, canvas.width, size[0]! <= 860, size[1]! <= 760]).toEqual([template.id, canvas.width, true, true]);
          }
        }
      }
    });

    test("every drawn connector has at most 24 chunks", () => {
      for (const template of templates) {
        const counts = new Map<string, number>();
        for (const piece of build(template.id).pieces) {
          const match = /^(.+):\d+$/u.exec(local(piece));
          if (match && piece.kind === "shape" && piece.stroke && !piece.fill) counts.set(match[1]!, (counts.get(match[1]!) ?? 0) + 1);
        }
        for (const [path, count] of counts) expect([template.id, path, count <= DRAWN_PATH_MAX_CHUNKS]).toEqual([template.id, path, true]);
      }
    });

    test("the optional title appears only when filled", () => {
      for (const template of templates) {
        expect([template.id, build(template.id).pieces.some((piece) => local(piece) === "title")]).toEqual([template.id, false]);
        expect([template.id, build(template.id, { title: "How it fits" }).pieces.some((piece) => local(piece).startsWith("title:text"))]).toEqual([template.id, true]);
      }
    });
  });
}

describe("diagram optional slots", () => {
  test("feedback-loop draws its centre only when filled", () => {
    for (const template of motionGraphicTemplates.filter((candidate) => candidate.family === "feedback-loop")) {
      const ids = (fields: Record<string, string>) => build(template.id, fields).pieces.map(local);
      expect([template.id, ids({}).some((id) => id.startsWith("centre") || id.startsWith("hub"))]).toEqual([template.id, false]);
      expect([template.id, ids({ center: "Repeat" }).some((id) => id === "centre:text:0" || id === "hub:text:0")]).toEqual([template.id, true]);
    }
  });

  test("hierarchy-tree balances two children when the third is blank and draws three when filled", () => {
    for (const template of motionGraphicTemplates.filter((candidate) => candidate.family === "hierarchy-tree")) {
      const ids = (fields: Record<string, string>) => build(template.id, fields).pieces.map(local);
      expect([template.id, ids({}).includes("child3")]).toEqual([template.id, false]);
      expect([template.id, ids({ child3: "Payoff" }).includes("child3")]).toEqual([template.id, true]);
      // The required children keep their cards when blank.
      expect([template.id, ids({ child1: "", child2: "" }).includes("child2")]).toEqual([template.id, true]);
    }
  });

  test("decision-fork drops a blank branch label's chip and keeps its outcome card", () => {
    for (const template of motionGraphicTemplates.filter((candidate) => candidate.family === "decision-fork")) {
      const ids = build(template.id, { noLabel: "" }).pieces.map(local);
      expect([template.id, ids.includes("label2"), ids.includes("label1"), ids.includes("outcome2")]).toEqual([template.id, false, true, true]);
    }
  });
});
