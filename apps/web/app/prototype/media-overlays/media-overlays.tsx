"use client";

/**
 * Media Overlays painted by the Studio's own `StudioMediaOverlays` from a real composition plan,
 * with real files in `public/media-overlays/`: a still, a video and an animated GIF, each plain and
 * cropped or rotated, plus a GIF whose file fails (the player's note must show inside its crop) and a
 * missing file. For the manual Chrome, Firefox and Safari check (asset library tickets 19 and 25).
 *
 * The video and the GIF burn their frame number into the picture, so a paused or stepped playhead
 * can be read against the expected frame: video frame = round((sourceStartSec + t − sliceStart) × 30),
 * GIF frame = the 10 fps frame of that media time, modulo its 12 frames.
 *
 * The editing chrome (asset library tickets 20 and 25) is mounted too: the Studio's own
 * `MediaOverlayCanvas` over the painter, with this page's overlays as local state and ticket 18's pure
 * commands, so select, drag, corner scale, the rotate grip and Crop can be tried on real files. The
 * controls switch read-only and the files' state (pending, access failed with "Try again", or a video
 * the browser cannot decode); the plain set adds a 2000 × 60 strip for Crop's disabled ratios.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Button, Flex, Text, chakra } from "@chakra-ui/react";
import {
  type ClipCompositionPlan,
  type CompositionMediaOverlayVisualLayer,
  MEDIA_OVERLAY_PARITY_FIXTURE as fixture,
  planClipComposition,
} from "@narriflow/composition-plan";
import { type StudioEdits, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import {
  MediaOverlayCanvas,
  type MediaOverlayCanvasCommands,
  useUnreachableOverlaySlices,
} from "../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/media-overlay-canvas";
import {
  cropMediaOverlay,
  moveMediaOverlay,
  rotateMediaOverlay,
  scaleMediaOverlay,
} from "../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/media-overlay-commands";
import { type MediaOverlayFile, StudioMediaOverlays } from "../../(app)/projects/[projectId]/clips/[clipId]/studio/_components/media-overlay-layer";

export type FixtureAspect = "9:16" | "1:1" | "16:9";

const FRAME_SEC = 1 / 30;
const fingerprint = (digit: string) => digit.repeat(64);
const asset = (n: number) => ({ kind: "visual_asset" as const, id: `a0000000-0000-4000-8000-00000000010${n}`, fingerprint: fingerprint(String(n)) });
const STILL = asset(1);
const VIDEO = asset(2);
const GIF = asset(3);
const BROKEN_GIF = asset(4);
const MISSING = asset(5);
const STRIP = asset(6);
const key = (value: { id: string; fingerprint: string }) => `${value.id}:${value.fingerprint}`;

const overlay = (n: number, fields: Record<string, unknown>) => ({ id: `c0000000-0000-4000-8000-00000000010${n}`, ...fields });
/** At most four overlays may show at once: the cropped and rotated set first (crossing the Scene Block), the plain set after. */
const FIRST = { startSec: 0.5, endSec: 4.6 };
const SECOND = { startSec: 5.2, endSec: 9.5 };

/** The parity fixture's clip (0–10 s, one Scene Block at 4 s), with this page's overlays. */
const document = editorDocumentSchema.parse({
  ...fixture.document,
  studioEdits: studioEditsSchema.parse({
    mediaOverlays: [
      overlay(1, { ...FIRST, asset: STILL, centerXPct: 30, centerYPct: 22, scale: 0.5, rotationDeg: 30, crop: { x: 0.1, y: 0.2, width: 0.6, height: 0.5 } }),
      overlay(2, { ...FIRST, asset: VIDEO, centerXPct: 72, centerYPct: 22, scale: 0.35, rotationDeg: -12, crop: { x: 0.25, y: 0, width: 0.5, height: 1 } }),
      overlay(3, { ...FIRST, asset: GIF, centerXPct: 30, centerYPct: 65, scale: 0.35, rotationDeg: 15, sourceStartSec: 0.37, crop: { x: 0, y: 0, width: 0.5, height: 0.5 } }),
      overlay(4, { ...FIRST, asset: BROKEN_GIF, centerXPct: 72, centerYPct: 65, scale: 0.35, crop: { x: 0, y: 0, width: 0.5, height: 0.5 } }),
      overlay(5, { ...SECOND, asset: VIDEO, centerXPct: 50, centerYPct: 22, scale: 0.6, sourceStartSec: 1.5 }),
      overlay(6, { ...SECOND, asset: GIF, centerXPct: 30, centerYPct: 62, scale: 0.35 }),
      overlay(7, { ...SECOND, asset: MISSING, centerXPct: 72, centerYPct: 62, scale: 0.35, rotationDeg: -20 }),
      // 2000 × 60: Crop disables the tall ratios (9:16, 4:5) with their reason.
      overlay(8, { ...SECOND, asset: STRIP, centerXPct: 50, centerYPct: 86, scale: 0.8 }),
    ],
  }),
});

