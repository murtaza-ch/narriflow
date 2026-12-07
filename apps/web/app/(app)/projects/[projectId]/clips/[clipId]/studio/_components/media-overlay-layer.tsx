"use client";

/**
 * Media Overlays on the canvas (asset library ticket 19): each slice the composition plan emits,
 * painted from the plan's geometry and timing only, exactly where and when the export burns it.
 *
 * - The wrapper is the cropped window as drawn (`size`), centred in the plan's `box`, turned about its
 *   centre by `rotationDeg`; it clips the whole picture inside it, offset so the crop shows. The
 *   numbers come from `mediaOverlayPreviewBox`; nothing here reads the document.
 * - A still is an `<img>` (the browser applies EXIF orientation, as the export's `<orient>` does). A
 *   video is a muted `<video>` held to the slice's media time. An animated image is the shared
 *   player's canvas, handed the media time in integer microseconds; the player picks the frame with
 *   the export's own function.
 * - Only slices near the playhead are mounted, so twenty video overlays are never twenty decoders.
 *   A mounted slice outside its range is hidden and parked on its first frame.
 * - Until a file's URL arrives the thumbnail fills the same box. A file the plan could not use shows
 *   the plan's placeholder ("Missing file"); a video this browser cannot decode shows its own.
 *
 * The geometry and styles depend on the plan and the preview width only, so a clock tick changes the
 * media time and nothing that lays out. Gestures and the selection frame are ticket 20's, mounted on
 * top: every painted box carries `data-media-overlay-id`.
 */

import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { Box, Text, chakra } from "@chakra-ui/react";
import type { CompositionMediaOverlayPlaceholder, CompositionMediaOverlayVisualLayer } from "@narriflow/composition-plan";
import { AnimatedImageCanvas } from "@/lib/animated-image/animated-image-canvas";
import {
  type MediaOverlayPreviewBox,
  mediaOverlayMediaSec,
  mediaOverlayMediaUs,
  mediaOverlayPreviewBox,
  mediaOverlayPreviewSlices,
} from "./composition-preview-adapter";
import { PREVIEW_Z } from "./preview-stacking";

export const MEDIA_OVERLAY_COPY = {
  missing: "Missing file",
  videoUnavailable: "Preview unavailable in this browser. It will still export.",
  accessFailed: "Couldn't load this file",
  retry: "Try again",
} as const;

/** The file behind a plan layer, found by the layer's `sourceRef`. */
export interface MediaOverlayFile {
  /** `<assetId>:<fingerprint>`, the animated player's cache key. */
  readonly assetKey: string;
  readonly assetId: string;
  /** Null while the URL is being resolved. */
  readonly url: string | null;
  readonly thumbnailUrl: string | null;
  /** The URL could not be fetched (ticket 18's resolver). */
  readonly accessFailed: boolean;
}

export interface StudioMediaOverlaysProps {
  readonly layers: readonly CompositionMediaOverlayVisualLayer[];
  readonly placeholders: readonly CompositionMediaOverlayPlaceholder[];
  /** Preview px per canvas px. */
  readonly scale: number;
  /** The composition clock, seconds. */
  readonly currentTime: number;
  readonly editedDurationSec: number;
  readonly isPlaying: boolean;
  readonly fileFor: (sourceRef: string) => MediaOverlayFile | null;
  /** Fetches a file's URL again after a failure; "Try again" shows only when given. */
  readonly onRetryAccess?: (assetId: string) => void;
  /**
   * Reports each slice (by its key) whose file could not load, for a caller that draws the recovery
   * itself, in its own pointer order (the Studio's canvas: "Couldn't load this file" and "Try again"
   * together). Given this, the painter only dims the overlay and draws no note or button of its own.
   */
  readonly onUnreachableChange?: (sliceKey: string, unreachable: boolean) => void;
}

