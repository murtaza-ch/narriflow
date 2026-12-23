import { expect, test } from "bun:test";
import { EDITOR_PACKAGE_MAX_PIECES } from "@narriflow/validators";
import { compileCompositionPlanVisualLayers } from "../composition-ffmpeg-adapter";
import { cutClip, everyLayer, plainClip, TARGET } from "./editor-package.fixtures";
import { buildEditorPackageManifest, captionFrameRanges, manifestMediaPaths, packTracks, pictureLayers, planWithLayers, sourceWindow } from "./manifest";

const range = (startFrame: number, endFrame: number) => ({ startFrame, endFrame });

test("a layer goes above every earlier layer it overlaps, and touching layers share a track", () => {
  expect(packTracks([range(0, 30), range(30, 60), range(10, 40), range(35, 50), range(60, 70)])).toEqual([0, 0, 1, 2, 0]);
  expect(packTracks([])).toEqual([]);
});

test("every layer kind goes to the picture or to its own files", () => {
  const { manifest, target } = everyLayer();
  const counts = Object.groupBy(manifest.pieces, (piece) => piece.kind);
  const layers = Object.groupBy(target.visualLayers, (layer) => layer.kind);
  expect(pictureLayers(target).map((layer) => layer.kind)).toEqual(["picture_effects", ...Array(layers["media-overlay"]!.length).fill("media-overlay"), "picture_covers"]);
  expect(counts.text).toHaveLength(layers.text!.length);
  expect(counts.graphic).toHaveLength(layers.motion_graphic!.length);
  expect(counts.caption).toHaveLength(layers.caption!.length);
  expect(counts.logo?.map((piece) => [piece.path, piece.startFrame, piece.frames])).toEqual([["media/logo.mov", 0, manifest.frames]]);
  expect(counts.fade?.map((piece) => [piece.path, piece.name, piece.startFrame, piece.frames])).toEqual([["media/fades/001.mov", "Fade out", 345, 15]]);
  // Nothing the target draws is left out: the rest is the output treatment, which draws nothing here.
  expect(Object.keys(layers).sort()).toEqual(["caption", "logo", "media-overlay", "motion_graphic", "output-treatment", "picture_covers", "picture_effects", "text"]);
  expect(new Set(manifestMediaPaths(manifest)).size).toBe(manifest.pieces.length + 5);
  expect(counts.graphic![0]!.name).toBe("Tweet card photo");
});

test("a clip whose only effect is a fade keeps the frame clock the fade put on its picture", () => {
  const { plan, target } = everyLayer();
  const covers = target.visualLayers.filter((layer) => layer.kind === "picture_covers");
  const draw = (layers: Parameters<typeof planWithLayers>[2]) => compileCompositionPlanVisualLayers({ plan: planWithLayers(plan, TARGET, layers), targetId: TARGET, inputLabel: "[in]", outputLabel: "[out]", fps: { numerator: 30, denominator: 1 } }).filterParts;
  expect(draw(covers)[0]).toStartWith("[in]fps=30");
  expect(draw(pictureLayers({ ...target, visualLayers: covers }))).toEqual(["[in]fps=30[out]"]);
});

test("pieces start and end on whole frames inside the picture, and captions never overlap", () => {
  for (const { manifest } of [everyLayer(), cutClip()]) {
    for (const piece of manifest.pieces) {
      expect([piece.startFrame, piece.frames].every(Number.isInteger)).toBe(true);
      expect(piece.frames).toBeGreaterThan(0);
      expect(piece.startFrame + piece.frames).toBeLessThanOrEqual(manifest.frames);
    }
    const captions = manifest.pieces.filter((piece) => piece.kind === "caption");
    expect(captions.length).toBeGreaterThan(0);
    expect(captions.every((piece) => piece.track === 0)).toBe(true);
    captions.slice(1).forEach((piece, index) => { expect(piece.startFrame).toBeGreaterThanOrEqual(captions[index]!.startFrame + captions[index]!.frames); });
  }
});

test("every frame the caption script draws belongs to one cue", () => {
  const { target } = everyLayer();
  const [first, second] = target.visualLayers.filter((layer) => layer.kind === "caption");
  const cues = [{ ...first!, activeRange: { startSec: 0, endSec: 1 } }, { ...second!, activeRange: { startSec: 1.05, endSec: 2 } }];
  // The first line stays up past its cue and is replaced by the second; a gap follows a line that outlives the last cue.
  const ass = "Dialogue: 0,0:00:00.00,0:00:01.05,A,,0,0,0,,one\nDialogue: 0,0:00:01.05,0:00:02.30,A,,0,0,0,,two\n";
  expect(captionFrameRanges(cues, ass, { numerator: 30, denominator: 1 }, 60).map(({ cue, ...frames }) => [cue === cues[0], frames])).toEqual([[true, range(0, 32)], [false, range(32, 60)]]);
  expect(() => captionFrameRanges([], ass, { numerator: 30, denominator: 1 }, 60)).toThrow("editor_package_caption_without_cue");
});

test("a scene that fills the canvas places the whole source frame, so a crop can be moved", () => {
  const shot = cutClip().manifest.originals.at(-1)!;
  const { scale, x, y, crop } = shot.placements[0]!;
  expect(shot.placements).toHaveLength(1);
  expect(crop).toBeNull();
  // The subject is in the middle of the source, so the frame is centred sideways and covers the canvas.
  expect(x).toBeCloseTo(540, 6);
  expect(x - (1920 * scale) / 2).toBeLessThanOrEqual(0);
  expect(y - (1080 * scale) / 2).toBeLessThanOrEqual(1e-6);
  expect(y + (1080 * scale) / 2).toBeGreaterThanOrEqual(1920 - 1e-6);
});

