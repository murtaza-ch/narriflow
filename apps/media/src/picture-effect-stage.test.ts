import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLIP_COMPOSITION_PLAN_VERSION,
  LIGHT_FIELD_CONSTANTS,
  evaluatePictureEffect,
  isFrameCoverEffect,
  lightFieldAt,
  PICTURE_COVERS_Z_INDEX,
  PICTURE_EFFECTS_Z_INDEX,
  pictureEffectDefinition,
  pictureEffectProgressAt,
  pictureEffectRevealAlpha,
  pictureEffectWindowTiming,
  planClipComposition,
  type ClipCompositionPlan,
  type CompositionPictureEffectWindow,
  type PictureEffectType,
} from "@narriflow/composition-plan";
import { ANIMATION_TYPES, TRANSITION_TYPES, captionPresetSchema, editorDocumentSchema, studioEditsSchema, type FrameRate } from "@narriflow/validators";
import {
  bindCompositionPlanAudioInputs,
  compileClipCompositionCommand,
  compileCompositionPlanAudioSchedule,
  compileCompositionPlanVisualLayers,
} from "./composition-ffmpeg-adapter";
import { pictureEffectStageParts } from "./picture-effect-stage";
import { MAX_INLINE_FILTERGRAPH_BYTES, transportRenderCommand } from "./render-command-transport";

/**
 * The picture-effects export stage. String tests pin each recipe's filter shape, the half-open windows and the `fps`
 * stage clock. Real-FFmpeg tests render every effect and check the frame count, every timestamp, the frames outside
 * the window (bit for bit), and the window itself on the parity fixture (`parity-plan.md` §6) against the shared
 * model's samples.
 */

const CANVAS = { width: 270, height: 480 } as const;
const FPS30: FrameRate = { numerator: 30, denominator: 1 };
const NTSC: FrameRate = { numerator: 30000, denominator: 1001 };
const hasFfmpeg = spawnSync("ffmpeg", ["-hide_banner", "-version"], { encoding: "utf8" }).status === 0;
const ALL_EFFECTS: readonly PictureEffectType[] = [...TRANSITION_TYPES, ...ANIMATION_TYPES];