export function StudioMediaOverlays(props: StudioMediaOverlaysProps) {
  const { slices, placeholders } = mediaOverlayPreviewSlices({
    layers: props.layers,
    placeholders: props.placeholders,
    timeSec: props.currentTime,
    editedDurationSec: props.editedDurationSec,
  });
  if (slices.length === 0 && placeholders.length === 0) return null;
  return (
    <div
      data-testid="media-overlays"
      style={{ position: "absolute", inset: 0, overflow: "hidden", zIndex: PREVIEW_Z.mediaOverlay, pointerEvents: "none" }}
    >
      {slices.map(({ key, layer, active }) => (
        <MediaOverlaySlice
          key={key}
          sliceKey={key}
          layer={layer}
          active={active}
          file={props.fileFor(layer.sourceRef)}
          scale={props.scale}
          currentTime={props.currentTime}
          isPlaying={props.isPlaying}
          onRetryAccess={props.onRetryAccess}
          onUnreachableChange={props.onUnreachableChange}
        />
      ))}
      {placeholders.map((placeholder) => (
        <MediaOverlayWrapper
          key={placeholder.key}
          overlayId={placeholder.overlayId}
          box={mediaOverlayPreviewBox(placeholder.geometry, props.scale)}
          visible={placeholder.active}
        >
          <PlaceholderFill>{MEDIA_OVERLAY_COPY.missing}</PlaceholderFill>
        </MediaOverlayWrapper>
      ))}
    </div>
  );
}

function MediaOverlayWrapper({
  overlayId,
  box,
  visible,
  children,
}: {
  overlayId: string;
  box: MediaOverlayPreviewBox;
  visible: boolean;
  children: ReactNode;
}) {
  const { wrapper } = box;
  return (
    <div
      data-media-overlay-id={overlayId}
      style={{
        position: "absolute",
        left: `${wrapper.left}px`,
        top: `${wrapper.top}px`,
        width: `${wrapper.width}px`,
        height: `${wrapper.height}px`,
        overflow: "hidden",
        transform: wrapper.rotationDeg === 0 ? undefined : `rotate(${wrapper.rotationDeg}deg)`,
        transformOrigin: "center",
        visibility: visible ? "visible" : "hidden",
      }}
    >
      {children}
    </div>
  );
}

const FILL_WINDOW: CSSProperties = { position: "absolute", inset: 0 };

function mediaStyle(box: MediaOverlayPreviewBox): CSSProperties {
  return {
    position: "absolute",
    left: `${box.media.left}px`,
    top: `${box.media.top}px`,
    width: `${box.media.width}px`,
    height: `${box.media.height}px`,
    maxWidth: "none",
    display: "block",
  };
}

/**
 * A box filling the overlay's window with one short line and an optional action under it. `fill`
 * (on by default) is the soft scrim; without it the line and action sit over a scrim drawn elsewhere
 * (the canvas's recovery over the painter's dimmed overlay). With no line it is the scrim alone.
 */
export function PlaceholderFill({ children, action, fill = true }: { children?: ReactNode; action?: ReactNode; fill?: boolean }) {
  return (
    <Box
      position="absolute"
      inset="0"
      bg={fill ? "studio.scrim" : undefined}
      color="studio.fg"
      display="flex"
      flexDirection="column"
      alignItems="center"
      justifyContent="center"
      gap="1.5"
      p="2"
      textAlign="center"
    >
      {children ? (
        <Text fontSize="xs" lineHeight="1.35" lineClamp={3}>
          {children}
        </Text>
      ) : null}
      {action}
    </Box>
  );
}

