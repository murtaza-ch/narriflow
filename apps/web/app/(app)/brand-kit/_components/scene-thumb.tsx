"use client";

import { useEffect, useRef } from "react";
import { Box, Flex, Image, Text } from "@chakra-ui/react";
import { useReducedMotion } from "framer-motion";
import { ImageOff } from "lucide-react";
import type { SceneTemplateDefinition } from "@narriflow/validators";

type SceneContent = SceneTemplateDefinition["content"];

/**
 * A scene as the clip shows it, at 9:16: a text card's words on its colour, an
 * image, or a video that plays muted while on screen (its first frame under
 * reduced motion). Media whose link is gone shows a quiet placeholder.
 */
export function SceneThumb({ content, mediaUrl, fontFamily, large = false }: { content: SceneContent; /** The image or video's link; null when it can't be shown. */ mediaUrl?: string | null; fontFamily?: string; large?: boolean }) {
  if (content.kind === "text" || content.kind === "color") {
    const background = content.kind === "text" ? content.backgroundColor : content.color;
    return (
      <Flex aspectRatio={9 / 16} align="center" justify="center" px={large ? "6" : "2"} textAlign="center" borderRadius="l2" transition="background 160ms ease" style={{ background }}>
        {content.kind === "text" ? (
          <Text fontWeight="700" letterSpacing="-0.02em" lineHeight="1.15" lineClamp={5} wordBreak="break-word" fontSize={large ? "26px" : "11px"} style={{ color: content.color, fontFamily: fontFamily ?? content.fontFamily }}>
            {content.text}
          </Text>
        ) : null}
      </Flex>
    );
  }
  const fit = content.fit === "contain" ? "contain" : "cover";
  return (
    <Box position="relative" aspectRatio={9 / 16} borderRadius="l2" overflow="hidden" style={{ background: content.backgroundColor }}>
      {!mediaUrl ? (
        <Flex position="absolute" inset="0" align="center" justify="center" color="fg.subtle" bg="bg.soft">
          <ImageOff size={large ? 22 : 14} aria-hidden />
        </Flex>
      ) : content.kind === "image" ? (
        <Image src={mediaUrl} alt="" w="full" h="full" objectFit={fit} />
      ) : (
        <InViewVideo src={mediaUrl} startSec={content.sourceStartSec} endSec={content.sourceEndSec} fit={fit} />
      )}
    </Box>
  );
}

/** A muted loop of the scene's range that plays only on screen. */
function InViewVideo({ src, startSec, endSec, fit }: { src: string; startSec: number; endSec: number; fit: "cover" | "contain" }) {
  const ref = useRef<HTMLVideoElement>(null);
  const reducedMotion = useReducedMotion() ?? false;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const toStart = () => {
      if (element.currentTime < startSec || element.currentTime >= endSec) element.currentTime = startSec;
    };
    element.addEventListener("loadedmetadata", toStart);
    element.addEventListener("timeupdate", toStart);
    if (reducedMotion || typeof IntersectionObserver === "undefined") {
      return () => {
        element.removeEventListener("loadedmetadata", toStart);
        element.removeEventListener("timeupdate", toStart);
      };
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) void element.play().catch(() => undefined);
      else element.pause();
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      element.pause();
      element.removeEventListener("loadedmetadata", toStart);
      element.removeEventListener("timeupdate", toStart);
    };
  }, [reducedMotion, startSec, endSec]);
  return <video ref={ref} src={src} muted loop playsInline preload="metadata" aria-hidden style={{ display: "block", width: "100%", height: "100%", objectFit: fit }} />;
}
