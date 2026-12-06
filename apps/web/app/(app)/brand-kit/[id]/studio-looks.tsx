"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Box, Flex, Grid, Menu, Portal, Stack, Text, chakra } from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { Check, History, MoreVertical, Plus, Shuffle, Star, Trash2, X } from "lucide-react";
import { describeApiFailure } from "@narriflow/api-client";
import type { CreateBrandTemplateInput, UpdateBrandTemplateInput } from "@narriflow/api-client/brand";
import {
  CAPTION_PRESETS,
  DEFAULT_BRAND_TITLE,
  DEFAULT_CAPTION_PRESET,
  brandTitleOrDefault,
  matchCaptionPreset,
  planUpgradeHighlight,
  type BrandTitle,
} from "@narriflow/validators";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { useConfirm } from "@narriflow/ui/components/confirm-dialog";
import { Dialog, Portal as DialogPortal } from "@narriflow/ui/components/dialog";
import { toaster } from "@narriflow/ui/components/toaster";
import { LockedButton, type UpgradePrompt } from "../../_components/upgrade";
import { LookGallery } from "../../_shared/look-gallery";
import { StyleThumb } from "../../_shared/style-thumb";
import { type BrandData, notifyBrandFailure, useBrandApi, useIntent } from "../_components/brand-api";
import { styleFontIds } from "../_components/upload-lock";
import { BrandFontsProvider } from "../_components/brand-fonts";
import { CoverChip, Panel } from "../_components/brand-kit-ui";
import type { PreviewLook } from "../_components/brand-look-preview";
import { LookControls } from "../_components/look-controls";
import {
  draftFromCatalog,
  draftOfLook,
  isLookDraftDirty,
  lookInputOf,
  lookUpdateOf,
  nameForNewLook,
  rebaseLookDraft,
  withCatalogLook,
  type LookDraft,
  type LookInput,
} from "../_components/look-draft";
import { clearLookDraft, lookDraftKey, readLookDraft, writeLookDraft, type PendingLookCreate } from "../_components/look-stored-draft";
import { StyleAdder, useMembershipChange } from "../_components/profile-membership";
import { useProfilePatch } from "../_components/profile-editor";
import { TitleSettingsPanel } from "../_components/title-settings";
import { scrollToStudioSection } from "./studio-rail";

/** The look API's name limit (`brandTemplateInputSchema`). */
const LOOK_NAME_MAX = 60;

type Detail = BrandData<"profileDetail">;
type Look = Detail["styles"]["templates"]["mine"][number];

/**
 * The brand's looks and the one look being edited. A look (Brand Template) is
 * edited as a draft and saved explicitly, because one look can be the default
 * of live automation. The Looks section, the Title section, the preview's Fix
 * and the save bar all edit the same draft.
 */
export interface StudioLooks {
  looks: Look[];
  defaultId: string | null;
  /** The look the preview and the Title section show: the draft, else the selected look. */
  current: LookInput | null;
  /** Which look `current` is: a saved look's id, `new` for an unsaved one, null for none. */
  currentKey: string | null;
  preview: PreviewLook;
  draft: LookDraft | null;
  dirty: boolean;
  editorOpen: boolean;
  /** A save is in flight: the draft is read-only until it settles, so its response can't overwrite a newer edit. */
  saving: boolean;
  /** The draft came back from this tab's storage (browser Back, a crash) and is still unsaved. */
  restored: boolean;
  /** The draft's create already went out once: saving again replays it, so a full plan can't block it. */
  replayPending: boolean;
  /** May edit and save looks (manage the brand on a plan with Brand Profiles). */
  canEdit: boolean;
  /** May remove and delete looks (role only: cleanup). */
  canManage: boolean;
  /** Null when another look may be saved; otherwise why not, with the upgrade when one lifts it. */
  createBlocked: { message: string; upgrade: UpgradePrompt | null } | null;
  /** On a plan without the upload entitlement: "Save as new look" can't copy a look in an uploaded font, so it opens this upgrade. */
  uploadsBlocked: { upgrade: UpgradePrompt | null } | null;
  open: (look: Look) => void;
  openEditor: () => void;
  edit: (change: (input: LookInput) => LookInput) => void;
  chooseFromGallery: (purpose: "new" | "switch") => void;
  closeEditor: () => void;
  reset: () => void;
  save: (asNew: boolean) => void;
  forget: (lookId: string) => void;
  discardRestored: () => void;
  /** The confirm and gallery dialogs; render once. */
  dialogs: ReactNode;
}

