"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import { Box } from "@chakra-ui/react";
import { useReducedMotion } from "framer-motion";
import type { CaptionPreset, CaptionPresetId, NamedCaptionPreset } from "@narriflow/validators";
import {
  CaptionCue,
  type CaptionCueWord,
} from "../projects/[projectId]/clips/[clipId]/studio/_components/caption-style-engine";
import {
  CaptionBlockFrame,
  loopTimeSource,
  staticTimeSource,
  type CaptionTimeSource,
} from "../projects/[projectId]/clips/[clipId]/studio/_components/caption-block-painter";
import { type Box as SceneBox, captionSceneSampleCues, captionSceneStillMs, sceneBoundsOver, type SceneCue } from "@narriflow/caption-scene";
import { useLoadedBrandFonts } from "../brand-kit/_components/brand-fonts";
import { CaptionSceneFrame, captionSceneKey, type MeasuredScene, withSceneUploads } from "../projects/[projectId]/clips/[clipId]/studio/_components/caption-scene-painter";
import { captionPresetBackdropSrc } from "./caption-preset-backdrops";
import { CAPTION_SAMPLE_LOOP_SEC, CAPTION_SAMPLE_WORDS, captionSampleAnchor, captionSampleBlockCue } from "./caption-sample-cue";

const SAMPLE = CAPTION_SAMPLE_WORDS.map((word) => ({
  word: word.text,
  durationMs: Math.round((word.endSec - word.startSec) * 1000),
}));
const SAMPLE_SPEECH_MS = SAMPLE.reduce((sum, sample) => sum + sample.durationMs, 0);
const SAMPLE_LOOP_MS = CAPTION_SAMPLE_LOOP_SEC * 1000;

/**
 * Loops the sample through the preset's cue model: the active word advances
 * on timers (three state changes per loop), not every animation frame.
 */
function useSampleCue(wordsPerCue: number, animate: boolean) {
  const [active, setActive] = useState(() => (animate ? Math.floor(Math.random() * SAMPLE.length) : 1));

  useEffect(() => {
    if (!animate) return;
    const timer = setTimeout(
      () => setActive((index) => (index + 1) % SAMPLE.length),
      SAMPLE[active]!.durationMs + (active === SAMPLE.length - 1 ? SAMPLE_LOOP_MS - SAMPLE_SPEECH_MS : 0),
    );
    return () => clearTimeout(timer);
  }, [active, animate]);

  const cueIndex = Math.floor(active / wordsPerCue);
  const start = cueIndex * wordsPerCue;
  const words: CaptionCueWord[] = SAMPLE.slice(start, start + wordsPerCue).map((sample, index) => ({
    word: sample.word,
    durationMs: sample.durationMs,
    isActive: start + index === active,
  }));
  return { words, cueIndex };
}

/**
 * A classic style's sample: the cue centred on the anchor export uses, the
 * look's `positionX` across and the caller's line down, so the overlay check
 * and Fix measure the box export draws.
 */
export function ClassicSample({
  preset,
  captionTopPct,
  words,
  scale,
  frameWidth,
  cueIndex,
  reducedMotion,
}: {
  preset: CaptionPreset;
  captionTopPct: number;
  words: CaptionCueWord[];
  scale: number;
  frameWidth: number;
  cueIndex: number;
  reducedMotion: boolean;
}) {
  const anchor = captionSampleAnchor(preset, captionTopPct);
  return (
    <Box
      position="absolute"
      left={`${anchor.xPct}%`}
      top={`${anchor.yPct}%`}
      w="max-content"
      transform="translate(-50%, -50%)"
      display="flex"
      justifyContent="center"
      data-preview-part="caption"
    >
      <CaptionCue preset={preset} words={words} scale={scale} frameWidth={frameWidth} cueKey={cueIndex} lookIndex={cueIndex} reducedMotion={reducedMotion} />
    </Box>
  );
}

/** A settled sample: every word spoken and its entrance finished. */
const SETTLED_SAMPLE = staticTimeSource(CAPTION_SAMPLE_LOOP_SEC - 0.1);