test("a crop that follows a face becomes keyframes on the crop's own times", () => {
  const { manifest, target } = cutClip();
  const shot = manifest.originals[0]!;
  const layer = target.scenes[0]!.layers.find((candidate) => candidate.kind === "source-video")!;
  expect(layer.sourceCropTrack!.length).toBeGreaterThan(1);
  expect(shot.placements.map((placement) => placement.frame)).toEqual([0, 15, 45, 59]);
  // The face moves right in the source, so the frame moves left behind the canvas. The scale does not change.
  expect(shot.placements[0]!.x - shot.placements[2]!.x).toBeCloseTo((layer.sourceCropTrack!.at(-1)!.x - layer.sourceCropTrack![0]!.x) * shot.placements[0]!.scale, 6);
  expect(new Set(shot.placements.map((placement) => placement.scale)).size).toBe(1);
});

test("each tile of a split scene is cropped to its own part of the canvas", () => {
  const { manifest, target } = cutClip();
  const tiles = target.scenes[1]!.layers.filter((layer) => layer.kind === "source-video");
  const shots = manifest.originals.filter((shot) => shot.startFrame === 60);
  expect(shots.map((shot) => shot.tile)).toEqual([0, 1]);
  for (const [index, shot] of shots.entries()) {
    const { scale, x, y, crop } = shot.placements[0]!, tile = tiles[index]!.destination;
    const left = x - (1920 * scale) / 2 + (crop!.left / 100) * 1920 * scale, top = y - (1080 * scale) / 2 + (crop!.top / 100) * 1080 * scale;
    expect(left).toBeCloseTo(tile.x, 6);
    expect(top).toBeCloseTo(tile.y, 6);
    expect((1 - (crop!.left + crop!.right) / 100) * 1920 * scale).toBeCloseTo(tile.width, 6);
    expect((1 - (crop!.top + crop!.bottom) / 100) * 1080 * scale).toBeCloseTo(tile.height, 6);
  }
});

test("a cut splits the original shot and skips the deleted footage", () => {
  const { manifest } = cutClip();
  expect(manifest.originals.filter((shot) => shot.tile === 0).map((shot) => [shot.startFrame, shot.frames, shot.sourceFrame])).toEqual([
    // One second is cut at three seconds: the next shot starts 30 frames later in the source.
    [0, 60, 899], [60, 30, 959], [90, 30, 1019], [120, 60, 1049],
  ]);
});

test("an inserted scene has no original shot, and the footage after it keeps its place", () => {
  const { manifest } = everyLayer();
  const covers = (frame: number) => manifest.originals.some((shot) => frame >= shot.startFrame && frame < shot.startFrame + shot.frames);
  expect([119, 120, 149, 150].map(covers)).toEqual([true, false, false, true]);
  expect(manifest.originals.find((shot) => shot.startFrame === 150)!.sourceFrame).toBe(120);
});

test("the footage around the clip starts whole frames before it and stays inside the source", () => {
  const frameRate = { numerator: 30_000, denominator: 1001 }, fps = 30_000 / 1001;
  const window = (clipStartSec: number, clipEndSec: number, sourceDurationSec: number | null, source = { width: 3840, height: 2160 }) => sourceWindow({ clipStartSec, clipEndSec, sourceDurationSec, source, frameRate });
  const middle = window(100, 120, 600);
  expect((100 - middle.startSec) * fps).toBeCloseTo(899, 6);
  expect(middle).toMatchObject({ width: 1920, height: 1080, frames: Math.round((150 - middle.startSec) * fps) });
  expect(window(0, 10, 12)).toMatchObject({ startSec: 0, frames: Math.round(12 * fps) });
  expect(window(5, 10, null).frames).toBe(Math.round((40 - window(5, 10, null).startSec) * fps));
  expect(window(0, 10, 60, { width: 1080, height: 1920 })).toMatchObject({ width: 1080, height: 1920 });
  expect(window(0, 10, 60, { width: 641, height: 361 })).toMatchObject({ width: 642, height: 362 });
});

test("a clip with too many layers, without a picture, or at a rate no timeline has, is refused for good", () => {
  const { plan, cutPlan, frameRate, source, manifest, target } = plainClip();
  const text = everyLayer().target.visualLayers.find((layer) => layer.kind === "text")!;
  const build = (change: Partial<typeof target>, rate = frameRate) => () => buildEditorPackageManifest({ plan: { ...plan, targets: [{ ...target, ...change } as typeof target] }, targetId: TARGET, title: "", cutPlan, frameRate: rate, frames: 100, source, audio: manifest.audio, captionAss: "" });
  expect(build({ visualLayers: Array.from({ length: EDITOR_PACKAGE_MAX_PIECES + 1 }, () => text) })).toThrow(expect.objectContaining({ code: "editor_package_too_many_layers", disposition: "permanent" }));
  expect(build({ kind: "audio-only" } as never)).toThrow(expect.objectContaining({ code: "editor_package_unsupported_source", disposition: "permanent" }));
  expect(build({}, { numerator: 25, denominator: 2 })).toThrow(expect.objectContaining({ code: "editor_package_unsupported_frame_rate", disposition: "permanent" }));
});
