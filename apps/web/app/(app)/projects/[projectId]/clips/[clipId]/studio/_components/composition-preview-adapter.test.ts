import { describe, expect, test } from "bun:test";
import {
  MOTION_ADAPTER_FIXTURES,
  SCENE_TEXT_ADAPTER_FIXTURES,
  compositionBackgroundBlurSigmaPx,
  planClipComposition,
  planMediaMotion,
} from "@narriflow/composition-plan";
import {
  captionPresetSchema,
  editorDocumentSchema,
  studioEditsSchema,
} from "@narriflow/validators";
import {
  adoptCompositionPreview,
  adoptCompositionPreviewResult,
  compositionNoticeText,
  compositionNoticeEntries,
  compositionNoticeTexts,
  compositionInvalidText,
  manualBrollAvailabilityForPlan,
  orderedCompositionSourceLayers,
  plannedCompositionSourceDimensions,
  plannedCompositionAudioState,
  BACKGROUND_BLUR_VIDEO_FIT,
  plannedCompositionBackgroundBlurStyle,
  plannedCompositionFrameStyle,
  plannedCompositionMaskStyle,
  plannedCompositionVideoStyle,
  plannedSceneTextPreview,
  adoptCompositionMotion,
} from "./composition-preview-adapter";

function centerPlan() {
  const result = planClipComposition({
    document: editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 6,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({}),
      brollUrl: null,
      deletedRanges: [],
    }),
    source: { identity: "preview:key-1", kind: "video", width: 1920, height: 1080 },
    evidence: { layout: null },
    assets: { backgroundImage: { state: "missing" } },
    targets: [{ id: "9:16", aspectRatio: "9:16", width: 1080, height: 1920 }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan;
}

describe("composition preview adapter", () => {
  test("translates every shared Scene text fixture without re-fitting it", () => {
    for (const fixture of SCENE_TEXT_ADAPTER_FIXTURES) {
      expect(
        plannedSceneTextPreview(fixture.render, { width: 1080, height: 1920 }, 540),
      ).toEqual({
        text: fixture.render.lines.join("\n"),
        fontSizePx: fixture.render.fontSizePx / 2,
        lineHeightPx: fixture.render.lineHeightPx / 2,
        maxWidthPx: fixture.render.maxWidthPx / 2,
      });
    }
  });

  test("samples canonical motion and keeps reduced-motion preview static", () => {
    const fixture = MOTION_ADAPTER_FIXTURES.media.find(
      (candidate) => candidate.entrance === "pan-left",
    )!;
    const motion = planMediaMotion({
      entrance: fixture.entrance,
      exit: fixture.exit,
      durationSec: fixture.durationSec,
      activeRange: fixture.activeRange,
      canvas: fixture.target,
    });
    expect(adoptCompositionMotion(motion, fixture.activeRange.startSec, false)).toMatchObject({
      transform: { translateX: 86, translateY: 0, scale: 1.08 },
      reducedMotion: false,
    });
    expect(adoptCompositionMotion(motion, fixture.activeRange.startSec, true)).toEqual({
      ...motion.restingState,
      reducedMotion: true,
    });
    expect(() =>
      adoptCompositionMotion({ ...motion, version: 99 } as never, fixture.activeRange.startSec, false),
    ).toThrow("unsupported_composition_motion_version");
  });

  test("adopts every shared media fixture", () => {
    for (const fixture of MOTION_ADAPTER_FIXTURES.media) {
      const motion = planMediaMotion({
        entrance: fixture.entrance,
        exit: fixture.exit,
        durationSec: fixture.durationSec,
        activeRange: fixture.activeRange,
        canvas: fixture.target,
      });
      const sample = adoptCompositionMotion(
        motion,
        fixture.activeRange.startSec,
        false,
      );
      expect(Number.isFinite(sample.opacity)).toBe(true);
      expect(adoptCompositionMotion(motion, fixture.activeRange.startSec, true)).toEqual({
        ...motion.restingState,
        reducedMotion: true,
      });
    }
  });

  test("keeps every active scoped fallback accessible", () => {
    expect(
      compositionNoticeTexts(
        [
          {
            code: "background_image_unavailable",
            fidelity: "degraded",
            targetId: "9:16",
            sceneId: null,
            userActionPossible: true,
          },
          {
            code: "music_asset_unavailable",
            fidelity: "degraded",
            targetId: "9:16",
            sceneId: null,
            userActionPossible: true,
          },
        ],
      ),
    ).toHaveLength(2);
  });

  test("keeps duplicate notice copy keyed by stable placement identity", () => {
    const entries = compositionNoticeEntries(
      ["first", "second"].map((assetId) => ({
        code: "sound_effect_asset_unavailable",
        fidelity: "degraded" as const,
        targetId: "9:16",
        sceneId: null,
        userActionPossible: true,
        assetId,
      })),
    );
    expect(entries.map((entry) => entry.key)).toEqual([
      "sound_effect_asset_unavailable:9:16:target:first",
      "sound_effect_asset_unavailable:9:16:target:second",
    ]);
    expect(new Set(entries.map((entry) => entry.text))).toHaveLength(1);
  });

  test("translates the planned audio schedule without recomputing audio policy", () => {
    const schedule = {
      fingerprint: "audio:fingerprint",
      outputFades: {
        fadeIn: { startSec: 0, endSec: 0.04 },
        fadeOut: { startSec: 7.88, endSec: 8 },
      },
      source: {
        sourceRef: "source:one",
        available: true,
        activeRange: { startSec: 0, endSec: 8 },
        gain: 0.65,
        muted: false,
      },
      music: [
        {
        id: "bed",
        sourceRef: "music:one",
        activeRange: { startSec: 0, endSec: 8 },
        gain: 0.4,
        sourceStartSec: 3,
        sourceDurationSec: 4,
        loop: true as const,
        fades: {
          fadeIn: { startSec: 0, endSec: 4 },
          fadeOut: { startSec: 6, endSec: 8 },
        },
        ducking: {
          enabled: true,
          windows: [{ startSec: 1, endSec: 2 }],
          duckedGainFraction: 0.3,
          attackSec: 0.25,
          releaseSec: 0.4,
        },
      },
      ],
      soundEffects: [
        {
          id: "sting",
          sourceRef: "sfx:one",
          activeRange: { startSec: 1, endSec: 8 },
          gain: 0.8,
        },
      ],
      censors: [],
    };

    const state = plannedCompositionAudioState(schedule, 1.5);
    expect({
      ...state,
      music: state.music.map((block) => ({ ...block, volume: undefined })),
    }).toEqual({
      scheduleFingerprint: "audio:fingerprint",
      mixGain: 1,
      source: { muted: false, volume: 0.65, outputGain: 1, envelopeGain: 1 },
      beep: null,
      music: [
        {
          id: "bed",
          sourceRef: "music:one",
          timelineTimeSec: 0.5,
          loop: true,
          volume: undefined,
        },
      ],
      soundEffects: [
        {
          id: "sting",
          sourceRef: "sfx:one",
          localTimeSec: 0.5,
          volume: 0.8,
        },
      ],
    });
    expect(state.music[0]?.volume).toBeCloseTo(0.045, 8);
    expect(plannedCompositionAudioState(schedule, 0.02).source.volume).toBeCloseTo(
      0.325,
      8,
    );
  });

  test("plays each Music Block from its own in-point and loops past the track end", () => {
    const duck = {
      enabled: false,
      windows: [],
      duckedGainFraction: 0.3,
      attackSec: 0.25,
      releaseSec: 0.4,
    };
    const noFades = {
      fadeIn: { startSec: 0, endSec: 0 },
      fadeOut: { startSec: 0, endSec: 0 },
    };
    const schedule = {
      fingerprint: "audio:blocks",
      outputFades: noFades,
      source: {
        sourceRef: "source:one",
        available: true,
        activeRange: { startSec: 0, endSec: 20 },
        gain: 1,
        muted: false,
      },
      music: [
        {
          id: "a",
          sourceRef: "music:a",
          activeRange: { startSec: 2, endSec: 8 },
          gain: 0.5,
          sourceStartSec: 1,
          sourceDurationSec: 10,
          loop: true as const,
          fades: noFades,
          ducking: duck,
        },
        {
          id: "b",
          sourceRef: "music:b",
          activeRange: { startSec: 10, endSec: 20 },
          gain: 0.25,
          sourceStartSec: 0,
          sourceDurationSec: 4,
          loop: true as const,
          fades: noFades,
          ducking: duck,
        },
      ],
      soundEffects: [],
      censors: [],
    };

    expect(plannedCompositionAudioState(schedule, 1).music).toEqual([]);
    const inFirst = plannedCompositionAudioState(schedule, 5).music;
    expect(inFirst.map((block) => block.id)).toEqual(["a"]);
    expect(inFirst[0]?.timelineTimeSec).toBeCloseTo(4, 8);
    expect(plannedCompositionAudioState(schedule, 9).music).toEqual([]);
    const inSecond = plannedCompositionAudioState(schedule, 15).music;
    expect(inSecond.map((block) => block.id)).toEqual(["b"]);
    expect(inSecond[0]?.timelineTimeSec).toBeCloseTo(1, 8);
    expect(inSecond[0]?.volume).toBeCloseTo(0.25, 8);
  });

  test("matches sequential export fades for a sub-160ms planned schedule", () => {
    const schedule = {
      fingerprint: "audio:short",
      outputFades: {
        fadeIn: { startSec: 0, endSec: 0.025 },
        fadeOut: { startSec: 0.025, endSec: 0.1 },
      },
      source: {
        sourceRef: "source:short",
        available: true,
        activeRange: { startSec: 0, endSec: 0.1 },
        gain: 1,
        muted: false,
      },
      music: [],
      soundEffects: [],
      censors: [],
    };

    expect(plannedCompositionAudioState(schedule, 0.02).source.outputGain).toBeCloseTo(
      0.8,
      8,
    );
    expect(plannedCompositionAudioState(schedule, 0.05).source.outputGain).toBeCloseTo(
      2 / 3,
      8,
    );
  });

  test("replaces dialogue with a faded beep while preserving the rest of the mix", () => {
    const schedule = {
      fingerprint: "audio:censor",
      outputFades: {
        fadeIn: { startSec: 0, endSec: 0 },
        fadeOut: { startSec: 5, endSec: 5 },
      },
      source: {
        sourceRef: "source:one",
        available: true,
        activeRange: { startSec: 0, endSec: 5 },
        gain: 0.8,
        muted: false,
      },
      music: [],
      soundEffects: [],
      censors: [
        {
          startSec: 1,
          endSec: 1.5,
          treatment: "beep" as const,
          frequencyHz: 1_000,
          gain: 0.5,
          fadeInSec: 0.05,
          fadeOutSec: 0.05,
        },
        { startSec: 2, endSec: 2.5, treatment: "mute" as const },
      ],
    };

    expect(plannedCompositionAudioState(schedule, 0.9)).toMatchObject({
      source: { volume: 0.8, envelopeGain: 1 },
      beep: null,
    });
    const fadeInState = plannedCompositionAudioState(schedule, 1.025);
    expect(fadeInState).toMatchObject({
      source: { volume: 0, envelopeGain: 0 },
      beep: { frequencyHz: 1_000 },
    });
    expect(fadeInState.beep?.volume).toBeCloseTo(0.25, 8);
    expect(plannedCompositionAudioState(schedule, 1.25)).toMatchObject({
      source: { volume: 0, envelopeGain: 0 },
      beep: { frequencyHz: 1_000, volume: 0.5 },
    });
    expect(plannedCompositionAudioState(schedule, 2.25)).toMatchObject({
      source: { volume: 0, envelopeGain: 0 },
      beep: null,
    });
    expect(plannedCompositionAudioState(schedule, 2.5)).toMatchObject({
      source: { volume: 0.8, envelopeGain: 1 },
      beep: null,
    });
  });

  test("applies shared preview headroom while a beep mixes with loud music and SFX", () => {
    const schedule = {
      fingerprint: "audio:censor-headroom",
      outputFades: {
        fadeIn: { startSec: 0, endSec: 0 },
        fadeOut: { startSec: 3, endSec: 3 },
      },
      source: {
        sourceRef: "source:one",
        available: true,
        activeRange: { startSec: 0, endSec: 3 },
        gain: 1,
        muted: false,
      },
      music: [{
        id: "bed",
        sourceRef: "music:one",
        activeRange: { startSec: 0, endSec: 3 },
        gain: 1,
        sourceStartSec: 0,
        sourceDurationSec: 3,
        loop: true as const,
        fades: {
          fadeIn: { startSec: 0, endSec: 0 },
          fadeOut: { startSec: 3, endSec: 3 },
        },
        ducking: {
          enabled: false,
          windows: [],
          duckedGainFraction: 0.3,
          attackSec: 0.25,
          releaseSec: 0.4,
        },
      }],
      soundEffects: [{
        id: "sting",
        sourceRef: "sfx:one",
        activeRange: { startSec: 0, endSec: 3 },
        gain: 1,
      }],
      censors: [{
        startSec: 1,
        endSec: 2,
        treatment: "beep" as const,
        frequencyHz: 1_000,
        gain: 0.5,
        fadeInSec: 0,
        fadeOutSec: 0,
      }],
    };

    const state = plannedCompositionAudioState(schedule, 1.5);
    expect(state.mixGain).toBeCloseTo(0.38, 8);
    expect(
      (state.beep?.volume ?? 0) +
      state.music.reduce((sum, block) => sum + block.volume, 0) +
      state.soundEffects.reduce((sum, effect) => sum + effect.volume, 0),
    ).toBeCloseTo(0.95, 8);
    expect(state.source.envelopeGain).toBe(0);
  });

  test("adopts an audio-only audiogram without pretending its background will render", () => {
    const result = planClipComposition({
      document: editorDocumentSchema.parse({
    version: 1,
        clipStartSec: 0,
        clipEndSec: 6,
        captionPreset: captionPresetSchema.parse({}),
        transcriptSlice: [],
        studioEdits: studioEditsSchema.parse({
          background: { scenes: [{ id: "look", aspectRatio: "9:16", startSec: 0, endSec: 6, style: "color", blur: 30, color: "#123456", cornerPct: 0, paddingPct: 0 }] },
        }),
        brollUrl: null,
        deletedRanges: [],
      }),
      source: { identity: "audio:one", kind: "audio", width: 0, height: 0 },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [{ id: "9:16", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });
    if (result.status === "invalid") throw new Error(result.error.code);

    expect(adoptCompositionPreview(result.plan, "9:16", 1)).toMatchObject({
      mainMediaKey: "audio:one",
      layers: [{ kind: "audiogram", backgroundColor: "#0F172A" }],
      notices: [{ code: "audio_only_background_unsupported" }],
    });
    expect(compositionNoticeText("audio_only_background_unsupported")).toBe(
      "Audiograms use the standard waveform background. Remove the background choice to clear this notice.",
    );
  });

  test("maps deterministic invalid plans to one stable creator-facing error", () => {
    expect(compositionInvalidText("invalid_target")).toBe(
      "This composition is invalid for the selected format. Choose another format or adjust the layout before exporting.",
    );
    expect(compositionInvalidText("plan_size_exceeded")).toBe(
      "This composition is too complex to export. Remove some timed elements and try again.",
    );
    expect(compositionInvalidText("text_scene_unfit")).toBe(
      "This Scene has too much text for this format. Shorten the copy or choose another format before exporting.",
    );
  });

  test("names scoped pending and degraded fallbacks in accessible text", () => {
    expect(
      compositionNoticeText("layout_analyzing", {
        notice: {
          code: "layout_analyzing",
          fidelity: "pending",
          targetId: "9:16",
          sceneId: null,
          userActionPossible: false,
        },
      }),
    ).toBe("9:16 · Finding the best layout for each scene. You can pick one once this finishes.");
    // The same notice, with no render or export queued or running, says when the layouts are chosen.
    expect(
      compositionNoticeText("layout_analyzing", {
        layoutPreparing: false,
        notice: {
          code: "layout_analyzing",
          fidelity: "pending",
          targetId: "9:16",
          sceneId: null,
          userActionPossible: false,
        },
      }),
    ).toBe("9:16 · Layouts are chosen when this clip is exported.");
    expect(
      compositionNoticeText("layout_partial_coverage", {
        notice: {
          code: "layout_partial_coverage",
          fidelity: "degraded",
          targetId: "9:16",
          sceneId: null,
          userActionPossible: false,
        },
      }),
    ).toBe("9:16 · Layouts for this part are chosen when you export.");
    expect(
      compositionNoticeText("layout_detection_unavailable", {
        notice: {
          code: "layout_detection_unavailable",
          fidelity: "degraded",
          targetId: "9:16",
          sceneId: "scene:2",
          userActionPossible: true,
        },
      }),
    ).toBe(
      "9:16, scene scene:2 · Layout analysis isn't available for this clip. Pick Fill or Fit for each scene. Choose another layout to clear this notice.",
    );
  });

  test("replans a requested manual B-roll asset only after browser media validation", () => {
    const base = {
      url: "https://example.com/cutaway.mp4",
      ref: "broll:cutaway",
      window: { startSec: 2, endSec: 4 },
    };
    expect(
      manualBrollAvailabilityForPlan({ ...base, mediaState: "pending" }),
    ).toEqual({ state: "pending" });
    expect(
      manualBrollAvailabilityForPlan({ ...base, mediaState: "failed" }),
    ).toEqual({ state: "failed" });
    expect(
      manualBrollAvailabilityForPlan({ ...base, mediaState: "available" }),
    ).toEqual({
      state: "available",
      placements: [
        {
          id: "manual",
          ref: "broll:cutaway",
          startSec: 2,
          endSec: 4,
        },
      ],
    });
  });

  test("maps every durable layout failure notice to accessible copy", () => {
    for (const code of [
      "layout_analyzing",
      "layout_analysis_unavailable",
      "layout_detection_unavailable",
    ]) {
      expect(compositionNoticeText(code), code).toBeTruthy();
    }
  });

  test("explains pending B-roll media validation", () => {
    expect(compositionNoticeText("broll_asset_pending")).toBe(
      "Checking B-roll media… Showing the base composition for now.",
    );
  });

  test("always adopts a valid Clip Composition Plan result", () => {
    const plan = centerPlan();

    expect(
      adoptCompositionPreviewResult(
        { status: "ready", plan },
        "9:16",
        0,
      )?.planFingerprint,
    ).toBe(plan.fingerprint);
    expect(() =>
      adoptCompositionPreviewResult(
        { status: "invalid", error: { code: "invalid_source_facts" } },
        "9:16",
        0,
      ),
    ).toThrow("invalid_clip_composition_plan:invalid_source_facts");
  });

  test("uses durable source dimensions instead of proxy dimensions for planning", () => {
    expect(
      plannedCompositionSourceDimensions(
        { width: 960, height: 540 },
        { sourceWidth: 1920, sourceHeight: 1080 },
      ),
    ).toEqual({ width: 1920, height: 1080 });
    expect(
      plannedCompositionSourceDimensions({ width: 960, height: 540 }, null),
    ).toEqual({ width: 960, height: 540 });
  });

  test("ignores durable evidence recorded in a different orientation or pixel aspect", () => {
    const proxy = { width: 540, height: 960 };
    // Coded landscape dimensions of a rotated source.
    expect(
      plannedCompositionSourceDimensions(proxy, {
        sourceWidth: 1920,
        sourceHeight: 1080,
      }),
    ).toEqual(proxy);
    // Anamorphic coded dimensions against a square-pixel proxy.
    expect(
      plannedCompositionSourceDimensions(
        { width: 960, height: 270 },
        { sourceWidth: 1440, sourceHeight: 1080 },
      ),
    ).toEqual({ width: 960, height: 270 });
    expect(
      plannedCompositionSourceDimensions(proxy, {
        sourceWidth: 1080,
        sourceHeight: 1920,
      }),
    ).toEqual({ width: 1080, height: 1920 });
  });

  test("adopts exact planned geometry at the final edited frame without changing media identity", () => {
    const adopted = adoptCompositionPreview(centerPlan(), "9:16", 6);

    expect(adopted).toEqual({
      planVersion: 1,
      planFingerprint: expect.any(String),
      mainMediaKey: "preview:key-1",
      canvas: { width: 1080, height: 1920, divisibleBy: 2 },
      sceneId: "scene:9:16:0",
      sceneStartSec: 0,
      sceneEndSec: 6,
      sourceRange: null,
      layout: { kind: "fill", source: "ai", editId: null, range: { startSec: 0, endSec: 6 } },
      layers: [
        {
          id: "layer:source:9:16:0:0",
          kind: "source-video",
          sourceRef: "preview:key-1",
          sourceCrop: { x: 656, y: 0, width: 608, height: 1080 },
          destination: { x: 0, y: 0, width: 1080, height: 1920 },
          fit: "cover",
          opacity: 1,
          zIndex: 1,
          tile: { index: 0, subjectId: null, manualCrop: false },
        },
      ],
      notices: [
        {
          code: "layout_analyzing",
          fidelity: "pending",
          targetId: "9:16",
          sceneId: null,
          userActionPossible: false,
        },
      ],
    });
  });

  test("rejects unknown plan versions before adoption", () => {
    expect(() =>
      adoptCompositionPreview({ ...centerPlan(), version: 99 } as never, "9:16", 0),
    ).toThrow("unsupported_clip_composition_plan_version");
  });

  test("rejects invalid source geometry before browser adoption", () => {
    const plan = centerPlan();
    const target = plan.targets[0]!;
    const scene = target.scenes[0]!;
    const layer = scene.layers[0]!;
    const invalid = {
      ...plan,
      targets: [
        {
          ...target,
          scenes: [
            {
              ...scene,
              layers: [
                {
                  ...layer,
                  sourceCrop: { ...layer.sourceCrop, x: plan.source.width },
                },
              ],
            },
          ],
        },
      ],
    };
    expect(() => adoptCompositionPreview(invalid, "9:16", 0)).toThrow(
      "invalid_clip_composition_source_crop",
    );
  });

  test("keeps the final Automatic speaker scene active at the exact clip end", () => {
    const plan = centerPlan();
    const target = plan.targets[0]!;
    const layer = target.scenes[0]!.layers[0]!;
    const automatic = {
      ...plan,
      targets: [
        {
          ...target,
          scenes: [
            {
              id: "scene:auto:first",
              startSec: 0,
              endSec: 3,
              layers: [layer],
            },
            {
              id: "scene:auto:last",
              startSec: 3,
              endSec: 6,
              layers: [{ ...layer, id: "layer:auto:last" }],
            },
          ],
        },
      ],
    };

    expect(adoptCompositionPreview(automatic, "9:16", 6).sceneId).toBe(
      "scene:auto:last",
    );
  });

  test("places a planned tile as canvas percentages", () => {
    const layer = centerPlan().targets[0]!.scenes[0]!.layers[0]!;
    if (layer.kind !== "source-video") throw new Error("expected source layer");
    const canvas = { width: 1080, height: 1920 };

    expect(
      plannedCompositionFrameStyle(
        {
          ...layer,
          destination: { x: 108, y: 240, width: 864, height: 720 },
        },
        canvas,
      ),
    ).toEqual({
      position: "absolute",
      left: "10%",
      top: "12.5%",
      width: "80%",
      height: "37.5%",
    });
  });

  test("scales rounded source masks from output pixels", () => {
    const layer = centerPlan().targets[0]!.scenes[0]!.layers[0]!;
    if (layer.kind !== "source-video") throw new Error("expected source layer");
    expect(
      plannedCompositionMaskStyle(
        { ...layer, mask: { kind: "rounded", radiusPx: 20 } },
        { width: 1080, height: 1920 },
        { width: 270, height: 480 },
      ),
    ).toEqual({ borderRadius: "5px" });
    expect(
      plannedCompositionMaskStyle(layer, { width: 1080, height: 1920 }, { width: 270, height: 480 }),
    ).toEqual({});
  });

  test("scales the planned background blur to the rendered canvas", () => {
    const canvas = { width: 1080, height: 1920 };
    const background = {
      id: "layer:background",
      kind: "background" as const,
      fill: { kind: "color" as const, color: "#123456" },
      destination: { x: 0, y: 0, ...canvas },
      fit: "cover" as const,
      rotationDeg: 0 as const,
      opacity: 1 as const,
      zIndex: 0,
    };
    const sigmaPx = compositionBackgroundBlurSigmaPx(30, canvas);
    expect(sigmaPx).toBe(49);

    // A 270 px preview is a quarter of the canvas: a quarter of the sigma. The
    // blur layer covers exactly the canvas box (a backdrop blur keeps edge pixels).
    expect(
      plannedCompositionBackgroundBlurStyle({ ...background, fill: { kind: "blur" as const, sigmaPx } }, canvas, 270),
    ).toEqual({
      position: "absolute",
      inset: "0px",
      backdropFilter: "blur(12.25px)",
      WebkitBackdropFilter: "blur(12.25px)",
    });
    expect(
      plannedCompositionBackgroundBlurStyle({ ...background, fill: { kind: "blur" as const, sigmaPx: 0 } }, canvas, 270),
    ).toEqual({ position: "absolute", inset: "0px", backdropFilter: "none", WebkitBackdropFilter: "none" });
    // Colour and image backgrounds, or an unmeasured preview, draw no blur.
    expect(plannedCompositionBackgroundBlurStyle(background, canvas, 270)).toBeNull();
    expect(
      plannedCompositionBackgroundBlurStyle({ ...background, fill: { kind: "blur" as const, sigmaPx } }, canvas, 0),
    ).toBeNull();
  });

  test("the blur background frames the source as the export does, whatever the Amount", () => {
    const canvas = { width: 1080, height: 1920 };
    const background = {
      id: "layer:background",
      kind: "background" as const,
      fill: { kind: "blur" as const, sigmaPx: 49 },
      destination: { x: 0, y: 0, ...canvas },
      fit: "cover" as const,
      rotationDeg: 0 as const,
      opacity: 1 as const,
      zIndex: 0,
    };
    // Export: `scale=…:force_original_aspect_ratio=increase,crop=canvas` takes the centred canvas-shaped crop.
    const exportPoint = (source: { width: number; height: number }, feature: { x: number; y: number }) => {
      const scale = Math.max(canvas.width / source.width, canvas.height / source.height);
      return {
        x: feature.x * source.width * scale - (source.width * scale - canvas.width) / 2,
        y: feature.y * source.height * scale - (source.height * scale - canvas.height) / 2,
      };
    };
    // Preview: CSS `object-fit: cover` at `object-position` p inside the blur video's box, a canvas-sized box.
    const previewPoint = (
      source: { width: number; height: number },
      box: { width: number; height: number },
      feature: { x: number; y: number },
    ) => {
      expect(BACKGROUND_BLUR_VIDEO_FIT.objectFit).toBe("cover");
      expect(BACKGROUND_BLUR_VIDEO_FIT.objectPosition).toBe("50% 50%");
      const scale = Math.max(box.width / source.width, box.height / source.height);
      return {
        x: feature.x * source.width * scale - (source.width * scale - box.width) * 0.5,
        y: feature.y * source.height * scale - (source.height * scale - box.height) * 0.5,
      };
    };
    const previewWidth = 324;
    const sources = [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 1440, height: 1080 }];
    const features = [{ x: 0.1, y: 0.2 }, { x: 0.5, y: 0.5 }, { x: 0.9, y: 0.75 }];
    for (const sigmaPx of [0, 49, 163]) {
      const style = plannedCompositionBackgroundBlurStyle({ ...background, fill: { kind: "blur", sigmaPx } }, canvas, previewWidth)!;
      // The blur layer never resizes the video's box: Amount cannot zoom the backdrop.
      expect(style.inset).toBe("0px");
      const box = { width: previewWidth, height: (previewWidth * canvas.height) / canvas.width };
      const k = previewWidth / canvas.width;
      for (const source of sources) {
        for (const feature of features) {
          const expected = exportPoint(source, feature);
          const actual = previewPoint(source, box, feature);
          expect(actual.x).toBeCloseTo(expected.x * k, 6);
          expect(actual.y).toBeCloseTo(expected.y * k, 6);
        }
      }
    }
  });

  test("translates a cropped tile without re-deciding fit policy", () => {
    const layer = centerPlan().targets[0]!.scenes[0]!.layers[0]!;
    if (layer.kind !== "source-video") throw new Error("expected source layer");

    expect(
      plannedCompositionVideoStyle(
        {
          ...layer,
          fit: "cover",
          sourceCrop: { x: 480, y: 0, width: 960, height: 1080 },
          destination: { x: 0, y: 676, width: 1080, height: 674 },
        },
        { width: 1920, height: 1080 },
        { width: 540, height: 337 },
        true,
      ),
    ).toEqual({
      position: "absolute",
      left: "-270px",
      top: "0px",
      width: "1080px",
      height: "337px",
      maxWidth: "none",
      display: "block",
    });
  });

  test("samples the same automatic crop track at the requested preview time", () => {
    const layer = centerPlan().targets[0]!.scenes[0]!.layers[0]!;
    if (layer.kind !== "source-video") throw new Error("expected source layer");
    const style = plannedCompositionVideoStyle(
      {
        ...layer,
        sourceCrop: { x: 0, y: 0, width: 960, height: 1080 },
        sourceCropTrack: [
          { x: 0, y: 0, width: 960, height: 1080, timeSec: 0 },
          { x: 480, y: 0, width: 960, height: 1080, timeSec: 4 },
        ],
      },
      { width: 1920, height: 1080 },
      { width: 540, height: 607.5 },
      true,
      2,
    );
    expect(style).toMatchObject({ left: "-135px", width: "1080px" });
  });

  test("keeps the planner's primary source first in mixed speaker and screen layouts", () => {
    const base = adoptCompositionPreview(centerPlan(), "9:16", 0).layers[0]!;
    if (base.kind !== "source-video") throw new Error("expected source layer");
    const transform = {
      role: "single" as const,
      frameX: 0,
      frameY: 0,
      frameWidth: 0.4,
      frameHeight: 0.4,
      rotationDeg: 0,
      cropCxNorm: 0.5,
      cropCyNorm: 0.5,
      cropZoom: 1,
    };
    const speaker = {
      ...base,
      id: "speaker-primary",
      speaker: {
        role: "single" as const,
        transform,
        defaultTransform: transform,
        overrideId: null,
      },
    };
    const screen = { ...base, id: "screen-secondary" };

    expect(
      orderedCompositionSourceLayers([speaker, screen]).map((layer) => layer.id),
    ).toEqual(["speaker-primary", "screen-secondary"]);
  });

  test("adopts B-roll only inside the planner's active edited-time scene", () => {
    const base = centerPlan();
    const result = planClipComposition({
      document: editorDocumentSchema.parse({
    version: 1,
        clipStartSec: 0,
        clipEndSec: 6,
        captionPreset: captionPresetSchema.parse({}),
        transcriptSlice: [],
        studioEdits: studioEditsSchema.parse({}),
        brollUrl: "https://example.com/cutaway.mp4",
        deletedRanges: [],
      }),
      source: {
        identity: base.source.ref,
        kind: "video",
        width: base.source.width,
        height: base.source.height,
      },
      evidence: { layout: null },
      assets: {
        backgroundImage: { state: "missing" },
        broll: {
          state: "available",
          placements: [
            { id: "manual", ref: "broll:manual", startSec: 2, endSec: 4 },
          ],
        },
      },
      targets: [{ id: "9:16", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });
    if (result.status === "invalid") throw new Error(result.error.code);

    expect(
      adoptCompositionPreview(result.plan, "9:16", 1).layers.some(
        (layer) => layer.kind === "broll-video",
      ),
    ).toBe(false);
    expect(
      adoptCompositionPreview(result.plan, "9:16", 2).layers.find(
        (layer) => layer.kind === "broll-video",
      ),
    ).toMatchObject({
      sourceRef: "broll:manual",
      activeRange: { startSec: 2, endSec: 4 },
      audio: "source",
    });
    expect(
      adoptCompositionPreview(result.plan, "9:16", 4).layers.some(
        (layer) => layer.kind === "broll-video",
      ),
    ).toBe(false);
  });

  test("adopts only active planned visual layers in stable z-order at boundaries", () => {
    const result = planClipComposition({
      document: editorDocumentSchema.parse({
    version: 1,
        clipStartSec: 0,
        clipEndSec: 6,
        captionPreset: captionPresetSchema.parse({ visible: false }),
        transcriptSlice: [],
        studioEdits: studioEditsSchema.parse({
          textLayers: [
            { id: "early", text: "Early", startSec: 0, endSec: 2 },
            { id: "late", text: "Late", startSec: 2, endSec: 6 },
          ],
        }),
        brollUrl: null,
        deletedRanges: [],
      }),
      source: { identity: "preview:visual", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: {
        backgroundImage: { state: "missing" },
        logo: {
          state: "available",
          ref: "logo:brand",
          settings: {
            enabled: true,
            position: "top-right",
            opacity: 80,
            scalePct: 12,
          },
        },
      },
      targets: [
        {
          id: "9:16",
          aspectRatio: "9:16",
          width: 1080,
          height: 1920,
          outputTreatment: { resolution: "720p", watermark: true },
        },
      ],
    });
    if (result.status === "invalid") throw new Error(result.error.code);

    expect(adoptCompositionPreview(result.plan, "9:16", 1).layers.map((layer) => layer.kind)).toEqual([
      "source-video",
      "text",
      "logo",
      "output-treatment",
    ]);
    expect(adoptCompositionPreview(result.plan, "9:16", 2).layers.filter(
      (layer) => layer.kind === "text",
    ).map((layer) => layer.id)).toEqual(["layer:text:late:9:16"]);
    expect(adoptCompositionPreview(result.plan, "9:16", 6).layers.filter(
      (layer) => layer.kind === "text",
    ).map((layer) => layer.id)).toEqual(["layer:text:late:9:16"]);
  });

  test("adopts an inserted scene that intentionally has no source-video layer", () => {
    const base = editorDocumentSchema.parse({
    version: 1,
      clipStartSec: 0,
      clipEndSec: 6,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({}),
      brollUrl: null,
      deletedRanges: [],
    });
    const result = planClipComposition({
      document: {
        ...base,
        sceneBlocks: [{
          id: "11111111-1111-4111-8111-111111111111",
          schemaVersion: 1,
          anchorSec: 0,
          durationSec: 2,
          content: { kind: "text", text: "Opening", fontFamily: "Archivo", fontAsset: null, color: "#FFFFFF", backgroundColor: "#111827" },
          motion: { entrance: "fade", exit: "fade", durationSec: 0.5 },
          templateSnapshot: null,
        }],
      },
      source: { identity: "preview:inserted", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [{ id: "9:16", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });
    if (result.status === "invalid") throw new Error(result.error.code);

    expect(adoptCompositionPreview(result.plan, "9:16", 1)).toMatchObject({
      mainMediaKey: "preview:inserted",
      sceneStartSec: 0,
      sceneEndSec: 2,
      layers: [expect.objectContaining({ kind: "inserted-scene" })],
    });
  });
});

// ─── Media Overlays (asset library ticket 19) ────────────────────────────────────────────────────

import {
  MEDIA_OVERLAY_PARITY_FIXTURE as overlayFixture,
  type ClipCompositionPlan,
  type CompositionMediaOverlayVisualLayer,
} from "@narriflow/composition-plan";
import {
  type AnimatedImageInfo,
  type FrameRate,
  animatedFrameIndexAt,
  animatedFrameSchedule,
  compositionUsFromSeconds,
  outputFrameTimeUs,
} from "@narriflow/composition-plan/animated-image";
import {
  MEDIA_OVERLAY_MOUNT_WINDOW_SEC,
  mediaOverlayAssetRef,
  mediaOverlayAvailabilityForPlan,
  mediaOverlayMediaSec,
  mediaOverlayMediaUs,
  mediaOverlayPreviewBox,
  mediaOverlayPreviewSlices,
} from "./composition-preview-adapter";

function planOverlays(options: { clipEndSec?: number; mediaOverlays?: readonly unknown[]; assets?: Record<string, unknown> } = {}): ClipCompositionPlan {
  const document = editorDocumentSchema.parse({
    ...overlayFixture.document,
    clipEndSec: options.clipEndSec ?? overlayFixture.document.clipEndSec,
    studioEdits: studioEditsSchema.parse({
      ...overlayFixture.document.studioEdits,
      mediaOverlays: options.mediaOverlays ?? overlayFixture.document.studioEdits.mediaOverlays,
    }),
  });
  const result = planClipComposition({
    document,
    source: overlayFixture.source,
    evidence: overlayFixture.evidence,
    assets: { ...overlayFixture.assets, ...options.assets } as never,
    targets: overlayFixture.targets.map((target) => ({ ...target })),
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan;
}

const overlayLayers = (plan: ClipCompositionPlan, targetId: string) =>
  plan.targets
    .find((target) => target.id === targetId)!
    .visualLayers.filter((layer): layer is CompositionMediaOverlayVisualLayer => layer.kind === "media-overlay");

/** The three-colour GIF of ticket 29's adapter test: red 100 ms, blue 100 ms, lime 30 ms (a 230 ms loop). */
const GIF_INFO: AnimatedImageInfo = { width: 8, height: 8, frameCount: 3, startsMs: [0, 100, 200], durationMs: 230 };
const RATES: readonly FrameRate[] = [
  { numerator: 30, denominator: 1 },
  { numerator: 30000, denominator: 1001 },
  { numerator: 25, denominator: 1 },
  { numerator: 60, denominator: 1 },
  { numerator: 24000, denominator: 1001 },
];

describe.each(overlayFixture.targets.map((target) => [target.aspectRatio, target.id, target.width] as const))(
  "Media Overlay preview of the parity fixture on %s",
  (_ratio, targetId, canvasWidth) => {
    test("the wrapper and media are the plan's geometry times p", () => {
      const layers = overlayLayers(planOverlays(), targetId);
      // Still and video and animated image, each sliced in two by the Scene Block.
      expect(layers.map((layer) => layer.mediaKind)).toEqual(["image", "image", "video", "video", "animated-image", "animated-image"]);
      for (const previewWidth of [canvasWidth, 360, 247.5]) {
        const p = previewWidth / canvasWidth;
        for (const layer of layers) {
          const { source, crop, size, box, rotationDeg } = layer.geometry;
          const preview = mediaOverlayPreviewBox(layer.geometry, p);
          expect(preview.wrapper.left).toBeCloseTo((box.x + box.width / 2 - size.width / 2) * p, 9);
          expect(preview.wrapper.top).toBeCloseTo((box.y + box.height / 2 - size.height / 2) * p, 9);
          expect(preview.wrapper.width).toBeCloseTo(size.width * p, 9);
          expect(preview.wrapper.height).toBeCloseTo(size.height * p, 9);
          expect(preview.wrapper.rotationDeg).toBe(rotationDeg);
          expect(preview.media.width).toBeCloseTo(source.width * (size.width / crop.width) * p, 9);
          expect(preview.media.height).toBeCloseTo(source.height * (size.height / crop.height) * p, 9);
          expect(preview.media.left).toBeCloseTo(-crop.x * (size.width / crop.width) * p, 9);
          expect(preview.media.top).toBeCloseTo(-crop.y * (size.height / crop.height) * p, 9);
        }
      }
    });

    test("at p = 1 the wrapper is the export's overlay window: centred in the box, sized as scaled", () => {
      for (const layer of overlayLayers(planOverlays(), targetId)) {
        const { size, box, crop } = layer.geometry;
        const { wrapper, media } = mediaOverlayPreviewBox(layer.geometry, 1);
        // Unrotated, the export's overlay x:y is the box origin, and the window fills the box.
        if (layer.geometry.rotationDeg === 0) {
          expect([wrapper.left, wrapper.top, wrapper.width, wrapper.height]).toEqual([box.x, box.y, box.width, box.height]);
        }
        // The crop window's top-left source pixel lands on the wrapper's top-left corner.
        expect(media.left + crop.x * (size.width / crop.width)).toBeCloseTo(0, 9);
        expect(media.top + crop.y * (size.height / crop.height)).toBeCloseTo(0, 9);
      }
    });

    test("at every output frame of each animated slice, the preview's media time picks the export's frame", () => {
      const slices = overlayLayers(planOverlays(), targetId).filter((layer) => layer.mediaKind === "animated-image");
      expect(slices).toHaveLength(2);
      for (const frameRate of RATES) {
        for (const layer of slices) {
          const schedule = animatedFrameSchedule(GIF_INFO, {
            activeStartSec: layer.activeRange.startSec,
            activeEndSec: layer.activeRange.endSec,
            sourceStartSec: layer.sourceStartSec,
            frameRate,
          });
          expect(schedule.frameIndexes.length).toBeGreaterThan(0);
          schedule.frameIndexes.forEach((exportFrame, j) => {
            const timeUs = outputFrameTimeUs(frameRate, schedule.firstOutputFrame + j);
            // The playhead in seconds, as the clock gives it.
            const mediaUs = mediaOverlayMediaUs(layer, timeUs / 1e6);
            // Ticket 29's per-link expectation, verbatim.
            expect(mediaUs).toBe(compositionUsFromSeconds(layer.sourceStartSec) + timeUs - compositionUsFromSeconds(layer.activeRange.startSec));
            expect(animatedFrameIndexAt(GIF_INFO, mediaUs)).toBe(exportFrame);
          });
        }
      }
    });

    test("just after the Scene Block the animated and video slices continue the media time from just before it", () => {
      const layers = overlayLayers(planOverlays(), targetId);
      for (const kind of ["animated-image", "video"] as const) {
        const [first, second] = layers.filter((layer) => layer.mediaKind === kind);
        expect(second!.activeRange.startSec).toBeGreaterThan(first!.activeRange.endSec);
        expect(mediaOverlayMediaUs(second!, second!.activeRange.startSec)).toBe(mediaOverlayMediaUs(first!, first!.activeRange.endSec));
        expect(mediaOverlayMediaSec(second!, second!.activeRange.startSec + 0.25)).toBeCloseTo(mediaOverlayMediaSec(first!, first!.activeRange.endSec) + 0.25, 9);
      }
      // The video's in-point: 3.5 s at its start.
      expect(mediaOverlayMediaSec(layers.find((layer) => layer.mediaKind === "video")!, 2)).toBeCloseTo(3.5, 9);
    });
  },
);

describe("Media Overlay preview", () => {
  test("the 16:9 and 9:16 targets paint the same overlay from their own geometry", () => {
    const plan = planOverlays();
    const vertical = mediaOverlayPreviewBox(overlayLayers(plan, "vertical")[0]!.geometry, 360 / 1080);
    const landscape = mediaOverlayPreviewBox(overlayLayers(plan, "landscape")[0]!.geometry, 360 / 1920);
    expect(vertical).not.toEqual(landscape);
  });

  test("two overlays of one GIF at different phases show different frames at the same instant", () => {
    const gifOverlay = overlayFixture.document.studioEdits.mediaOverlays[2]!;
    const plan = planOverlays({
      mediaOverlays: [
        { ...gifOverlay, sourceStartSec: 0 },
        { ...gifOverlay, id: "c0000000-0000-4000-8000-000000000009", sourceStartSec: 0.1 },
      ],
    });
    const t = 2;
    const sliceOf = (overlayId: string) =>
      overlayLayers(plan, "vertical").find((layer) => layer.overlayId === overlayId && layer.activeRange.startSec <= t && t < layer.activeRange.endSec);
    const a = sliceOf(gifOverlay.id);
    const b = sliceOf("c0000000-0000-4000-8000-000000000009");
    const frameA = animatedFrameIndexAt(GIF_INFO, mediaOverlayMediaUs(a!, t));
    const frameB = animatedFrameIndexAt(GIF_INFO, mediaOverlayMediaUs(b!, t));
    expect(mediaOverlayMediaUs(b!, t) - mediaOverlayMediaUs(a!, t)).toBe(100_000);
    expect(frameA).not.toBe(frameB);
  });

  test("an overlay past the clip end after a trim is clamped or dropped, and nothing throws", () => {
    // The clip is trimmed to 5 s: the three overlays are clamped to it, and one placed at 6–7 s is dropped.
    const [still] = overlayFixture.document.studioEdits.mediaOverlays;
    const late = { ...still!, id: "c0000000-0000-4000-8000-00000000000a", startSec: 6, endSec: 7 };
    const plan = planOverlays({ clipEndSec: 5, mediaOverlays: [...overlayFixture.document.studioEdits.mediaOverlays, late] });
    const layers = overlayLayers(plan, "vertical");
    expect(layers.length).toBeGreaterThan(0);
    expect(layers.every((layer) => layer.activeRange.endSec <= plan.editedDurationSec + 1e-9)).toBe(true);
    expect(layers.some((layer) => layer.overlayId === late.id)).toBe(false);
    expect(plan.mediaOverlayPlaceholders).toEqual([]);
    // Past the end nothing shows, and the preview does not throw.
    const preview = mediaOverlayPreviewSlices({ layers, placeholders: plan.mediaOverlayPlaceholders, timeSec: plan.editedDurationSec + 0.5, editedDurationSec: plan.editedDurationSec });
    expect(preview.slices.every((slice) => !slice.active)).toBe(true);
  });

  test("only slices near the playhead are mounted; active means the plan's half-open range", () => {
    const plan = planOverlays();
    const layers = overlayLayers(plan, "vertical");
    const at = (timeSec: number) => mediaOverlayPreviewSlices({ layers, placeholders: [], timeSec, editedDurationSec: plan.editedDurationSec });
    // Inside the Scene Block (base 4 s, composite 4–5 s) no slice is active.
    expect(at(4.5).slices.some((slice) => slice.active)).toBe(false);
    // Just before the second slices start they are mounted but hidden.
    expect(at(4.9).slices.filter((slice) => slice.layer.activeRange.startSec >= 5).every((slice) => !slice.active)).toBe(true);
    expect(at(4.9).slices.filter((slice) => slice.layer.activeRange.startSec >= 5).length).toBe(3);
    // Far past every overlay nothing is mounted.
    const last = Math.max(...layers.map((layer) => layer.activeRange.endSec));
    expect(at(last + MEDIA_OVERLAY_MOUNT_WINDOW_SEC + 0.01).slices).toEqual([]);
    // At 0 s the still (from 1 s) and the GIF (from 1.09 s) are near; the video (from 2 s) is not.
    expect(at(0).slices.map((slice) => slice.layer.mediaKind)).toEqual(["image", "animated-image"]);
    // A slice ends exclusively.
    const still = layers[0]!;
    expect(at(still.activeRange.endSec).slices.find((slice) => slice.key === still.id)?.active).toBe(false);
  });

  test("placeholders are windowed per slice and keyed per slice", () => {
    const plan = planOverlays({ assets: { mediaOverlays: { ...overlayFixture.assets.mediaOverlays, [`${overlayFixture.document.studioEdits.mediaOverlays[0]!.asset.id}:${"1".repeat(64)}`]: { state: "missing", width: 1600, height: 1200 } } } });
    const placeholders = plan.mediaOverlayPlaceholders.filter((placeholder) => placeholder.targetId === "vertical");
    expect(placeholders).toHaveLength(1);
    const preview = mediaOverlayPreviewSlices({ layers: [], placeholders, timeSec: 3, editedDurationSec: plan.editedDurationSec });
    expect(preview.placeholders.map((placeholder) => [placeholder.active, placeholder.range])).toEqual([[true, placeholders[0]!.slices[0]]]);
    expect(preview.placeholders[0]!.geometry).toEqual(placeholders[0]!.geometry);
  });
});

describe("mediaOverlayAvailabilityForPlan", () => {
  const overlay = (id: string, fingerprint: string) => ({ asset: { kind: "visual_asset" as const, id, fingerprint } });
  const base = { kind: "image" as const, durationSec: null, accessUrl: "https://r2.example/a.png", missing: false, width: 640, height: 480 };

  test("no overlay, no entry", () => {
    expect(mediaOverlayAvailabilityForPlan([], [])).toBeUndefined();
  });

  test("a file still waiting for its URL is available; a GIF is an animated image; a video keeps its duration", () => {
    const result = mediaOverlayAvailabilityForPlan(
      [overlay("a", "1"), overlay("b", "2"), overlay("c", "3"), overlay("a", "1")],
      [
        { ...base, id: "a", fingerprint: "1", accessUrl: null, contentType: "image/png" },
        { ...base, id: "b", fingerprint: "2", contentType: "image/gif", durationSec: 1.2 },
        { ...base, id: "c", fingerprint: "3", kind: "video", contentType: "video/mp4", durationSec: 9 },
      ],
    );
    expect(result).toEqual({
      "a:1": { state: "available", ref: mediaOverlayAssetRef({ id: "a", fingerprint: "1" }), kind: "image", width: 640, height: 480, durationSec: null },
      "b:2": { state: "available", ref: mediaOverlayAssetRef({ id: "b", fingerprint: "2" }), kind: "animated-image", width: 640, height: 480, durationSec: 1.2 },
      "c:3": { state: "available", ref: mediaOverlayAssetRef({ id: "c", fingerprint: "3" }), kind: "video", width: 640, height: 480, durationSec: 9 },
    });
  });

  test("a missing file keeps its size; an unknown or other-fingerprint file is missing with none", () => {
    const result = mediaOverlayAvailabilityForPlan(
      [overlay("a", "1"), overlay("b", "2"), overlay("c", "3")],
      [
        { ...base, id: "a", fingerprint: "1", missing: true, accessUrl: null },
        { ...base, id: "b", fingerprint: "other" },
      ],
    );
    expect(result).toEqual({ "a:1": { state: "missing", width: 640, height: 480 }, "b:2": { state: "missing" }, "c:3": { state: "missing" } });
  });

  test("the plan paints an available file and places a missing one's placeholder at its size", () => {
    const [still] = overlayFixture.document.studioEdits.mediaOverlays;
    const availability = mediaOverlayAvailabilityForPlan(
      [still!],
      [{ ...base, id: still!.asset.id, fingerprint: still!.asset.fingerprint, missing: true, width: 1600, height: 1200 }],
    );
    const plan = planOverlays({ mediaOverlays: [still], assets: { mediaOverlays: availability } });
    expect(overlayLayers(plan, "vertical")).toEqual([]);
    const placeholder = plan.mediaOverlayPlaceholders.find((entry) => entry.targetId === "vertical")!;
    expect(placeholder.geometry.source).toEqual({ width: 1600, height: 1200 });
  });
});