type Window = Partial<CompositionPictureEffectWindow> & Pick<CompositionPictureEffectWindow, "effect" | "startSec" | "endSec">;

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
  const effects = windows.filter((w) => !isFrameCoverEffect(w.effect));
  const covers = windows.filter((w) => isFrameCoverEffect(w.effect));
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
  test("a zoom is one windowed, centred perspective on the printed track, with the stage clock in front", () => {
    const parts = compile(planOf([{ effect: "zoom-in", startSec: 1, endSec: 1.5 }]));
    expect(parts).toHaveLength(1);
    const part = parts[0]!;
    expect(part.startsWith("[0:v]fps=30,perspective=eval=frame:x0='")).toBe(true);
    expect(part.endsWith("[outv]")).toBe(true);
    // Time inside perspective is (in-1)/F; the window is half-open on the half-frame between frames 29/30 and 44/45.
    expect(part).toContain("((in-1)/30-1)/0.5");
    expect(part).toContain(":interpolation=linear:enable='gte(t,0.983333)*lt(t,1.483333)'");
    // Anchor (0.5, 0.5) on a 270x480 frame: 135 and 240, each corner printing the scale once.
    expect(part).toContain("x0='(135*(1-1/");
    expect(part).toContain("x1='(135*(1+1/");
    expect(part).toContain("y0='(240*(1-1/");
    expect(part).toContain("y2='(240*(1+1/");
    expect(part).not.toContain("format=");
    // Progress is bound once per corner.
    expect(part.match(/st\(1,/g)).toHaveLength(8);
  });

  test("a slide is a piece: a mirrored strip cropped by the offset, then a one-axis Gaussian through sendcmd", () => {
    const part = graphOf([{ effect: "slide-left", startSec: 1, endSec: 1.6 }]);
    expect(part).toContain("fps=30[composition_picture_0_0]");
    expect(part).toContain("split=3");
    expect(part).toContain("trim=end_frame=30,setpts=PTS-STARTPTS");
    expect(part).toContain("trim=start_frame=30:end_frame=48,setpts=PTS-STARTPTS");
    expect(part).toContain("trim=start_frame=48,setpts=PTS-STARTPTS");
    expect(part).toContain("hflip,split=2");
    expect(part).toContain("hstack=inputs=3,crop=w=270:h=480:x='270-270*");
    // The piece's clock restarts at 0: it reads t plus the piece's first frame time.
    expect(part).toContain("(t+(30)/30)");
    expect(part).toContain("sendcmd=c='0-0.6 [expr] gblur@composition_picture_0_piece1 sigma max(0.01\\\\,270*");
    expect(part).toContain("gblur@composition_picture_0_piece1=sigma=0.01:sigmaV=0:steps=3");
    expect(part).toContain("format=yuv420p,setsar=1[composition_picture_0_1_p1]");
    expect(part).toContain("concat=n=3:v=1:a=0,settb=1/30,setpts=N,fps=30[");
    expect(part).not.toContain("enable=");
  });

  test("a vertical slide flips and stacks vertically, crops by y and blurs only vertically", () => {
    const part = graphOf([{ effect: "slide-down", startSec: 1, endSec: 1.6 }]);
    expect(part).toContain("vflip,split=2");
    expect(part).toContain("vstack=inputs=3,crop=w=270:h=480:x=0:y='480-480*");
    // Sigma is a share of the width on both axes.
    expect(part).toContain("gblur@composition_picture_0_piece1 sigmaV max(0.01\\\\,270*");
    expect(part).toContain("=sigma=0:sigmaV=0.01:steps=3");
  });

  test("Push in is two pieces split at the cut frame, each 11 radial taps averaged; the incoming side pads with mirrors", () => {
    const part = graphOf([{ effect: "push-in", startSec: 1, endSec: 1.6 }]);
    // The seam at 1.3 s is frame 39. Each side reads its 9 frames and the two after them, and returns the 9.
    expect(part).toContain("select='between(n,30,40)',settb=1/30,setpts=N,fps=330");
    expect(part).toContain("select='between(n,39,49)',settb=1/30,setpts=N,pad=");
    expect(part.match(/trim=start_frame=0:end_frame=9,setpts=PTS-STARTPTS/g)).toHaveLength(2);
    expect(part).toContain("concat=n=4:v=1:a=0");
    expect(part.match(/fps=330,scale=w='2\*round\(/g)).toHaveLength(2);
    expect(part.match(/tmix=frames=11,select='eq\(mod\(round\(t\*330\),11\),10\)',setpts='PTS-10\/\(330\*TB\)'/g)).toHaveLength(2);
    expect(part.match(/color=c=black:s=270x480:r=330:/g)).toHaveLength(2);
    // Each canvas comes before its `scale`, or enlarged taps wait for it in memory.
    expect(part.match(/color=c=black:s=270x480:r=330:[^;]*;[^;]*select='between[^;]*,scale=w='/g)).toHaveLength(2);
    // Taps come from the timestamp, never a frame counter.
    expect(part).toContain("mod(round(t*330),11)-5)/5");
    for (const [scale] of part.matchAll(/scale=w='[^']*'/g)) expect(scale).not.toMatch(/[(,]n[),/]/);
    // Incoming: 2.5x canvas with even mirrored borders (202 = 2 * round(0.75 * 270 / 2), 360 likewise).
    expect(part).toContain("pad=674:1200:202:360,fillborders=left=202:right=202:top=360:bottom=360:mode=mirror,fps=330");
    expect(part.match(/pad=/g)).toHaveLength(1);
    expect(part).toContain("scale=w='2*round(337*");
    expect(part).toContain(":h=-2:eval=frame:flags=bilinear:threads=1");
    expect(part.match(/overlay=x='\(W-w\)\/2':y='\(H-h\)\/2':eval=frame:shortest=1/g)).toHaveLength(2);
  });

  test("every Push in shares two chains: their number does not grow with the windows", () => {
    const pushes = (count: number): Window[] => Array.from({ length: count }, (_, i) => ({ effect: "push-in", startSec: i + 0.2, endSec: i + 0.8 }));
    const chains = (count: number) => compile(planOf(pushes(count), { durationSec: 61 })).join(";").match(/tmix=/g)?.length;
    expect([1, 6, 60].map(chains)).toEqual([2, 2, 2]);
  });

  test("touching Push ins read a frame once: a window starts inside the frames read after the one before it", () => {
    // Two outgoing slices, frames 30..32 and 33..35: the second starts on the first's two extra frames.
    const slice = (startSec: number, endSec: number): Window => ({ effect: "push-in", startSec, endSec, pStart: 0, pEnd: 0.3, durationSec: 0.6 });
    const part = graphOf([slice(1, 1.1), slice(1.1, 1.2)]);
    expect(part).toContain("select='between(n,30,34)+between(n,35,37)'");
    expect(part).toContain("trim=start_frame=0:end_frame=3,");
    expect(part).toContain("trim=start_frame=3:end_frame=6,");
  });

  test("Stretch blurs horizontally first, scales both axes per frame and centres the result on black", () => {
    const part = graphOf([{ effect: "stretch", startSec: 1, endSec: 1.6 }]);
    const blur = part.indexOf("=sigma=0.01:sigmaV=0:steps=3");
    const scale = part.indexOf("scale=w='2*round(135*");
    expect(blur).toBeGreaterThan(-1);
    expect(scale).toBeGreaterThan(blur);
    expect(part).toContain(":h='2*round(240*");
    expect(part).toContain(":eval=frame:flags=bilinear:threads=1");
    expect(part).toContain("color=c=black:s=270x480:r=30:d=0.583333");
    expect(part).toContain("overlay=x='(W-w)/2':y='(H-h)/2':eval=frame:shortest=1");
  });

  test("Light works in RGB inside its piece: a field drawn once, a straight mix overlay and an additive blend", () => {
    const part = graphOf([{ effect: "light", startSec: 1, endSec: 1.6 }]);
    expect(part).toContain("format=gbrp[");
    // A 27x48 field (a tenth of the canvas), one frame of it, repeated through blend and scaled by intensity.
    expect(part).toContain("color=c=black:s=27x48:r=30:d=0.016667,format=gray,geq=lum='255*");
    expect(part).toContain("color=c=black:s=27x48:r=30:d=0.583333,format=gray[");
    expect(part).toContain("blend=all_expr='min(255,B*");
    expect(part).toContain("a='0.7*alpha(X,Y)'");
    expect(part).toContain("r='alpha(X,Y)*(0.52/255*r(X,Y)+0.1)'");
    expect(part).toContain("b='alpha(X,Y)*(0.52/255*b(X,Y)+0)'");
    expect(part).toContain("overlay=format=gbrp:shortest=1");
    expect(part).toContain("blend=all_mode=addition:shortest=1");
    expect(part).not.toContain("premultiplied");
    expect(part).toContain("format=yuv420p,setsar=1");
    // Red tint is 1 throughout: printed as a constant.
    expect(part).toContain("r='255*1'");
  });

  test("a blur is sendcmd into a named, windowed gblur with steps=3; every window gets its own name", () => {
    const part = graphOf([
      { effect: "blur", startSec: 1, endSec: 1.6 },
      { effect: "wink", startSec: 2, endSec: 2.6 },
    ]);
    const names = [...part.matchAll(/gblur@([A-Za-z0-9_]+)=sigma=0\.01:steps=3:enable='/g)].map((match) => match[1]!);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
    for (const name of names) {
      expect(part).toContain(`[expr] gblur@${name} sigma max(0.01\\\\,270*`);
      expect(part).toContain(`[expr] gblur@${name} sigmaV max(0.01\\\\,270*`);
    }
    // The ramp reads sendcmd's frame time T.
    expect(part).toContain("sendcmd=c='0.983333-1.583333 [expr] gblur@");
    expect(part).toContain("max(0\\\\,min(1\\\\,(T-1)/0.6))");
  });

  test("Wink is the Blur recipe plus two feathered bars: a 2-pixel ramp scaled to the canvas, one flipped", () => {
    const part = graphOf([{ effect: "wink", startSec: 1, endSec: 1.6 }]);
    expect(part).toContain("color=c=black:s=2x480:r=30:d=0.583333,setpts=PTS+30,format=yuva420p,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='255*min(1,max(0,(Y+0.5)/28.8))");
    expect(part).toContain("scale=270:480:flags=neighbor,split=2");
    expect(part).toContain("vflip[");
    // Bottom bar top edge: H (1.06 reveal - 0.06); the top bar is its mirror.
    expect(part).toContain("overlay=x=0:y='round(480*(1.06*");
    expect(part).toContain("overlay=x=0:y='-round(480*(1.06*");
    expect((part.match(/eval=frame:eof_action=pass:repeatlast=0:shortest=0:enable='gte\(t,0.983333\)\*lt\(t,1.583333\)'/g) ?? []).length).toBe(2);
    expect(part.indexOf("gblur@")).toBeLessThan(part.indexOf("overlay=x=0:y='round("));
  });

  test("a flash is an alpha cover: a tiny source, geq on the printed alpha track, scaled, overlaid in its window", () => {
    const part = graphOf([{ effect: "flash-black", startSec: 1, endSec: 1.6 }]);
    expect(part).toContain("color=c=0x000000:s=2x2:r=30:d=0.583333,setpts=PTS+30,format=yuva420p,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='round(255*max(0,min(1,");
    expect(part).toContain("root(ld(0)*");
    expect(part).toContain("scale=270:480:flags=neighbor");
    expect(part).toContain("overlay=eof_action=pass:repeatlast=0:shortest=0:enable='gte(t,0.983333)*lt(t,1.583333)'");
    // The cover's clock is its own frame time T, not t.
    expect(part).toContain("(T-1)/0.6");
    expect(graphOf([{ effect: "flash-white", startSec: 1, endSec: 1.6 }])).toContain("color=c=0xFFFFFF:s=2x2");
  });

  test("Cross fade, Fade in and Fade out are frame-top covers on their own layer, off the picture", () => {
    for (const effect of ["cross-fade", "fade-in", "fade-out"] as const) {
      const part = graphOf([{ effect, startSec: 1, endSec: 1.6 }]);
      expect(part).toContain("geq=");
      expect(part).not.toContain("perspective");
      expect(part).not.toContain("gblur");
      expect(part).not.toContain("trim=");
    }
  });

  test("only Light converts the picture to RGB, and only inside its own piece", () => {
    for (const effect of ALL_EFFECTS.filter((effect) => effect !== "light")) {
      const part = graphOf([{ effect, startSec: 1, endSec: 1.6 }]);
      expect(part).not.toContain("gbrp");
      expect(part).not.toContain("colorchannelmixer");
    }
  });

  test("no expression carries a `;`: every part of every effect is one filter-graph statement", () => {
    for (const effect of ALL_EFFECTS) {
      const parts = compile(planOf([{ effect, startSec: 1, endSec: 1.6 }]));
      for (const part of parts) expect(part).not.toContain(";");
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
    expect(graphOf([{ effect: "zoom-in", startSec: 1.001, endSec: 1.601 }], NTSC)).toContain("(in-1)*1001/30000");
    const push = graphOf([{ effect: "push-in", startSec: 1.001, endSec: 1.601 }], NTSC);
    expect(push).toContain("fps=330000/1001");
    expect(push).toContain("round(t*330000/1001)");
    expect(push).toContain("concat=n=4:v=1:a=0,settb=1001/30000,setpts=N,fps=30000/1001[");
  });

  test("a plan with picture layers needs the frame rate", () => {
    expect(() => compile(planOf([{ effect: "zoom-in", startSec: 1, endSec: 1.5 }]), null)).toThrow(
      "clip_composition_picture_effects_fps_missing",
    );
  });

  test("windows are half-open at frame centres, and a window shorter than a frame paints nothing", () => {
    // Frame k is inside when S <= (k + 0.5) / 30 < E. From 1.05 s the first frame is k = 31.
    const part = graphOf([{ effect: "blur", startSec: 1.05, endSec: 1.55 }]);
    expect(part).toContain("enable='gte(t,1.016667)*lt(t,1.516667)'");
    expect(graphOf([{ effect: "blur", startSec: 1.0, endSec: 1.01 }])).toBe("[0:v]fps=30[outv]");
    expect(graphOf([{ effect: "slide-left", startSec: 1.0, endSec: 1.01 }])).toBe("[0:v]fps=30[outv]");
  });

  test("a window that runs to the clip end reaches its end pose on the last frame", () => {
    // 3 s at 30 fps: the last frame is at 89/30. The Fade out's p must be 1 there, so its progress ends at that time.
    expect(graphOf([{ effect: "fade-out", startSec: 2.4, endSec: 3 }])).toContain("(T-2.4)/0.566666667");
  });

  test("a sliced Animation keeps its own progress range", () => {
    expect(graphOf([{ effect: "cross-fade", startSec: 1, endSec: 1.5, pStart: 0.5, pEnd: 1 }])).toContain(
      "max(0.5,min(1,0.5+(T-1)/0.5*0.5))",
    );
  });

  test("an Animation's zoom runs before a Transition, covers last (D11)", () => {
    const part = graphOf([
      { effect: "flash-black", startSec: 1, endSec: 1.6 },
      { effect: "slide-up", startSec: 2, endSec: 2.5 },
      { effect: "zoom-in", startSec: 0.5, endSec: 2.8 },
    ]);
    const zoom = part.indexOf("perspective=");
    expect(zoom).toBeGreaterThan(-1);
    expect(part.indexOf("vstack")).toBeGreaterThan(zoom);
    expect(part.indexOf("geq=lum='lum(X,Y)'")).toBeGreaterThan(part.indexOf("vstack"));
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
    const parts = compile(
      planOf([
        { effect: "zoom-in", startSec: 1, endSec: 1.5 },
        { effect: "fade-out", startSec: 2.5, endSec: 3 },
      ]),
    );
    expect(parts.join(";").match(/fps=30\b/g)).toHaveLength(1);
    expect(parts[0]).toContain("[0:v]fps=30,");
    expect(parts.at(-1)).toEndWith("[outv]");
  });

  test("a plan with no picture layer compiles exactly as before, with or without a frame rate", () => {
    const none = planOf([]);
    expect(compile(none, FPS30)).toEqual(["[0:v]null[outv]"]);
    expect(compile(none, null)).toEqual(["[0:v]null[outv]"]);
    expect(compile(none, NTSC, { input: "[a]", output: "[b]" })).toEqual(["[a]null[b]"]);
  });

  test("the command interval of a window at the clip start never starts before 0", () => {
    for (const start of [0, 0.01]) {
      const part = graphOf([{ effect: "blur", startSec: start, endSec: 0.6 }]);
      expect(part).toContain("sendcmd=c='0-0.583333 [expr] gblur@");
      expect(part).not.toContain("sendcmd=c='(-");
      expect(part).toContain("enable='gte(t,(-0.016667))*lt(t,0.583333)'");
    }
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

  test("a layer with no window only sets the frame clock", () => {
    const [layer] = planOf([{ effect: "zoom-in", startSec: 1, endSec: 1.5 }]).targets[0]!.visualLayers;
    if (layer?.kind !== "picture_effects") throw new Error("the plan has no effect layer");
    const parts = pictureEffectStageParts({ layer: { ...layer, windows: [] }, canvas: layer.destination, fps: { numerator: 30_000, denominator: 1001 }, clipEndSec: 2, source: "[in]", output: "[out]", prefix: "p", stageClock: true });
    expect(parts).toEqual(["[in]fps=30000/1001[out]"]);
  });

  test("is rejected: a layer that is not the full canvas", () => {
    expect(compileWindow({}, { destination: { x: 0, y: 0, width: 300, height: 480 } })).toThrow("invalid_clip_composition_visual_destination");
    expect(compileWindow({}, { destination: { x: 0, y: 0, width: 200, height: 480 } })).toThrow(invalid);
    expect(compileWindow({}, { destination: { x: 0, y: 10, width: 270, height: 470 } })).toThrow(invalid);
  });

  test("is rejected: a layer out of z order or beyond the clip", () => {
    expect(compileWindow({}, { zIndex: 26 })).not.toThrow();
    expect(compileWindow({}, { activeRange: { startSec: 1, endSec: 99 }, windows: undefined })).toThrow();
  });

  test("is rejected: a frame-top cover on the effects layer, and a picture track on the covers layer", () => {
    for (const effect of ["zoom-in", "push-in", "light", "wink"] as const) {
      const covers = planOf([{ effect, startSec: 1, endSec: 1.5 }]);
      (covers.targets[0] as unknown as { visualLayers: { kind: string }[] }).visualLayers[0]!.kind = "picture_covers";
      expect(() => compile(covers)).toThrow(invalid);
    }
    const fade = planOf([{ effect: "fade-out", startSec: 1, endSec: 1.5 }]);
    (fade.targets[0] as unknown as { visualLayers: { kind: string }[] }).visualLayers[0]!.kind = "picture_effects";
    expect(() => compile(fade)).toThrow(invalid);
  });

  test("is rejected: two piece Transitions that overlap in frames", () => {
    for (const second of ["slide-up", "push-in", "stretch", "light"] as const) {
      const plan = planOf([
        { effect: "slide-left", startSec: 1, endSec: 1.6 },
        { effect: second, startSec: 1.3, endSec: 1.9 },
      ]);
      expect(() => compile(plan)).toThrow(invalid);
    }
    // Touching windows are fine.
    expect(() => compile(planOf([
      { effect: "slide-left", startSec: 1, endSec: 1.6 },
      { effect: "push-in", startSec: 1.6, endSec: 2.2 },
    ]))).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Real FFmpeg
// ---------------------------------------------------------------------------

const PIXELS = CANVAS.width * CANVAS.height;
const FRAME_BYTES = (PIXELS * 3) / 2;

/**
 * The parity fixture (`parity-plan.md` §6), at test size: red until `cutSec`, blue from it. Each frame carries grey
 * ticks every 10% along its four edges (distinct levels: position reads from pixels), a full-height white bar at
 * x = 30% and a full-width one at y = 30% (4 px each), and a 2-pixel checker in the centre.
 */
const FIXTURE = { band: Math.round(0.06 * CANVAS.width), bar: 4, barX: Math.round(0.3 * CANVAS.width), barY: Math.round(0.3 * CANVAS.height) };
function fixtureSource(seconds: number, cutSec: number, rate = "30"): string {
  const { band, bar, barX, barY } = FIXTURE;
  const grey = `if(lt(Y,${band}),40+18*floor(10*X/W),if(gte(Y,H-${band}),49+18*floor(10*X/W),if(lt(X,${band}),44+18*floor(10*Y/H),if(gte(X,W-${band}),53+18*floor(10*Y/H),-1))))`;
  const channel = (base: string) =>
    `if(gte(${grey},0),${grey},if(between(X,${barX},${barX + bar - 1})+between(Y,${barY},${barY + bar - 1}),255,if(lt(abs(X-W/2),${0.1 * CANVAS.width})*lt(abs(Y-H/2),${0.1 * CANVAS.width}),255*mod(floor(X/2)+floor(Y/2),2),${base})))`;
  return (
    `color=c=black:s=${CANVAS.width}x${CANVAS.height}:r=${rate}:d=${seconds},format=gbrp,` +
    `geq=r='${channel(`255*lt(T,${cutSec})`)}':g='${channel("0")}':b='${channel(`255*gte(T,${cutSec})`)}',format=yuv420p`
  );
}
const testsrc = (seconds: number, rate = "30") => `testsrc2=s=${CANVAS.width}x${CANVAS.height}:r=${rate}:d=${seconds},format=yuv420p`;

/** Renders `source` through `parts` (null: the stage clock only) and returns raw frames (yuv420p, or rgb24). */
function render(parts: readonly string[] | null, options: { fps?: FrameRate; source?: string; before?: string; rgb?: boolean } = {}): Buffer[] {
  const fps = options.fps ?? FPS30;
  const rate = fps.denominator === 1 ? `${fps.numerator}` : `${fps.numerator}/${fps.denominator}`;
  // `before` stands in for the cut path: the stage reads `[cut]` instead of `[0:v]`.
  const head = options.before ? [`[0:v]${options.before}[cut]`] : [];
  const graph = [...head, ...(parts ?? [`${options.before ? "[cut]" : "[0:v]"}fps=${rate}[outv]`])].join(";");
  const run = spawnSync(
    "ffmpeg",
    [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", options.source ?? testsrc(3, rate),
      "-filter_complex", graph,
      "-map", "[outv]", "-fps_mode", "passthrough", "-pix_fmt", options.rgb ? "rgb24" : "yuv420p", "-f", "rawvideo", "-",
    ],
    { maxBuffer: 512 * 1024 * 1024 },
  );
  if (run.status !== 0) throw new Error(`ffmpeg failed: ${String(run.stderr)}\n${graph.slice(0, 2000)}`);
  const all = run.stdout as Buffer;
  const size = options.rgb ? PIXELS * 3 : FRAME_BYTES;
  const frames: Buffer[] = [];
  for (let at = 0; at + size <= all.length; at += size) frames.push(all.subarray(at, at + size));
  return frames;
}

/** `framecrc` lines (stream, dts, pts, duration, size, crc) of the graph's output. */
function frameCrcs(graph: string, source = testsrc(3)): string[] {
  const run = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", source, "-filter_complex", graph, "-map", "[outv]", "-pix_fmt", "yuv420p", "-f", "framecrc", "-"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (run.status !== 0) throw new Error(`ffmpeg failed: ${run.stderr}`);
  return run.stdout.split("\n").filter((line) => line && !line.startsWith("#"));
}

const luma = (frame: Buffer) => frame.subarray(0, PIXELS);
const meanLuma = (frame: Buffer) => {
  let sum = 0;
  for (const value of luma(frame)) sum += value;
  return sum / PIXELS;
};
const maxDiff = (a: Buffer, b: Buffer) => {
  let peak = 0;
  for (let at = 0; at < a.length; at++) peak = Math.max(peak, Math.abs(a[at]! - b[at]!));
  return peak;
};
const at = (frame: Buffer, x: number, y: number) => frame[y * CANVAS.width + x]!;

/**
 * The luma profile of a bright line across `along` ("x": columns of rows `from..to`, "y": rows of columns
 * `from..to`), restricted to `lo..hi`: its centroid (pixel centres) and standard deviation, over the excess above the
 * median.
 */
function lineProfile(frame: Buffer, along: "x" | "y", from: number, to: number, lo: number, hi: number) {
  const values: number[] = [];
  for (let position = lo; position < hi; position++) {
    let sum = 0;
    for (let other = from; other < to; other++) sum += along === "x" ? at(frame, position, other) : at(frame, other, position);
    values.push(sum / (to - from));
  }
  const median = [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  let mass = 0;
  let first = 0;
  let second = 0;
  values.forEach((value, index) => {
    const excess = Math.max(0, value - median - 2);
    const centre = lo + index + 0.5;
    mass += excess;
    first += excess * centre;
    second += excess * centre * centre;
  });
  const centroid = first / mass;
  return { centroid, std: Math.sqrt(Math.max(0, second / mass - centroid * centroid)), mass };
}

/** A 4-pixel box has variance (4² - 1) / 12 on the pixel grid: the Gaussian sigma of a measured std. */
const sigmaOf = (std: number) => Math.sqrt(Math.max(0, std * std - (FIXTURE.bar ** 2 - 1) / 12));

/** The fixture's vertical bar centre and horizontal bar centre, in continuous pixel coordinates. */
const BAR_X = FIXTURE.barX + FIXTURE.bar / 2;
const BAR_Y = FIXTURE.barY + FIXTURE.bar / 2;

describe.skipIf(!hasFfmpeg)("real FFmpeg: every effect keeps the frame count, the timestamps and the frames outside its window", () => {
  const plain = frameCrcs("[0:v]fps=30[outv]");
  const timestamps = (lines: readonly string[]) => lines.map((line) => line.split(",").slice(1, 4).join());

  test("the baseline has 90 frames", () => {
    expect(plain).toHaveLength(90);
  });

  test.each(ALL_EFFECTS.map((effect) => [effect] as const))("%s: framecrc equal outside the window, every pts and duration equal", (effect) => {
    // 1.0 s to 1.6 s: frames 30..47.
    const lines = frameCrcs(compile(planOf([{ effect, startSec: 1, endSec: 1.6 }])).join(";"));
    expect(lines).toHaveLength(90);
    expect(timestamps(lines)).toEqual(timestamps(plain));
    const changed = lines.flatMap((line, k) => (line === plain[k] ? [] : [k]));
    expect(changed.length).toBeGreaterThan(10);
    expect(changed.every((k) => k >= 30 && k < 48)).toBe(true);
    // The centre of the window changed.
    expect(changed).toContain(39);
  });

  test.each(ALL_EFFECTS.map((effect) => [effect] as const))("%s: a window that runs to the clip end keeps everything before it", (effect) => {
    const lines = frameCrcs(compile(planOf([{ effect, startSec: 2.4, endSec: 3 }])).join(";"));
    expect(lines).toHaveLength(90);
    expect(timestamps(lines)).toEqual(timestamps(plain));
    for (let k = 0; k < 72; k++) expect(lines[k]).toBe(plain[k]!);
  });

  test("30000/1001: frame count and timestamps are unchanged through every piece kind, a zoom, a cover and a fade", () => {
    const rate = "30000/1001";
    const ntscPlain = frameCrcs(`[0:v]fps=${rate}[outv]`, testsrc(3, rate));
    const lines = frameCrcs(
      compile(
        planOf([
          { effect: "slide-left", startSec: 0.2, endSec: 0.7 },
          { effect: "push-in", startSec: 0.8, endSec: 1.3 },
          { effect: "stretch", startSec: 1.4, endSec: 1.9 },
          { effect: "light", startSec: 2, endSec: 2.4 },
          { effect: "zoom-in", startSec: 0.5, endSec: 1.5 },
          { effect: "flash-white", startSec: 2.45, endSec: 2.6 },
          { effect: "fade-out", startSec: 2.6, endSec: 2.9 },
        ]),
        NTSC,
      ).join(";"),
      testsrc(3, rate),
    );
    expect(ntscPlain).toHaveLength(90);
    expect(timestamps(lines)).toEqual(timestamps(ntscPlain));
  });

  test.each([
    ["24", { numerator: 24, denominator: 1 } as FrameRate],
    ["24000/1001", { numerator: 24000, denominator: 1001 } as FrameRate],
  ] as const)("%s fps: one-frame concat pieces (0.2 s Push in and 1-frame head piece) drop zero frames and keep every outside frame identical", (rate, fps) => {
    const baseline = frameCrcs(`[0:v]fps=${rate}[outv]`, testsrc(3, rate));
    expect(baseline).toHaveLength(72);
    // 0.2 s Push in at 1.027 s produces a 1-frame incoming piece; a 0.04..0.6 s Slide leaves a 1-frame head piece.
    for (const window of [
      { effect: "push-in" as const, startSec: 1.027, endSec: 1.227 },
      { effect: "slide-left" as const, startSec: 0.04, endSec: 0.6 },
    ]) {
      const lines = frameCrcs(compile(planOf([window]), fps).join(";"), testsrc(3, rate));
      expect(lines).toHaveLength(baseline.length);
      expect(timestamps(lines)).toEqual(timestamps(baseline));
      const timing = pictureEffectWindowTiming(windowOf(window), fps, 3)!;
      for (let k = 0; k < baseline.length; k++) {
        if (k < timing.firstFrame || k >= timing.endFrame) {
          expect(lines[k]).toBe(baseline[k]!);
        }
      }
    }
  });
});

describe.skipIf(!hasFfmpeg)("real FFmpeg: Push ins that share a chain", () => {
  const push = (startSec: number, durationSec: number): Window => ({ effect: "push-in", startSec, endSec: startSec + durationSec });
  const slice = (startSec: number, endSec: number, pStart: number, pEnd: number): Window => ({ effect: "push-in", startSec, endSec, pStart, pEnd, durationSec: 0.6 });

  test.each([
    ["different lengths, clip start and clip end", FPS30, [push(0, 0.6), push(1, 0.31), push(1.7, 1.2), push(3.05, 0.123), push(4.1, 0.9)]],
    ["different lengths at 30000/1001", NTSC, [push(0, 0.6), push(1, 0.31), push(1.7, 1.2), push(3.05, 0.123), push(4.1, 0.9)]],
    ["touching, down to one frame", FPS30, [push(1, 0.6), push(1.6, 0.4), push(2, 0.1), push(2.1, 0.034), push(2.134, 0.034), push(2.168, 0.6)]],
    ["slices of a window, with their own progress ranges", FPS30, [slice(1, 1.2, 0, 1 / 3), slice(1.2, 1.3, 1 / 3, 0.5), slice(1.3, 1.6, 0.5, 1), slice(4.97, 5, 0.85, 1)]],
    ["between a Slide, a Stretch and a Light", NTSC, [push(0.5, 0.6), { effect: "slide-left", startSec: 1.1, endSec: 1.6 }, push(1.6, 0.5), { effect: "stretch", startSec: 2.1, endSec: 2.6 }, { effect: "light", startSec: 3, endSec: 3.5 }, push(3.5, 0.6)]],
  ] as [string, FrameRate, Window[]][])("%s: each window draws the frames it draws alone", (_, fps, windows) => {
    const source = testsrc(5, `${fps.numerator}/${fps.denominator}`);
    const crcs = (list: readonly Window[]) => frameCrcs(compile(planOf(list, { durationSec: 5 }), fps).join(";"), source);
    const expected = frameCrcs(`[0:v]fps=${fps.numerator}/${fps.denominator}[outv]`, source);
    for (const window of windows) {
      const { firstFrame, endFrame } = pictureEffectWindowTiming(windowOf(window), fps, 5)!;
      expected.splice(firstFrame, endFrame - firstFrame, ...crcs([window]).slice(firstFrame, endFrame));
    }
    expect(crcs(windows)).toEqual(expected);
  }, 60_000);

  test("the most Transitions a plan can hold, all Push ins, render every frame", () => {
    const windows = Array.from({ length: 128 }, (_, i) => push(0.2 + 0.4 * i, 0.3));
    const lines = frameCrcs(compile(planOf(windows, { durationSec: 52 })).join(";"), testsrc(52));
    expect(lines).toHaveLength(52 * 30);
  }, 60_000);

  test("memory stays flat: more Push ins add none, and the picture after one does not queue behind it", () => {
    const seconds = 40;
    // FFmpeg's own peak, compared as a ratio: its unit differs between Linux and macOS.
    const peak = (windows: readonly Window[]) => {
      const graph = compile(planOf(windows, { durationSec: seconds })).join(";");
      const run = spawnSync("ffmpeg", ["-hide_banner", "-benchmark", "-f", "lavfi", "-i", testsrc(seconds), "-filter_complex", graph, "-map", "[outv]", "-f", "null", "-"], { encoding: "utf8" });
      if (run.status !== 0) throw new Error(`ffmpeg failed: ${run.stderr}`);
      return Number(run.stderr.match(/maxrss=(\d+)/)![1]);
    };
    const early = peak([push(1, 0.6)]);
    const late = peak([push(38, 0.6)]);
    const twenty = peak(Array.from({ length: 20 }, (_, i) => push(1 + 1.9 * i, 0.6)));
    console.info(JSON.stringify({ message: "push_in_memory", early, late, twenty }));
    expect(early).toBeLessThan(1.6 * late);
    expect(twenty).toBeLessThan(1.6 * late);
  }, 120_000);
});

describe.skipIf(!hasFfmpeg)("real FFmpeg: rest poses", () => {
  const baseline = render(null);
  // Light converts its piece to RGB and back (chroma resampled on testsrc2's saturated edges); Wink's control rests at 1 on both axes.
  const REST_TOLERANCE: Partial<Record<string, number>> = { light: 24, wink: 14 };

  test.each(ALL_EFFECTS.map((effect) => [effect] as const))("%s: the first frame (p = 0) and a clip-end last frame (p = 1) are at rest when the model says so", (effect) => {
    const first = render(compile(planOf([{ effect, startSec: 1, endSec: 1.6 }])))[30]!;
    const last = render(compile(planOf([{ effect, startSec: 2.4, endSec: 3 }])))[89]!;
    for (const [frame, p, k] of [[first, 0, 30], [last, 1, 89]] as const) {
      const s = evaluatePictureEffect(effect, p, 0.6);
      const rest =
        s.scaleX === 1 && s.scaleY === 1 && s.offsetX === 0 && s.offsetY === 0 && s.radial === 0 && s.preBlurX === 0 &&
        s.blurX === 0 && s.blurY === 0 && s.blur <= 1 / 1440 && s.reveal === 1 && (s.light?.intensity ?? 0) === 0 &&
        s.covers.every((cover) => cover.alpha === 0);
      const delta = maxDiff(frame, baseline[k]!);
      if (rest) expect(delta).toBeLessThanOrEqual(REST_TOLERANCE[effect] ?? 0);
      else expect(delta).toBeGreaterThan(8);
    }
  }, 30_000);

  test("a fade out that ends at the clip end is full black on the last frame, a fade in is full black on its first", () => {
    const fadeOut = render(compile(planOf([{ effect: "fade-out", startSec: 2, endSec: 3 }])));
    expect(maxDiff(luma(fadeOut[89]!), Buffer.alloc(PIXELS, 16))).toBe(0);
    const fadeIn = render(compile(planOf([{ effect: "fade-in", startSec: 0, endSec: 1 }])));
    expect(maxDiff(luma(fadeIn[0]!), Buffer.alloc(PIXELS, 16))).toBe(0);
    expect(maxDiff(fadeIn[30]!, baseline[30]!)).toBe(0);
  });

  test("an Animation and a Transition compose: a zoom under a flash changes exactly the union of their frames", () => {
    const both = render(
      compile(
        planOf([
          { effect: "zoom-in", startSec: 0.8, endSec: 1.8 },
          { effect: "flash-black", startSec: 1.1, endSec: 1.5 },
        ]),
      ),
    );
    expect(both).toHaveLength(90);
    for (let k = 0; k < 90; k++) {
      const inside = k >= 24 && k < 54;
      expect(maxDiff(both[k]!, baseline[k]!) > 0).toBe(inside && k > 24);
    }
    // At the flash's peak the picture is black over the zoom.
    expect(meanLuma(both[39]!)).toBeLessThan(18);
  }, 30_000);
});

describe.skipIf(!hasFfmpeg)("real FFmpeg: the parity fixture", () => {
  // 2 s, red until 1.0 s; every Transition window 0.75-1.25 s holds frames 22..36 and cuts on frame 30.
  const SOURCE = fixtureSource(2, 1);
  const WINDOW = { startSec: 0.75, endSec: 1.25 } as const;
  const DURATION = WINDOW.endSec - WINDOW.startSec;
  const baseline = render(null, { source: SOURCE });
  const renderEffect = (effect: PictureEffectType, rgb = false) =>
    render(compile(planOf([{ effect, ...WINDOW }], { durationSec: 2 })), { source: SOURCE, rgb });
  const timing = pictureEffectWindowTiming({ ...WINDOW, pStart: 0, pEnd: 1 }, FPS30, 2)!;
  const progressOf = (k: number) => pictureEffectProgressAt({ ...WINDOW, pStart: 0, pEnd: 1 }, timing, k / 30);
  const modelAt = (effect: PictureEffectType, k: number) => evaluatePictureEffect(effect, progressOf(k), DURATION);
  /** Mean of the red and blue planes over the centre rows, from yuv420p chroma: Cr above 128 is red, Cb above 128 blue. */
  const hue = (frame: Buffer) => {
    const chroma = PIXELS / 4;
    let cb = 0;
    let cr = 0;
    for (let i = 0; i < chroma; i++) {
      cb += frame[PIXELS + i]!;
      cr += frame[PIXELS + chroma + i]!;
    }
    return cr > cb ? "red" : "blue";
  };

  test("the fixture is red before 1.0 s and blue from it, 60 frames", () => {
    expect(baseline).toHaveLength(60);
    expect(hue(baseline[29]!)).toBe("red");
    expect(hue(baseline[30]!)).toBe("blue");
    expect(timing.firstFrame).toBe(22);
    expect(timing.endFrame).toBe(37);
    expect(progressOf(30)).toBe(0.5);
  });

  test.each(["slide-left", "slide-right", "slide-up", "slide-down", "push-in", "stretch", "wink", "blur", "zoom-in"] as const)(
    "%s: the outgoing side is on screen before the cut frame and the incoming one from it",
    (effect) => {
      const frames = renderEffect(effect);
      expect(hue(frames[29]!)).toBe("red");
      expect(hue(frames[30]!)).toBe("blue");
    },
  );

  /**
   * Frame k of the fixture through FFmpeg's own one-axis `gblur steps=3` at `sigma`. A window's blur is read against
   * it, measured the same way, not against the analytic sigma: a profile's tails sink into the background, so its
   * measured spread runs under the sigma (a 7 px blur reads as about 5.4).
   */
  const blurredFixture = new Map<string, Buffer[]>();
  const referenceFrame = (k: number, axis: "x" | "y", sigma: number) => {
    const key = `${axis}:${sigma.toFixed(3)}`;
    if (!blurredFixture.has(key)) {
      const blur = axis === "x" ? `sigma=${sigma}:sigmaV=0` : `sigma=0:sigmaV=${sigma}`;
      blurredFixture.set(key, render([`[0:v]fps=30,gblur=${blur}:steps=3[outv]`], { source: SOURCE }));
    }
    return blurredFixture.get(key)![k]!;
  };
  const SLIDES = {
    x: { size: CANVAS.width, bar: BAR_X, other: BAR_Y, across: [300, 440], reach: 40, flat: [170, 250] },
    y: { size: CANVAS.height, bar: BAR_Y, other: BAR_X, across: [170, 250], reach: 50, flat: [300, 440] },
  } as const;

  test.each([
    ["slide-left", "x"],
    ["slide-right", "x"],
    ["slide-up", "y"],
    ["slide-down", "y"],
  ] as const)("%s: the bar moves by the model's offset, blurs on one axis by the model's sigma, and the cut shows the mirrored tile", (effect, axis) => {
    const frames = renderEffect(effect);
    const { size, bar, other, across, reach, flat } = SLIDES[axis as "x" | "y"];
    const flatAxis = axis === "x" ? "y" : "x";
    /** The bar's profile around `centre` in `frame`, and the same window, moved back onto the still bar, in FFmpeg's own blur. */
    const measure = (frame: Buffer, k: number, centre: number, sigma: number) => {
      const lo = Math.max(FIXTURE.band, Math.round(centre - reach));
      const hi = Math.min(size - FIXTURE.band, Math.round(centre + reach));
      const shift = Math.round(centre - bar);
      return {
        profile: lineProfile(frame, axis, across[0], across[1], lo, hi),
        reference: lineProfile(referenceFrame(k, axis, sigma), axis, across[0], across[1], lo - shift, hi - shift),
      };
    };
    for (const k of [24, 25, 34, 35, 36]) {
      const s = modelAt(effect, k);
      const offset = axis === "x" ? s.offsetX : s.offsetY;
      const sigma = (axis === "x" ? s.blurX : s.blurY) * CANVAS.width;
      const expected = bar + offset * size;
      const { profile, reference } = measure(frames[k]!, k, expected, sigma);
      // crop lands on even pixels (chroma subsampling).
      expect([effect, k, Math.abs(profile.centroid - expected) <= 1.5]).toEqual([effect, k, true]);
      expect([effect, k, Math.abs(profile.std / reference.std - 1) < 0.12]).toEqual([effect, k, true]);
    }
    // At the cut the offset is a full size either way: the mirrored picture, its bar at size - x and its ticks reversed.
    const cut = frames[30]!;
    const s = modelAt(effect, 30);
    expect(Math.abs(axis === "x" ? s.offsetX : s.offsetY)).toBe(1);
    const sigma = (axis === "x" ? s.blurX : s.blurY) * CANVAS.width;
    const { profile: mirrored, reference } = measure(cut, 30, size - bar, sigma);
    expect(Math.abs(mirrored.centroid - (size - bar))).toBeLessThanOrEqual(1.5);
    expect(Math.abs(mirrored.std / reference.std - 1)).toBeLessThan(0.12);
    if (axis === "x") {
      // Top-edge ticks read right to left.
      expect(at(cut, 30, 8)).toBeGreaterThan(at(cut, 240, 8));
      expect(at(baseline[30]!, 30, 8)).toBeLessThan(at(baseline[30]!, 240, 8));
    } else {
      // Left-edge ticks read bottom to top.
      expect(at(cut, 8, 60)).toBeGreaterThan(at(cut, 8, 420));
      expect(at(baseline[30]!, 8, 60)).toBeLessThan(at(baseline[30]!, 8, 420));
    }
    // One axis only: the perpendicular bar stays where it was, and sharp.
    const perpendicular = lineProfile(cut, flatAxis, flat[0], flat[1], other - 20, other + 20);
    expect(Math.abs(perpendicular.centroid - other)).toBeLessThanOrEqual(0.5);
    expect(sigmaOf(perpendicular.std)).toBeLessThan(0.6);
  }, 30_000);

  test("push in: 1 -> 2.0 then 0.5 -> 1 about the centre, a radial smear, and mirrored tiles with no black gap", () => {
    const frames = renderEffect("push-in");
    const centre = CANVAS.width / 2;
    for (const k of [24, 27, 29, 30, 32, 34]) {
      const s = modelAt("push-in", k);
      const expected = centre + (BAR_X - centre) * s.scaleX;
      const profile = lineProfile(frames[k]!, "x", 290, 340, Math.round(expected - 26), Math.round(expected + 26));
      const measuredScale = (centre - profile.centroid) / (centre - BAR_X);
      expect([k, measuredScale]).toEqual([k, expect.closeTo(s.scaleX, 1)]);
      expect(Math.abs(measuredScale / s.scaleX - 1)).toBeLessThan(0.03);
      // Taps at scale S (1 + r k / 5): the bar spreads by r S |dx| sqrt(0.4) around its centre.
      const spread = s.radial * s.scaleX * (centre - BAR_X) * Math.sqrt(0.4);
      const width = Math.sqrt((s.scaleX * FIXTURE.bar) ** 2 / 12 + spread ** 2);
      if (spread > 2) expect(profile.std / width).toBeGreaterThan(0.75);
      if (spread > 2) expect(profile.std / width).toBeLessThan(1.3);
    }
    // At 0.5 the neighbours are mirrored tiles: nothing is black, and the left tile's top ticks run right to left.
    const cut = frames[30]!;
    let darkest = 255;
    for (let y = 0; y < CANVAS.height; y++) for (let x = 0; x < CANVAS.width; x++) darkest = Math.min(darkest, at(cut, x, y));
    expect(darkest).toBeGreaterThan(30);
    // The centre tile's top band sits at y = 120 + band / 4; the left mirrored tile spans x < 67.
    const row = 120 + Math.round(FIXTURE.band / 4);
    expect(at(cut, 20, row)).toBeGreaterThan(at(cut, 55, row));
    expect(at(cut, 100, row)).toBeLessThan(at(cut, 180, row));
  });

  test("stretch: 3.8x wide and 0.86 tall at the cut, so 7% black bands top and bottom, with a horizontal smear", () => {
    const frames = renderEffect("stretch");
    const black = (frame: Buffer, row: number) => {
      for (let x = 0; x < CANVAS.width; x++) if (at(frame, x, row) > 17) return false;
      return true;
    };
    const cut = frames[30]!;
    expect(modelAt("stretch", 30)).toMatchObject({ scaleX: 3.8, scaleY: 0.86 });
    let top = 0;
    while (black(cut, top)) top++;
    let bottom = 0;
    while (black(cut, CANVAS.height - 1 - bottom)) bottom++;
    expect(Math.abs(top - 0.07 * CANVAS.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(bottom - 0.07 * CANVAS.height)).toBeLessThanOrEqual(1);
    // Crisp: the first picture row is the fixture's grey band, not a ramp from black.
    expect(at(cut, 135, top)).toBeGreaterThan(40);
    for (const k of [26, 28, 30, 33, 35]) {
      const s = modelAt("stretch", k);
      // The horizontal bar: scaled toward the centre by scaleY and sharp in y (the pre-blur is horizontal).
      const yExpected = CANVAS.height / 2 + (BAR_Y - CANVAS.height / 2) * s.scaleY;
      const rows = lineProfile(frames[k]!, "y", 150, 250, Math.round(yExpected - 20), Math.round(yExpected + 20));
      // Each size is rounded to an even pixel count: the bar can sit half a pixel off, plus a pixel of rounding.
      expect(Math.abs(rows.centroid - yExpected)).toBeLessThanOrEqual(1.5);
      expect(rows.std).toBeLessThan(1.6);
    }
    for (const k of [34, 35, 36]) {
      const s = modelAt("stretch", k);
      const xExpected = CANVAS.width / 2 + (BAR_X - CANVAS.width / 2) * s.scaleX;
      const columns = lineProfile(frames[k]!, "x", 300, 440, Math.max(0, Math.round(xExpected - 40)), Math.round(xExpected + 40));
      expect(Math.abs(columns.centroid - xExpected)).toBeLessThanOrEqual(1.5);
      // The smear is the pre-blur magnified by the scale.
      const sigma = s.preBlurX * CANVAS.width * s.scaleX;
      if (sigma > 3) expect(sigmaOf(columns.std) / Math.sqrt(sigma ** 2 + ((s.scaleX ** 2 - 1) * FIXTURE.bar ** 2) / 12)).toBeCloseTo(1, 0);
    }
  });

  test("wink: at the cut 13.4% of the height shows through two feathered bars, blurred by the peak Gaussian", () => {
    const frames = renderEffect("wink");
    const cut = frames[30]!;
    const s = modelAt("wink", 30);
    expect(s.reveal).toBe(0.535);
    const rowMean = (frame: Buffer, row: number) => {
      let sum = 0;
      for (let x = FIXTURE.band; x < CANVAS.width - FIXTURE.band; x++) sum += at(frame, x, row);
      return sum / (CANVAS.width - 2 * FIXTURE.band);
    };
    let shown = 0;
    let expected = 0;
    for (let row = 0; row < CANVAS.height; row++) {
      if (rowMean(cut, row) > 17) shown++;
      // A row shows when the mask lets through more than a grey level over the blue base (Y 41).
      if (pictureEffectRevealAlpha(s.reveal, (row + 0.5) / CANVAS.height) * (rowMean(baseline[30]!, row) - 16) > 1) expected++;
    }
    expect(Math.abs(shown - expected)).toBeLessThanOrEqual(3);
    expect(shown / CANVAS.height).toBeGreaterThan(0.1);
    expect(shown / CANVAS.height).toBeLessThan(0.134 + 0.01);
    // The slit is centred.
    expect(rowMean(cut, 240)).toBeGreaterThan(rowMean(cut, 200) + 10);
    expect(Math.abs(rowMean(cut, 225) - rowMean(cut, 254))).toBeLessThan(6);
    // Sigma 45/1440 of the width (8.4 px) averages the 2-pixel checker away on BOTH axes (horizontal and vertical).
    const checkerContrastX = (frame: Buffer) => Math.abs(at(frame, 134, 240) - at(frame, 136, 240)) + Math.abs(at(frame, 135, 240) - at(frame, 137, 240));
    const checkerContrastY = (frame: Buffer) => Math.abs(at(frame, 134, 238) - at(frame, 134, 240)) + Math.abs(at(frame, 135, 239) - at(frame, 135, 241));
    expect(checkerContrastX(baseline[30]!)).toBeGreaterThan(200);
    expect(checkerContrastY(baseline[30]!)).toBeGreaterThan(200);
    expect(checkerContrastX(cut)).toBeLessThan(10);
    expect(checkerContrastY(cut)).toBeLessThan(10);
  });

  test("blur: softens both horizontal and vertical bars isotropically at the cut", () => {
    const frames = renderEffect("blur");
    const cut = frames[30]!;
    const s = modelAt("blur", 30);
    const sigma = s.blur * CANVAS.width;
    const horizBar = lineProfile(cut, "y", 150, 230, Math.round(BAR_Y - 28), Math.round(BAR_Y + 28));
    const vertBar = lineProfile(cut, "x", 300, 440, Math.round(BAR_X - 28), Math.round(BAR_X + 28));
    expect(sigmaOf(horizBar.std)).toBeGreaterThan(sigma * 0.55);
    expect(sigmaOf(vertBar.std)).toBeGreaterThan(sigma * 0.55);
    expect(Math.abs(horizBar.std / vertBar.std - 1)).toBeLessThan(0.1);
  });

  test("light: a warm field from the top-right, mixed then added, blooming a zero channel almost to white", () => {
    const frames = renderEffect("light", true);
    const source = render(null, { source: SOURCE, rgb: true });
    const { blendStrength, addLightStrength, warmOffset } = LIGHT_FIELD_CONSTANTS;
    const patchMean = (frame: Buffer, x0: number, y0: number, size: number) => {
      const sum = [0, 0, 0];
      for (let y = y0; y < y0 + size; y++) for (let x = x0; x < x0 + size; x++) for (let c = 0; c < 3; c++) sum[c]! += frame[(y * CANVAS.width + x) * 3 + c]!;
      return sum.map((value) => value / (size * size));
    };
    const expectedPatch = (k: number, x0: number, y0: number, size: number) => {
      const s = modelAt("light", k);
      const sum = [0, 0, 0];
      for (let y = y0; y < y0 + size; y++) {
        for (let x = x0; x < x0 + size; x++) {
          const L = Math.min(1, lightFieldAt((x + 0.5) / CANVAS.width, 1 - (y + 0.5) / CANVAS.height) * s.light!.intensity);
          for (let c = 0; c < 3; c++) {
            const src = source[k]![(y * CANVAS.width + x) * 3 + c]! / 255;
            const tint = s.light!.tint[c]!;
            const out = src * (1 - blendStrength * L) + blendStrength * L * tint + addLightStrength * L * tint + L * warmOffset[c]!;
            sum[c]! += 255 * Math.min(1, Math.max(0, out));
          }
        }
      }
      return sum.map((value) => value / (size * size));
    };
    for (const k of [26, 29, 30, 33]) {
      const topRight = patchMean(frames[k]!, 200, 60, 30);
      const want = expectedPatch(k, 200, 60, 30);
      for (const [c, value] of topRight.entries()) expect([k, c, Math.abs(value - want[c]!) < 6]).toEqual([k, c, true]);
    }
    // At the cut, on blue: red (source 0) blooms to about 252.
    const peak = patchMean(frames[30]!, 200, 60, 30);
    expect(peak[0]).toBeGreaterThan(240);
    // The bottom-left corner sits outside most of the field: far less light there.
    const corner = patchMean(frames[30]!, 20, 420, 24);
    const cornerWant = expectedPatch(30, 20, 420, 24);
    for (const [c, value] of corner.entries()) expect(Math.abs(value - cornerWant[c]!)).toBeLessThan(25);
    expect(peak[1]! - corner[1]!).toBeGreaterThan(30);
  }, 30_000);

  test.each([
    ["flash-black", 16],
    ["flash-white", 235],
    ["cross-fade", 16],
  ] as const)("%s: the mean luma follows the model's alpha", (effect, coverLuma) => {
    const frames = renderEffect(effect);
    for (const k of [24, 27, 29, 30, 33, 35]) {
      const alpha = modelAt(effect, k).covers[0]!.alpha;
      const want = (1 - alpha) * meanLuma(baseline[k]!) + alpha * coverLuma;
      expect([k, Math.abs(meanLuma(frames[k]!) - want) < 1.5]).toEqual([k, true]);
    }
  });

  test("cross fade over a sliced Animation (p 0.25..0.75): the luma follows the model at the windowed p", () => {
    const window = { effect: "cross-fade" as const, ...WINDOW, pStart: 0.25, pEnd: 0.75, durationSec: 1 };
    const frames = render(compile(planOf([window], { durationSec: 2 })), { source: SOURCE });
    for (const k of [24, 29, 34]) {
      const p = 0.25 + ((k / 30 - WINDOW.startSec) / DURATION) * 0.5;
      const alpha = evaluatePictureEffect("cross-fade", p, 1).covers[0]!.alpha;
      const want = (1 - alpha) * meanLuma(baseline[k]!) + alpha * 16;
      expect(Math.abs(meanLuma(frames[k]!) - want)).toBeLessThan(1.5);
    }
  });

  test("zooms scale about the centre by the model's scale", () => {
    for (const effect of ["zoom-in", "cross-zoom", "punch-in", "slow-push"] as const) {
      const frames = renderEffect(effect);
      for (const k of [25, 30, 35]) {
        const s = modelAt(effect, k);
        const expected = CANVAS.width / 2 + (BAR_X - CANVAS.width / 2) * s.scaleX;
        const profile = lineProfile(frames[k]!, "x", 300, 440, Math.round(expected - 20), Math.round(expected + 20));
        expect([effect, k, Math.abs(profile.centroid - expected) <= 1]).toEqual([effect, k, true]);
      }
    }
  }, 30_000);
});

describe.skipIf(!hasFfmpeg)("real FFmpeg: the stage clock", () => {
  test("after a cut that leaves sub-frame timestamps, the windows still fall on the same frames", () => {
    // Drops 1.00-1.41 s and shifts the rest down by 0.41 s, which is 12.3 frames: every later frame is off the grid.
    const cut = "settb=AVTB,select='lt(t,1)+gte(t,1.41)',setpts='PTS-gte(PTS*TB,1.41)*0.41/TB'";
    const plain = render(null, { before: cut });
    const windows: Window[] = [
      { effect: "slide-left", startSec: 0.5, endSec: 1.1 },
      { effect: "zoom-in", startSec: 1.3, endSec: 1.9 },
      { effect: "push-in", startSec: 1.95, endSec: 2.25 },
      { effect: "flash-white", startSec: 2.3, endSec: 2.5 },
    ];
    const effects = render(compile(planOf(windows, { durationSec: 2.6 }), FPS30, { input: "[cut]" }), { before: cut });
    expect(effects.length).toBe(plain.length);
    const inWindow = (k: number) => windows.some((w) => w.startSec <= (k + 0.5) / 30 && (k + 0.5) / 30 < w.endSec);
    for (let k = 0; k < plain.length; k++) if (!inWindow(k)) expect(maxDiff(effects[k]!, plain[k]!)).toBe(0);
    for (const centre of [24, 48, 63, 72]) expect(maxDiff(effects[centre]!, plain[centre]!)).toBeGreaterThan(8);
  }, 30_000);

  test.each([
    ["30", FPS30],
    ["30000/1001", NTSC],
  ] as const)("%s fps: a Blur, a Slide and a Push in that start at the clip start render and keep every frame", (_name, fps) => {
    const rate = fps.denominator === 1 ? `${fps.numerator}` : `${fps.numerator}/${fps.denominator}`;
    const baseline = render(null, { fps, source: testsrc(3, rate) });
    for (const effect of ["blur", "slide-left", "push-in"] as const) {
      for (const startSec of [0, 0.01]) {
        const rendered = render(compile(planOf([{ effect, startSec, endSec: 0.6 }]), fps), { fps, source: testsrc(3, rate) });
        expect(rendered).toHaveLength(baseline.length);
        expect(maxDiff(rendered[0]!, baseline[0]!)).toBeLessThanOrEqual(1);
        expect(maxDiff(rendered[9]!, baseline[9]!)).toBeGreaterThan(4);
        for (let k = 19; k < baseline.length; k++) expect(maxDiff(rendered[k]!, baseline[k]!)).toBe(0);
      }
    }
  }, 30_000);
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
      source: { hasVideo: true, hasVisualStream: true, hasAudio: true, width: 1920, height: 1080, durationSec: 5, fps },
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
    expect(graph.match(/fps=30\b/g)).toHaveLength(1);
    expect(graph).toContain("x0='(540*(1-1/");
    expect(graph).toContain("y0='(960*(1-1/");
    expect(graph).toContain("geq=lum='lum(X,Y)'");
    expect(graph).not.toContain("gbrp");
    expect(args[args.indexOf("-r") + 1]).toBe("30");
  });

  test("a window's frames come from the planned windows: the zoom starts at 1 s, the fade out runs to the clip end", () => {
    const { graph } = command(30);
    expect(graph).toContain("enable='gte(t,0.983333)*lt(t,1.983333)'");
    expect(graph).toContain("setpts=PTS+120");
    expect(graph).toContain("enable='gte(t,3.983333)*lt(t,4.983333)'");
  });
});

describe("the command budget", () => {
  const FULL = { width: 1080, height: 1920 } as const;
  /** Bytes of one effect's window in a graph of its own, less the stage clock. */
  const bytesOf = (effect: PictureEffectType, durationSec: number) =>
    Buffer.byteLength(compile(planOf([{ effect, startSec: 1, endSec: 1 + durationSec }], { durationSec: 20, canvas: FULL })).join(";"));

  test("the worst case, 128 of the largest Transition and 40 of the largest Animation at 1080x1920, stays under 512 KiB", () => {
    const largest = (types: readonly PictureEffectType[], durations: readonly number[]) =>
      types
        .flatMap((effect) => durations.map((durationSec) => ({ effect, durationSec, bytes: bytesOf(effect, durationSec) })))
        .sort((a, b) => b.bytes - a.bytes)[0]!;
    const transition = largest(TRANSITION_TYPES, [0.5]);
    const animation = largest(ANIMATION_TYPES, [0.3, 1, 3.5, 5]);
    const windows: Window[] = [
      ...Array.from({ length: 128 }, (_, i): Window => ({ effect: transition.effect, startSec: 1.25 * i + 0.1, endSec: 1.25 * i + 0.1 + transition.durationSec })),
      ...Array.from({ length: 40 }, (_, i): Window => ({ effect: animation.effect, startSec: 4 * i + 0.05, endSec: 4 * i + 0.05 + animation.durationSec })),
    ];
    const graph = compile(planOf(windows, { durationSec: 170, canvas: FULL })).join(";");
    const graphBytes = Buffer.byteLength(graph);
    console.info(
      JSON.stringify({
        message: "picture_effects_command_budget",
        graphBytes,
        transition: transition.effect,
        transitionBytes: transition.bytes,
        animation: animation.effect,
        animationBytes: animation.bytes,
        budgetBytes: 512 * 1024,
      }),
    );
    expect(graphBytes).toBeLessThan(512 * 1024);
    expect(graph.split(";").length).toBeGreaterThan(128 * 5);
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
    const graph = compile(planOf(windows, { durationSec: SECONDS, canvas: SMALL }), FPS30).join(";");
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
  }, 180_000);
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
    // The printed alpha is the track at a constant progress of 1, not a ramp that clamps at pStart.
    const graph = compile(plan, FPS30).join(";");
    expect(graph).toContain("st(1,1)");
  });

  test.skipIf(!hasFfmpeg)("real FFmpeg: the last frame is black and the frame before it is not", () => {
    const frames = render(compile(plannedSlice(), FPS30), { source: testsrc(4) });
    expect(frames).toHaveLength(120);
    expect(meanLuma(frames[119]!)).toBeCloseTo(16, 0);
    expect(meanLuma(frames[118]!)).toBeGreaterThan(40);
  });
});

/**
 * Export cost per 0.5 s window at 1080x1920, against `parity-plan.md` §4's table (fail over 2x). Slide and Stretch carry
 * a `gblur steps=3` (D20) the table's Slide and Stretch rows did not count; their budget adds the table's Blur row.
 * Run by hand: `PICTURE_EFFECT_TIMING=1 bun test apps/media/src/picture-effect-stage.test.ts`.
 */
describe.skipIf(!hasFfmpeg || !process.env.PICTURE_EFFECT_TIMING)("real FFmpeg: export cost at 1080x1920", () => {
  const FULL = { width: 1080, height: 1920 } as const;
  const BLUR_SEC = 0.25;
  const BUDGET_SEC: Partial<Record<PictureEffectType, number>> = {
    "slide-left": 0.1 + BLUR_SEC,
    "slide-up": 0.1 + BLUR_SEC,
    // The plan's 0.1 s did not count the two full-frame layers (mix and add) and the RGB round trip: it measures 0.21 s.
    light: 0.15,
    stretch: 0.15 + BLUR_SEC,
    blur: BLUR_SEC,
    wink: BLUR_SEC,
    "push-in": 1.2,
  };
  const wall = (graph: string) => {
    const started = performance.now();
    const run = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=1080x1920:r=30:d=2,format=yuv420p", "-filter_complex", graph, "-map", "[outv]", "-f", "null", "-"]);
    if (run.status !== 0) throw new Error(String(run.stderr));
    return (performance.now() - started) / 1000;
  };
  const best = (graph: string) => Math.min(wall(graph), wall(graph), wall(graph));

  test("each recipe's added time is within twice the plan's estimate", () => {
    const base = best("[0:v]fps=30[outv]");
    const report: Record<string, number> = {};
    for (const effect of Object.keys(BUDGET_SEC) as PictureEffectType[]) {
      const graph = compile(planOf([{ effect, startSec: 0.75, endSec: 1.25 }], { durationSec: 2, canvas: FULL })).join(";");
      const added = best(graph) - base;
      report[effect] = Math.round(added * 1000) / 1000;
    }
    console.info(JSON.stringify({ message: "picture_effects_export_cost", baseSec: base, addedSec: report }));
    const over = Object.entries(report).filter(([effect, added]) => added >= 2 * BUDGET_SEC[effect as PictureEffectType]!);
    expect(over).toEqual([]);
  }, 300_000);
});