const FILES: Record<string, MediaOverlayFile> = {
  "visual_asset:fixture-still": { assetKey: key(STILL), assetId: STILL.id, url: "/media-overlays/still.png", thumbnailUrl: "/media-overlays/still.png", accessFailed: false },
  "visual_asset:fixture-video": { assetKey: key(VIDEO), assetId: VIDEO.id, url: "/media-overlays/clip.mp4", thumbnailUrl: "/media-overlays/clip-thumb.png", accessFailed: false },
  "visual_asset:fixture-gif": { assetKey: key(GIF), assetId: GIF.id, url: "/media-overlays/loop.gif", thumbnailUrl: "/media-overlays/loop-thumb.png", accessFailed: false },
  // No such file: the player fails and shows its note over the thumbnail, inside the cropped window.
  "visual_asset:fixture-broken-gif": { assetKey: key(BROKEN_GIF), assetId: BROKEN_GIF.id, url: "/media-overlays/no-such-file.gif", thumbnailUrl: "/media-overlays/loop-thumb.png", accessFailed: false },
  "visual_asset:fixture-strip": { assetKey: key(STRIP), assetId: STRIP.id, url: "/media-overlays/strip.svg", thumbnailUrl: "/media-overlays/strip.svg", accessFailed: false },
};

/**
 * What the file resolver answers, switched from the page: every URL as served, none yet (the
 * thumbnails show), the still's and the video's lookups failed ("Try again"), or the video's URL
 * pointing at a file no browser decodes as video.
 */
type FileState = "ready" | "pending" | "failed" | "undecodable";
const FILE_STATES: readonly FileState[] = ["ready", "pending", "failed", "undecodable"];
const RETRIED_AFTER_MS = 800;

function fileFor(ref: string, state: FileState): MediaOverlayFile | null {
  const file = FILES[ref];
  if (!file) return null;
  if (state === "pending") return { ...file, url: null };
  if (state === "failed" && (ref === "visual_asset:fixture-still" || ref === "visual_asset:fixture-video")) return { ...file, url: null, accessFailed: true };
  if (state === "undecodable" && ref === "visual_asset:fixture-video") return { ...file, url: "/media-overlays/loop-thumb.png" };
  return file;
}

export function mediaOverlayFixturePlan(edits: StudioEdits = document.studioEdits): ClipCompositionPlan {
  const result = planClipComposition({
    document: { ...document, studioEdits: edits },
    source: fixture.source,
    evidence: fixture.evidence,
    assets: {
      backgroundImage: { state: "missing" },
      mediaOverlays: {
        [key(STILL)]: { state: "available", ref: "visual_asset:fixture-still", kind: "image", width: 400, height: 300, durationSec: null },
        [key(VIDEO)]: { state: "available", ref: "visual_asset:fixture-video", kind: "video", width: 320, height: 180, durationSec: 12 },
        [key(GIF)]: { state: "available", ref: "visual_asset:fixture-gif", kind: "animated-image", width: 240, height: 240, durationSec: 1.2 },
        [key(BROKEN_GIF)]: { state: "available", ref: "visual_asset:fixture-broken-gif", kind: "animated-image", width: 240, height: 240, durationSec: 1.2 },
        [key(MISSING)]: { state: "missing", width: 400, height: 300 },
        [key(STRIP)]: { state: "available", ref: "visual_asset:fixture-strip", kind: "image", width: 2000, height: 60, durationSec: null },
      },
    },
    targets: [...fixture.targets],
  });
  if (result.status === "invalid") throw new Error(`Media Overlay fixture plan is invalid: ${result.error.code}`);
  return result.plan;
}

const CHECKER = "repeating-conic-gradient(#2a2a2e 0 25%, #36363b 0 50%) 0 0 / 16px 16px";

