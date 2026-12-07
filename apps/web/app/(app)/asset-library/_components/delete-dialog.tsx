"use client";

/**
 * The delete dialog (plan 5.1): it opens, reads where the file is used, then shows one of six variants. A delete
 * that races a new use switches to the in-use variant with the server's fresh usage.
 */
import { Box, Flex, Link as ChakraLink, Stack, Text } from "@chakra-ui/react";
import { isApiError } from "@narriflow/api-client";
import { Button } from "@narriflow/ui/components/button";
import { Dialog, Portal } from "@narriflow/ui/components/dialog";
import { Bone } from "@narriflow/ui/components/page-loading";
import { toaster } from "@narriflow/ui/components/toaster";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
import { type QueryFunction, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { type ReactNode, useId, useRef, useState } from "react";
import { truncateFileName } from "@/lib/asset-library/format";
import { formatBytes } from "@/lib/asset-upload/upload-messages";
import type { FontRow, FontUsageView, LibraryCalls, MediaRow, MediaUsageView } from "./library-api";

export type DeleteTarget = { kind: "media"; row: MediaRow; triggerId: string } | { kind: "font"; font: FontRow; triggerId: string };

export const CLIPS_SHOWN = 5;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** One named place and where it is edited. */
export interface UsageLink {
  key: string;
  label: string;
  href: string;
}

const kitHref = (kitId: string, query = "") => `/brand-kit/${kitId}${query}`;
export const sceneTemplateLink = (template: { id: string; name: string; brandKitId: string }): UsageLink => ({
  key: `scene-${template.id}`,
  label: template.name,
  href: kitHref(template.brandKitId, "?section=intro-outro"),
});
/** A look opens in its kit's Looks section; one in no kit opens on its own page. */
export const lookLink = (template: { id: string; name: string; brandKitId: string | null }): UsageLink => ({
  key: `look-${template.id}`,
  label: template.name,
  href: template.brandKitId ? kitHref(template.brandKitId, `?section=looks&template=${template.id}`) : `/brand-kit/styles/${template.id}`,
});
const kitLink = (kit: { id: string; name: string }, query = ""): UsageLink => ({ key: `kit-${kit.id}`, label: kit.name, href: kitHref(kit.id, query) });

/** Names as links, read like a sentence: "A, B and C". A link closes the dialog and still navigates. */
function LinkList({ items, onNavigate }: { items: readonly UsageLink[]; onNavigate: () => void }) {
  return items.map((item, index) => (
    <span key={item.key}>
      {index === 0 ? "" : index === items.length - 1 ? " and " : ", "}
      <ChakraLink asChild color="accent.fg" textUnderlineOffset="3px">
        <Link href={item.href} onClick={onNavigate}>
          {item.label}
        </Link>
      </ChakraLink>
    </span>
  ));
}

const records = (list: unknown): Record<string, unknown>[] =>
  Array.isArray(list) ? list.filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object") : [];
const str = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : null);

function sceneTemplatesFrom(list: unknown): MediaUsageView["sceneTemplates"] {
  return records(list).flatMap((entry) => {
    const id = str(entry.id);
    const brandKitId = str(entry.brandKitId);
    return id && brandKitId ? [{ id, name: str(entry.name) ?? "Scene Template", brandKitId }] : [];
  });
}

function brandKitsFrom(list: unknown): MediaUsageView["brandKits"] {
  return records(list).flatMap((entry) => {
    const id = str(entry.id);
    return id ? [{ id, name: str(entry.name) ?? "Brand kit" }] : [];
  });
}

function looksFrom(list: unknown): FontUsageView["brandTemplates"] {
  return records(list).flatMap((entry) => {
    const id = str(entry.id);
    return id ? [{ id, name: str(entry.name) ?? "Look", brandKitId: str(entry.brandKitId) }] : [];
  });
}

/** The usage a 409 `asset_library_asset_in_use` carries, read defensively. */
export function usageFromDetails(details: unknown): MediaUsageView {
  const value = (details && typeof details === "object" ? details : {}) as Record<string, unknown>;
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
    sceneTemplates: sceneTemplatesFrom(value.sceneTemplates),
    brandKits: brandKitsFrom(value.brandKits),
    exporting: value.exporting === true,
  };
}

export type DeleteVariant =
  | { kind: "loading" }
  | { kind: "unreadable" }
  | { kind: "free"; brandKits: MediaUsageView["brandKits"]; font?: boolean }
  | { kind: "in-use"; usage: MediaUsageView }
  | { kind: "exporting" }
  | { kind: "font-template"; links: UsageLink[] };

export function mediaVariant(usage: MediaUsageView): DeleteVariant {
  if (usage.clips.length > 0 || usage.moreClips > 0 || usage.sceneTemplates.length > 0) return { kind: "in-use", usage };
  if (usage.exporting) return { kind: "exporting" };
  return { kind: "free", brandKits: usage.brandKits };
}

