"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Box, Flex, Stack, Text, chakra } from "@chakra-ui/react";
import { TriangleAlert } from "lucide-react";
import {
  CAPTION_POSITION_Y_DEFAULTS,
  clipAspectRatioOptions,
  type BrandTitle,
  type CaptionPreset,
  type LogoPosition,
} from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { PhoneFrame } from "@narriflow/ui/components/phone-frame";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import {
  collisionMessage,
  findPreviewCollisions,
  freeLogoCell,
  nearestClearAnchorY,
  type PreviewBoxes,
  type PreviewElement,
} from "@/lib/brand-preview-collisions";
import { PLATFORM_SAFE_ZONES, platformSafeZones, type FrameRect, type InterfaceZone, type PlatformId } from "@/lib/platform-safe-zones";
import { CaptionSamplePreview } from "../../_shared/caption-preset-preview";
import { CAPTION_BACKDROPS, captionBackdropSrc, captionStyleBackdrop, type CaptionBackdrop } from "../../_shared/caption-preset-backdrops";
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

/** Fix for each element, present only where the viewer may move it. */
export interface PreviewFixes {
  captions?: (positionY: number) => void;
  title?: (positionY: number) => void;
  logo?: (position: LogoPosition) => void;
}

/** The plan's logo margin (24 px of the export) and minimum width (40 px). */
const LOGO_MARGIN_PX = 24;
const LOGO_MIN_WIDTH_PX = 40;
/** How often the sample is measured while it plays. */
const MEASURE_MS = 200;
const OVERLAY_ITEMS = [...PLATFORM_SAFE_ZONES.map((platform) => ({ label: platform.name, value: platform.id })), { label: "Off", value: "off" }];

/**
 * The brand on a clip: the real caption painter over footage with the logo and
 * the look's title, at any export ratio. On 9:16 a platform's interface can be
 * drawn over it; the caption, title and logo of this one sample are measured,
 * and an element under the interface is named, with Fix when a measured clear
 * place exists. The overlay is a preview aid and changes no render rule. The
 * sample pauses off-screen and stays still under reduced motion.
 */
