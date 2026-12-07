"use client";

/**
 * The upload tray (plan 5.3): bottom-right on every app page while an upload
 * is listed. Collapsed it is one line and one bar; expanded, one row per file
 * with what it is doing and what can be done about it. Finished files leave
 * 4 s after the last active one finishes; failed and stalled ones stay until
 * dismissed.
 */
import { Box, chakra, Flex, Stack, Text } from "@chakra-ui/react";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { Progress } from "@narriflow/ui/components/progress";
import { ChevronDown, ChevronUp, FileAudio, FileImage, FileVideo, Gem, Type, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useAssetUploads } from "./asset-upload-provider";
import type { UploadItem, UploadPhase } from "./upload-engine";

export const FINISHED_LINGER_MS = 4_000;

const ACTIVE: ReadonlySet<UploadPhase> = new Set(["preparing", "uploading", "checking"]);
const FINISHED: ReadonlySet<UploadPhase> = new Set(["ready", "duplicate"]);

const files = (count: number) => `${count} file${count === 1 ? "" : "s"}`;

/** The one line the collapsed tray shows. */
export function trayHeadline(uploads: readonly UploadItem[]): string {
  const active = uploads.filter((item) => ACTIVE.has(item.phase)).length;
  if (active > 0) return `Uploading ${files(active)}`;
  const failed = uploads.filter((item) => item.phase === "failed").length;
  if (failed > 0) return `${failed} upload${failed === 1 ? "" : "s"} failed`;
  const stalled = uploads.filter((item) => item.phase === "stalled").length;
  if (stalled > 0) return `Still checking ${files(stalled)}`;
  return "Uploads finished";
}

/** One file's state in words. */
export function uploadStateText(item: UploadItem): string {
  switch (item.phase) {
    case "preparing":
      return "Preparing…";
    case "uploading":
      return `Uploading… ${Math.floor(item.progress * 100)}%`;
    case "checking":
      return "Checking…";
    case "stalled":
      return "Still checking…";
    case "ready":
      return "Added";
    case "duplicate":
      return "Already in your library";
    case "failed":
      return item.message?.title ?? "Upload failed";
  }
}

/** The active files' combined progress, 0 to 1: hashing is the first tenth, the bytes most of the rest. */
export function combinedProgress(uploads: readonly UploadItem[]): number {
  const active = uploads.filter((item) => ACTIVE.has(item.phase));
  if (active.length === 0) return 1;
  const share = (item: UploadItem) =>
    item.phase === "preparing" ? 0.1 * item.progress : item.phase === "uploading" ? 0.1 + 0.85 * item.progress : 0.95;
  return active.reduce((sum, item) => sum + share(item), 0) / active.length;
}

function KindIcon({ kind }: { kind: UploadItem["kind"] }) {
  const Icon = kind === "font" ? Type : kind === "video" ? FileVideo : kind === "audio" ? FileAudio : FileImage;
  return <Icon size={16} aria-hidden />;
}

