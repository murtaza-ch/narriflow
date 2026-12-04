import { describe, expect, test } from "bun:test";
import type { SceneCue } from "./input";
import { buildSceneProgram, captionSceneDemo } from "./registry";
import { type Box, pieceBounds } from "./scene";
import { fakeMeasure, sceneInput } from "./test-support";
import type { CaptionSceneName } from "@narriflow/validators";

const BASE = { xPct: 50, yPct: 67.19 };
const SEAM = { xPct: 50, yPct: 50 };

/**
 * A template whose card, glass or paper holds a run of cues must not run it across an anchor change: the scene is merged from
 * builds at each anchor, taking a piece from the build of the cue its id names. A shared piece that names the run's first cue
 * would stay at that cue's anchor while the words after the change moved (Index's card sat 330 px from its words).
 */
const HOLDERS: readonly (readonly [CaptionSceneName, RegExp])[] = [
  ["index", /^index:\d+:card:b$/],
  ["receipt", /^receipt:\d+:paper$/],
  ["handheld", /^handheld:\d+:lcdcase$/],
];

for (const [name, holder] of HOLDERS) {
  describe(`${name}: the piece that holds a run of cues, over cues at two anchors`, () => {
    const { cues: demo } = captionSceneDemo(name);
    const build = (cues: readonly SceneCue[]) => buildSceneProgram(name, sceneInput(cues, { anchor: BASE }));
    // Cue 0 at the target's anchor and every later cue at the seam: the case where one run would span both.
    const merged = build(demo.map((cue, at) => ({ ...cue, anchor: at === 0 ? BASE : SEAM })));

    /** The boxes of the words of `cue` at `t` and of the live holders at `t`. */
    const at = (cue: number, t: number) => {
      const words: Box[] = [];
      const holders: Box[] = [];
      for (const piece of merged.pieces) {
        const box = pieceBounds(piece, t, fakeMeasure);
        if (!box) continue;
        if (piece.kind === "text" && piece.id.startsWith(`${name}:${cue}:w`)) words.push(box);
        if (holder.test(piece.id.replace(/@\d+$/, ""))) holders.push(box);
      }
      return { words, holders };
    };

    test("every cue's words sit on the holder that is drawn with them", () => {
      expect(demo.length).toBeGreaterThanOrEqual(3);
      for (const [cue, spoken] of demo.entries()) {
        const t = (spoken.words[0]!.startMs + spoken.words[spoken.words.length - 1]!.endMs) / 2;
        const { words, holders } = at(cue, t);
        expect(words.length).toBeGreaterThan(0);
        for (const word of words) {
          const centre = { x: (word.x1 + word.x2) / 2, y: (word.y1 + word.y2) / 2 };
          expect(holders.some((box) => box.x1 <= centre.x && centre.x <= box.x2 && box.y1 <= centre.y && centre.y <= box.y2)).toBe(true);
        }
      }
    });
  });
}

describe("Index's card after an anchor change", () => {
  test("it follows the words to the seam (Sol's reproduction: t=2724 ms)", () => {
    const { cues: demo } = captionSceneDemo("index");
    const cues = demo.map((cue, at) => ({ ...cue, anchor: at === 0 ? BASE : SEAM }));
    const scene = buildSceneProgram("index", sceneInput(cues, { anchor: BASE }));
    const t = 2724;
    const card = scene.pieces.find((piece) => /^index:\d+:card:a(@\d+)?$/.test(piece.id) && pieceBounds(piece, t, fakeMeasure));
    const word = scene.pieces.find((piece) => piece.id === "index:1:w0");
    expect(card).toBeDefined();
    const [cardBox, wordBox] = [pieceBounds(card!, t, fakeMeasure)!, pieceBounds(word!, t, fakeMeasure)!];
    expect(Math.abs((cardBox.y1 + cardBox.y2) / 2 - (wordBox.y1 + wordBox.y2) / 2)).toBeLessThan(120);
  });
});
