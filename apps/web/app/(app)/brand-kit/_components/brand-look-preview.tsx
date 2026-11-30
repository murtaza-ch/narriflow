"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Box, Flex, Stack, Text, chakra } from "@chakra-ui/react";
import { TriangleAlert } from "lucide-react";
import { LOGO_MARGIN, captionAnchorPct } from "@narriflow/composition-plan";
import {
  clipAspectRatioOptions,
  type BrandTitle,
  type CaptionPreset,
} from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import {
  collisionMessage,
  findPreviewCollisions,
  frameBox,
  freeLogoCell,
  logoRect,
  nearestClearAnchorY,
  type PreviewBoxes,
  type PreviewElement,
} from "@/lib/brand-preview-collisions";
import {
  PLATFORM_LAYOUTS,
  SCREEN,
  SCREEN_RADIUS_PT,
  platformLayout,
  platformSafeZones,
  videoOnScreen,
  type FrameRect,
  zoneMark,
  type ZoneMark,
  type PlatformId,
} from "@/lib/platform-safe-zones";
import { CaptionSamplePreview } from "../../_shared/caption-preset-preview";
import { CAPTION_BACKDROPS, captionBackdropSrc, captionStyleBackdrop, type CaptionBackdrop } from "../../_shared/caption-preset-backdrops";
import { PlatformChrome } from "./platform-chrome";
import { PreviewDragHandles, type CaptionGeometry, type DragTargets, type LogoGeometry, type TitleGeometry } from "./preview-drag";
import type { StudioLogo } from "./profile-editor";
import { TitlePreviewLayer, titlePreviewLayer } from "./title-settings";

type AspectOption = (typeof clipAspectRatioOptions)[number];
type Aspect = AspectOption["value"];
type Overlay = PlatformId | "off";

/** The look a preview shows: its captions and title. */
export interface PreviewLook {
  preset: CaptionPreset;
  title: BrandTitle;
  /** Picks a backdrop for a look the catalog does not know. */
  seed: string;
}

/** Seconds of the brand's default intro and outro; null where there is none. */
export interface PreviewScenes {
  introSec: number | null;
  outroSec: number | null;
}

/** Fix for each element, present only where the viewer may move it. */
/** Setters for each element, present only where the viewer may move it; Fix and the canvas gestures share them. */
export interface PreviewFixes {
  captions?: (patch: Partial<CaptionGeometry>) => void;
  title?: (patch: Partial<TitleGeometry>) => void;
  logo?: (patch: Partial<LogoGeometry>) => void;
}

/** The plan's minimum logo width (40 px of the export). */
const LOGO_MIN_WIDTH_PX = 40;
/** How often the sample is measured while it plays. */
const MEASURE_MS = 200;
/**
 * The tallest the frame may be: the viewport less what sits around it at the
 * top of the studio (the app bar, the page header, the format switch above the
 * frame, the overlay switch and backdrop row below it), so the whole preview
 * and its controls fit on a 1512 x 945 screen without scrolling. A 9:16 frame
 * is never wider than 300 px.
 */
export const PREVIEW_FRAME_MAX_HEIGHT = "clamp(320px, calc(100dvh - 372px), 533px)";
const OVERLAY_ITEMS = [...PLATFORM_LAYOUTS.map((platform) => ({ label: platform.name, value: platform.id })), { label: "Off", value: "off" }];

/**
 * The brand on a clip: the real caption painter over a speaker's frame with the
 * logo and the look's title, at any export ratio, sized from the viewport's
 * height so the frame and its controls stay in view. On 9:16 a platform's
 * interface can be drawn over it; the caption, title and logo of this one
 * sample are measured, and an element under the interface is named, with Fix
 * when a measured clear place exists. The overlay is a preview aid and changes no render rule. The
 * sample pauses off-screen and stays still under reduced motion.
 */
