"use client";

/**
 * The Asset Library's tile (plan 5.1, 5.4): a 16:9 soft-fill frame with the picture contained in it, its badges,
 * and the file name on one line with the extension always visible. Presentational and prop-driven, so the
 * `/asset-library` page and the Studio's library panel draw the same tile; the caller supplies the menu.
 */
import { Box, Flex, type FlexProps, Text, type BoxProps } from "@chakra-ui/react";
import { FileAudio, FileImage, FileVideo, Music, type LucideIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { formatDuration, splitFileName } from "./format";

export type MediaTileKind = "image" | "video" | "audio";

/** The facts a tile draws; a library row has them all. */
export interface MediaTileFile {
  kind: MediaTileKind;
  animated: boolean;
  title: string;
  durationSec: number | null;
  thumbnailUrl: string | null;
}

export const MEDIA_KIND_LABEL: Readonly<Record<MediaTileKind, string>> = {
  image: "Image",
  video: "Video",
  audio: "Audio",
};

const KIND_ICON: Readonly<Record<MediaTileKind, LucideIcon>> = {
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
};

/** What a screen reader hears for a tile: "launch.mp4, video", "loop.gif, animated image". */
export function mediaTileLabel(file: Pick<MediaTileFile, "kind" | "animated" | "title">): string {
  const kind = file.kind === "image" && file.animated ? "animated image" : file.kind;
  return `${file.title}, ${kind}`;
}

/** The 16:9 soft-fill frame every tile of the grid shares (media, font, upload, in flight). */
export function TileFrame({ highlighted = false, children, ...rest }: { highlighted?: boolean; children?: ReactNode } & BoxProps) {
  return (
    <Box
      position="relative"
      w="full"
      aspectRatio="16 / 9"
      borderRadius="l3"
      overflow="hidden"
      bg={highlighted ? "accent.subtle" : "bg.soft"}
      outline="2px solid"
      outlineColor={highlighted ? "accent.solid" : "transparent"}
      outlineOffset="0"
      transition="background 400ms ease, outline-color 400ms ease"
      {...rest}
    >
      {children}
    </Box>
  );
}

/**
 * A file name on one line: the stem truncates, the extension never does, so a 200-character name without
 * spaces cannot widen its tile.
 */
export function FileNameLine({ name, ...rest }: { name: string } & FlexProps) {
  const { stem, extension } = splitFileName(name);
  return (
    <Flex minW="0" flex="1" fontSize="13px" fontWeight="500" color="fg" lineHeight="1.4" title={name} {...rest}>
      <Text as="span" truncate minW="0">
        {stem}
      </Text>
      {extension ? (
        <Text as="span" flexShrink={0}>
          {extension}
        </Text>
      ) : null}
    </Flex>
  );
}

function Badge({ children, ...rest }: { children: ReactNode } & BoxProps) {
  return (
    <Box
      position="absolute"
      top="1.5"
      px="1.5"
      py="0.5"
      borderRadius="6px"
      bg="rgba(17, 19, 26, 0.72)"
      color="white"
      fontSize="11px"
      fontWeight="600"
      lineHeight="1.3"
      fontVariantNumeric="tabular-nums"
      letterSpacing="0.01em"
      {...rest}
    >
      {children}
    </Box>
  );
}

/** The picture area of a tile: thumbnail contained on the soft fill, or the kind's icon. */
export function MediaThumbnail({ file }: { file: MediaTileFile }) {
  const [broken, setBroken] = useState(false);
  const Icon = file.kind === "audio" ? Music : KIND_ICON[file.kind];
  const showPicture = file.kind !== "audio" && file.thumbnailUrl !== null && !broken;
  return (
    <>
      {showPicture ? (
        // A signed, short-lived URL from storage: next/image cannot optimise it.
        <img
          src={file.thumbnailUrl ?? undefined}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setBroken(true)}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain" }}
        />
      ) : (
        <Flex position="absolute" inset="0" align="center" justify="center" color="fg.subtle" aria-hidden="true">
          <Icon size={file.kind === "audio" ? 26 : 24} strokeWidth={1.6} />
        </Flex>
      )}
      {file.kind !== "image" && file.durationSec !== null ? <Badge left="1.5">{formatDuration(file.durationSec)}</Badge> : null}
      {file.kind === "image" && file.animated ? <Badge left="1.5">GIF</Badge> : null}
    </>
  );
}

/**
 * One library file: picture, badges, then the name and the caller's menu. `highlighted` marks a file that just
 * arrived (a finished upload, a duplicate).
 */
export function MediaTile({
  file,
  highlighted = false,
  menu,
  footer,
}: {
  file: MediaTileFile;
  highlighted?: boolean;
  /** The `⋯` menu, or nothing for a tile with no actions. */
  menu?: ReactNode;
  /** A line under the name (a status, a note). */
  footer?: ReactNode;
}) {
  return (
    <Box role="group" aria-label={mediaTileLabel(file)} minW="0" data-highlighted={highlighted ? "" : undefined}>
      <TileFrame highlighted={highlighted}>
        <MediaThumbnail file={file} />
      </TileFrame>
      <Flex align="center" gap="1" mt="2" minW="0" minH="7">
        <FileNameLine name={file.title} />
        {menu ? <Box flexShrink={0}>{menu}</Box> : null}
      </Flex>
      {footer}
    </Box>
  );
}
