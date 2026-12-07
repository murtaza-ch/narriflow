"use client";

/** The pieces both grids share: the grid itself, the upload tile, a file in flight, skeletons and the list failure. */
import { Box, chakra, Flex, Grid, type GridProps, Stack, Text, Tooltip } from "@chakra-ui/react";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import { Progress } from "@narriflow/ui/components/progress";
import { AlertCircle, FileAudio, FileImage, FileVideo, Gem, Plus, Type, X } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { FileNameLine, TileFrame } from "@/lib/asset-library/media-tile";
import { useAssetUploads } from "@/lib/asset-upload/asset-upload-provider";
import type { UploadItem, UploadPhase } from "@/lib/asset-upload/upload-engine";
import { uploadStateText } from "@/lib/asset-upload/upload-tray";

/**
 * Two equal columns with a 12 px gap below 480 px; from 480 px, 212 px tiles with a 24 px gap (plan 5.1, Sol 20).
 * `minmax(0, 1fr)` keeps a long name from widening a column.
 */
export function LibraryGrid({ children, ...rest }: { children: ReactNode } & GridProps) {
  return (
    <Grid
      as="ul"
      listStyleType="none"
      m="0"
      p="0"
      templateColumns={{ base: "repeat(2, minmax(0, 1fr))", sm: "repeat(auto-fill, 212px)" }}
      gap={{ base: "12px", sm: "24px" }}
      minW="0"
      {...rest}
    >
      {children}
    </Grid>
  );
}

/** A grid cell. */
export function Cell({ children }: { children: ReactNode }) {
  return (
    <Box as="li" minW="0">
      {children}
    </Box>
  );
}

const VISUALLY_HIDDEN: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
};

/** The phases a file shows as a tile in flight; a finished file shows as its real tile instead. */
export const IN_FLIGHT_PHASES: ReadonlySet<UploadPhase> = new Set(["preparing", "uploading", "checking", "stalled", "failed"]);

/**
 * The first tile of a grid: "Add or drag files", with the formats in a tooltip on hover or focus. `label` names it for
 * screen readers.
 * Clicking opens the file picker with `multiple` and the section's `accept`.
 */