/**
 * A Dynamic Style's sample: the phrase as a real Caption Block, played by the
 * playhead-driven block painter on a shared looping clock. The block is laid
 * out on a virtual canvas `1080 / boost` wide with the frame's aspect, so the
 * hero fills its share of the card and the type reads `boost` times larger.
 */
function BlockSample({
  preset,
  width,
  height,
  captionTopPct,
  boost,
  animate,
  reducedMotion,
  timeSource,
}: {
  preset: CaptionPreset;
  width: number;
  height: number;
  captionTopPct: number;
  boost: number;
  animate: boolean;
  reducedMotion: boolean;
  /** Plays the sample from this clock instead of the shared loop (the card renderer steps it frame by frame). */
  timeSource?: CaptionTimeSource;
}) {
  const cue = useMemo(
    () => captionSampleBlockCue(preset, captionSampleAnchor(preset, captionTopPct)),
    [preset, captionTopPct],
  );
  const canvasWidth = 1080 / boost;
  const canvas = useMemo(() => ({ width: canvasWidth, height: (canvasWidth * height) / width }), [canvasWidth, width, height]);
  if (!cue) return null;
  return (
    <Box position="absolute" inset="0" pointerEvents="none" data-preview-part="caption">
      <CaptionBlockFrame
        cue={cue}
        canvas={canvas}
        scale={width / canvasWidth}
        timeSource={timeSource ?? (animate ? loopTimeSource(CAPTION_SAMPLE_LOOP_SEC) : SETTLED_SAMPLE)}
        reducedMotion={reducedMotion}
      />
    </Box>
  );
}

/** The gap kept between a fitted scene and the stage's edges, in stage px on each side. */
const STAGE_FIT_INSET = 8;

/** The moment each sample cue shows every word: its last word's last spoken instant. */
export const sceneSampleFitTimes = (cues: readonly SceneCue[]): number[] =>
  cues.flatMap((cue) => {
    const last = cue.words.at(-1);
    return last ? [Math.max(last.startMs, last.endMs - 1)] : [];
  });

/**
 * The transform (`transform-origin: 0 0`) that centres `box` (canvas px, drawn at `scale` stage px each) in a stage
 * `width` × `height`, shrunk only as far as needed to keep it `STAGE_FIT_INSET` clear of every edge (never grown), as
 * `CaptionBlockFit` fits a Dynamic Style.
 */
export function sceneStageFit(box: SceneBox, scale: number, width: number, height: number): { x: number; y: number; k: number } {
  const boxWidth = (box.x2 - box.x1) * scale;
  const boxHeight = (box.y2 - box.y1) * scale;
  const room = (stage: number, size: number) => (size > 0 ? Math.max(0, stage - 2 * STAGE_FIT_INSET) / size : 1);
  const k = Math.min(1, room(width, boxWidth), room(height, boxHeight));
  const cx = ((box.x1 + box.x2) / 2) * scale;
  const cy = ((box.y1 + box.y2) / 2) * scale;
  return { x: width / 2 - k * cx, y: height / 2 - k * cy, k };
}

/**
 * A Scene Style's sample: its own script played by the scene painter on the shared looping clock,
 * laid out on a virtual canvas like `BlockSample`. Still, it is the moment its sample reads best.
 */
