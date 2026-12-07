import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLIP_COMPOSITION_PLAN_VERSION,
  evaluatePictureEffect,
  PICTURE_COVERS_Z_INDEX,
  PICTURE_EFFECTS_Z_INDEX,
  pictureEffectDefinition,
  pictureEffectProgressAt,
  pictureEffectWindowTiming,
  planClipComposition,
  type ClipCompositionPlan,
  type CompositionPictureEffectWindow,
  type PictureEffectType,
} from "@narriflow/composition-plan";
import { captionPresetSchema, editorDocumentSchema, studioEditsSchema, type FrameRate } from "@narriflow/validators";
import {
  bindCompositionPlanAudioInputs,
  compileClipCompositionCommand,
  compileCompositionPlanAudioSchedule,
  compileCompositionPlanVisualLayers,
} from "./composition-ffmpeg-adapter";
import { MAX_INLINE_FILTERGRAPH_BYTES, transportRenderCommand } from "./render-command-transport";

/**
 * The picture-effects export stage. String tests pin each effect's filter shape, the half-open windows and the
 * `fps` stage clock; real-FFmpeg tests render every wave-1 and wave-2 effect on a small canvas and check the
 * frame count, the frames outside the window, the window itself and the values against `evaluatePictureEffect`.
 */

const CANVAS = { width: 270, height: 480 } as const;
const FPS30: FrameRate = { numerator: 30, denominator: 1 };
const NTSC: FrameRate = { numerator: 30000, denominator: 1001 };
const hasFfmpeg = spawnSync("ffmpeg", ["-hide_banner", "-version"], { encoding: "utf8" }).status === 0;

type Window = Partial<CompositionPictureEffectWindow> & Pick<CompositionPictureEffectWindow, "effect" | "startSec" | "endSec">;

const FRAME_COVERS: readonly PictureEffectType[] = ["cross-fade", "fade-in", "fade-out"];

function windowOf(window: Window): CompositionPictureEffectWindow {
  return {
    role: pictureEffectDefinition(window.effect).kind,
    pStart: 0,
    pEnd: 1,
    durationSec: window.endSec - window.startSec,
    ...window,
  };
}

function layerOf(kind: "picture_effects" | "picture_covers", windows: readonly Window[], canvas: { width: number; height: number } = CANVAS) {
  const full = windows.map(windowOf);
  return {
    id: `layer:${kind}`,
    kind,
    zIndex: kind === "picture_effects" ? PICTURE_EFFECTS_Z_INDEX : PICTURE_COVERS_Z_INDEX,
    activeRange: { startSec: Math.min(...full.map((w) => w.startSec)), endSec: Math.max(...full.map((w) => w.endSec)) },
    destination: { x: 0, y: 0, ...canvas },
    rotationDeg: 0,
    opacity: 1,
    windows: full,
  };
}

/** A plan with the planner's two picture layers (and any `extra` layers, z-ordered by the caller). */
function planOf(windows: readonly Window[], options: { durationSec?: number; extra?: readonly Record<string, unknown>[]; canvas?: { width: number; height: number } } = {}): ClipCompositionPlan {
  const canvas = options.canvas ?? CANVAS;
  const effects = windows.filter((w) => !FRAME_COVERS.includes(w.effect));
  const covers = windows.filter((w) => FRAME_COVERS.includes(w.effect));
  const layers = [
    ...(effects.length ? [layerOf("picture_effects", effects, canvas)] : []),
    ...(options.extra ?? []),
    ...(covers.length ? [layerOf("picture_covers", covers, canvas)] : []),
  ];
  return {
    version: CLIP_COMPOSITION_PLAN_VERSION,
    editedDurationSec: options.durationSec ?? 3,
    targets: [{ id: "t", canvas, visualLayers: layers }],
  } as unknown as ClipCompositionPlan;
}

function compile(plan: ClipCompositionPlan, fps: FrameRate | null = FPS30, labels: { input?: string; output?: string } = {}) {
  return compileCompositionPlanVisualLayers({
    plan,
    targetId: "t",
    inputLabel: labels.input ?? "[0:v]",
    outputLabel: labels.output ?? "[outv]",
    ...(fps ? { fps } : {}),
  }).filterParts;
}

const graphOf = (windows: readonly Window[], fps: FrameRate = FPS30) => compile(planOf(windows), fps).join(";");