export function useStudioLooks(detail: Detail, highlightId: string | undefined): StudioLooks {
  const { profile, access, styles } = detail;
  const { mutations, invalidate, applyLook, scope, queries, queryClient } = useBrandApi();
  const createIntent = useIntent<CreateBrandTemplateInput>();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const canEdit = access.canAttach;
  const byId = new Map(styles.templates.mine.map((template) => [template.id, template]));
  const looks = profile.templates.flatMap((membership) => byId.get(membership.id) ?? []);
  const brandColors = { primaryColor: profile.identity.primaryColor, secondaryColor: profile.identity.secondaryColor };

  const requested = highlightId ? looks.find((look) => look.id === highlightId) : undefined;
  const draftKey = lookDraftKey(scope.workspaceId, profile.id);
  // An unsaved look from this tab comes back, unless the page was opened on another look.
  const [restoredLook] = useState(() => {
    const stored = canEdit ? readLookDraft(draftKey, looks) : null;
    return stored && (!requested || stored.draft.templateId === requested.id) ? stored : null;
  });
  const restoredDraft = restoredLook?.draft ?? null;
  const [selectedId, setSelectedId] = useState<string | null>(restoredDraft?.templateId ?? requested?.id ?? profile.defaultTemplateId);
  const [draft, setDraft] = useState<LookDraft | null>(() => restoredDraft ?? (canEdit && requested ? draftOfLook(requested) : null));
  const [editorOpen, setEditorOpen] = useState(draft !== null);
  const [restored, setRestored] = useState(restoredDraft !== null);
  const [gallery, setGallery] = useState<"new" | "switch" | null>(null);
  /** The first create sent for the current draft: a retry sends the same body under the same key, also after a reload. */
  const [pendingCreate, setPendingCreate] = useState<PendingLookCreate | null>(restoredLook?.pendingCreate ?? null);
  const savingRef = useRef(false);
  /** The page opened on a locked kit, so the stored draft was not read; an unlock reads it before anything can clear it. */
  const restorePendingRef = useRef(!canEdit);
  const looksRef = useRef(looks);
  looksRef.current = looks;
  const requestedIdRef = useRef(requested?.id ?? null);
  requestedIdRef.current = requested?.id ?? null;

  const selected = looks.find((look) => look.id === selectedId) ?? looks.find((look) => look.id === profile.defaultTemplateId) ?? null;
  const current = draft?.input ?? (selected ? lookInputOf(selected) : null);
  const currentKey = draft ? (draft.templateId ?? "new") : (selected?.id ?? null);
  const dirty = isLookDraftDirty(draft);
  const replayPending = draft !== null && pendingCreate?.fingerprint === draftFingerprint(draft);
  const preview: PreviewLook = current
    ? { preset: current.captionPreset, title: brandTitleOrDefault(current.title), seed: current.name }
    : { preset: DEFAULT_CAPTION_PRESET, title: DEFAULT_BRAND_TITLE, seed: profile.name };

  const requirement = styles.createRequirement;
  const createBlocked = requirement
    ? {
        message: requirement.message,
        upgrade: requirement.requiredTier
          ? { tier: requirement.requiredTier, headline: "Upgrade to save more looks", highlight: planUpgradeHighlight(requirement.requiredTier, "brandTemplates"), canManageBilling: access.canManageBilling }
          : null,
      }
    : null;

  const fontRequirement = detail.plan.customFonts;
  const uploadsBlocked = fontRequirement
    ? {
        upgrade: fontRequirement.requiredTier
          ? { tier: fontRequirement.requiredTier, headline: "Upgrade to use custom fonts", highlight: planUpgradeHighlight(fontRequirement.requiredTier, "brand.customFonts"), canManageBilling: access.canManageBilling }
          : null,
      }
    : null;

  async function mayDiscard() {
    if (!dirty || !draft) return true;
    return confirm({
      title: `Discard changes to ${draft.input.name.trim() || "this look"}?`,
      description: "The look keeps what was last saved.",
      confirmLabel: "Discard",
      destructive: true,
    });
  }

  async function open(look: Look) {
    if (savingRef.current) return;
    if (draft?.templateId === look.id) {
      setEditorOpen(true);
      return;
    }
    if (!(await mayDiscard())) return;
    setSelectedId(look.id);
    setDraft(canEdit ? draftOfLook(look) : null);
    setEditorOpen(canEdit);
  }

  function edit(change: (input: LookInput) => LookInput) {
    if (!canEdit || savingRef.current) return;
    // A brand with no look yet previews the default captions; changing them (a drag or Fix in the
    // preview) starts a new look from them, opened so it can be saved, when the plan has room for one.
    if (!draft && !selected) {
      if (createBlocked) return;
      setEditorOpen(true);
    }
    const newLookName = `${profile.name.slice(0, LOOK_NAME_MAX - " look".length).trimEnd()} look`;
    setDraft((previous) => {
      const base = previous ?? (selected ? draftOfLook(selected) : draftFromCatalog({ id: "default", name: newLookName, group: "Clean", preset: DEFAULT_CAPTION_PRESET }, brandColors));
      return { ...base, input: change(base.input) };
    });
  }

  async function pickFromGallery(id: string) {
    const named = CAPTION_PRESETS.find((preset) => preset.id === id);
    const purpose = gallery;
    setGallery(null);
    if (!named) return;
    if (purpose === "switch") {
      // The look keeps its own colours; only its captions change.
      edit((input) => withCatalogLook(input, named, { primaryColor: input.primaryColor, secondaryColor: input.secondaryColor }));
      return;
    }
    if (savingRef.current || !(await mayDiscard())) return;
    setDraft(draftFromCatalog(named, brandColors));
    setEditorOpen(true);
  }

  function reset() {
    if (savingRef.current) return;
    setDraft((previous) => (previous?.saved ? { ...previous, input: previous.saved } : null));
    if (!draft?.saved) setEditorOpen(false);
    setRestored(false);
  }

  function discardRestored() {
    reset();
    clearLookDraft(draftKey);
  }

  function closeEditor() {
    if (savingRef.current) return;
    setEditorOpen(false);
    if (!dirty) setDraft(null);
  }

  function forget(lookId: string) {
    if (draft?.templateId === lookId) {
      setDraft(null);
      setEditorOpen(false);
    }
    if (selectedId === lookId) setSelectedId(null);
  }

  /**
   * A save refused because the look changed elsewhere: load the newer look and
   * keep the draft's edits on top of it, so the person sees what changed and
   * saving again is a deliberate replace.
   */
  async function rebaseOnLatest(templateId: string) {
    const latest = await queryClient.fetchQuery({ ...queries.profileDetail(profile.id), staleTime: 0 }).catch(() => null);
    const look = latest?.styles.templates.mine.find((item) => item.id === templateId);
    if (look) setDraft((previous) => (previous?.templateId === templateId ? rebaseLookDraft(previous, look) : previous));
    await invalidate();
  }

  const saveMutation = useMutation({
    mutationFn: async (request: { kind: "update"; templateId: string; input: UpdateBrandTemplateInput } | { kind: "create"; body: CreateBrandTemplateInput; key: string }) =>
      request.kind === "update"
        ? { look: await mutations.updateTemplate(request.templateId, request.input), created: false }
        : { look: await mutations.createTemplate(request.body, request.key), created: true },
    onSuccess: async ({ look, created }) => {
      if (created) {
        createIntent.complete();
        setPendingCreate(null);
      }
      setSelectedId(look.id);
      setDraft(draftOfLook(look));
      setRestored(false);
      toaster.create({ type: "success", title: created ? `${look.name} added to the brand` : `${look.name} saved` });
      await applyLook(profile.id, look, { created });
    },
    onError: (error, request) => {
      notifyBrandFailure(error, "Could not save the look", () => void invalidate());
      if (request.kind === "update" && describeApiFailure(error).kind === "conflict") void rebaseOnLatest(request.templateId);
    },
    onSettled: () => {
      savingRef.current = false;
    },
  });
  const saving = saveMutation.isPending;
  function save(asNew: boolean) {
    // A kit that locked after the draft opened (its refusal re-reads the detail) takes no more writes.
    if (!canEdit || !draft || savingRef.current) return;
    if (draft.templateId && !asNew) {
      savingRef.current = true;
      saveMutation.mutate({ kind: "update", templateId: draft.templateId, input: lookUpdateOf(draft) });
      return;
    }
    // One call: the look is created into this brand, and becomes its default when the brand has none.
    const fingerprint = draftFingerprint(draft);
    const replay = pendingCreate?.fingerprint === fingerprint ? pendingCreate : null;
    if (createBlocked && !replay) return;
    const body: CreateBrandTemplateInput = replay?.body ?? {
      ...draft.input,
      name: nameForNewLook(draft.input.name, looks.map((look) => look.name)),
      profileId: profile.id,
      ...(profile.defaultTemplateId ? {} : { makeDefault: true }),
    };
    const key = replay?.key ?? createIntent.keyFor(body);
    setPendingCreate({ fingerprint, body, key });
    savingRef.current = true;
    saveMutation.mutate({ kind: "create", body, key });
  }

  // The unsaved draft follows every change into this tab's storage, and leaves it once saved or dropped.
  // It keeps the save it was made on and the create it already sent; a refetch changes neither.
  useEffect(() => {
    if (!canEdit) return;
    if (restorePendingRef.current) {
      restorePendingRef.current = false;
      const stored = draft ? null : readLookDraft(draftKey, looksRef.current);
      // The same rule as the first read: a page opened on another look does not bring this draft back.
      if (stored && (!requestedIdRef.current || stored.draft.templateId === requestedIdRef.current)) {
        setDraft(stored.draft);
        setPendingCreate(stored.pendingCreate);
        setSelectedId((current) => stored.draft.templateId ?? current);
        setRestored(true);
        setEditorOpen(true);
        return;
      }
    }
    if (draft && dirty) writeLookDraft(draftKey, draft, pendingCreate);
    else clearLookDraft(draftKey);
  }, [canEdit, draft, dirty, draftKey, pendingCreate]);

  // Cmd/Ctrl+S saves the open draft, as in the Studio.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    if (!dirty) return;
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveRef.current(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dirty]);
  useLeaveGuard(dirty && canEdit);

  const switchValue = draft ? (matchCaptionPreset(draft.input.captionPreset)?.id ?? null) : null;
  const dialogs = (
    <>
      {confirmDialog}
      <Dialog.Root open={gallery !== null} onOpenChange={(details) => (details.open ? null : setGallery(null))} placement="center" size="xl" lazyMount unmountOnExit>
        <DialogPortal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            {/* A fixed height, so filtering doesn't resize the dialog; the tiles are its one scroll region. */}
            <Dialog.Content maxW="4xl" mx="4" h="min(760px, calc(100dvh - 32px))">
              <Dialog.Header>
                <Dialog.Title>{gallery === "switch" ? "Change captions" : "New look"}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body pb="6" display="flex" flexDirection="column" minH="0" overflow="hidden">
                <LookGallery value={gallery === "switch" ? switchValue : null} onChange={(id) => void pickFromGallery(id)} fill />
              </Dialog.Body>
              <Dialog.CloseTrigger asChild>
                <IconButton size="sm" variant="ghost" aria-label="Close" position="absolute" top="3" right="3">
                  <X size={16} />
                </IconButton>
              </Dialog.CloseTrigger>
            </Dialog.Content>
          </Dialog.Positioner>
        </DialogPortal>
      </Dialog.Root>
    </>
  );

  return {
    looks,
    defaultId: profile.defaultTemplateId,
    current,
    currentKey,
    preview,
    draft,
    dirty,
    // A kit that locks while a look is open closes the editor; the unsaved draft stays in this tab's storage.
    editorOpen: canEdit && editorOpen && draft !== null,
    saving,
    restored: restored && dirty,
    replayPending,
    canEdit,
    canManage: access.canManageBrand,
    createBlocked,
    uploadsBlocked,
    open: (look) => void open(look),
    openEditor: () => setEditorOpen(true),
    edit,
    chooseFromGallery: setGallery,
    closeEditor,
    reset,
    save,
    forget,
    discardRestored,
    dialogs,
  };
}

