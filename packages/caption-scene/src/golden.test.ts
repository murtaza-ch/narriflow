import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { CAPTION_SCENE_NAMES, type CaptionSceneName } from "@narriflow/validators";
import { sceneEdgeDemo } from "./demo";
import type { SceneCue } from "./input";
import { buildCaptionScene, captionSceneDemo } from "./registry";
import { sceneInput } from "./test-support";

/**
 * The default-output guard of the Scene Look work (caption-customize spec, T1): every template's built pieces for its demo
 * cues and two edge inputs, hashed. A stored clip without look fields must render exactly as before, so this fixture only
 * changes when a template's design is meant to change. The role tags (`element`, `copy`, `shade`, `ink`) are painter-ignored
 * metadata and are left out of the hash, so tagging a template keeps it green.
 *
 * Regenerate (only for an intended design change): `UPDATE_GOLDEN=1 bun test src/golden.test.ts`.
 */

const FIXTURE = new URL("./__fixtures__/scene-golden.json", import.meta.url).pathname;
const TAGS = new Set(["element", "copy", "shade", "ink"]);

/** The inputs each template is hashed over: its sample, one one-word cue pair, and a long-token cue pair. */
function goldenInputs(name: CaptionSceneName): Record<string, readonly SceneCue[]> {
  return {
    demo: captionSceneDemo(name).cues,
    "one-word": sceneEdgeDemo("one-word").cues,
    "long-word": sceneEdgeDemo("long-word").cues,
  };
}

function sceneGoldenHash(name: CaptionSceneName, cues: readonly SceneCue[]): string {
  const { pieces } = buildCaptionScene(name, sceneInput(cues));
  const json = JSON.stringify(pieces, (key, value) => (TAGS.has(key) ? undefined : value));
  return createHash("sha256").update(json).digest("hex").slice(0, 32);
}

/** Writes the fixture instead of checking it; never implied by a missing or empty fixture, which fails. */
const update = process.env.UPDATE_GOLDEN === "1";
const committed: Record<string, Record<string, string>> = existsSync(FIXTURE) ? (JSON.parse(readFileSync(FIXTURE, "utf8") || "{}") as Record<string, Record<string, string>>) : {};

describe("scene golden output", () => {
  const fresh: Record<string, Record<string, string>> = {};
  for (const name of CAPTION_SCENE_NAMES) {
    test(`${name} builds exactly the committed pieces for its demo and edge inputs`, () => {
      const hashes = Object.fromEntries(Object.entries(goldenInputs(name)).map(([input, cues]) => [input, sceneGoldenHash(name, cues)]));
      fresh[name] = hashes;
      if (!update) {
        expect(committed[name], `${name} has no committed golden hashes (run with UPDATE_GOLDEN=1 for an intended change)`).toBeDefined();
        expect(hashes, `${name} changed its default output`).toEqual(committed[name]!);
      }
    }, 30_000);
  }
  test("the fixture names every template", () => {
    if (update) {
      writeFileSync(FIXTURE, `${JSON.stringify(fresh, null, 2)}\n`);
      return;
    }
    expect(existsSync(FIXTURE), "the golden fixture is missing").toBe(true);
    expect(Object.keys(committed).sort()).toEqual([...CAPTION_SCENE_NAMES].sort());
  });
});
