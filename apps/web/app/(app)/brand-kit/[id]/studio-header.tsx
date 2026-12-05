"use client";

import { useEffect, useRef, useState } from "react";
import { Box, Flex, Text, chakra } from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { ArrowLeft, Check, CircleAlert, MoreHorizontal, Star, Trash2 } from "lucide-react";
import Link from "next/link";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { ActionMenu, type ActionMenuItem } from "@narriflow/ui/components/menu";
import { Spinner } from "@narriflow/ui/components/spinner";
import { toaster } from "@narriflow/ui/components/toaster";
import { useMediaQuery } from "@/lib/use-media-query";
import { failureMessage, useBrandApi } from "../_components/brand-api";
import { BrandProfileDeleteDialog, type BrandProfileUsage } from "../_components/brand-profile-delete-dialog";
import { BrandMark } from "../_components/brand-kit-ui";
import { useProfileEditor } from "../_components/profile-editor";
import type { SaveStatus } from "../_components/profile-write-queue";
import { draftAfterSavedName, nameToSave } from "./brand-name";

const NAME_MAX = 80;
/** Below this width the name takes the row and "Make default" moves into the overflow menu. */
export const STUDIO_HEADER_WIDE_QUERY = "(min-width: 768px)";

/**
 * The studio's header: back to Brand kit, the brand's mark and its name
 * (edited in place; the slug stays), the default mark or "Make default", the
 * menu with Delete, and whether the brand's edits are saved. On a narrow
 * screen "Make default" is a menu item, so the name keeps the width.
 */
export function StudioHeader({
  profile,
  isDefault,
  canRename,
  canMakeDefault,
  canDelete,
  usage,
  replacements,
}: {
  profile: { id: string; name: string; revision: number };
  isDefault: boolean;
  canRename: boolean;
  canMakeDefault: boolean;
  canDelete: boolean;
  usage: BrandProfileUsage;
  replacements: { id: string; name: string }[];
}) {
  const { identity, logo, status } = useProfileEditor();
  const [deleting, setDeleting] = useState(false);
  const wide = useMediaQuery(STUDIO_HEADER_WIDE_QUERY);
  const setDefault = useMakeDefaultProfile(profile.id);
  const offerDefault = canMakeDefault && !isDefault;
  const menuItems: ActionMenuItem[] = [
    ...(offerDefault && !wide ? [{ value: "default", label: "Make default", icon: <Star size={14} />, busy: setDefault.isPending, onSelect: () => setDefault.mutate() }] : []),
    ...(canDelete ? [{ value: "delete", label: "Delete brand", icon: <Trash2 size={14} />, destructive: true, onSelect: () => setDeleting(true) }] : []),
  ];
  return (
    <Flex align="center" justify="space-between" gap={{ base: "3", md: "4" }} wrap="wrap">
      <Flex align="center" gap={{ base: "2", md: "3" }} minW="0" flex="1">
        <IconButton asChild size="sm" variant="ghost" aria-label="Back to Brand kit" ms="-2">
          <Link href="/brand-kit">
            <ArrowLeft size={16} />
          </Link>
        </IconButton>
        <BrandMark colors={identity} logoUrl={logo?.url ?? null} name={profile.name} size={44} />
        <BrandName name={profile.name} editable={canRename} />
      </Flex>
      <Flex align="center" gap="2" flexShrink={0}>
        <SaveIndicator status={status} />
        {isDefault ? (
          <Flex align="center" gap="1" h="8" px="2.5" borderRadius="full" bg="accent.subtle" color="accent.fg" fontSize="12.5px" fontWeight="500">
            <Check size={13} /> Default
          </Flex>
        ) : offerDefault && wide ? (
          <Button size="sm" variant="subtle" onClick={() => setDefault.mutate()} loading={setDefault.isPending}>
            <Check size={13} />
            Make default
          </Button>
        ) : null}
        {menuItems.length > 0 ? (
          <ActionMenu
            ariaLabel="Brand actions"
            trigger={
              <IconButton size="sm" variant="ghost" aria-label="More brand actions">
                <MoreHorizontal size={16} />
              </IconButton>
            }
            items={menuItems}
          />
        ) : null}
        {canDelete ? (
          <BrandProfileDeleteDialog
            open={deleting}
            onOpenChange={setDeleting}
            profileId={profile.id}
            name={profile.name}
            revision={profile.revision}
            usage={usage}
            replacements={replacements}
          />
        ) : null}
      </Flex>
    </Flex>
  );
}

function useMakeDefaultProfile(profileId: string) {
  const { mutations, invalidate } = useBrandApi();
  return useMutation({
    mutationFn: () => mutations.setDefaultProfile(profileId),
    onSuccess: async () => {
      toaster.create({ type: "success", title: "Default Brand Profile updated" });
      await invalidate();
    },
    onError: (error) => toaster.create({ type: "error", title: "Could not update the default profile", description: failureMessage(error) }),
  });
}

/** The name as the page title; an editor renames in place (Enter or leaving the field saves, Escape restores). */
function BrandName({ name, editable }: { name: string; editable: boolean }) {
  const { patch } = useProfileEditor();
  const [draft, setDraft] = useState(name);
  /** The name last sent and not yet acknowledged: committing it again sends nothing. */
  const saving = useRef<string | null>(null);
  const savedName = useRef(name);
  useEffect(() => {
    const previous = savedName.current;
    savedName.current = name;
    setDraft((current) => draftAfterSavedName(current, previous, saving.current, name));
  }, [name]);

  function commit() {
    const latest = saving.current ?? name;
    const next = nameToSave(draft, latest);
    if (next === null) {
      setDraft(latest);
      return;
    }
    saving.current = next;
    void patch({ name: next }).then((saved) => {
      if (saving.current === next) saving.current = null;
      if (!saved) {
        // Refused: everything queued behind it was dropped too, so the field shows the brand's saved name.
        saving.current = null;
        setDraft(savedName.current);
      }
    });
  }

  const titleStyle = { textStyle: "title", fontSize: { base: "20px", md: "26px" } } as const;
  if (!editable) {
    return (
      <Text as="h1" {...titleStyle} truncate minW="0">
        {name}
      </Text>
    );
  }
  return (
    <chakra.h1 m="0" minW="0" flex="1">
      <chakra.input
        aria-label="Brand name"
        value={draft}
        maxLength={NAME_MAX}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            setDraft(name);
            requestAnimationFrame(() => (event.target as HTMLInputElement).blur());
          }
        }}
        {...titleStyle}
        w="full"
        maxW="480px"
        h="11"
        px="2"
        ms="-1"
        bg="transparent"
        color="fg"
        borderWidth="1px"
        borderColor="transparent"
        borderRadius="control"
        outline="none"
        textOverflow="ellipsis"
        transition="background 120ms ease, border-color 120ms ease"
        _hover={{ bg: "bg.soft" }}
        _focus={{ bg: "bg.soft", borderColor: "border.focus" }}
      />
    </chakra.h1>
  );
}

/** "Saving…" while a write is out, then "Saved"; a refused write says so. Nothing before the first edit. */
export function SaveIndicator({ status }: { status: SaveStatus }) {
  if (status === "idle") return null;
  return (
    <Flex role="status" aria-live="polite" align="center" gap="1.5" fontSize="12.5px" color={status === "failed" ? "danger.fg" : "fg.muted"} pe="1">
      {status === "saving" ? <Spinner size="xs" /> : status === "failed" ? <CircleAlert size={13} /> : <Check size={13} />}
      <Box as="span">{status === "saving" ? "Saving…" : status === "failed" ? "Not saved" : "Saved"}</Box>
    </Flex>
  );
}