/** Which draft a create was sent for: the look it came from and what it holds. */
function draftFingerprint(draft: LookDraft): string {
  return JSON.stringify({ templateId: draft.templateId, input: draft.input });
}

/** Leaving the page with an unsaved look asks first: reload or close, and in-app links. */
function useLeaveGuard(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return;
      if (!window.confirm("Leave without saving your look? Its changes will be lost.")) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);
}

/** The brand's looks as playing tiles, the inline editor of the open one, and the way to add more. */
export function LooksSection({ ctl, detail, attachUpgrade }: { ctl: StudioLooks; detail: Detail; attachUpgrade: UpgradePrompt | null }) {
  const { profile, styles } = detail;
  const defaultLook = ctl.looks.find((look) => look.id === ctl.defaultId);
  const newDraft = ctl.draft && ctl.draft.templateId === null ? ctl.draft : null;
  const adder = ctl.canEdit && styles.available.length > 0
    ? <StyleAdder profileId={profile.id} styles={styles.available} nextPosition={profile.templates.reduce((max, template) => Math.max(max, template.position + 1), 0)} />
    : null;
  const newLook = !ctl.canEdit ? (
    attachUpgrade ? <LockedButton size="sm" variant="subtle" prompt={attachUpgrade}>New look</LockedButton> : null
  ) : ctl.createBlocked ? (
    ctl.createBlocked.upgrade ? <LockedButton size="sm" variant="subtle" prompt={ctl.createBlocked.upgrade}>New look</LockedButton> : null
  ) : (
    <Button size="sm" variant="subtle" onClick={() => ctl.chooseFromGallery("new")}>
      <Plus size={14} /> New look
    </Button>
  );
  const limitNote = ctl.canEdit && ctl.createBlocked && !ctl.createBlocked.upgrade ? (
    <Text fontSize="13px" color="fg.muted">
      {ctl.createBlocked.message} Delete a look to add another.
    </Text>
  ) : null;

  if (ctl.looks.length === 0 && !newDraft) {
    return (
      <Panel title="Looks" action={newLook || adder ? <Flex gap="2">{adder}{newLook}</Flex> : null}>
        <Text fontSize="13px" color="fg.muted" mt="-2">
          No looks yet. A look is the brand&apos;s captions and title; new projects use the default one.
        </Text>
        {limitNote}
      </Panel>
    );
  }

  return (
    <Panel title="Looks" count={ctl.looks.length} action={newLook || adder ? <Flex gap="2">{adder}{newLook}</Flex> : null}>
      {/* The Default chip names the default look; only its absence needs a word. */}
      {!defaultLook && ctl.canEdit ? (
        <Text fontSize="13px" color="fg.muted" mt="-2">
          Make one the default from its menu.
        </Text>
      ) : null}
      {limitNote}
      {ctl.restored ? <RestoredNote onDiscard={ctl.discardRestored} disabled={ctl.saving} /> : null}
      <Grid templateColumns="repeat(auto-fill, minmax(104px, 1fr))" gap="3" rowGap="4">
        {ctl.looks.map((look) => (
          <LookTile key={look.id} ctl={ctl} look={look} profileId={profile.id} />
        ))}
        {newDraft ? (
          <TileFrame
            label={newDraft.input.name}
            active
            onOpen={ctl.openEditor}
            chip={<CoverChip>New</CoverChip>}
            thumb={<StyleThumb preset={newDraft.input.captionPreset} seed={newDraft.input.name} imageSizes="120px" />}
          />
        ) : null}
        {ctl.canEdit && !ctl.createBlocked && !newDraft ? <NewLookTile onClick={() => ctl.chooseFromGallery("new")} /> : null}
      </Grid>
      {ctl.editorOpen && ctl.draft ? <LookEditor ctl={ctl} draft={ctl.draft} detail={detail} /> : null}
    </Panel>
  );
}