export function SceneSample({
  preset,
  width,
  height,
  captionTopPct,
  boost,
  animate,
  timeSource: clock,
  onBuilt,
  fill = false,
}: {
  preset: CaptionPreset;
  width: number;
  height: number;
  captionTopPct: number;
  boost: number;
  animate: boolean;
  /**
   * For a stage wider than tall (the Customize preview strip): a template sizes itself by the canvas's short side, so the
   * stage's own aspect would draw it a few px tall. The scene is laid out centred on a square canvas of the stage's width
   * instead, at the size a portrait frame of that width shows; what it draws once each cue is spoken is then centred in the
   * stage and shrunk to fit it (`sceneStageFit`), so an off-anchor or tall block is never cut off.
   */
  fill?: boolean;
  /** Plays the sample from this clock instead of the shared loop (the card renderer steps it frame by frame). */
  timeSource?: CaptionTimeSource;
  onBuilt?: (built: MeasuredScene) => void;
}) {
  // The sample in the preset's case, as the plan cases a clip's words; the look (faces, outline, shadow, elements) comes with the preset.
  const demo = useMemo(() => captionSceneSampleCues(preset.scene!, preset.textTransform), [preset.scene, preset.textTransform]);
  const canvasWidth = 1080 / boost;
  const canvasHeight = (canvasWidth * height) / width;
  const canvas = useMemo(() => ({ width: canvasWidth, height: fill ? Math.max(canvasHeight, canvasWidth) : canvasHeight }), [canvasWidth, canvasHeight, fill]);
  const scale = width / canvasWidth;
  // The stage's own anchor in fill mode: a caption dragged off-centre on the clip still previews centred.
  const input = useMemo(
    () => ({ preset, cues: demo.cues, canvas, anchor: fill ? { xPct: 50, yPct: 50 } : captionSampleAnchor(preset, captionTopPct), language: "en" }),
    [preset, demo, canvas, captionTopPct, fill],
  );
  // The scene on screen, kept in fill mode only, to fit the stage to what it draws.
  const [fitted, setFitted] = useState<MeasuredScene | null>(null);
  const fitTimes = useMemo(() => sceneSampleFitTimes(demo.cues), [demo]);
  const fit = useMemo(() => {
    const box = fitted ? sceneBoundsOver(fitted.scene.pieces, fitTimes, fitted.measure) : null;
    return box ? sceneStageFit(box, scale, width, height) : null;
  }, [fitted, fitTimes, scale, width, height]);
  const timeSource = useMemo(
    () => clock ?? (animate ? loopTimeSource(demo.duration / 1000) : staticTimeSource(captionSceneStillMs(preset.scene!) / 1000)),
    [clock, animate, demo, preset.scene],
  );
  // The painter builds in a deferred render and keeps the last scene up meanwhile; until a build for the
  // current input lands, the drawing is marked stale so a measurement of it is not taken as this look's.
  const loadedUploads = useLoadedBrandFonts();
  const inputKey = captionSceneKey(withSceneUploads(input, loadedUploads));
  const onBuiltRef = useRef(onBuilt);
  onBuiltRef.current = onBuilt;
  // The key of what the scene on screen was actually built from: an earlier input's build that lands late stays stale.
  const [builtKey, setBuiltKey] = useState<string | null>(null);
  const handleBuilt = useCallback(
    (built: MeasuredScene) => {
      setBuiltKey(built.key ?? null);
      if (fill) setFitted(built);
      onBuiltRef.current?.(built);
    },
    [fill],
  );
  // Until the first build is measured, the anchor line (the canvas's middle) sits in the middle of the stage.
  const transform = !fill ? undefined : fit ? `translate(${fit.x}px, ${fit.y}px) scale(${fit.k})` : `translateY(${height / 2 - (canvas.height * scale) / 2}px)`;
  return (
    <Box
      position="absolute"
      inset="0"
      pointerEvents="none"
      data-preview-part="caption"
      data-preview-stale={builtKey === inputKey ? undefined : ""}
      style={transform ? { transform, transformOrigin: "0 0" } : undefined}
    >
      <CaptionSceneFrame input={input} scale={scale} timeSource={timeSource} onBuilt={handleBuilt} />
    </Box>
  );
}

/**
 * A caption preset playing over a talking-head frame — the real caption
 * engine, so the thumbnail shows exactly what the preset renders. Captions
 * are drawn `boost` times larger than true frame scale so they stay legible
 * at thumbnail size; fit-to-width keeps them inside the frame.
 */
