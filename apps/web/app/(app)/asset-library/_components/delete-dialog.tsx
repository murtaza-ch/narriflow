"use client";

/**
 * The delete dialog (plan 5.1): it opens, reads where the file is used, then shows one of six variants. A delete
 * that races a new use switches to the in-use variant with the server's fresh usage.
 */
import { Box, Flex, NativeSelect, Stack, Text } from "@chakra-ui/react";
import { isApiError } from "@narriflow/api-client";
import { Button } from "@narriflow/ui/components/button";
import { Dialog, Portal } from "@narriflow/ui/components/dialog";
import { Bone } from "@narriflow/ui/components/page-loading";
import { toaster } from "@narriflow/ui/components/toaster";
import { type QueryFunction, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { type ReactNode, useId, useRef, useState } from "react";
import { truncateFileName } from "@/lib/asset-library/format";
import { formatBytes } from "@/lib/asset-upload/upload-messages";
import type { FontRow, FontUsageView, LibraryCalls, MediaRow, MediaUsageView } from "./library-api";

export type DeleteTarget = { kind: "media"; row: MediaRow; triggerId: string } | { kind: "font"; font: FontRow; triggerId: string };

export const CLIPS_SHOWN = 5;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function names(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** The usage a 409 `asset_library_asset_in_use` carries, read defensively. */
export function usageFromDetails(details: unknown): MediaUsageView {
  const value = (details && typeof details === "object" ? details : {}) as Record<string, unknown>;
  const strings = (list: unknown) => (Array.isArray(list) ? list.filter((entry): entry is string => typeof entry === "string") : []);
  const clips = Array.isArray(value.clips)
    ? value.clips.flatMap((clip) => {
        if (!clip || typeof clip !== "object") return [];
        const entry = clip as Record<string, unknown>;
        return typeof entry.clipId === "string" && typeof entry.projectId === "string"
          ? [{ clipId: entry.clipId, projectId: entry.projectId, title: typeof entry.title === "string" ? entry.title : "Untitled clip" }]
          : [];
      })
    : [];
  return {
    clips,
    moreClips: typeof value.moreClips === "number" && value.moreClips > 0 ? value.moreClips : 0,
    sceneTemplates: strings(value.sceneTemplates),
    brandKits: strings(value.brandKits),
    exporting: value.exporting === true,
  };
}

export type DeleteVariant =
  | { kind: "loading" }
  | { kind: "unreadable" }
  | { kind: "free"; brandKits: string[] }
  | { kind: "in-use"; usage: MediaUsageView }
  | { kind: "exporting" }
  | { kind: "font-kit"; brandKits: string[] }
  | { kind: "font-template"; names: string[] };

export function mediaVariant(usage: MediaUsageView): DeleteVariant {
  if (usage.clips.length > 0 || usage.moreClips > 0 || usage.sceneTemplates.length > 0) return { kind: "in-use", usage };
  if (usage.exporting) return { kind: "exporting" };
  return { kind: "free", brandKits: usage.brandKits };
}

export function fontVariant(usage: FontUsageView): DeleteVariant {
  const templates = [...usage.sceneTemplates, ...usage.brandTemplates];
  if (templates.length > 0) return { kind: "font-template", names: templates };
  if (usage.brandKits.length > 0) return { kind: "font-kit", brandKits: usage.brandKits };
  return { kind: "free", brandKits: [] };
}

function Body({ children }: { children: ReactNode }) {
  return (
    <Text fontSize="13.5px" lineHeight="1.55" color="fg.muted">
      {children}
    </Text>
  );
}

export function DeleteDialog({
  target,
  calls,
  fonts,
  onClose,
  onDeleted,
}: {
  target: DeleteTarget;
  calls: LibraryCalls;
  /** Every live font, for the replacement picker. */
  fonts: readonly FontRow[];
  onClose: () => void;
  onDeleted: (id: string) => void;
}) {
  const isFont = target.kind === "font";
  const id = isFont ? target.font.id : target.row.id;
  const name = truncateFileName(isFont ? `${target.font.family} ${target.font.style}` : target.row.title, 60);
  const sizeBytes = isFont ? target.font.sizeBytes : target.row.sizeBytes;

  // One read per dialog: the dialog is mounted per target, so the kind never changes under it.
  const usageOptions = target.kind === "media" ? calls.mediaUsage(target.row) : calls.fontUsage(id);
  const usage = useQuery({
    queryKey: usageOptions.queryKey,
    queryFn: usageOptions.queryFn as QueryFunction<unknown>,
    staleTime: 0,
    retry: false,
  });

  /** Set by a refused delete: the fresh usage the server answered with. */
  const [override, setOverride] = useState<DeleteVariant | null>(null);
  const [pending, setPending] = useState(false);
  const replacements = isFont ? fonts.filter((font) => font.id !== id) : [];
  const [replacement, setReplacement] = useState("");
  const reasonId = useId();
  const pickerId = useId();
  /** Close or Cancel, whichever shows. An alert dialog focuses its close trigger by default; this one has none, and a
   * missing node makes the focus trap throw and take the page down. */
  const dismissRef = useRef<HTMLButtonElement>(null);

  let variant: DeleteVariant;
  if (override) variant = override;
  else if (usage.isError) variant = { kind: "unreadable" };
  else if (!usage.data || usage.isFetching) variant = { kind: "loading" };
  else variant = isFont ? fontVariant(usage.data as FontUsageView) : mediaVariant(usage.data as MediaUsageView);

  const close = () => {
    if (!pending) onClose();
  };

  async function remove() {
    setPending(true);
    try {
      if (target.kind === "media") await calls.deleteMedia(target.row);
      else await calls.deleteFont(id, variant.kind === "font-kit" ? replacement || null : null);
      toaster.create({ type: "success", title: "File deleted" });
      onDeleted(id);
    } catch (error) {
      if (isApiError(error) && error.code === "asset_library_asset_in_use") {
        setOverride(mediaVariant(usageFromDetails(error.details)));
      } else if (isApiError(error) && error.code === "brand_font_in_use") {
        const details = (error.details ?? {}) as Record<string, unknown>;
        const list = (value: unknown) => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);
        const templates = [...list(details.sceneTemplates), ...list(details.brandTemplates)];
        if (templates.length > 0) setOverride({ kind: "font-template", names: templates });
        else {
          // A brand kit took the font up meanwhile: read the usage again for the replacement picker.
          setOverride(null);
          void usage.refetch();
        }
      } else if (isApiError(error) && (error.code === "brand_font_not_found" || error.code === "asset_library_asset_not_found")) {
        // Gone already (another tab): the outcome the person asked for.
        toaster.create({ type: "success", title: "File deleted" });
        onDeleted(id);
      } else {
        toaster.create({ type: "error", title: "Couldn't delete the file", description: "Try again." });
      }
    } finally {
      setPending(false);
    }
  }

  const blocking = variant.kind === "in-use" || variant.kind === "exporting" || variant.kind === "font-template";
  const title =
    variant.kind === "in-use"
      ? "This file is in use"
      : variant.kind === "exporting"
        ? "This file is being exported"
        : variant.kind === "font-template"
          ? "This font is in use"
          : "Delete this file?";

  const noReplacement = variant.kind === "font-kit" && replacements.length === 0;
  const deleteDisabled = variant.kind === "loading" || variant.kind === "unreadable" || noReplacement || (variant.kind === "font-kit" && !replacement);
  const deleteReason =
    variant.kind === "loading"
      ? "Checking where this file is used…"
      : variant.kind === "unreadable"
        ? "Couldn't check where this file is used."
        : noReplacement
          ? "Upload another font first, then replace this one with it."
          : variant.kind === "font-kit" && !replacement
            ? "Choose a font to replace it."
            : null;

  return (
    <Dialog.Root
      open
      onOpenChange={(details) => {
        if (!details.open) close();
      }}
      role="alertdialog"
      placement="center"
      initialFocusEl={() => dismissRef.current}
      finalFocusEl={() => document.getElementById(target.triggerId)}
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner px="4">
          <Dialog.Content maxW="md" w="full" data-variant={variant.kind}>
            <Dialog.Header pt="5" pb="0" px="5">
              <Dialog.Title textStyle="title" fontSize="16px" color="fg">
                {title}
              </Dialog.Title>
            </Dialog.Header>
            <Dialog.Body pt="2" pb="4" px="5">
              <Stack gap="3">
                {variant.kind === "loading" ? (
                  <Stack gap="2" aria-hidden="true" data-usage-skeleton="">
                    <Bone h="3.5" w="90%" />
                    <Bone h="3.5" w="65%" />
                  </Stack>
                ) : null}
                {variant.kind === "unreadable" ? (
                  <Flex align="center" justify="space-between" gap="3" wrap="wrap">
                    <Body>We couldn&apos;t check where this file is used.</Body>
                    <Button size="xs" variant="subtle" onClick={() => void usage.refetch()}>
                      Try again
                    </Button>
                  </Flex>
                ) : null}
                {variant.kind === "free" || variant.kind === "font-kit" ? (
                  <Dialog.Description asChild>
                    <Body>
                      “{name}” will be removed from your Asset library. This frees {formatBytes(sizeBytes)}.
                      {variant.kind === "free" && variant.brandKits.length > 0
                        ? ` It will also be removed from ${plural(variant.brandKits.length, "brand kit")}: ${names(variant.brandKits)}.`
                        : null}
                    </Body>
                  </Dialog.Description>
                ) : null}
                {variant.kind === "font-kit" ? (
                  <Stack gap="2">
                    <Text asChild fontSize="13px" color="fg">
                      <label htmlFor={pickerId}>Used by a brand kit. Choose a font to replace it.</label>
                    </Text>
                    {replacements.length > 0 ? (
                      <NativeSelect.Root size="sm" disabled={pending}>
                        <NativeSelect.Field
                          id={pickerId}
                          value={replacement}
                          onChange={(event) => setReplacement(event.currentTarget.value)}
                          bg="bg.soft"
                          borderWidth="0"
                          borderRadius="l2"
                          _focusVisible={{ bg: "bg.muted", outline: "none" }}
                        >
                          <option value="" disabled>
                            Choose a font
                          </option>
                          {replacements.map((font) => (
                            <option key={font.id} value={font.id}>
                              {font.family} {font.style}
                            </option>
                          ))}
                        </NativeSelect.Field>
                        <NativeSelect.Indicator />
                      </NativeSelect.Root>
                    ) : null}
                    <Text fontSize="12px" color="fg.subtle">
                      {plural(variant.brandKits.length, "brand kit")}: {names(variant.brandKits)}
                    </Text>
                  </Stack>
                ) : null}
                {variant.kind === "in-use" ? <InUse name={name} usage={variant.usage} /> : null}
                {variant.kind === "exporting" ? (
                  <Dialog.Description asChild>
                    <Body>Try again when the export finishes.</Body>
                  </Dialog.Description>
                ) : null}
                {variant.kind === "font-template" ? (
                  <Dialog.Description asChild>
                    <Body>It is used by {names(variant.names)}. Change the font there first, then delete it.</Body>
                  </Dialog.Description>
                ) : null}
                {deleteReason && !blocking ? (
                  <Text id={reasonId} fontSize="12px" color="fg.subtle" role="status">
                    {deleteReason}
                  </Text>
                ) : null}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer px="5" pb="4" pt="0" gap="2">
              {blocking ? (
                <Button ref={dismissRef} size="sm" variant="subtle" onClick={close}>
                  Close
                </Button>
              ) : (
                <>
                  <Button ref={dismissRef} size="sm" variant="subtle" disabled={pending} onClick={close}>
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    colorPalette="danger"
                    loading={pending}
                    disabled={deleteDisabled}
                    aria-describedby={deleteDisabled && deleteReason ? reasonId : undefined}
                    onClick={() => void remove()}
                  >
                    {variant.kind === "font-kit" ? "Replace and delete" : "Delete"}
                  </Button>
                </>
              )}
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

function InUse({ name, usage }: { name: string; usage: MediaUsageView }) {
  const clipCount = usage.clips.length + usage.moreClips;
  const shown = usage.clips.slice(0, CLIPS_SHOWN);
  const more = clipCount - shown.length;
  return (
    <Stack gap="3">
      <Dialog.Description asChild>
        <Body>
          {clipCount > 0
            ? `“${name}” is used in ${plural(clipCount, "clip")}. Remove it from them first, then delete it.`
            : `“${name}” is used in ${plural(usage.sceneTemplates.length, "Scene Template")}. Remove it from them first, then delete it.`}
        </Body>
      </Dialog.Description>
      {shown.length > 0 ? (
        <Stack as="ul" listStyleType="none" m="0" p="0" gap="1">
          {shown.map((clip) => (
            <Flex as="li" key={clip.clipId} align="center" justify="space-between" gap="3" px="3" py="2" borderRadius="l2" bg="bg.soft" minW="0">
              <Text fontSize="13px" color="fg" truncate minW="0">
                {clip.title}
              </Text>
              <Box flexShrink={0}>
                <Button asChild size="xs" variant="ghost">
                  <Link href={`/projects/${clip.projectId}/clips/${clip.clipId}/studio`} aria-label={`Open clip ${clip.title}`}>
                    Open clip
                  </Link>
                </Button>
              </Box>
            </Flex>
          ))}
        </Stack>
      ) : null}
      {more > 0 ? (
        <Text fontSize="12.5px" color="fg.muted">
          and {more} more
        </Text>
      ) : null}
      {usage.sceneTemplates.length > 0 ? (
        <Text fontSize="12.5px" color="fg.muted">
          Scene Templates: {names(usage.sceneTemplates)}
        </Text>
      ) : null}
    </Stack>
  );
}