export function BrandLookPreview({ look, logo, fixes = {}, footer }: { look: PreviewLook; logo: StudioLogo | null; fixes?: PreviewFixes; footer?: ReactNode }) {
  const [aspect, setAspect] = useState<Aspect>("9:16");
  const [overlay, setOverlay] = useState<Overlay>("tiktok");
  const [backdrop, setBackdrop] = useState<CaptionBackdrop | null>(null);
  const option = clipAspectRatioOptions.find((item) => item.value === aspect)!;
  const canvas = useMemo(() => ({ width: option.width, height: option.height }), [option]);
  const frame = backdrop ?? captionStyleBackdrop(look.preset, look.seed);
  const captionTopPct = look.preset.positionY ?? CAPTION_POSITION_Y_DEFAULTS[look.preset.position];
  const titleLayer = useMemo(() => (look.title.enabled ? titlePreviewLayer(look.title) : null), [look.title]);
  const platform = aspect === "9:16" && overlay !== "off" ? platformSafeZones(overlay) : null;

  const frameRef = useRef<HTMLDivElement>(null);
  const measureKey = `${JSON.stringify(look.preset)}|${aspect}`;
  const boxes = useMeasuredBoxes(frameRef, measureKey);

  const collisions = platform ? findPreviewCollisions(boxes, platform) : [];
  const zones = platform?.zones.map((zone) => zone.rect) ?? [];
  const fixFor = (element: PreviewElement): (() => void) | null => {
    const box = boxes[element];
    if (!box) return null;
    if (element === "captions" && fixes.captions) {
      const target = nearestClearAnchorY({ box, anchorPct: captionTopPct, range: [0, 100], obstacles: zones });
      return target === null ? null : () => fixes.captions?.(target);
    }
    if (element === "title" && fixes.title) {
      const target = nearestClearAnchorY({ box, anchorPct: look.title.positionY, range: [0, 100], obstacles: zones });
      return target === null ? null : () => fixes.title?.(target);
    }
    if (element === "logo" && fixes.logo && logo) {
      const others = [boxes.captions, boxes.title].filter((rect): rect is FrameRect => Boolean(rect));
      const cell = freeLogoCell({
        size: { w: box.w, h: box.h },
        margin: { x: LOGO_MARGIN_PX / canvas.width, y: LOGO_MARGIN_PX / canvas.height },
        current: logo.position,
        obstacles: [...zones, ...others],
      });
      return cell === null ? null : () => fixes.logo?.(cell);
    }
    return null;
  };
  const collided = new Set(collisions.map((collision) => collision.zone));

  const sample = (
    <Box ref={frameRef} position="relative" w="full">
      <CaptionSamplePreview
        preset={look.preset}
        backdropSrc={captionBackdropSrc(frame)}
        aspectRatio={option.css}
        captionTopPct={captionTopPct}
        boost={1080 / option.width}
        imageSizes="320px"
      >
        <Box position="absolute" inset="0" pointerEvents="none" data-preview-part="title">
          <TitlePreviewLayer layer={titleLayer} canvas={canvas} />
        </Box>
        {logo ? <LogoLayer logo={logo} canvas={canvas} /> : null}
        {platform ? <InterfaceOverlay zones={platform.zones} collided={collided} /> : null}
      </CaptionSamplePreview>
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
      <Flex w="full" justify="center" minH={{ lg: "540px" }} align="center">
        {aspect === "9:16" ? (
          <PhoneFrame width="100%" maxW="300px">
            <Box position="absolute" inset="0">
              {sample}
            </Box>
          </PhoneFrame>
        ) : (
          <Box w="full" maxW={aspect === "16:9" ? "full" : "300px"} borderRadius="14px" overflow="hidden" bg="studio.subtle">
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

      {platform && collisions.length > 0 ? (
        <Stack gap="1.5" w="full" role="status" aria-live="polite">
          {collisions.map((collision) => {
            const fix = fixFor(collision.element);
            return (
              <Flex key={collision.element} align="center" gap="2" px="3" py="2" borderRadius="l2" bg="warning.subtle" color="warning.fg" fontSize="13px" animation="fade-up" style={{ animationDuration: "200ms" }}>
                <TriangleAlert size={14} style={{ flexShrink: 0 }} />
                <Text flex="1" minW="0" color="fg">
                  {collisionMessage(collision, platform)}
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
    </Stack>
  );
}

/** The logo where the composition plan puts it: `LOGO_MARGIN_PX` in from the edges, `scalePct` of the export's width. */
function LogoLayer({ logo, canvas }: { logo: StudioLogo; canvas: { width: number; height: number } }) {
  const [vertical, horizontal] = logo.position.split("-");
  const marginX = `${(LOGO_MARGIN_PX / canvas.width) * 100}%`;
  const marginY = `${(LOGO_MARGIN_PX / canvas.height) * 100}%`;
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
      style={{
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

const pct = (value: number) => `${value * 100}%`;

/** A platform's interface as translucent shapes; a zone something sits under is tinted. */
function InterfaceOverlay({ zones, collided }: { zones: readonly InterfaceZone[]; collided: ReadonlySet<InterfaceZone> }) {
  return (
    <Box position="absolute" inset="0" pointerEvents="none" aria-hidden>
      {zones.map((zone) => (
        <Box
          key={zone.kind}
          position="absolute"
          borderRadius="6px"
          bg={collided.has(zone) ? "rgba(255, 176, 32, 0.28)" : "rgba(0, 0, 0, 0.16)"}
          transition="background 160ms ease"
          style={{ left: pct(zone.rect.x), top: pct(zone.rect.y), width: pct(zone.rect.w), height: pct(zone.rect.h) }}
        >
          <ZoneGlyphs kind={zone.kind} />
        </Box>
      ))}
    </Box>
  );
}

const GLYPH = "rgba(255, 255, 255, 0.72)";

function ZoneGlyphs({ kind }: { kind: InterfaceZone["kind"] }) {
  if (kind === "top") {
    return (
      <Flex h="full" align="center" justify="center" gap="6%" position="relative">
        <Box w="18%" h="18%" borderRadius="full" bg={GLYPH} opacity={0.6} />
        <Box w="18%" h="22%" borderRadius="full" bg={GLYPH} />
        <Box position="absolute" right="5%" boxSize="6%" style={{ aspectRatio: "1" }} borderRadius="full" bg={GLYPH} opacity={0.7} />
      </Flex>
    );
  }
  if (kind === "rail") {
    return (
      <Flex h="full" direction="column" align="center" justify="space-around" py="4%">
        {[0.62, 0.42, 0.42, 0.42, 0.42, 0.5].map((size, index) => (
          <Box key={index} w={`${size * 100}%`} style={{ aspectRatio: "1" }} borderRadius="full" bg={GLYPH} opacity={index === 0 ? 0.9 : 0.7} />
        ))}
      </Flex>
    );
  }
  return (
    <Flex h="full" direction="column" justify="center" gap="5%" px="6%">
      <Box w="34%" h="7%" borderRadius="full" bg={GLYPH} />
      <Box w="82%" h="6%" borderRadius="full" bg={GLYPH} opacity={0.7} />
      <Box w="64%" h="6%" borderRadius="full" bg={GLYPH} opacity={0.7} />
      <Box w="46%" h="6%" borderRadius="full" bg={GLYPH} opacity={0.55} />
    </Flex>
  );
}

/** The union of the visible pieces of `root`, in fractions of `frame`. */
function inkBox(root: Element | null, frame: DOMRect): FrameRect | null {
  if (!root || frame.width <= 0 || frame.height <= 0) return null;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  const pieces = root.matches("img") ? [root] : Array.from(root.querySelectorAll("span, svg, img"));
  for (const piece of pieces) {
    const rect = piece.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    if (getComputedStyle(piece).visibility === "hidden") continue;
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  if (!Number.isFinite(left)) return null;
  const x = Math.max(0, (left - frame.left) / frame.width);
  const y = Math.max(0, (top - frame.top) / frame.height);
  const x2 = Math.min(1, (right - frame.left) / frame.width);
  const y2 = Math.min(1, (bottom - frame.top) / frame.height);
  return x2 > x && y2 > y ? { x, y, w: x2 - x, h: y2 - y } : null;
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
function useMeasuredBoxes(frameRef: React.RefObject<HTMLDivElement | null>, key: string): PreviewBoxes {
  const [boxes, setBoxes] = useState<PreviewBoxes>({});
  const captions = useRef<{ key: string; box: FrameRect | null }>({ key, box: null });
  useEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    let timer: ReturnType<typeof setInterval> | null = null;
    let last = "";
    const measure = () => {
      const frame = element.getBoundingClientRect();
      const part = (name: string) => element.querySelector(`[data-preview-part="${name}"]`);
      if (captions.current.key !== key) captions.current = { key, box: null };
      const captionRoots = Array.from(element.querySelectorAll('[data-preview-part="caption"]'));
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