function UploadRow({ item }: { item: UploadItem }) {
  const { cancel, retry, checkAgain, dismiss, openUpgrade } = useAssetUploads();
  const failed = item.phase === "failed";
  const upgradeTier = failed ? item.message?.upgradeTier : undefined;
  return (
    <Box as="li" listStyleType="none" px="3" py="2.5" borderRadius="l2" _hover={{ bg: "bg.soft" }}>
      <Flex align="center" gap="2.5" minW="0">
        <Flex
          flexShrink={0}
          align="center"
          justify="center"
          boxSize="8"
          borderRadius="l2"
          bg="bg.soft"
          color={failed ? "danger.fg" : "fg.muted"}
        >
          <KindIcon kind={item.kind} />
        </Flex>
        <Box flex="1" minW="0">
          <Text fontSize="13px" fontWeight="500" color="fg" truncate title={item.name}>
            {item.name}
          </Text>
          <Text fontSize="12px" color={failed ? "danger.fg" : "fg.muted"} truncate>
            {uploadStateText(item)}
          </Text>
        </Box>
        {item.canCancel ? (
          <IconButton size="xs" variant="ghost" aria-label={`Cancel ${item.name}`} onClick={() => cancel(item.id)}>
            <X size={14} />
          </IconButton>
        ) : null}
        {!item.canCancel && !ACTIVE.has(item.phase) ? (
          <IconButton size="xs" variant="ghost" aria-label={`Dismiss ${item.name}`} onClick={() => dismiss(item.id)}>
            <X size={14} />
          </IconButton>
        ) : null}
      </Flex>
      {item.phase === "preparing" || item.phase === "uploading" ? (
        <Box mt="2" ps="10.5">
          <Progress value={Math.round(item.progress * 100)} label={`${item.name}: ${uploadStateText(item)}`} />
        </Box>
      ) : null}
      {item.phase === "checking" ? (
        <Box mt="2" ps="10.5">
          <Progress value={null} label={`${item.name}: checking`} />
        </Box>
      ) : null}
      {failed && item.message?.description ? (
        <Text mt="1.5" ps="10.5" fontSize="12px" color="fg.muted" lineHeight="1.45">
          {item.message.description}
        </Text>
      ) : null}
      {item.canRetry || item.canCheckAgain || upgradeTier ? (
        <Flex mt="2" ps="10.5" gap="2" wrap="wrap">
          {upgradeTier ? (
            <Button
              size="xs"
              bg="upgrade.solid"
              color="upgrade.fg"
              _hover={{ bg: "upgrade.solidHover" }}
              onClick={() => openUpgrade(upgradeTier)}
            >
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
        </Flex>
      ) : null}
    </Box>
  );
}

/**
 * `hidden`: the page already shows every file in flight on its own tiles (the Asset library), so the tray draws
 * nothing there but still clears finished files, and does not reappear with stale ones on the next page.
 */
export function UploadTray({ lingerMs = FINISHED_LINGER_MS, hidden = false }: { lingerMs?: number; hidden?: boolean }) {
  const { uploads, dismiss } = useAssetUploads();
  const [expanded, setExpanded] = useState(false);
  const listId = useId();

  const anyActive = uploads.some((item) => ACTIVE.has(item.phase));
  const finishedIds = uploads.filter((item) => FINISHED.has(item.phase)).map((item) => item.id);
  const finishedKey = finishedIds.join(" ");

  // Once nothing is moving, finished files leave after a moment; failed and stalled ones stay.
  useEffect(() => {
    if (anyActive || finishedKey === "") return;
    const timer = setTimeout(() => {
      for (const id of finishedKey.split(" ")) dismiss(id);
    }, lingerMs);
    return () => clearTimeout(timer);
  }, [anyActive, finishedKey, dismiss, lingerMs]);

  if (hidden || uploads.length === 0) return null;

  const headline = trayHeadline(uploads);
  const failedOnly = !anyActive && uploads.some((item) => item.phase === "failed");

  return (
    <Box
      as="section"
      aria-label="Uploads"
      position="fixed"
      bottom={{ base: "3", md: "5" }}
      insetEnd={{ base: "3", md: "5" }}
      zIndex="sticky"
      w="340px"
      maxW="calc(100vw - 24px)"
      bg="bg.raised"
      color="fg"
      borderRadius="l3"
      boxShadow="none"
      p="1.5"
    >
      <chakra.button
        type="button"
        display="flex"
        w="full"
        alignItems="center"
        gap="2"
        px="3"
        py="2.5"
        borderRadius="l2"
        cursor="pointer"
        textAlign="start"
        _hover={{ bg: "bg.soft" }}
        _focusVisible={{ outline: "2px solid", outlineColor: "accent.focusRing", outlineOffset: "1px" }}
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((value) => !value)}
      >
        <Text role="status" aria-live="polite" flex="1" fontSize="13px" fontWeight="550" color={failedOnly ? "danger.fg" : "fg"}>
          {headline}
        </Text>
        {expanded ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}
        <Text srOnly>{expanded ? "Hide files" : "Show files"}</Text>
      </chakra.button>
      {anyActive ? (
        <Box px="3" pb="2">
          <Progress value={Math.round(combinedProgress(uploads) * 100)} label={headline} />
        </Box>
      ) : null}
      {expanded ? (
        <Stack as="ul" id={listId} gap="0.5" m="0" p="0" maxH="min(360px, 50dvh)" overflowY="auto">
          {uploads.map((item) => (
            <UploadRow key={item.id} item={item} />
          ))}
        </Stack>
      ) : null}
    </Box>
  );
}