/** One quiet line under the Looks heading: the draft is back, and one click drops it. */
function RestoredNote({ onDiscard, disabled }: { onDiscard: () => void; disabled: boolean }) {
  return (
    <Flex align="center" gap="2" mt="-2" fontSize="12.5px" color="fg.muted" role="status">
      <History size={13} aria-hidden />
      <Text>Restored your unsaved changes</Text>
      <Text aria-hidden color="fg.subtle">
        ·
      </Text>
      <Button size="xs" variant="ghost" px="1.5" ms="-1" disabled={disabled} onClick={onDiscard}>
        Discard
      </Button>
    </Flex>
  );
}

function LookTile({ ctl, look, profileId }: { ctl: StudioLooks; look: Look; profileId: string }) {
  const patch = useProfilePatch();
  const { mutations, invalidate } = useBrandApi();
  const { confirm, dialog } = useConfirm();
  const { busy, run, put } = useMembershipChange(`Could not remove ${look.name}`);
  const isDefault = look.id === ctl.defaultId;
  const editing = ctl.draft?.templateId === look.id ? ctl.draft : null;
  const preset = editing?.input.captionPreset ?? look.captionPreset;
  const remove = useMutation({
    mutationFn: () => mutations.deleteTemplate(look.id),
    onSuccess: async () => {
      ctl.forget(look.id);
      toaster.create({ type: "success", title: `${look.name} deleted` });
      await invalidate();
    },
    onError: (error) => notifyBrandFailure(error, "Could not delete the look", () => void invalidate()),
  });
  async function confirmDelete() {
    const confirmed = await confirm({
      title: `Delete ${look.name}?`,
      description: "Projects that already use it keep their captions. This can't be undone.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (confirmed) remove.mutate();
  }
  const actions = [
    ctl.canEdit && !isDefault ? (
      <Menu.Item key="default" value="default" onClick={() => void patch({ defaultTemplateId: look.id })}>
        <Star size={14} /> Make default
      </Menu.Item>
    ) : null,
    ctl.canManage ? (
      <Menu.Item key="remove" value="remove" onClick={() => void run(() => put(profileId, { kind: "template", resourceId: look.id, position: 0, remove: true })).then((done) => done && ctl.forget(look.id))}>
        <X size={14} /> Remove from brand
      </Menu.Item>
    ) : null,
    ctl.canManage ? (
      <Menu.Item key="delete" value="delete" color="danger.fg" onClick={() => void confirmDelete()}>
        <Trash2 size={14} /> Delete
      </Menu.Item>
    ) : null,
  ].filter(Boolean);
  return (
    <>
      <TileFrame
        label={look.name}
        active={ctl.currentKey === look.id}
        onOpen={() => ctl.open(look)}
        chip={
          <Stack gap="1" align="flex-start">
            {isDefault ? <CoverChip icon={<Check size={12} />}>Default</CoverChip> : null}
            {editing && isLookDraftDirty(editing) ? <CoverChip>Modified</CoverChip> : null}
          </Stack>
        }
        thumb={<StyleThumb preset={preset} seed={look.id} imageSizes="120px" />}
        menu={
          actions.length > 0 ? (
            <Menu.Root positioning={{ placement: "bottom-end", gutter: 4 }}>
              <Menu.Trigger asChild>
                <IconButton size="xs" variant="ghost" aria-label={`Actions for ${look.name}`} disabled={busy || remove.isPending}>
                  <MoreVertical size={14} />
                </IconButton>
              </Menu.Trigger>
              <Portal>
                <Menu.Positioner>
                  <Menu.Content>{actions}</Menu.Content>
                </Menu.Positioner>
              </Portal>
            </Menu.Root>
          ) : null
        }
      />
      {dialog}
    </>
  );
}

/** The tile after the looks that starts another, so the row reads as a set rather than one card on its own. */
function NewLookTile({ onClick }: { onClick: () => void }) {
  return (
    <Stack gap="1.5" minW="0">
      <chakra.button
        type="button"
        onClick={onClick}
        display="flex"
        flexDirection="column"
        alignItems="center"
        justifyContent="center"
        gap="2"
        aspectRatio={9 / 16}
        borderRadius="l2"
        bg="bg.soft"
        color="fg.muted"
        fontSize="12.5px"
        fontWeight="500"
        cursor="pointer"
        transition="background 150ms ease, color 150ms ease"
        _hover={{ bg: "bg.softHover", color: "fg" }}
        _focusVisible={{ outline: "2px solid", outlineColor: "accent.solid", outlineOffset: "2px" }}
      >
        <Flex boxSize="8" align="center" justify="center" borderRadius="full" bg="bg.softHover" color="fg">
          <Plus size={15} />
        </Flex>
        New look
      </chakra.button>
      <Box h="6" />
    </Stack>
  );
}

function TileFrame({ label, active, onOpen, chip, thumb, menu }: { label: string; active: boolean; onOpen: () => void; chip: ReactNode; thumb: ReactNode; menu?: ReactNode }) {
  return (
    <Stack gap="1.5" minW="0" className="group">
      <chakra.button
        type="button"
        aria-label={`Open ${label}`}
        aria-pressed={active}
        onClick={onOpen}
        borderRadius="l2"
        cursor="pointer"
        textAlign="left"
        _focusVisible={{ outline: "2px solid", outlineColor: "accent.solid", outlineOffset: "2px" }}
      >
        <Box position="relative" borderRadius="l2" overflow="hidden" outline="2px solid" outlineColor={active ? "accent.solid" : "transparent"} outlineOffset="2px" transition="outline-color 150ms ease">
          {thumb}
          <Box position="absolute" top="1.5" left="1.5" right="1.5" pointerEvents="none">
            {chip}
          </Box>
        </Box>
      </chakra.button>
      <Flex align="center" justify="space-between" gap="1" minW="0" h="6">
        <Text fontSize="13px" fontWeight="500" color={active ? "fg" : "fg.muted"} _groupHover={{ color: "fg" }} truncate>
          {label}
        </Text>
        {menu}
      </Flex>
    </Stack>
  );
}

/** The open look's controls, beside the live preview: its name, its catalog captions and every caption control. */
function LookEditor({ ctl, draft, detail }: { ctl: StudioLooks; draft: LookDraft; detail: Detail }) {
  const { profile, fonts, plan, access } = detail;
  const fontRequirement = plan.customFonts;
  return (
    <Stack gap="5" pt="4" inert={ctl.saving || undefined} opacity={ctl.saving ? 0.6 : 1} transition="opacity 150ms ease" aria-busy={ctl.saving || undefined}>
      <Flex align="center" gap="2" wrap="wrap">
        <chakra.input
          aria-label="Look name"
          value={draft.input.name}
          maxLength={60}
          onChange={(event) => {
            const name = event.target.value;
            ctl.edit((input) => ({ ...input, name }));
          }}
          flex="1"
          minW="160px"
          h="9"
          px="3"
          bg="bg.soft"
          color="fg"
          fontSize="14px"
          fontWeight="500"
          borderWidth="1px"
          borderColor="transparent"
          borderRadius="control"
          outline="none"
          transition="background 120ms ease, border-color 120ms ease"
          _hover={{ bg: "bg.softHover" }}
          _focus={{ borderColor: "border.focus" }}
        />
        <Button size="sm" variant="subtle" onClick={() => ctl.chooseFromGallery("switch")}>
          <Shuffle size={14} /> Change captions
        </Button>
        <IconButton size="sm" variant="ghost" aria-label="Close the look editor" onClick={ctl.closeEditor}>
          <X size={16} />
        </IconButton>
      </Flex>
      <BrandFontsProvider
        fonts={fonts}
        requirement={fontRequirement?.message ?? null}
        upgrade={fontRequirement?.requiredTier ? { tier: fontRequirement.requiredTier, headline: "Upgrade to use custom fonts", canManageBilling: access.canManageBilling } : null}
      >
        <LookControls
          value={draft.input}
          onChange={(next) => ctl.edit(() => next)}
          palette={[profile.identity.primaryColor, profile.identity.secondaryColor, profile.identity.accentColor]}
          preferredFontIds={profile.fonts.map((font) => font.id)}
        />
      </BrandFontsProvider>
    </Stack>
  );
}

/** The current look's title: its controls for an editor, where it sits for everyone else. */
export function TitleSection({ ctl }: { ctl: StudioLooks }) {
  const current = ctl.current;
  if (!current) {
    return (
      <Panel title="Title">
        <Flex align="center" gap="2" wrap="wrap" mt="-2">
          <Text fontSize="13px" color="fg.muted">
            The title comes with a look.
          </Text>
          <Button size="xs" variant="ghost" onClick={() => scrollToStudioSection("looks")}>
            Go to Looks
          </Button>
        </Flex>
      </Panel>
    );
  }
  const title = brandTitleOrDefault(current.title);
  const lookName = (
    <Text fontSize="12px" color="fg.muted" truncate maxW="200px">
      {current.name}
    </Text>
  );
  if (ctl.canEdit) {
    return (
      <Box inert={ctl.saving || undefined} opacity={ctl.saving ? 0.6 : 1} transition="opacity 150ms ease">
        <TitleSettingsPanel
          key={ctl.currentKey}
          value={title}
          action={lookName}
          onChange={(change: Partial<BrandTitle>) => ctl.edit((input) => ({ ...input, title: { ...brandTitleOrDefault(input.title), ...change } }))}
        />
      </Box>
    );
  }
  const where = title.positionY <= 25 ? "top" : title.positionY >= 70 ? "bottom" : "middle";
  return (
    <Panel title="Title" action={lookName}>
      <Text fontSize="13px" color="fg.muted">
        {title.enabled
          ? `New clips open with their AI title at the ${where}, ${title.durationSec === null ? "for the whole clip" : `for ${title.durationSec} s`}.`
          : "New clips open without a title."}
      </Text>
    </Panel>
  );
}

/** While a look has unsaved changes: its name, Reset, Save as new look and Save look, kept in view. */
export function LookSaveBar({ ctl }: { ctl: StudioLooks }) {
  const draft = ctl.draft;
  if (!draft || !ctl.dirty || !ctl.canEdit) return null;
  const isNew = draft.templateId === null;
  // A create that already went out once replays; the plan limit can't block it.
  const blocked = ctl.replayPending ? null : ctl.createBlocked;
  // A look in an uploaded font stays as it is, but a copy of it is refused on a plan without uploads.
  const copyUpgrade = ctl.uploadsBlocked && styleFontIds(draft.input).length > 0 ? ctl.uploadsBlocked.upgrade : null;
  const saveAsNew = isNew ? null : blocked ? (
    blocked.upgrade ? <LockedButton size="sm" variant="subtle" prompt={blocked.upgrade}>Save as new look</LockedButton> : null
  ) : copyUpgrade ? (
    <LockedButton size="sm" variant="subtle" prompt={copyUpgrade}>Save as new look</LockedButton>
  ) : (
    <Button size="sm" variant="subtle" disabled={ctl.saving} onClick={() => ctl.save(true)}>
      Save as new look
    </Button>
  );
  const saveLook = isNew && blocked ? (
    blocked.upgrade ? <LockedButton size="sm" prompt={blocked.upgrade}>Save look</LockedButton> : null
  ) : (
    <Button size="sm" loading={ctl.saving} onClick={() => ctl.save(false)}>
      Save look
    </Button>
  );
  return (
    <Flex
      position="sticky"
      bottom="4"
      zIndex="2"
      align="center"
      gap="2"
      wrap="wrap"
      px="4"
      py="3"
      borderRadius="l3"
      bg="bg.raised"
      animation="fade-up"
      role="region"
      aria-label="Unsaved look"
    >
      <Text flex="1" minW="120px" fontSize="13px" truncate>
        <Text as="span" fontWeight="500">{draft.input.name.trim() || "New look"}</Text>
        <Text as="span" color="fg.muted"> · {isNew ? "not saved yet" : "Modified"}</Text>
      </Text>
      <Button size="sm" variant="ghost" disabled={ctl.saving} onClick={ctl.reset}>
        {isNew ? "Discard" : "Reset"}
      </Button>
      {saveAsNew}
      {saveLook}
    </Flex>
  );
}