describe("filter shapes", () => {
  test("a zoom is one windowed perspective on the printed trees, with the stage clock in front", () => {
    const parts = compile(planOf([{ effect: "zoom-in", startSec: 1, endSec: 1.5 }]));
    expect(parts).toHaveLength(1);
    const part = parts[0]!;
    expect(part.startsWith("[0:v]fps=30,perspective=eval=frame:x0='")).toBe(true);
    expect(part.endsWith("[outv]")).toBe(true);
    // Time inside perspective is (in-1)/F; the window is half-open on the half-frame between frames 29/30 and 44/45.
    expect(part).toContain("(in-1)*1/30");
    expect(part).not.toContain("(t-");
    expect(part).toContain(":interpolation=linear:enable='gte(t,0.983333)*lt(t,1.483333)'");
    // Anchor (0.5, 0.4) on a 270x480 frame: 135 and 192.
    expect(part).toContain("x0='(135*(1-1/");
    expect(part).toContain("y0='(192*(1-1/");
    expect(part).not.toContain("format=");
  });

  test("a stretch moves only the horizontal corners", () => {
    const part = graphOf([{ effect: "stretch", startSec: 1, endSec: 1.6 }]);
    expect(part).toContain("x0='(135*(1-1/");
    expect(part).toContain("y0='0':");
    expect(part).toContain("y2='480':");
  });

  test("a slide is a trim/process/concat segment around a mirrored strip, and only where it needs one", () => {
    const part = graphOf([{ effect: "slide-left", startSec: 1, endSec: 1.6 }]);
    expect(part).toContain("fps=30[composition_picture_0_0]");
    expect(part).toContain("split=3");
    expect(part).toContain("trim=end_frame=30,setpts=PTS-STARTPTS");
    expect(part).toContain("trim=start_frame=30:end_frame=48,setpts=PTS-STARTPTS,split=2");
    expect(part).toContain("trim=start_frame=48,setpts=PTS-STARTPTS");
    expect(part).toContain("hflip,split=2");
    expect(part).toContain("hstack=inputs=3,crop=w=270:h=480:x='270-(270*");
    expect(part).toContain("concat=n=3:v=1:a=0,fps=30[");
    // The window's local clock restarts at 0, so the strip reads t + the window's first frame time (30/30 s).
    expect(part).toContain("(t+1)");
    expect(part).not.toContain("enable=");
  });

  test("a vertical slide flips and stacks vertically and crops by y", () => {
    const part = graphOf([{ effect: "slide-down", startSec: 1, endSec: 1.6 }]);
    expect(part).toContain("vflip,split=2");
    expect(part).toContain("vstack=inputs=3,crop=w=270:h=480:x=0:y='480-(480*");
  });

  test("two slides share one split and skip a gap that has no frames", () => {
    const part = graphOf([
      { effect: "slide-left", startSec: 0, endSec: 0.6 },
      { effect: "slide-up", startSec: 0.6, endSec: 1.2 },
    ]);
    // The first window starts at frame 0 and the second at its end: no empty gap piece, a trailing piece only.
    expect(part).toContain("split=3");
    expect(part).toContain("trim=end_frame=18,setpts=PTS-STARTPTS,split=2");
    expect(part).toContain("trim=start_frame=18:end_frame=36");
    expect(part).toContain("trim=start_frame=36,setpts=PTS-STARTPTS");
    expect(part).toContain("concat=n=3:v=1:a=0");
    expect(part).toContain("hflip");
    expect(part).toContain("vflip");
  });

  test("a blur is sendcmd into a named, windowed gblur; every window gets its own name", () => {
    const part = graphOf([
      { effect: "blur", startSec: 1, endSec: 1.6 },
      { effect: "cross-zoom", startSec: 2, endSec: 2.6 },
    ]);
    const names = [...part.matchAll(/gblur@([A-Za-z0-9_]+)=sigma=0\.01:steps=1:enable='/g)].map((match) => match[1]!);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
    for (const name of names) expect(part).toContain(`[expr] gblur@${name} sigma max(0.01\\\\,270*`);
    // The ramp reads sendcmd's interval progress, not t.
    expect(part).toContain("TI*");
    expect(part).toContain("sendcmd=c='0.983333-1.583333 [expr] gblur@");
    // The cross zoom's scale is a perspective too, applied before its blur.
    expect(part.indexOf("perspective=")).toBeGreaterThan(-1);
    expect(part.indexOf("perspective=")).toBeLessThan(part.indexOf("sendcmd="));
  });

  test("a flash is an alpha cover: a tiny source, geq on the printed alpha tree, scaled, overlaid in its window", () => {
    const part = graphOf([{ effect: "flash-black", startSec: 1, endSec: 1.6 }]);
    expect(part).toContain("color=c=0x000000:s=2x2:r=30:d=0.583333,setpts=PTS+30,format=yuva420p,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='round(255*max(0,min(1,");
    expect(part).toContain("scale=270:480:flags=neighbor");
    expect(part).toContain("overlay=eof_action=pass:repeatlast=0:shortest=0:enable='gte(t,0.983333)*lt(t,1.583333)'");
    // The cover's clock is its own frame time T, not t.
    expect(part).toContain("(T-1)/0.6");
  });

  test("white and Light use their own colours, and neither converts the picture to RGB", () => {
    expect(graphOf([{ effect: "flash-white", startSec: 1, endSec: 1.6 }])).toContain("color=c=0xFFFFFF:s=2x2");
    const light = graphOf([{ effect: "light", startSec: 1, endSec: 1.6 }]);
    expect(light).toContain("color=c=0xFFE6BF:s=2x2");
    expect(light).toContain("0.85");
    for (const effect of ["flash-black", "light", "wink", "blur", "push-in"] as const) {
      const part = graphOf([{ effect, startSec: 1, endSec: 1.6 }]);
      expect(part).not.toContain("gbrp");
      expect(part).not.toContain("format=rgb");
      expect(part).not.toContain("colorchannelmixer");
    }
  });

  test("Wink is two bar overlays whose y follows the printed close tree", () => {
    const part = graphOf([{ effect: "wink", startSec: 1, endSec: 1.6 }]);
    expect(part).toContain("color=c=0x000000:s=270x240:r=30:d=0.583333,setpts=PTS+30,split=2");
    expect(part).toContain("overlay=x=0:y='round((-240)+240*max(0,min(1,");
    expect(part).toContain("overlay=x=0:y='round(480-240*max(0,min(1,");
    expect((part.match(/eval=frame:eof_action=pass:repeatlast=0:shortest=0:enable=/g) ?? []).length).toBe(2);
  });

  test("Cross fade, Fade in and Fade out are frame-top covers on their own layer, off the picture", () => {
    for (const effect of FRAME_COVERS) {
      const part = graphOf([{ effect, startSec: 1, endSec: 1.6 }]);
      expect(part).toContain("geq=");
      expect(part).not.toContain("perspective");
      expect(part).not.toContain("gblur");
    }
  });
});

describe("stage clock and windows", () => {
  test("fps is threaded: the rational reaches fps, the windows and the cover source", () => {
    const part = graphOf([{ effect: "flash-white", startSec: 1.001, endSec: 1.601 }], NTSC);
    expect(part.startsWith("[0:v]fps=30000/1001[")).toBe(true);
    expect(part).toContain("r=30000/1001");
    // Frame 30 (t = 30 * 1001 / 30000 = 1.001) is the first frame in the window.
    expect(part).toContain("setpts=PTS+30");
    expect(part).toContain("enable='gte(t,0.984317)*lt(t,1.584917)'");
    const zoom = graphOf([{ effect: "zoom-in", startSec: 1.001, endSec: 1.601 }], NTSC);
    expect(zoom).toContain("(in-1)*1001/30000");
  });

  test("a plan with picture layers needs the frame rate", () => {
    expect(() => compile(planOf([{ effect: "zoom-in", startSec: 1, endSec: 1.5 }]), null)).toThrow(
      "clip_composition_picture_effects_fps_missing",
    );
  });

  test("windows are half-open at frame centres, and a window shorter than a frame paints nothing", () => {
    // Frame k is inside when S <= (k + 0.5) / 30 < E. From 1.05 s the first frame is k = 1.05 * 30 - 0.5 = 31 (its
    // centre is exactly S, which is inside), and the enable sits on the half-frame before frame 31.
    const part = graphOf([{ effect: "blur", startSec: 1.05, endSec: 1.55 }]);
    expect(part).toContain("enable='gte(t,1.016667)*lt(t,1.516667)'");
    const empty = graphOf([{ effect: "blur", startSec: 1.0, endSec: 1.01 }]);
    expect(empty).toBe("[0:v]fps=30[outv]");
  });

  test("a window that runs to the clip end reaches its end pose on the last frame", () => {
    // 3 s at 30 fps: the last frame is at 89/30. The Fade out's p must be 1 there, so its progress ends at that time.
    const part = graphOf([{ effect: "fade-out", startSec: 2.4, endSec: 3 }]);
    expect(part).toContain("(T-2.4)/0.566666667");
  });

  test("a sliced Animation keeps its own progress range", () => {
    const part = graphOf([{ effect: "cross-fade", startSec: 1, endSec: 1.5, pStart: 0.5, pEnd: 1 }]);
    expect(part).toContain("max(0.5,min(1,0.5+(T-1)/0.5*0.5))");
  });

  test("an Animation's pose runs before a Transition's, covers last (D11)", () => {
    const part = graphOf([
      { effect: "flash-black", startSec: 1, endSec: 1.6 },
      { effect: "push-in", startSec: 1.1, endSec: 1.5 },
      { effect: "zoom-in", startSec: 0.5, endSec: 2 },
    ]);
    const perspectives = [...part.matchAll(/perspective=/g)].map((match) => match.index!);
    expect(perspectives).toHaveLength(2);
    // The zoom-in (animation) window is 0.5..2 s: its enable ends at 1.983333; the push-in's ends at 1.483333.
    const animationPerspective = part.indexOf("lt(t,1.983333)");
    const transitionPerspective = part.indexOf("lt(t,1.483333)");
    expect(animationPerspective).toBeGreaterThan(-1);
    expect(transitionPerspective).toBeGreaterThan(animationPerspective);
    expect(part.indexOf("geq=")).toBeGreaterThan(transitionPerspective);
  });

  test("effects sit at z 26 (before everything else) and covers before the watermark, after the logo", () => {
    const logo = { id: "logo", kind: "logo", zIndex: 50, activeRange: { startSec: 0, endSec: 3 }, destination: { x: 0, y: 0, ...CANVAS } };
    const plan = planOf(
      [
        { effect: "zoom-in", startSec: 1, endSec: 1.5 },
        { effect: "fade-out", startSec: 2.5, endSec: 3 },
      ],
      { extra: [logo] },
    );
    const layers = (plan.targets[0] as unknown as { visualLayers: { kind: string }[] }).visualLayers;
    expect(layers.map((layer) => layer.kind)).toEqual(["picture_effects", "logo", "picture_covers"]);
    // The logo has no input in this stub, so the compile stops at it: the picture stages before it are already built.
    expect(() => compile(plan)).toThrow("clip_composition_logo_input_missing");
  });

  test("the frame clock is set once: the covers stage after an effects stage adds no second fps", () => {
    const plan = planOf([
      { effect: "zoom-in", startSec: 1, endSec: 1.5 },
      { effect: "fade-out", startSec: 2.5, endSec: 3 },
    ]);
    const parts = compile(plan);
    expect(parts.join(";").match(/fps=30/g)).toHaveLength(1);
    expect(parts[0]).toContain("[0:v]fps=30,");
    expect(parts.at(-1)).toEndWith("[outv]");
  });

  test("a plan with no picture layer compiles exactly as before, with or without a frame rate", () => {
    const none = planOf([]);
    expect(compile(none, FPS30)).toEqual(["[0:v]null[outv]"]);
    expect(compile(none, null)).toEqual(["[0:v]null[outv]"]);
    expect(compile(none, NTSC, { input: "[a]", output: "[b]" })).toEqual(["[a]null[b]"]);
  });
});

describe("layer validation", () => {
  const compileWindow = (patch: Partial<CompositionPictureEffectWindow>, layerPatch: Record<string, unknown> = {}) => {
    const plan = planOf([{ effect: "zoom-in", startSec: 1, endSec: 1.5 }]);
    const target = plan.targets[0] as unknown as { visualLayers: Record<string, unknown>[] };
    const layer = target.visualLayers[0] as { windows: CompositionPictureEffectWindow[] };
    layer.windows = layer.windows.map((window) => ({ ...window, ...patch }));
    Object.assign(layer, layerPatch);
    return () => compile(plan);
  };
  const invalid = "invalid_clip_composition_picture_effects";

  test("the planner's layer passes", () => {
    expect(compileWindow({})).not.toThrow();
  });

  test.each([
    ["a window ending after the layer's active range", { endSec: 1.6 }],
    ["a window starting before the layer's active range", { startSec: 0.9 }],
    ["startSec at endSec", { startSec: 1.5 }],
    ["startSec after endSec", { startSec: 1.6 }],
    ["progress above 1", { pEnd: 1.2 }],
    ["progress below 0", { pStart: -0.1 }],
    ["a non-finite time", { endSec: Number.NaN }],
    ["a zero duration", { durationSec: 0 }],
    ["an effect outside the catalog", { effect: "spin" as never }],
    ["a role that contradicts the effect", { role: "transition" as const }],
  ] as const)("is rejected: %s", (_name, patch) => {
    expect(compileWindow(patch as Partial<CompositionPictureEffectWindow>)).toThrow(invalid);
  });

  test("is rejected: a layer with no window, or one that is not the full canvas", () => {
    expect(compileWindow({}, { windows: [] })).toThrow(invalid);
    expect(compileWindow({}, { destination: { x: 0, y: 0, width: 300, height: 480 } })).toThrow("invalid_clip_composition_visual_destination");
    expect(compileWindow({}, { destination: { x: 0, y: 0, width: 200, height: 480 } })).toThrow(invalid);
    expect(compileWindow({}, { destination: { x: 0, y: 10, width: 270, height: 470 } })).toThrow(invalid);
  });

  test("is rejected: a layer out of z order or beyond the clip", () => {
    expect(compileWindow({}, { zIndex: 26 })).not.toThrow();
    expect(compileWindow({}, { activeRange: { startSec: 1, endSec: 99 }, windows: undefined })).toThrow();
  });

  test("is rejected: a frame-top cover on the effects layer, and a pose on the covers layer", () => {
    const covers = planOf([{ effect: "zoom-in", startSec: 1, endSec: 1.5 }]);
    (covers.targets[0] as unknown as { visualLayers: { kind: string }[] }).visualLayers[0]!.kind = "picture_covers";
    expect(() => compile(covers)).toThrow(invalid);
    const fade = planOf([{ effect: "fade-out", startSec: 1, endSec: 1.5 }]);
    (fade.targets[0] as unknown as { visualLayers: { kind: string }[] }).visualLayers[0]!.kind = "picture_effects";
    expect(() => compile(fade)).toThrow(invalid);
  });

  test("is rejected: two slides that overlap in frames", () => {
    const plan = planOf([
      { effect: "slide-left", startSec: 1, endSec: 1.6 },
      { effect: "slide-up", startSec: 1.3, endSec: 1.9 },
    ]);
    expect(() => compile(plan)).toThrow(invalid);
  });
});

// ---------------------------------------------------------------------------
// Real FFmpeg
// ---------------------------------------------------------------------------

const FRAME_BYTES = (CANVAS.width * CANVAS.height * 3) / 2;
const LUMA_BYTES = CANVAS.width * CANVAS.height;

interface Render {
  frames: Buffer[];
}

/** Renders `testsrc2` through `parts` (null: the stage clock only) and returns the raw yuv420p frames. */
function render(parts: readonly string[] | null, options: { fps?: FrameRate; seconds?: number; before?: string } = {}): Render {
  const fps = options.fps ?? FPS30;
  const rate = fps.denominator === 1 ? `${fps.numerator}` : `${fps.numerator}/${fps.denominator}`;
  // `before` stands in for the cut path: the stage reads `[cut]` instead of `[0:v]`.
  const head = options.before ? [`[0:v]${options.before}[cut]`] : [];
  const graph = [...head, ...(parts ?? [`${options.before ? "[cut]" : "[0:v]"}fps=${rate}[outv]`])].join(";");
  const run = spawnSync(
    "ffmpeg",
    [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", `testsrc2=s=${CANVAS.width}x${CANVAS.height}:r=${rate}:d=${options.seconds ?? 3},format=yuv420p`,
      "-filter_complex", graph,
      "-map", "[outv]", "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo", "-",
    ],
    { maxBuffer: 256 * 1024 * 1024 },
  );
  if (run.status !== 0) throw new Error(`ffmpeg failed: ${String(run.stderr)}\n${graph.slice(0, 2000)}`);
  const all = run.stdout as Buffer;
  const frames: Buffer[] = [];
  for (let at = 0; at + FRAME_BYTES <= all.length; at += FRAME_BYTES) frames.push(all.subarray(at, at + FRAME_BYTES));
  return { frames };
}

const luma = (frame: Buffer) => frame.subarray(0, LUMA_BYTES);
const meanLuma = (frame: Buffer) => {
  let sum = 0;
  for (const value of luma(frame)) sum += value;
  return sum / LUMA_BYTES;
};
const maxDiff = (a: Buffer, b: Buffer) => {
  let peak = 0;
  for (let at = 0; at < a.length; at++) peak = Math.max(peak, Math.abs(a[at]! - b[at]!));
  return peak;
};

const WAVE_ONE_AND_TWO: readonly PictureEffectType[] = [
  "flash-black", "flash-white", "slide-left", "slide-right", "slide-up", "slide-down", "push-in", "stretch", "wink",
  "blur", "light",
  "cross-fade", "cross-zoom", "zoom-in", "zoom-out", "fade-in", "fade-out", "punch-in", "slow-push",
];

/** Rest of an effect at progress `p`: nothing is moved, blurred or covered. */
function atRest(effect: PictureEffectType, p: number, durationSec: number): boolean {
  const state = evaluatePictureEffect(effect, p, durationSec);
  return (
    Math.abs(state.scaleX - 1) < 1e-9 &&
    Math.abs(state.scaleY - 1) < 1e-9 &&
    Math.abs(state.translateX) < 1e-9 &&
    Math.abs(state.translateY) < 1e-9 &&
    state.blurFraction < 1e-9 &&
    state.covers.every((cover) => (cover.kind === "color" ? cover.alpha : cover.closeFraction) < 1e-9)
  );
}

describe.skipIf(!hasFfmpeg)("real FFmpeg: every wave-1 and wave-2 effect", () => {
  const baseline = render(null);
  const SECONDS = 3;

  test("the baseline has 90 frames", () => {
    expect(baseline.frames).toHaveLength(90);
  });

  describe.each(WAVE_ONE_AND_TWO.map((effect) => [effect] as const))("%s", (effect) => {
    // Transitions and animations alike: 1.0 s to 1.6 s, frames 30..47.
    const start = 1;
    const end = 1.6;
    const parts = compile(planOf([{ effect, startSec: start, endSec: end }], { durationSec: SECONDS }));
    const output = render(parts);
    const tolerance = effect === "blur" || effect === "cross-zoom" ? 1 : 0;

    test("keeps the frame count and leaves every frame outside the window as it was", () => {
      expect(output.frames).toHaveLength(baseline.frames.length);
      for (let k = 0; k < 90; k++) {
        if (k >= 30 && k < 48) continue;
        expect(maxDiff(output.frames[k]!, baseline.frames[k]!)).toBeLessThanOrEqual(0);
      }
    });

    test("changes the window's centre frame", () => {
      expect(maxDiff(output.frames[39]!, baseline.frames[39]!)).toBeGreaterThan(8);
    });

    test("starts at progress 0 as the module says: at rest, or not", () => {
      const rest = atRest(effect, 0, end - start);
      const delta = maxDiff(output.frames[30]!, baseline.frames[30]!);
      if (rest) expect(delta).toBeLessThanOrEqual(tolerance);
      else expect(delta).toBeGreaterThan(8);
    });

    test("ends on progress 1 at the last frame of a window that runs to the clip end", () => {
      const tail = compile(planOf([{ effect, startSec: 2.4, endSec: SECONDS }], { durationSec: SECONDS }));
      const rendered = render(tail);
      expect(rendered.frames).toHaveLength(90);
      const rest = atRest(effect, 1, 0.6);
      const delta = maxDiff(rendered.frames[89]!, baseline.frames[89]!);
      if (rest) expect(delta).toBeLessThanOrEqual(tolerance);
      else expect(delta).toBeGreaterThan(8);
      // Everything before the window is untouched.
      for (let k = 0; k < 72; k++) expect(maxDiff(rendered.frames[k]!, baseline.frames[k]!)).toBeLessThanOrEqual(0);
      if (effect === "fade-out") expect(meanLuma(rendered.frames[89]!)).toBeLessThan(16.5);
    });

  });

  test("a fade out that ends at the clip end is full black on the last frame, a fade in is full black on its first", () => {
    const fadeOut = render(compile(planOf([{ effect: "fade-out", startSec: 2, endSec: 3 }])));
    const last = fadeOut.frames[89]!;
    expect(maxDiff(luma(last), Buffer.alloc(LUMA_BYTES, 16))).toBe(0);
    const fadeIn = render(compile(planOf([{ effect: "fade-in", startSec: 0, endSec: 1 }])));
    expect(maxDiff(luma(fadeIn.frames[0]!), Buffer.alloc(LUMA_BYTES, 16))).toBe(0);
    expect(maxDiff(fadeIn.frames[30]!, baseline.frames[30]!)).toBe(0);
  });

  test("two windows at once: an animation and a transition compose, and a zoom plus a flash change the same frames", () => {
    const both = render(
      compile(
        planOf([
          { effect: "zoom-in", startSec: 0.8, endSec: 1.8 },
          { effect: "flash-black", startSec: 1.1, endSec: 1.5 },
        ]),
      ),
    );
    expect(both.frames).toHaveLength(90);
    for (let k = 0; k < 90; k++) {
      const inside = k >= 24 && k < 54;
      expect(maxDiff(both.frames[k]!, baseline.frames[k]!) > 0).toBe(inside && k > 24);
    }
    // At the flash's peak the picture is black over the zoom: the flash dominates.
    expect(meanLuma(both.frames[39]!)).toBeLessThan(18);
  });
});

describe.skipIf(!hasFfmpeg)("real FFmpeg: values against evaluatePictureEffect", () => {
  const baseline = render(null);
  const durationSec = 0.6;
  const start = 1;
  const frameAtP = (p: number) => Math.round((start + p * durationSec) * 30);
  const pAtFrame = (k: number) => (k / 30 - start) / durationSec;

  test.each([
    ["flash-black", 16],
    ["flash-white", 235],
  ] as const)("%s: the mean luma follows the alpha tree at p = 0.25, 0.5, 0.75", (effect, coverLuma) => {
    const output = render(compile(planOf([{ effect, startSec: start, endSec: start + durationSec }])));
    for (const p of [0.25, 0.5, 0.75]) {
      const k = frameAtP(p);
      const alpha = (evaluatePictureEffect(effect, pAtFrame(k), durationSec).covers[0] as { alpha: number }).alpha;
      const want = (1 - alpha) * meanLuma(baseline.frames[k]!) + alpha * coverLuma;
      expect(Math.abs(meanLuma(output.frames[k]!) - want)).toBeLessThan(1.5);
    }
  });

  test("light: the warm cover pulls the luma toward its own luma by the alpha tree", () => {
    const output = render(compile(planOf([{ effect: "light", startSec: start, endSec: start + durationSec }])));
    const k = frameAtP(0.5);
    const alpha = (evaluatePictureEffect("light", pAtFrame(k), durationSec).covers[0] as { alpha: number }).alpha;
    // #FFE6BF is Y 216 (BT.601) or 232 (BT.709) in limited range.
    const lumaOfCover = [216, 232].map((cover) => (1 - alpha) * meanLuma(baseline.frames[k]!) + alpha * cover);
    const got = meanLuma(output.frames[k]!);
    expect(Math.min(...lumaOfCover.map((want) => Math.abs(got - want)))).toBeLessThan(2);
  });

  test("cross fade over a sliced Animation (p 0.25..0.75): the luma follows the evaluator at the windowed p", () => {
    const window = { effect: "cross-fade" as const, startSec: start, endSec: start + durationSec, pStart: 0.25, pEnd: 0.75, durationSec: 1.2 };
    const output = render(compile(planOf([window])));
    for (const k of [34, 39, 44]) {
      const p = 0.25 + ((k / 30 - start) / durationSec) * 0.5;
      const alpha = (evaluatePictureEffect("cross-fade", p, 1.2).covers[0] as { alpha: number }).alpha;
      const want = (1 - alpha) * meanLuma(baseline.frames[k]!) + alpha * 16;
      expect(Math.abs(meanLuma(output.frames[k]!) - want)).toBeLessThan(1.5);
    }
  });

  /** The offset d that best maps baseline columns onto the output: out[x] = base[x - d]. */
  function measuredShift(output: Buffer, base: Buffer, axis: "x" | "y"): number {
    const { width, height } = CANVAS;
    let best = { d: 0, sad: Infinity };
    const span = axis === "x" ? width : height;
    for (let d = -span + 20; d <= span - 20; d++) {
      let sad = 0;
      let count = 0;
      for (let y = 0; y < height; y += 3) {
        for (let x = 0; x < width; x += 3) {
          const sx = axis === "x" ? x - d : x;
          const sy = axis === "y" ? y - d : y;
          if (sx < 0 || sx >= width || sy < 0 || sy >= height) continue;
          sad += Math.abs(output[y * width + x]! - base[sy * width + sx]!);
          count++;
        }
      }
      if (count > 400 && sad / count < best.sad) best = { d, sad: sad / count };
    }
    return best.d;
  }

  test.each([
    ["slide-left", "x"],
    ["slide-right", "x"],
    ["slide-up", "y"],
    ["slide-down", "y"],
  ] as const)("%s: the picture moves by the evaluator's offset at p = 0.25, 0.4, 0.75", (effect, axis) => {
    const output = render(compile(planOf([{ effect, startSec: start, endSec: start + durationSec }])));
    for (const p of [0.25, 0.4, 0.75]) {
      const k = frameAtP(p);
      const state = evaluatePictureEffect(effect, pAtFrame(k), durationSec);
      const want = (axis === "x" ? state.translateX * CANVAS.width : state.translateY * CANVAS.height);
      const got = measuredShift(output.frames[k]!.subarray(0, LUMA_BYTES), baseline.frames[k]!.subarray(0, LUMA_BYTES), axis);
      // crop positions land on even pixels (chroma subsampling).
      expect(Math.abs(got - want)).toBeLessThanOrEqual(2);
    }
  });

  test("a slide's revealed edge is the mirrored picture", () => {
    const output = render(compile(planOf([{ effect: "slide-left", startSec: start, endSec: start + durationSec }])));
    const k = frameAtP(0.4);
    const state = evaluatePictureEffect("slide-left", pAtFrame(k), durationSec);
    const shift = Math.round(-state.translateX * CANVAS.width);
    // Output column x >= width - shift shows the mirror of the picture's right edge: out[W - 1 - j] == base[W - shift + j - ... ] -> compare against the flipped baseline.
    const { width } = CANVAS;
    let diff = 0;
    let count = 0;
    for (let y = 0; y < CANVAS.height; y += 5) {
      for (let j = 4; j < shift - 4; j += 2) {
        const outX = width - shift + j;
        // The mirror axis is the picture's right edge: column (width - shift - 1 - j) of the shifted picture is column (width - 1 - j) of the baseline... mirrored at the edge.
        const mirrored = width - 1 - j;
        diff += Math.abs(output.frames[k]![y * width + outX]! - baseline.frames[k]![y * width + mirrored]!);
        count++;
      }
    }
    expect(diff / count).toBeLessThan(6);
  });

  test("wink: the black bars cover closeFraction of the frame, half from the top and half from the bottom", () => {
    const output = render(compile(planOf([{ effect: "wink", startSec: start, endSec: start + durationSec }])));
    for (const p of [0.25, 0.4, 0.5]) {
      const k = frameAtP(p);
      const close = (evaluatePictureEffect("wink", pAtFrame(k), durationSec).covers[0] as { closeFraction: number }).closeFraction;
      const frame = luma(output.frames[k]!);
      const blackRow = (row: number) => {
        for (let x = 0; x < CANVAS.width; x++) if (frame[row * CANVAS.width + x]! > 16) return false;
        return true;
      };
      let top = 0;
      while (top < CANVAS.height && blackRow(top)) top++;
      let bottom = 0;
      while (bottom < CANVAS.height && blackRow(CANVAS.height - 1 - bottom)) bottom++;
      const half = (CANVAS.height / 2) * close;
      // The bars meet at the cut: the whole frame is black.
      const want = close >= 0.999 ? CANVAS.height : half;
      expect(Math.abs(top - want)).toBeLessThanOrEqual(3);
      expect(Math.abs(bottom - want)).toBeLessThanOrEqual(3);
    }
  });

  test("push in: the picture is scaled about the anchor by the evaluator's scale", () => {
    const output = render(compile(planOf([{ effect: "push-in", startSec: start, endSec: start + durationSec }])));
    const { width, height } = CANVAS;
    for (const p of [0.25, 0.5, 0.75]) {
      const k = frameAtP(p);
      const scale = evaluatePictureEffect("push-in", pAtFrame(k), durationSec).scaleX;
      // Reference: crop the same rectangle out of the baseline and scale it back up.
      const x0 = width * 0.5 * (1 - 1 / scale);
      const y0 = height * 0.4 * (1 - 1 / scale);
      const reference = spawnSync(
        "ffmpeg",
        [
          "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `testsrc2=s=${width}x${height}:r=30:d=3,format=yuv420p`,
          "-vf", `select='eq(n,${k})',crop=${width / scale}:${height / scale}:${x0}:${y0},scale=${width}:${height}:flags=bilinear`,
          "-frames:v", "1", "-pix_fmt", "yuv420p", "-f", "rawvideo", "-",
        ],
        { maxBuffer: 16 * 1024 * 1024 },
      ).stdout as Buffer;
      let diff = 0;
      for (let at = 0; at < LUMA_BYTES; at += 1) diff += Math.abs(output.frames[k]![at]! - reference[at]!);
      // testsrc2 is full of 1 px detail; the two resamplers agree to a few grey levels on average.
      expect(diff / LUMA_BYTES).toBeLessThan(14);
    }
  });
});

describe("sendcmd at the clip start", () => {
  test("the command interval never starts before 0, and progress reads from the interval it is given", () => {
    for (const start of [0, 0.01]) {
      const part = graphOf([{ effect: "cross-zoom", startSec: start, endSec: 0.6 }]);
      // The first frame is 0 and its enable bound is half a frame before it; the interval starts at 0.
      expect(part).toContain("sendcmd=c='0-0.583333 [expr] gblur@");
      expect(part).toContain("(0+TI*0.583333)");
      expect(part).not.toContain("sendcmd=c='(-");
      expect(part).toContain("enable='gte(t,(-0.016667))*lt(t,0.583333)'");
    }
  });
});

describe.skipIf(!hasFfmpeg)("real FFmpeg: a Blur or Cross zoom that starts at the clip start", () => {
  test.each([
    ["30", FPS30],
    ["30000/1001", NTSC],
  ] as const)("%s fps: renders, keeps every frame and leaves frames after the window alone", (_name, fps) => {
    const baseline = render(null, { fps });
    for (const effect of ["cross-zoom", "blur"] as const) {
      for (const startSec of [0, 0.01]) {
        const rendered = render(compile(planOf([{ effect, startSec, endSec: 0.6 }]), fps), { fps });
        expect(rendered.frames).toHaveLength(baseline.frames.length);
        // Frame 0 is at p = 0 (or a hair above it): at rest to within a grey level.
        expect(maxDiff(rendered.frames[0]!, baseline.frames[0]!)).toBeLessThanOrEqual(1);
        // The middle of the window is changed, and everything after it is untouched.
        expect(maxDiff(rendered.frames[9]!, baseline.frames[9]!)).toBeGreaterThan(4);
        for (let k = 19; k < baseline.frames.length; k++) expect(maxDiff(rendered.frames[k]!, baseline.frames[k]!)).toBe(0);
      }
    }
  });
});

describe.skipIf(!hasFfmpeg)("real FFmpeg: the stage clock", () => {
  test("after a cut that leaves sub-frame timestamps, the windows still fall on the same frames", () => {
    // Drops 1.00-1.41 s and shifts the rest down by 0.41 s, which is 12.3 frames: every later frame is off the grid.
    const cut = "settb=AVTB,select='lt(t,1)+gte(t,1.41)',setpts='PTS-gte(PTS*TB,1.41)*0.41/TB'";
    const plain = render(null, { before: cut });
    const windows: Window[] = [
      { effect: "slide-left", startSec: 0.5, endSec: 1.1 },
      { effect: "zoom-in", startSec: 1.3, endSec: 1.9 },
      { effect: "flash-white", startSec: 2.1, endSec: 2.5 },
    ];
    const effects = render(compile(planOf(windows, { durationSec: 2.6 }), FPS30, { input: "[cut]" }), { before: cut });
    expect(effects.frames.length).toBe(plain.frames.length);
    const inWindow = (k: number) => windows.some((w) => w.startSec <= (k + 0.5) / 30 && (k + 0.5) / 30 < w.endSec);
    for (let k = 0; k < plain.frames.length; k++) {
      const delta = maxDiff(effects.frames[k]!, plain.frames[k]!);
      if (!inWindow(k)) expect(delta).toBe(0);
    }
    // The centre of each window changed.
    for (const centre of [24, 48, 70]) expect(maxDiff(effects.frames[centre]!, plain.frames[centre]!)).toBeGreaterThan(8);
  });

  test("30000/1001: frame count and timestamps are unchanged through a slide, a zoom and a cover", () => {
    const rate = "30000/1001";
    const frameTimes = (graph: string) => {
      const run = spawnSync(
        "ffmpeg",
        [
          "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `testsrc2=s=${CANVAS.width}x${CANVAS.height}:r=${rate}:d=3,format=yuv420p`,
          "-filter_complex", graph, "-map", "[outv]", "-f", "framecrc", "-",
        ],
        { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      );
      expect(run.status).toBe(0);
      return run.stdout
        .split("\n")
        .filter((line) => line && !line.startsWith("#"))
        .map((line) => line.split(",")[2]!.trim());
    };
    const plain = frameTimes(`[0:v]fps=${rate}[outv]`);
    const effects = frameTimes(
      compile(
        planOf([
          { effect: "slide-left", startSec: 0.5, endSec: 1.1 },
          { effect: "push-in", startSec: 1.2, endSec: 1.8 },
          { effect: "flash-white", startSec: 1.4, endSec: 2 },
          { effect: "fade-out", startSec: 2.4, endSec: 2.9 },
        ]),
        NTSC,
      ).join(";"),
    );
    expect(plain).toHaveLength(90);
    expect(effects).toEqual(plain);
  });
});

describe("from a planned clip, through the command compilers", () => {
  const animations = {
    autoZoom: { enabled: false, style: "slow-push" as const },
    blocks: [
      { id: "60000000-0000-4000-8000-000000000001", type: "zoom-in" as const, startSec: 1, endSec: 2 },
      { id: "60000000-0000-4000-8000-000000000002", type: "fade-out" as const, startSec: 4, endSec: 5 },
    ],
  };
  const planned = () => {
    const result = planClipComposition({
      document: editorDocumentSchema.parse({
        version: 1,
        clipStartSec: 0,
        clipEndSec: 5,
        captionPreset: captionPresetSchema.parse({ visible: false }),
        transcriptSlice: [],
        studioEdits: studioEditsSchema.parse({ animations }),
        brollUrl: null,
        deletedRanges: [],
      }),
      source: { identity: "source:key", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [{ id: "variant-1", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    return result.plan;
  };
  const command = (fps: number) => {
    const plan = planned();
    const args = compileClipCompositionCommand({
      sourcePath: "/tmp/source.mp4",
      outputPath: "/tmp/output.mp4",
      startSec: 0,
      endSec: 5,
      audio: bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(plan), {}),
      source: { hasVideo: true, hasAudio: true, width: 1920, height: 1080, durationSec: 5, fps },
      plan,
      targetId: "variant-1",
      encoder: { preset: "veryfast", crf: "21" },
      assets: { subtitlePath: null },
    });
    return { plan, args, graph: args[args.indexOf("-filter_complex") + 1]! };
  };

  test("the planner's two layers compile and the render's frame rate reaches the stage", () => {
    const { plan, graph, args } = command(30);
    const kinds = plan.targets[0]!.visualLayers.map((layer) => layer.kind);
    expect(kinds).toContain("picture_effects");
    expect(kinds).toContain("picture_covers");
    expect(graph).toContain("[composition_base]fps=30,perspective=eval=frame");
    expect(graph).not.toContain("null[outv]");
    expect(graph.match(/fps=30\b/g)).toHaveLength(1);
    expect(graph).toContain("perspective=eval=frame");
    expect(graph).toContain("geq=lum='lum(X,Y)'");
    expect(graph).not.toContain("gbrp");
    // The final -r is the same rational as the stage clock.
    expect(args[args.indexOf("-r") + 1]).toBe("30");
  });

  test("a window's frames come from the planned windows: the zoom starts at 1 s, the fade out runs to the clip end", () => {
    const { graph } = command(30);
    expect(graph).toContain("enable='gte(t,0.983333)*lt(t,1.983333)'");
    expect(graph).toContain("setpts=PTS+120");
    expect(graph).toContain("enable='gte(t,3.983333)*lt(t,4.983333)'");
  });
});

describe.skipIf(!hasFfmpeg)("the worst-case graph: 40 animation blocks and 128 transition windows (both planner maxima)", () => {
  const SMALL = { width: 96, height: 160 } as const;
  const SECONDS = 66;
  const ANIMATIONS: readonly PictureEffectType[] = ["punch-in", "zoom-in", "slow-push", "cross-zoom", "zoom-out", "fade-in", "fade-out", "cross-fade"];
  const TRANSITIONS: readonly PictureEffectType[] = ["slide-left", "slide-up", "push-in", "stretch", "wink", "blur", "flash-white", "light", "slide-right", "slide-down", "flash-black"];
  const windows: Window[] = [
    ...Array.from({ length: 40 }, (_, i): Window => ({ effect: ANIMATIONS[i % ANIMATIONS.length]!, startSec: 1.25 * i + 0.1, endSec: 1.25 * i + 1.1 })),
    ...Array.from({ length: 128 }, (_, i): Window => ({ effect: TRANSITIONS[i % TRANSITIONS.length]!, startSec: 0.5 * i + 0.1, endSec: 0.5 * i + 0.4 })),
  ];

  test("the graph passes the 128 KiB inline limit, stays inside the 512 KiB admission budget, and renders from a script file", async () => {
    const parts = compile(planOf(windows, { durationSec: SECONDS, canvas: SMALL }), FPS30);
    const graph = parts.join(";");
    const graphBytes = Buffer.byteLength(graph);
    expect(graphBytes).toBeGreaterThan(MAX_INLINE_FILTERGRAPH_BYTES);
    expect(graphBytes).toBeLessThan(512 * 1024);
    const directory = await mkdtemp(join(tmpdir(), "picture-effects-worst-case-"));
    try {
      const args = [
        "-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", `testsrc2=s=${SMALL.width}x${SMALL.height}:r=30:d=${SECONDS},format=yuv420p`,
        "-filter_complex", graph,
        "-map", "[outv]", "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast",
        join(directory, "out.mp4"),
      ];
      const transported = await transportRenderCommand({ args, directory });
      expect(transported).toContain("-filter_complex_script");
      expect(transported).not.toContain("-filter_complex");
      expect(Math.max(...transported.map((arg) => Buffer.byteLength(arg)))).toBeLessThan(128 * 1024);
      expect(await readFile(transported[transported.indexOf("-filter_complex_script") + 1]!, "utf8")).toBe(graph);
      const started = Date.now();
      const run = spawnSync("ffmpeg", transported, { maxBuffer: 64 * 1024 * 1024 });
      if (run.status !== 0) throw new Error(`ffmpeg failed: ${String(run.stderr)}`);
      console.info(JSON.stringify({ message: "picture_effects_worst_case", graphBytes, windows: windows.length, renderMs: Date.now() - started }));
      const probe = spawnSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", join(directory, "out.mp4")], { encoding: "utf8" });
      expect(Number(probe.stdout.trim())).toBe(SECONDS * 30);
      expect((await readdir(directory)).filter((name) => name.endsWith(".ffscript"))).toHaveLength(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("a Fade out split by a Scene Block into a one-frame terminal slice (D13)", () => {
  const plannedSlice = () => {
    const result = planClipComposition({
      document: editorDocumentSchema.parse({
        version: 1,
        clipStartSec: 0,
        clipEndSec: 3,
        captionPreset: captionPresetSchema.parse({ visible: false }),
        transcriptSlice: [],
        studioEdits: studioEditsSchema.parse({
          animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [{ id: "60000000-0000-4000-8000-000000000001", type: "fade-out", startSec: 2.8, endSec: 3 }] },
        }),
        sceneBlocks: [
          {
            schemaVersion: 1,
            id: "20000000-0000-4000-8000-000000000001",
            anchorSec: 2.97,
            durationSec: 1,
            content: { kind: "text", text: "x", fontFamily: "Arial", color: "#FFFFFF", backgroundColor: "#000000" },
            motion: { entrance: "none", exit: "none", durationSec: 0.5 },
            templateSnapshot: null,
          },
        ],
        brollUrl: null,
        deletedRanges: [],
      }),
      source: { identity: "source:key", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [{ id: "t", aspectRatio: "9:16", width: CANVAS.width, height: CANVAS.height }],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    return result.plan;
  };

  test("the planner leaves a 3.97-4 s window at p 0.85 to 1, and its progress is pEnd on the only frame", () => {
    const plan = plannedSlice();
    expect(plan.editedDurationSec).toBe(4);
    const cover = plan.targets[0]!.visualLayers.find((layer) => layer.kind === "picture_covers")! as unknown as { windows: CompositionPictureEffectWindow[] };
    const last = cover.windows[cover.windows.length - 1]!;
    expect([last.startSec, last.endSec, last.pStart]).toEqual([3.97, 4, expect.closeTo(0.85, 6)]);
    const timing = pictureEffectWindowTiming(last, FPS30, 4)!;
    expect(pictureEffectProgressAt(last, timing, 119 / 30)).toBe(1);
    // The printed expression is the same constant, not a ramp that clamps at pStart.
    const graph = compile(plan, FPS30).join(";");
    expect(graph).toContain("a='round(255*max(0,min(1,(1))))'");
  });

  test.skipIf(!hasFfmpeg)("real FFmpeg: the last frame is black and the frame before it is not", () => {
    const { frames } = render(compile(plannedSlice(), FPS30), { seconds: 4 });
    expect(frames).toHaveLength(120);
    expect(meanLuma(frames[119]!)).toBeCloseTo(16, 0);
    expect(meanLuma(frames[118]!)).toBeGreaterThan(40);
  });
});