export function BrandLookPreview({ look, logo, fixes = {}, footer, scenes }: { look: PreviewLook; logo: StudioLogo | null; fixes?: PreviewFixes; footer?: ReactNode; /** The default intro and outro durations, marked around the clip (not played). */ scenes?: PreviewScenes }) {
  const [aspect, setAspect] = useState<Aspect>("9:16");
  const [overlay, setOverlay] = useState<Overlay>("tiktok");
  const [backdrop, setBackdrop] = useState<CaptionBackdrop | null>(null);
  const option = clipAspectRatioOptions.find((item) => item.value === aspect)!;
  const canvas = useMemo(() => ({ width: option.width, height: option.height }), [option]);
  const frame = backdrop ?? captionStyleBackdrop(look.preset, look.seed);
  // Export's anchor for this look, so the overlay check and Fix judge what renders.
  const captionAnchor = captionAnchorPct(look.preset);
  const captionTopPct = captionAnchor.yPct;
  const titleLayer = useMemo(() => (look.title.enabled ? titlePreviewLayer(look.title) : null), [look.title]);
  const layout = aspect === "9:16" && overlay !== "off" ? platformLayout(overlay) : null;
  const platform = layout ? platformSafeZones(layout.id) : null;
  const frameWidth = `min(100%, ${aspect === "16:9" ? "100%" : "300px"}, calc(${PREVIEW_FRAME_MAX_HEIGHT} * ${option.width} / ${option.height}))`;
  // With an app drawn, the frame is the phone the layouts were measured on, as tall as the 9:16 frame would be.
  const deviceWidth = `min(100%, 300px, calc(${PREVIEW_FRAME_MAX_HEIGHT} * ${SCREEN.width} / ${SCREEN.height}))`;

  // A logo gesture shows its change here while it runs; it saves to the brand once, on release.
  const [logoPreview, setLogoPreview] = useState<Partial<LogoGeometry> | null>(null);
  const shownLogo = logo && logoPreview ? { ...logo, ...logoPreview } : logo;

  const frameRef = useRef<HTMLDivElement>(null);
  // While a gesture runs, the caption box moves with the drag (see `useMeasuredBoxes`); on release the key takes the
  // new anchor, so the captions are measured afresh where the painter actually put them (a style can hold its block
  // inside a safe inset). The sample moves between the phone and the flat frame, which also restarts measuring.
  const [gestureActive, setGestureActive] = useState(false);
  const settledAnchor = useRef(captionAnchor);
  if (!gestureActive) settledAnchor.current = captionAnchor;
  const { positionX: _positionX, positionY: _positionY, ...captionLook } = look.preset;
  const measureKey = `${JSON.stringify(captionLook)}|${settledAnchor.current.xPct},${settledAnchor.current.yPct}|${aspect}|${layout ? "phone" : "flat"}`;
  const boxes = useMeasuredBoxes(frameRef, measureKey, captionAnchor);

  const collisions = platform ? findPreviewCollisions(boxes, platform) : [];
  const zones = platform?.zones.map((zone) => zone.rect) ?? [];
  const present = (rects: (FrameRect | null | undefined)[]) => rects.filter((rect): rect is FrameRect => Boolean(rect));
  /**
   * Where Fix would move `element`, keeping clear of `obstacles`, and how: captions and the title to the nearest
   * clear line (centred across first when their own place has none), the logo to the nearest free grid cell.
   */
  const planFor = (element: PreviewElement, obstacles: FrameRect[]): { apply: () => void; moved: FrameRect } | null => {
    const box = boxes[element];
    if (!box) return null;
    const clearText = (anchor: { x: number; y: number }, set: (patch: { positionX?: number; positionY: number }) => void) => {
      // Centring moves the drawn box's middle to the frame's, whatever the anchor means for this style.
      const centred = round2(anchor.x + (0.5 - (box.x + box.w / 2)) * 100);
      for (const positionX of Math.abs(centred - anchor.x) < 0.5 ? [anchor.x] : [anchor.x, centred]) {
        const shifted = { ...box, x: box.x + (positionX - anchor.x) / 100 };
        const target = nearestClearAnchorY({ box: shifted, anchorPct: anchor.y, range: [0, 100], obstacles });
        if (target === null) continue;
        const patch = positionX === anchor.x ? { positionY: target } : { positionX: clamp01(positionX), positionY: target };
        return { apply: () => set(patch), moved: { ...shifted, y: shifted.y + (target - anchor.y) / 100 } };
      }
      return null;
    };
    if (element === "captions" && fixes.captions) {
      const set = fixes.captions;
      return clearText({ x: captionAnchor.xPct, y: captionTopPct }, (patch) => set(patch));
    }
    if (element === "title" && fixes.title) {
      const set = fixes.title;
      return clearText({ x: look.title.positionX, y: look.title.positionY }, (patch) => set(patch));
    }
    if (element === "logo" && fixes.logo && logo) {
      const margin = { x: LOGO_MARGIN.xPx / canvas.width, y: LOGO_MARGIN.yPx / canvas.height };
      // A freely placed logo is not in its saved cell, so that cell is a candidate too ("center" is never offered anyway).
      const cell = freeLogoCell({ size: { w: box.w, h: box.h }, margin, current: logo.center ? "center" : logo.position, obstacles });
      return cell === null ? null : { apply: () => fixes.logo?.({ position: cell, center: null }), moved: logoRect(cell, { w: box.w, h: box.h }, margin) };
    }
    return null;
  };
  // One Fix moves text clear of the app; the logo also keeps clear of the text.
  const fixFor = (element: PreviewElement) => planFor(element, element === "logo" ? [...zones, ...present([boxes.captions, boxes.title])] : zones)?.apply ?? null;
  const collided = new Set<ZoneMark>(collisions.map((collision) => zoneMark(collision.zone)));
  // Move all plans in order. Each move keeps clear of the app, of every element that stays put (including one whose own
  // move found no clear place) and of the new places of those already planned, so none lands on another. When a
  // mover fails, it joins the stationary ones and planning starts over, so earlier plans keep clear of it too.
  const moveAll: (() => void)[] = [];
  {
    const elements = ["captions", "title", "logo"] as const;
    const stuck = new Set<PreviewElement>(elements.filter((element) => !collisions.some((collision) => collision.element === element)));
    for (let pass = 0; pass < elements.length + 1; pass += 1) {
      const placed: PreviewBoxes = { ...boxes };
      const planned = new Set<PreviewElement>();
      const applies: (() => void)[] = [];
      let failed: PreviewElement | null = null;
      for (const element of elements) {
        if (stuck.has(element)) continue;
        const others = elements.filter((other) => other !== element && (stuck.has(other) || planned.has(other)));
        const plan = planFor(element, [...zones, ...present(others.map((other) => placed[other]))]);
        if (!plan) {
          failed = element;
          break;
        }
        applies.push(plan.apply);
        placed[element] = plan.moved;
        planned.add(element);
      }
      if (failed === null) {
        moveAll.push(...applies);
        break;
      }
      stuck.add(failed);
    }
  }
  // The same setters as Fix drive the canvas gestures; the logo previews while it moves and saves on release.
  const dragTargets: DragTargets = {
    ...(fixes.captions ? { captions: { geometry: { positionX: captionAnchor.xPct, positionY: captionAnchor.yPct, fontSize: look.preset.fontSize }, move: fixes.captions } } : {}),
    ...(fixes.title && look.title.enabled
      ? { title: { geometry: { positionX: look.title.positionX, positionY: look.title.positionY, widthPct: look.title.widthPct, fontSize: look.title.style.fontSize }, move: fixes.title } }
      : {}),
    ...(fixes.logo && shownLogo
      ? { logo: { geometry: { position: shownLogo.position, center: shownLogo.center ?? null, scalePct: shownLogo.scalePct }, move: fixes.logo, preview: setLogoPreview } }
      : {}),
  };

  const sample = (
    <Box ref={frameRef} position="relative" w="full">
      <CaptionSamplePreview
        preset={look.preset}
        backdropSrc={captionBackdropSrc(frame)}
        aspectRatio={option.css}
        captionTopPct={captionTopPct}
        boost={1080 / option.width}
        imageSizes="320px"
        imageLoading="eager"
      >
        <Box position="absolute" inset="0" pointerEvents="none" data-preview-part="title">
          <TitlePreviewLayer layer={titleLayer} canvas={canvas} />
        </Box>
        {shownLogo ? <LogoLayer logo={shownLogo} canvas={canvas} /> : null}
      </CaptionSamplePreview>
      <PreviewDragHandles frameRef={frameRef} boxes={boxes} targets={dragTargets} onGestureChange={setGestureActive} />
    </Box>
  );

  return (
    <Stack gap="4" align="center" w="full">
      <SegmentedControl
        aria-label="Preview format"
        items={clipAspectRatioOptions.map((item) => ({ label: item.value, value: item.value }))}
        value={aspect}
        onValueChange={(value) => setAspect(value as Aspect)}
      />
      {scenes && (scenes.introSec !== null || scenes.outroSec !== null) ? <SceneMarkers scenes={scenes} /> : null}
      <Flex w="full" justify="center" align="center">
        {layout ? (
          <DeviceFrame width={deviceWidth}>
            {/* The app fills its player with the video and crops what overflows, so the sample can run past the screen's sides. */}
            <Box position="absolute" style={placeRect(videoOnScreen(layout.player))}>
              {sample}
            </Box>
            <PlatformChrome layout={layout} collided={collided} avatarSrc={captionBackdropSrc(CAPTION_BACKDROPS.find((item) => item !== frame) ?? frame)} />
          </DeviceFrame>
        ) : (
          <Box w={frameWidth} borderRadius="14px" overflow="hidden" bg="studio.subtle">
            {sample}
          </Box>
        )}
      </Flex>

      <Stack gap="2" align="center">
        <SegmentedControl
          aria-label={aspect === "9:16" ? "Platform overlay" : "Platform overlay (9:16 only)"}
          items={OVERLAY_ITEMS}
          value={aspect === "9:16" ? overlay : "off"}
          disabled={aspect !== "9:16"}
          onValueChange={(value) => setOverlay(value as Overlay)}
        />
        {aspect !== "9:16" ? (
          <Text fontSize="12px" color="fg.subtle">
            Platform overlays show on 9:16
          </Text>
        ) : null}
      </Stack>

      <Flex role="radiogroup" aria-label="Preview background" gap="1.5" wrap="wrap" justify="center">
        {CAPTION_BACKDROPS.slice(0, 6).map((item) => {
          const selected = item === frame;
          return (
            <chakra.button
              key={item}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={`Preview over ${item.replace("-", " ")}`}
              boxSize="7"
              borderRadius="full"
              overflow="hidden"
              bg="studio.subtle"
              cursor="pointer"
              outline="2px solid"
              outlineColor={selected ? "accent.solid" : "transparent"}
              outlineOffset="2px"
              transition="outline-color 120ms ease, transform 120ms ease"
              _hover={{ transform: "scale(1.08)" }}
              onClick={() => setBackdrop(item)}
            >
              <chakra.img src={captionBackdropSrc(item)} alt="" w="full" h="full" objectFit="cover" />
            </chakra.button>
          );
        })}
      </Flex>

      {platform && collisions.length > 0 ? (
        <Stack gap="1.5" w="full" role="status" aria-live="polite">
          {moveAll.length > 1 ? (
            <Button size="sm" variant="subtle" alignSelf="center" onClick={() => { for (const apply of moveAll) apply(); }}>
              Move all into the safe zone
            </Button>
          ) : null}
          {collisions.map((collision) => {
            const fix = fixFor(collision.element);
            return (
              <Flex key={collision.element} align="center" gap="2" px="3" py="2" borderRadius="l2" bg="warning.subtle" color="warning.fg" fontSize="13px" animation="fade-up" style={{ animationDuration: "200ms" }}>
                <TriangleAlert size={14} style={{ flexShrink: 0 }} />
                <Text flex="1" minW="0" color="fg">
                  {collisionMessage(collision, platform)}
                  {!fix && dragTargets[collision.element] ? (
                    <Text as="span" display="block" fontSize="12px" color="fg.muted">
                      No clear spot fits it as it is. Drag it on the phone, or drag a corner to make it smaller.
                    </Text>
                  ) : null}
                </Text>
                {fix ? (
                  <Button size="xs" variant="subtle" onClick={fix}>
                    Fix
                  </Button>
                ) : null}
              </Flex>
            );
          })}
        </Stack>
      ) : null}

      {footer}
    </Stack>
  );
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const clamp01 = (value: number) => Math.min(100, Math.max(0, value));
const placeRect = (rect: FrameRect) => ({ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` });

/**
 * The phone the platform layouts were measured on (393 x 852 pt): a graphite
 * bezel around a black screen with the display's rounded corners, drawn with
 * fill contrast only. Children fill the screen.
 */
function DeviceFrame({ width, children }: { width: string; children: ReactNode }) {
  return (
    <Box w={width} p="1.5%" bg="studio.raised" flexShrink={0} style={{ borderRadius: "12.3% / 5.7%" }}>
      <Box position="relative" w="full" overflow="hidden" bg="black" style={{ aspectRatio: `${SCREEN.width} / ${SCREEN.height}`, borderRadius: `${(SCREEN_RADIUS_PT / SCREEN.width) * 100}% / ${(SCREEN_RADIUS_PT / SCREEN.height) * 100}%` }}>
        {children}
      </Box>
    </Box>
  );
}

/**
 * The logo where the composition plan puts it, `scalePct` of the export's width: centred on its free `center`
 * when it has one, else in its grid cell `LOGO_MARGIN` in from the edges.
 */
export function LogoLayer({ logo, canvas }: { logo: StudioLogo; canvas: { width: number; height: number } }) {
  const [vertical, horizontal] = logo.position.split("-");
  const center = logo.center ?? null;
  const marginX = `${(LOGO_MARGIN.xPx / canvas.width) * 100}%`;
  const marginY = `${(LOGO_MARGIN.yPx / canvas.height) * 100}%`;
  const widthPct = (Math.max(LOGO_MIN_WIDTH_PX, (canvas.width * logo.scalePct) / 100) / canvas.width) * 100;
  return (
    <chakra.img
      src={logo.url}
      alt=""
      aria-hidden
      data-preview-part="logo"
      position="absolute"
      pointerEvents="none"
      h="auto"
      transition="opacity 150ms ease"
      style={center ? { width: `${widthPct}%`, opacity: logo.opacity / 100, left: `${center.xPct}%`, top: `${center.yPct}%`, transform: "translate(-50%, -50%)" } : {
        width: `${widthPct}%`,
        opacity: logo.opacity / 100,
        left: horizontal === "left" ? marginX : horizontal === "right" ? undefined : "50%",
        right: horizontal === "right" ? marginX : undefined,
        top: vertical === "top" ? marginY : vertical === "bot" ? undefined : "50%",
        bottom: vertical === "bot" ? marginY : undefined,
        transform: `translate(${horizontal === "left" || horizontal === "right" ? "0" : "-50%"}, ${vertical === "top" || vertical === "bot" ? "0" : "-50%"})`,
      }}
    />
  );
}

/**
 * The union of the visible pieces of `root`, in fractions of `frame`, not
 * clipped to it: Fix moves the whole element, so a part drawn past the edge
 * still has to fit where it goes.
 */
function inkBox(root: Element | null, frame: DOMRect): FrameRect | null {
  if (!root) return null;
  const pieces = root.matches("img") ? [root] : Array.from(root.querySelectorAll("span, svg, img"));
  const rects = pieces
    .filter((piece) => getComputedStyle(piece).visibility !== "hidden")
    .map((piece) => piece.getBoundingClientRect());
  return frameBox(rects, frame);
}

function union(a: FrameRect | null | undefined, b: FrameRect | null): FrameRect | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

const rounded = (boxes: PreviewBoxes) =>
  JSON.stringify(boxes, (_, value) => (typeof value === "number" ? Math.round(value * 500) / 500 : value));

/**
 * The caption, title and logo boxes of the playing sample, measured from the
 * painters' own output. Captions change word by word, so their box is the
 * union over the loop, restarted whenever `key` (the look and format) changes.
 * Measuring stops while the frame is off-screen.
 */
function useMeasuredBoxes(frameRef: React.RefObject<HTMLDivElement | null>, key: string, anchor: { xPct: number; yPct: number }): PreviewBoxes {
  const [boxes, setBoxes] = useState<PreviewBoxes>({});
  const captions = useRef<{ key: string; box: FrameRect | null; anchor: { xPct: number; yPct: number } }>({ key, box: null, anchor });
  // Read inside the timer: the anchor of the sample as last drawn.
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  useEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    let last = "";
    const measure = () => {
      const frame = element.getBoundingClientRect();
      const part = (name: string) => element.querySelector(`[data-preview-part="${name}"]`);
      if (captions.current.key !== key) captions.current = { key, box: null, anchor: anchorRef.current };
      // Captions that moved carry their measured box with them, so it stays the whole loop's box mid-drag.
      const { xPct, yPct } = anchorRef.current;
      const moved = captions.current;
      if (moved.anchor.xPct !== xPct || moved.anchor.yPct !== yPct) {
        captions.current = {
          key,
          anchor: { xPct, yPct },
          box: moved.box ? { ...moved.box, x: moved.box.x + (xPct - moved.anchor.xPct) / 100, y: moved.box.y + (yPct - moved.anchor.yPct) / 100 } : null,
        };
      }
      // A Scene Style still showing its previous build is not measured as this look.
      const captionRoots = Array.from(element.querySelectorAll('[data-preview-part="caption"]:not([data-preview-stale])'));
      for (const root of captionRoots) captions.current.box = union(captions.current.box, inkBox(root, frame));
      const next: PreviewBoxes = { captions: captions.current.box, title: inkBox(part("title"), frame), logo: inkBox(part("logo"), frame) };
      const signature = rounded(next);
      if (signature !== last) {
        last = signature;
        setBoxes(next);
      }
    };
    const start = () => {
      if (timer) return;
      measure();
      timer = setInterval(measure, MEASURE_MS);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const visibility = new IntersectionObserver((entries) => (entries[0]?.isIntersecting ? start() : stop()));
    visibility.observe(element);
    return () => {
      visibility.disconnect();
      stop();
    };
  }, [frameRef, key]);
  return boxes;
}

/** "Intro 3 s → clip → Outro 5 s": where the brand's default scenes sit around every new clip. */
function SceneMarkers({ scenes }: { scenes: PreviewScenes }) {
  const marker = (label: string, seconds: number | null) =>
    seconds === null ? null : (
      <Flex align="center" gap="1" h="6" px="2" borderRadius="full" bg="bg.soft" fontSize="12px" fontWeight="500" color="fg.muted" flexShrink={0} fontVariantNumeric="tabular-nums">
        {label} {Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} s
      </Flex>
    );
  return (
    <Flex aria-label="Default intro and outro" role="group" align="center" gap="2" w="full" maxW="300px">
      {marker("Intro", scenes.introSec)}
      <Box flex="1" h="1px" bg="border.subtle" />
      <Text fontSize="12px" color="fg.subtle" flexShrink={0}>
        clip
      </Text>
      <Box flex="1" h="1px" bg="border.subtle" />
      {marker("Outro", scenes.outroSec)}
    </Flex>
  );
}