export function MediaOverlayFixture({ initialAspect, previewWidth, initialTime }: { initialAspect: FixtureAspect; previewWidth: number; initialTime: number }) {
  const [edits, setEdits] = useState<StudioEdits>(document.studioEdits);
  const plan = useMemo(() => mediaOverlayFixturePlan(edits), [edits]);
  const [aspect, setAspect] = useState<FixtureAspect>(initialAspect);
  const [time, setTime] = useState(initialTime);
  const [playing, setPlaying] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [readOnly, setReadOnly] = useState(false);
  const [fileState, setFileState] = useState<FileState>("ready");
  const retryTimer = useRef<number | null>(null);
  // As in the Studio: the painter reports what it could not show, the canvas offers "Try again" for it.
  const { unreachable, report } = useUnreachableOverlaySlices();
  const duration = plan.editedDurationSec;

  // Ticket 18's pure commands on local state: each call is one change (no undo stack on this page).
  const commands = useMemo<MediaOverlayCanvasCommands>(
    () => ({
      move: (id, center) => setEdits((current) => moveMediaOverlay(current, id, center)),
      scale: (id, value) => setEdits((current) => scaleMediaOverlay(current, id, value)),
      rotate: (id, degrees) => setEdits((current) => rotateMediaOverlay(current, id, degrees)),
      crop: (id, crop, sizes) => setEdits((current) => cropMediaOverlay(current, id, crop, sizes)),
      endCoalesce: () => {},
    }),
    [],
  );
  // "Try again" resolves after a moment, the way a fresh lookup would.
  const retry = useCallback(() => {
    setFileState("pending");
    if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
    retryTimer.current = window.setTimeout(() => setFileState("ready"), RETRIED_AFTER_MS);
  }, []);
  useEffect(() => () => {
    if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
  }, []);
  const resolve = useCallback((ref: string) => fileFor(ref, fileState), [fileState]);

  const target = plan.targets.find((candidate) => candidate.aspectRatio === aspect) ?? plan.targets[0]!;
  const layers = target.visualLayers.filter((layer): layer is CompositionMediaOverlayVisualLayer => layer.kind === "media-overlay");
  const placeholders = plan.mediaOverlayPlaceholders.filter((placeholder) => placeholder.targetId === target.id);
  const scale = previewWidth / target.canvas.width;

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let handle = requestAnimationFrame(function tick(now) {
      const dt = (now - last) / 1000;
      last = now;
      setTime((value) => (value + dt) % duration);
      handle = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(handle);
  }, [playing, duration]);

  const step = (frames: number) => {
    setPlaying(false);
    setTime((value) => Math.min(Math.max(0, Math.round(value / FRAME_SEC + frames) * FRAME_SEC), duration));
  };

  return (
    <Flex direction="column" gap="4" p="6" minH="100dvh" bg="bg.subtle" color="fg" data-testid="media-overlay-fixture">
      <Flex gap="2" wrap="wrap" align="center">
        {(["9:16", "1:1", "16:9"] as const).map((value) => (
          <Button key={value} size="sm" variant={aspect === value ? "solid" : "subtle"} onClick={() => setAspect(value)}>
            {value}
          </Button>
        ))}
        <Button size="sm" variant="subtle" onClick={() => setPlaying((value) => !value)}>
          {playing ? "Pause" : "Play"}
        </Button>
        <Button size="sm" variant="subtle" onClick={() => step(-1)}>
          −1 frame
        </Button>
        <Button size="sm" variant="subtle" onClick={() => step(1)}>
          +1 frame
        </Button>
        <Button size="sm" variant={readOnly ? "solid" : "subtle"} onClick={() => setReadOnly((value) => !value)}>
          Read-only
        </Button>
        <Button size="sm" variant="subtle" onClick={() => setEdits(document.studioEdits)}>
          Reset overlays
        </Button>
        <chakra.label fontSize="sm" htmlFor="media-overlay-fixture-files">
          Files
        </chakra.label>
        <chakra.select
          id="media-overlay-fixture-files"
          value={fileState}
          onChange={(event) => setFileState(event.currentTarget.value as FileState)}
          fontSize="sm"
          bg="bg.muted"
          borderRadius="l2"
          px="2"
          h="8"
        >
          {FILE_STATES.map((state) => (
            <option key={state} value={state}>
              {state}
            </option>
          ))}
        </chakra.select>
        <Text fontSize="sm" fontVariantNumeric="tabular-nums" data-testid="media-overlay-fixture-time">
          {time.toFixed(3)} s · frame {Math.round(time / FRAME_SEC)} · cropped/rotated set until the Scene Block (4–5 s hides it), plain set after
        </Text>
      </Flex>
      <chakra.input
        type="range"
        min={0}
        max={duration}
        step={FRAME_SEC}
        value={time}
        aria-label="Playhead"
        maxW={`${previewWidth}px`}
        onChange={(event) => {
          setPlaying(false);
          setTime(Number(event.currentTarget.value));
        }}
      />
      <Box
        position="relative"
        overflow="hidden"
        flexShrink={0}
        style={{ width: `${previewWidth}px`, height: `${(previewWidth * target.canvas.height) / target.canvas.width}px`, background: CHECKER }}
      >
        <StudioMediaOverlays
          layers={layers}
          placeholders={placeholders}
          scale={scale}
          currentTime={time}
          editedDurationSec={duration}
          isPlaying={playing}
          fileFor={resolve}
          onUnreachableChange={report}
        />
        <MediaOverlayCanvas
          layers={layers}
          placeholders={placeholders}
          canvas={target.canvas}
          scale={scale}
          currentTime={time}
          editedDurationSec={duration}
          fileFor={resolve}
          overlays={edits.mediaOverlays}
          selectedId={selectedId}
          onSelect={setSelectedId}
          commands={readOnly ? null : commands}
          onOpenCrop={() => setPlaying(false)}
          onRetryAccess={retry}
          unreachable={unreachable}
        />
      </Box>
      <Text fontSize="xs" color="fg.muted" maxW="60ch">
        Before the Scene Block: still (cropped, rotated 30°), video (middle half, rotated −12°), GIF (top-left quarter, rotated 15°, in-point 0.37 s) and a GIF whose file
        fails (its note must sit inside the crop). After it: a whole video (in-point 1.5 s), a whole GIF (transparent corners), a missing file and a 2000 × 60
        strip. Checkered = transparency. Click an overlay to select it: drag, a corner grip, the rotate grip (double-click resets) and Crop act on this page's copy.
      </Text>
    </Flex>
  );
}