/** "Try again" on an overlay whose file could not load. */
export function MediaOverlayRetryButton({ onClick }: { onClick: () => void }) {
  return (
    <chakra.button
      type="button"
      pointerEvents="auto"
      px="2"
      h="6"
      borderRadius="l1"
      bg="studio.raised"
      color="studio.fg"
      fontSize="xs"
      cursor="pointer"
      _hover={{ bg: "studio.borderStrong" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring" }}
      onClick={onClick}
    >
      {MEDIA_OVERLAY_COPY.retry}
    </chakra.button>
  );
}

function MediaOverlaySlice({
  sliceKey,
  layer,
  active,
  file,
  scale,
  currentTime,
  isPlaying,
  onRetryAccess,
  onUnreachableChange,
}: {
  sliceKey: string;
  layer: CompositionMediaOverlayVisualLayer;
  active: boolean;
  file: MediaOverlayFile | null;
  scale: number;
  currentTime: number;
  isPlaying: boolean;
  onRetryAccess: ((assetId: string) => void) | undefined;
  onUnreachableChange: ((sliceKey: string, unreachable: boolean) => void) | undefined;
}) {
  const box = mediaOverlayPreviewBox(layer.geometry, scale);
  // A slice mounted ahead of (or just after) its range is parked on its first (or last) instant.
  const timeSec = Math.min(Math.max(currentTime, layer.activeRange.startSec), layer.activeRange.endSec);
  const url = file?.accessFailed ? null : (file?.url ?? null);
  // A failure belongs to the URL that failed: a refreshed URL tries again.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  // A new access attempt (the URL withdrawn while it is fetched again) starts clean, even when it comes
  // back as the same URL; a successful load clears it too.
  if (url === null && failedUrl !== null) setFailedUrl(null);
  const mediaFailed = url !== null && failedUrl === url;
  const thumbnail = file?.thumbnailUrl ?? null;

  let content: ReactNode;
  if (layer.mediaKind === "video" && mediaFailed) {
    content = <PlaceholderFill>{MEDIA_OVERLAY_COPY.videoUnavailable}</PlaceholderFill>;
  } else if (layer.mediaKind === "animated-image") {
    // The player shows the thumbnail until its first frame and its own note when the file fails. Its
    // box is the visible window, so the note is never cropped away; only the picture is the full source.
    content = (
      <AnimatedImageCanvas
        assetKey={file?.assetKey ?? layer.sourceRef}
        url={url}
        mediaUs={mediaOverlayMediaUs(layer, timeSec)}
        fallbackUrl={thumbnail}
        style={FILL_WINDOW}
        pictureStyle={mediaStyle(box)}
      />
    );
  } else if (layer.mediaKind === "video") {
    content = (
      <MediaOverlayVideo
        url={url}
        thumbnailUrl={thumbnail}
        mediaSec={mediaOverlayMediaSec(layer, timeSec)}
        playing={isPlaying && active}
        style={mediaStyle(box)}
        onFailed={() => setFailedUrl(url)}
      />
    );
  } else {
    content = (
      <MediaOverlayImage
        url={url}
        thumbnailUrl={thumbnail}
        style={mediaStyle(box)}
        onLoaded={() => setFailedUrl((current) => (current === url ? null : current))}
        onFailed={() => setFailedUrl(url)}
      />
    );
  }

  const unreachable = Boolean(file?.accessFailed) || (layer.mediaKind === "image" && mediaFailed);
  useEffect(() => {
    if (!unreachable || !onUnreachableChange) return;
    onUnreachableChange(sliceKey, true);
    return () => onUnreachableChange(sliceKey, false);
  }, [unreachable, onUnreachableChange, sliceKey]);
  return (
    <MediaOverlayWrapper overlayId={layer.overlayId} box={box} visible={active}>
      {content}
      {unreachable && onUnreachableChange ? (
        // The caller draws the note and "Try again" over this; the painter only dims the overlay.
        <PlaceholderFill />
      ) : unreachable ? (
        <PlaceholderFill
          action={
            file && onRetryAccess ? (
              <MediaOverlayRetryButton
                onClick={() => {
                  setFailedUrl(null);
                  onRetryAccess(file.assetId);
                }}
              />
            ) : undefined
          }
        >
          {MEDIA_OVERLAY_COPY.accessFailed}
        </PlaceholderFill>
      ) : null}
    </MediaOverlayWrapper>
  );
}

function Thumbnail({ url, style }: { url: string | null; style: CSSProperties }) {
  return url ? <img src={url} alt="" draggable={false} style={style} /> : null;
}

function MediaOverlayImage({
  url,
  thumbnailUrl,
  style,
  onLoaded,
  onFailed,
}: {
  url: string | null;
  thumbnailUrl: string | null;
  style: CSSProperties;
  onLoaded: () => void;
  onFailed: () => void;
}) {
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  return (
    <>
      {url === null || url !== loadedUrl ? <Thumbnail url={thumbnailUrl} style={style} /> : null}
      {url ? (
        <img
          key={url}
          src={url}
          alt=""
          draggable={false}
          style={{ ...style, visibility: url === loadedUrl ? "visible" : "hidden" }}
          onLoad={() => {
            setLoadedUrl(url);
            onLoaded();
          }}
          onError={onFailed}
        />
      ) : null}
    </>
  );
}

/** While playing, a drift past this is corrected; paused, any difference is (a seek or scrub is exact). */
const VIDEO_PLAYING_DRIFT_SEC = 0.15;
const VIDEO_PAUSED_DRIFT_SEC = 0.001;
/** `HTMLMediaElement.HAVE_METADATA`. */
const HAVE_METADATA = 1;
/**
 * A seek to the very end (the closed end of a slice) lands this far before it, on the last frame
 * rather than past it. Far shorter than any frame, so every earlier time is sought as asked.
 */
const VIDEO_EOF_EPSILON_SEC = 0.001;

function MediaOverlayVideo({
  url,
  thumbnailUrl,
  mediaSec,
  playing,
  style,
  onFailed,
}: {
  url: string | null;
  thumbnailUrl: string | null;
  mediaSec: number;
  playing: boolean;
  style: CSSProperties;
  onFailed: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [shownUrl, setShownUrl] = useState<string | null>(null);
  const mediaSecRef = useRef(mediaSec);
  mediaSecRef.current = mediaSec;

  // Runs per clock tick: a comparison, and a seek only when the picture is off the clock.
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (video.readyState >= HAVE_METADATA) {
      seekTo(video, mediaSec, playing ? VIDEO_PLAYING_DRIFT_SEC : VIDEO_PAUSED_DRIFT_SEC);
    }
    if (playing) {
      void video.play().catch(() => {
        // The thumbnail or the last frame stays when the browser refuses to play.
      });
    } else if (!video.paused) {
      video.pause();
    }
  }, [mediaSec, playing]);

  return (
    <>
      {url === null || url !== shownUrl ? <Thumbnail url={thumbnailUrl} style={style} /> : null}
      {url ? (
        <video
          key={url}
          ref={ref}
          src={url}
          muted
          playsInline
          preload="auto"
          disablePictureInPicture
          style={{ ...style, objectFit: "fill", visibility: url === shownUrl ? "visible" : "hidden" }}
          onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            // Metadata with no picture: the container opened but this browser has no decoder for its video.
            if (video.videoWidth === 0 || video.videoHeight === 0) {
              onFailed();
              return;
            }
            seekTo(video, mediaSecRef.current, VIDEO_PAUSED_DRIFT_SEC);
          }}
          onLoadedData={() => setShownUrl(url)}
          onError={onFailed}
        />
      ) : null}
    </>
  );
}

function seekTo(video: HTMLVideoElement, mediaSec: number, toleranceSec: number) {
  const duration = video.duration;
  const atEnd = Number.isFinite(duration) && mediaSec >= duration;
  const target = atEnd ? Math.max(0, duration - VIDEO_EOF_EPSILON_SEC) : Math.max(0, mediaSec);
  if (Math.abs(video.currentTime - target) > toleranceSec) video.currentTime = target;
}