export function UploadTile({
  label,
  help,
  accept,
  onFiles,
}: {
  label: string;
  help: string;
  accept: string;
  onFiles: (files: File[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  // The help shows only while the pointer rests on the card. Left to itself the tooltip also opens on focus, so after
  // the file picker closes (focus comes back to the card) it reopened with the pointer elsewhere. Keyboard and screen
  // reader users get the same text from the card's label.
  const [hint, setHint] = useState(false);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideHint = () => {
    if (hintTimer.current) clearTimeout(hintTimer.current);
    hintTimer.current = null;
    setHint(false);
  };
  useEffect(() => () => {
    if (hintTimer.current) clearTimeout(hintTimer.current);
  }, []);
  return (
    <Box minW="0" position="relative">
      <Tooltip.Root open={hint} positioning={{ placement: "bottom" }}>
        <Tooltip.Trigger asChild>
          <chakra.button
            type="button"
            display="block"
            w="full"
            p="0"
            borderRadius="l3"
            cursor="pointer"
            aria-label={`${label}. ${help}`}
            onPointerEnter={(event) => {
              if (event.pointerType !== "mouse") return;
              if (hintTimer.current) clearTimeout(hintTimer.current);
              hintTimer.current = setTimeout(() => setHint(true), 150);
            }}
            onPointerLeave={hideHint}
            onClick={() => {
              hideHint();
              input.current?.click();
            }}
            _focusVisible={{ outline: "2px solid", outlineColor: "accent.focusRing", outlineOffset: "2px" }}
            css={{ "&:hover [data-upload-frame]": { background: "var(--chakra-colors-bg-soft-hover)" } }}
          >
            <TileFrame data-upload-frame="">
              <Stack position="absolute" inset="0" align="center" justify="center" gap="1.5" color="fg.muted" px="2" textAlign="center">
                <Flex boxSize="8" borderRadius="full" bg="bg.panel" color="fg" align="center" justify="center">
                  <Plus size={16} aria-hidden />
                </Flex>
                <Text fontSize="12.5px" fontWeight="500" lineHeight="1.3">
                  Add or drag files
                </Text>
              </Stack>
            </TileFrame>
          </chakra.button>
        </Tooltip.Trigger>
        <Tooltip.Positioner>
          <Tooltip.Content maxW="260px" bg="bg.muted" color="fg" borderRadius="8px" boxShadow="none" px="3" py="2" fontSize="12px" lineHeight="1.5">
            {help}
          </Tooltip.Content>
        </Tooltip.Positioner>
      </Tooltip.Root>
      {/* A plain input: the picker is opened through this ref. */}
      <input
        ref={input}
        type="file"
        multiple
        accept={accept}
        tabIndex={-1}
        aria-hidden="true"
        style={VISUALLY_HIDDEN}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
    </Box>
  );
}

function KindIcon({ kind }: { kind: UploadItem["kind"] }) {
  const Icon = kind === "font" ? Type : kind === "video" ? FileVideo : kind === "audio" ? FileAudio : FileImage;
  return <Icon size={20} strokeWidth={1.6} aria-hidden />;
}

/** A file on its way into the library, at the front of its grid (plan 5.1's six phases; "ready" is the real tile). */
export function InFlightTile({ item }: { item: UploadItem }) {
  const { cancel, retry, checkAgain, dismiss, openUpgrade } = useAssetUploads();
  const failed = item.phase === "failed";
  const state = uploadStateText(item);
  const upgradeTier = failed ? item.message?.upgradeTier : undefined;
  return (
    <Box role="group" aria-label={`${item.name}, ${failed ? "upload failed" : "uploading"}`} minW="0">
      <TileFrame>
        <Stack position="absolute" inset="0" align="center" justify="center" gap="2" px="3" textAlign="center">
          <Box color={failed ? "danger.fg" : "fg.subtle"}>{failed ? <AlertCircle size={20} aria-hidden /> : <KindIcon kind={item.kind} />}</Box>
          <Text
            role="status"
            aria-live="polite"
            fontSize="12.5px"
            fontWeight="500"
            lineHeight="1.3"
            color={failed ? "danger.fg" : "fg.muted"}
            lineClamp={2}
            fontVariantNumeric="tabular-nums"
          >
            {state}
          </Text>
        </Stack>
        {item.phase === "preparing" || item.phase === "uploading" ? (
          <Box position="absolute" insetX="3" bottom="2.5">
            <Progress value={Math.round(item.progress * 100)} label={`${item.name}: ${state}`} />
          </Box>
        ) : null}
        {item.phase === "checking" ? (
          <Box position="absolute" insetX="3" bottom="2.5">
            <Progress value={null} label={`${item.name}: checking`} />
          </Box>
        ) : null}
      </TileFrame>
      <Flex align="center" gap="1" mt="2" minW="0" minH="7">
        <FileNameLine name={item.name} color={failed ? "fg.muted" : "fg"} />
        {item.canCancel ? (
          <IconButton size="xs" variant="ghost" aria-label={`Cancel ${item.name}`} onClick={() => cancel(item.id)}>
            <X size={14} />
          </IconButton>
        ) : null}
      </Flex>
      {failed && item.message?.description ? (
        <Text fontSize="12px" color="fg.muted" lineHeight="1.45" mt="0.5">
          {item.message.description}
        </Text>
      ) : null}
      {item.canRetry || item.canCheckAgain || failed ? (
        <Flex mt="2" gap="1.5" wrap="wrap">
          {upgradeTier ? (
            <Button size="xs" bg="upgrade.solid" color="upgrade.fg" _hover={{ bg: "upgrade.solidHover" }} onClick={() => openUpgrade(upgradeTier)}>
              <Gem size={12} aria-hidden />
              Upgrade
            </Button>
          ) : null}
          {item.canRetry ? (
            <Button size="xs" variant="subtle" onClick={() => retry(item.id)}>
              Try again
            </Button>
          ) : null}
          {item.canCheckAgain ? (
            <Button size="xs" variant="subtle" onClick={() => checkAgain(item.id)}>
              Check again
            </Button>
          ) : null}
          {failed ? (
            <Button size="xs" variant="ghost" aria-label={`Dismiss ${item.name}`} onClick={() => dismiss(item.id)}>
              Dismiss
            </Button>
          ) : null}
        </Flex>
      ) : null}
    </Box>
  );
}

/** Six placeholders while a page of the list loads. */
export function SkeletonTiles({ count = 6 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <Cell key={index}>
          <Box aria-hidden="true" data-skeleton-tile="">
            <Bone w="full" h="auto" aspectRatio="16 / 9" borderRadius="l3" />
            <Bone h="3.5" w="70%" mt="3" />
          </Box>
        </Cell>
      ))}
    </>
  );
}

/** A page that failed to load, in place of its skeletons. */
export function ListFailure({ onRetry }: { onRetry: () => void }) {
  return (
    <Flex
      role="alert"
      align="center"
      justify="space-between"
      gap="3"
      wrap="wrap"
      px="4"
      py="3"
      borderRadius="l3"
      bg="bg.subtle"
    >
      <Flex align="center" gap="2" color="fg" fontSize="13.5px" minW="0">
        <Box color="danger.fg" flexShrink={0}>
          <AlertCircle size={16} aria-hidden />
        </Box>
        <Text>Couldn&apos;t load your files</Text>
      </Flex>
      <Button size="sm" variant="subtle" onClick={onRetry}>
        Try again
      </Button>
    </Flex>
  );
}
