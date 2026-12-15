"use client";

import { Box, Grid, Stack } from "@chakra-ui/react";
import { Select } from "@narriflow/ui/components/select";
import { clipAspectRatioOptions, type ContentPack } from "@narriflow/validators";
import { ClipLengthField, ClipLimitField } from "../../_shared/clip-limit-and-length-fields";
import { InlineLabel } from "../../_shared/settings-fields";

export function RatioIcon({ ratio }: { ratio: ContentPack["defaultAspectRatio"] }) {
  const dimensions = {
    "9:16": { width: "8px", height: "14px" },
    "1:1": { width: "11px", height: "11px" },
    "16:9": { width: "14px", height: "8px" },
    "4:5": { width: "10px", height: "13px" },
  }[ratio];

  return (
    <Box
      w={dimensions.width}
      h={dimensions.height}
      borderWidth="1.5px"
      borderColor="currentColor"
      rounded="2px"
    />
  );
}

/** Where each format is usually posted, said once in the open list. */
const RATIO_USE: Record<ContentPack["defaultAspectRatio"], string> = {
  "9:16": "Vertical · TikTok, Shorts, Reels",
  "1:1": "Square · feeds",
  "16:9": "Landscape · YouTube, the web",
  "4:5": "Portrait · Instagram and Facebook feeds",
};

const ratioItems = clipAspectRatioOptions.map((option) => ({
  value: option.value,
  label: option.value,
  description: RATIO_USE[option.value],
  icon: <RatioFrame ratio={option.value} />,
}));

/** Each format drawn to its real shape, in a fixed slot so the option text lines up. */
const RATIO_FRAME: Record<ContentPack["defaultAspectRatio"], { w: number; h: number }> = {
  "9:16": { w: 13, h: 22 },
  "1:1": { w: 19, h: 19 },
  "16:9": { w: 26, h: 15 },
  "4:5": { w: 17, h: 21 },
};

function RatioFrame({ ratio }: { ratio: ContentPack["defaultAspectRatio"] }) {
  const { w, h } = RATIO_FRAME[ratio];
  return (
    <Box w="32px" h="26px" display="flex" alignItems="center" justifyContent="center">
      <Box
        borderRadius="4px"
        bg="bg.muted"
        borderWidth="1.5px"
        borderColor="fg.subtle"
        transition="transform 160ms ease, background 160ms ease, border-color 160ms ease"
        style={{ width: `${w}px`, height: `${h}px` }}
        css={{
          "[data-highlighted] &, [data-state=checked] &": {
            bg: "accent.subtle",
            borderColor: "accent.fg",
            transform: "scale(1.1)",
          },
        }}
      />
    </Box>
  );
}

export function FormatSettings({
  aspectRatio,
  onAspectRatioChange,
  maxClips,
  onMaxClipsChange,
  clipLengthRanges,
  onClipLengthRangesChange,
  videoSec,
  showClipSettings,
}: {
  aspectRatio: ContentPack["defaultAspectRatio"];
  onAspectRatioChange: (value: ContentPack["defaultAspectRatio"]) => void;
  maxClips: ContentPack["maxClips"];
  onMaxClipsChange: (value: ContentPack["maxClips"]) => void;
  clipLengthRanges: ContentPack["clipLengthRanges"];
  onClipLengthRangesChange: (value: ContentPack["clipLengthRanges"]) => void;
  /** Seconds of video the clips come from, when known. */
  videoSec: number | null;
  /** A caption-only video is one clip, so it has no limit and no length. */
  showClipSettings: boolean;
}) {
  return (
    <Stack gap="5">
      <Grid templateColumns={{ base: "1fr", sm: showClipSettings ? "1fr 1fr" : "1fr" }} gap="4">
        <Select
          ariaLabel="Aspect ratio"
          items={ratioItems}
          value={aspectRatio}
          onValueChange={(value) => onAspectRatioChange(value as ContentPack["defaultAspectRatio"])}
          startElement={<InlineLabel>Ratio</InlineLabel>}
          size="md"
          w="full"
        />
        {showClipSettings && <ClipLimitField value={maxClips} onChange={onMaxClipsChange} />}
      </Grid>
      {showClipSettings && <ClipLengthField value={clipLengthRanges} onChange={onClipLengthRangesChange} videoSec={videoSec} />}
    </Stack>
  );
}