export function fontVariant(usage: FontUsageView): DeleteVariant {
  const links = [...usage.sceneTemplates.map(sceneTemplateLink), ...usage.brandTemplates.map(lookLink)];
  if (links.length > 0) return { kind: "font-template", links };
  // A kit use never blocks a font delete: the font leaves the kit, which uses the default font instead.
  return { kind: "free", brandKits: usage.brandKits, font: true };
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
  onClose,
  onDeleted,
}: {
  target: DeleteTarget;
  calls: LibraryCalls;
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
  // The dialog closes itself and tells the page once its exit has finished. Unmounting it while open skips its
  // cleanup and leaves the page locked (body pointer-events and scroll, the rest of the page aria-hidden).
  const [open, setOpen] = useState(true);
  // Mounted closed, opened one effect later: a dialog that mounts open double-registers its layer under StrictMode.
  const shown = useOpenAfterMount(open);
  const deletedId = useRef<string | null>(null);
  const reasonId = useId();
  /** Close or Cancel, whichever shows. An alert dialog focuses its close trigger by default; this one has none, and a
   * missing node makes the focus trap throw and take the page down. */
  const dismissRef = useRef<HTMLButtonElement>(null);

  let variant: DeleteVariant;
  if (override) variant = override;
  else if (usage.isError) variant = { kind: "unreadable" };
  else if (!usage.data || usage.isFetching) variant = { kind: "loading" };
  else variant = isFont ? fontVariant(usage.data as FontUsageView) : mediaVariant(usage.data as MediaUsageView);

  const close = () => {
    if (!pending) setOpen(false);
  };

  async function remove() {
    // One delete per dialog: not while one is in flight, nor once it has gone through and the dialog is fading out.
    if (pending || !open || deletedId.current) return;
    setPending(true);
    try {
      if (target.kind === "media") await calls.deleteMedia(target.row);
      else await calls.deleteFont(id);
      toaster.create({ type: "success", title: "File deleted" });
      deletedId.current = id;
      setOpen(false);
    } catch (error) {
      if (isApiError(error) && error.code === "asset_library_asset_in_use") {
        setOverride(mediaVariant(usageFromDetails(error.details)));
      } else if (isApiError(error) && error.code === "brand_font_in_use") {
        const details = (error.details ?? {}) as Record<string, unknown>;
        // Only a template blocks a font delete; a kit use never does.
        setOverride({ kind: "font-template", links: [...sceneTemplatesFrom(details.sceneTemplates).map(sceneTemplateLink), ...looksFrom(details.brandTemplates).map(lookLink)] });
      } else if (isApiError(error) && (error.code === "brand_font_not_found" || error.code === "asset_library_asset_not_found")) {
        // Gone already (another tab): the outcome the person asked for.
        toaster.create({ type: "success", title: "File deleted" });
        deletedId.current = id;
        setOpen(false);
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

  const closing = !open;
  const deleteDisabled = closing || variant.kind === "loading" || variant.kind === "unreadable";
  const deleteReason =
    variant.kind === "loading"
      ? "Checking where this file is used…"
      : variant.kind === "unreadable"
        ? "Couldn't check where this file is used."
        : null;

  return (
    <Dialog.Root
      open={shown}
      onOpenChange={(details) => {
        if (!details.open) close();
      }}
      onExitComplete={() => (deletedId.current ? onDeleted(deletedId.current) : onClose())}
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
                {variant.kind === "free" ? (
                  <Dialog.Description asChild>
                    <Body>
                      “{name}” will be removed from your Asset library. This frees {formatBytes(sizeBytes)}.
                      {variant.brandKits.length > 0 ? (
                        <>
                          {` It will also be removed from ${plural(variant.brandKits.length, "brand kit")}: `}
                          <LinkList items={variant.brandKits.map((kit) => kitLink(kit, variant.font ? "?section=fonts" : ""))} onNavigate={close} />.
                        </>
                      ) : null}
                      {variant.font && variant.brandKits.length > 0
                        ? variant.brandKits.length === 1
                          ? " That kit uses the default font instead."
                          : " Those kits use the default font instead."
                        : null}
                    </Body>
                  </Dialog.Description>
                ) : null}
                {variant.kind === "in-use" ? <InUse name={name} usage={variant.usage} onNavigate={close} /> : null}
                {variant.kind === "exporting" ? (
                  <Dialog.Description asChild>
                    <Body>Try again when the export finishes.</Body>
                  </Dialog.Description>
                ) : null}
                {variant.kind === "font-template" ? (
                  <Dialog.Description asChild>
                    <Body>
                      It is used by <LinkList items={variant.links} onNavigate={close} />. Change the font there first, then delete it.
                    </Body>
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
              {/* One dismiss button in one slot, so the focus it holds survives the usage answer turning this blocking. */}
              <Button ref={dismissRef} size="sm" variant="subtle" disabled={pending || closing} onClick={close}>
                {blocking ? "Close" : "Cancel"}
              </Button>
              {blocking ? null : (
                <Button
                  size="sm"
                  colorPalette="danger"
                  loading={pending}
                  disabled={deleteDisabled}
                  aria-describedby={deleteDisabled && deleteReason ? reasonId : undefined}
                  onClick={() => void remove()}
                >
                  Delete
                </Button>
              )}
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

function InUse({ name, usage, onNavigate }: { name: string; usage: MediaUsageView; onNavigate: () => void }) {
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
                  <Link href={`/projects/${clip.projectId}/clips/${clip.clipId}/studio`} aria-label={`Open clip ${clip.title}`} onClick={onNavigate}>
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
          Scene Templates: <LinkList items={usage.sceneTemplates.map(sceneTemplateLink)} onNavigate={onNavigate} />
        </Text>
      ) : null}
    </Stack>
  );
}
