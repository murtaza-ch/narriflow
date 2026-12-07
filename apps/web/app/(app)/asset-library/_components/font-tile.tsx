"use client";

import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { Bone } from "@narriflow/ui/components/page-loading";
import { type ReactNode, useEffect, useState } from "react";
import { TileFrame } from "@/lib/asset-library/media-tile";
import { type HeldFace, holdFontFace, releaseFontFace } from "../../brand-kit/_components/brand-font-faces";
import { brandFontFamily, brandFontStyle } from "../../brand-kit/_components/brand-fonts";
import type { FontRow } from "./library-api";

export type FontPreviewState = "loading" | "ready" | "failed";

/**
 * Loads a library font into the document with `FontFace`, from a fresh access URL. The face is shared with every
 * other screen that shows the same font (same id and fingerprint), so a font the Brand kit already drew is not
 * downloaded again.
 */
export function useFontPreview(font: FontRow, fontAccess: (id: string) => Promise<{ url: string }>): FontPreviewState {
  const [state, setState] = useState<FontPreviewState>("loading");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the id and fingerprint name the file; the rest of the row only says how to draw it.
  useEffect(() => {
    const face = font.face;
    if (!face) {
      setState("failed");
      return;
    }
    let cancelled = false;
    let held: HeldFace | null = null;
    setState("loading");
    fontAccess(font.id)
      .then(({ url }) => {
        if (cancelled) return;
        held = holdFontFace({ family: brandFontFamily(font), url, face });
        if (held.loaded()) return;
        return held.ready;
      })
      .then(
        () => {
          if (!cancelled) setState("ready");
        },
        () => {
          if (!cancelled) setState("failed");
        },
      );
    return () => {
      cancelled = true;
      if (held) releaseFontFace(held);
    };
  }, [font.id, font.fingerprint]);
  return state;
}

/** A library font: two sample lines set in it, then its family and style and the `⋯` menu. */
export function FontTile({
  font,
  state,
  highlighted = false,
  menu,
}: {
  font: FontRow;
  state: FontPreviewState;
  highlighted?: boolean;
  menu?: ReactNode;
}) {
  const style = state === "ready" ? brandFontStyle(font) : undefined;
  return (
    <Box role="group" aria-label={`${font.family} ${font.style}, font`} minW="0" data-font-state={state}>
      <TileFrame highlighted={highlighted}>
        <Stack position="absolute" inset="0" justify="center" gap="1" px={{ base: "3", sm: "4" }} minW="0" aria-hidden="true">
          {state === "loading" ? (
            <>
              <Bone h="5" w="75%" />
              <Bone h="3" w="90%" mt="1.5" />
            </>
          ) : state === "failed" ? (
            <Text fontSize="17px" fontWeight="550" lineHeight="1.25" color="fg" lineClamp={2}>
              {font.family}
            </Text>
          ) : (
            <>
              <Text fontSize={{ base: "20px", sm: "24px" }} lineHeight="1.15" color="fg" truncate style={style}>
                Aa Bb Cc 123
              </Text>
              <Text fontSize={{ base: "12.5px", sm: "14px" }} lineHeight="1.35" color="fg.muted" truncate style={style}>
                The quick brown fox
              </Text>
            </>
          )}
        </Stack>
      </TileFrame>
      <Flex align="center" gap="1" mt="2" minW="0" minH="7">
        <Box minW="0" flex="1">
          <Text fontSize="13px" fontWeight="500" color="fg" lineHeight="1.4" truncate title={font.family}>
            {font.family}
          </Text>
          <Text fontSize="12px" color="fg.muted" lineHeight="1.4" truncate>
            {font.style}
          </Text>
        </Box>
        {menu ? <Box flexShrink={0}>{menu}</Box> : null}
      </Flex>
    </Box>
  );
}