export function CaptionPresetPreview({
  namedPreset,
  ...rest
}: {
  namedPreset: NamedCaptionPreset;
  aspectRatio: string;
  captionTopPct: number;
  boost: number;
  imageSizes: string;
  backdropFocusYPct?: number;
  timeSource?: CaptionTimeSource;
  onSceneBuilt?: (built: MeasuredScene) => void;
}) {
  return (
    <CaptionSamplePreview
      preset={namedPreset.preset}
      backdropSrc={captionPresetBackdropSrc(namedPreset.id as Exclude<CaptionPresetId, "brand_default">)}
      {...rest}
    />
  );
}

/** Any caption style playing its sample over `backdropSrc`; see `CaptionPresetPreview`. */
export function CaptionSamplePreview({
  preset,
  backdropSrc,
  aspectRatio,
  captionTopPct,
  boost,
  imageSizes,
  imageLoading,
  backdropFocusYPct = 30,
  timeSource,
  onSceneBuilt,
  children,
}: {
  preset: CaptionPreset;
  backdropSrc: string;
  aspectRatio: string;
  captionTopPct: number;
  boost: number;
  imageSizes: string;
  /** "eager" for a preview that is the page's subject, so its frame never waits on lazy loading; galleries keep the lazy default. */
  imageLoading?: "eager" | "lazy";
  /** Vertical crop position of the backdrop; cards wider than the 9:16 frame pick which band of it shows. */
  backdropFocusYPct?: number;
  /** A Dynamic or Scene Style's sample plays from this clock instead of the shared loop (the card renderer). */
  timeSource?: CaptionTimeSource;
  onSceneBuilt?: (built: MeasuredScene) => void;
  /** Overlays drawn above the caption, such as a logo. */
  children?: ReactNode;
}) {
  const reducedMotion = useReducedMotion() ?? false;
  const frameRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { width, height } = size;
  // Galleries hold dozens of previews; only the ones on screen keep their timers running.
  const [onScreen, setOnScreen] = useState(true);
  const dynamic = preset.dynamic !== undefined;
  const scene = preset.scene !== undefined;
  const { words, cueIndex } = useSampleCue(preset.wordsPerCue, !dynamic && !scene && !reducedMotion && onScreen);

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const resize = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      setSize({ width: rect?.width ?? 0, height: rect?.height ?? 0 });
    });
    const visibility = new IntersectionObserver((entries) => setOnScreen(entries[0]?.isIntersecting ?? true));
    resize.observe(el);
    visibility.observe(el);
    return () => {
      resize.disconnect();
      visibility.disconnect();
    };
  }, []);

  return (
    <Box ref={frameRef} position="relative" w="100%" aspectRatio={aspectRatio} overflow="hidden" bg="studio.canvas">
      <Image
        src={backdropSrc}
        alt=""
        fill
        sizes={imageSizes}
        loading={imageLoading}
        style={{ objectFit: "cover", objectPosition: `50% ${backdropFocusYPct}%` }}
      />
      <Box position="absolute" inset="0" bg="linear-gradient(180deg, rgba(0,0,0,.05) 30%, rgba(0,0,0,.35) 100%)" />
      {dynamic && width > 0 && height > 0 && (
        <BlockSample
          preset={preset}
          width={width}
          height={height}
          captionTopPct={captionTopPct}
          boost={boost}
          animate={!reducedMotion && onScreen}
          reducedMotion={reducedMotion}
          timeSource={timeSource}
        />
      )}
      {scene && width > 0 && height > 0 && (
        <SceneSample preset={preset} width={width} height={height} captionTopPct={captionTopPct} boost={boost} animate={!reducedMotion && onScreen} timeSource={timeSource} onBuilt={onSceneBuilt} />
      )}
      {!dynamic && !scene && width > 0 && (
        <ClassicSample
          preset={preset}
          captionTopPct={captionTopPct}
          words={words}
          scale={(width * boost) / 1080}
          frameWidth={width}
          cueIndex={cueIndex}
          reducedMotion={reducedMotion}
        />
      )}
      {children}
    </Box>
  );
}
