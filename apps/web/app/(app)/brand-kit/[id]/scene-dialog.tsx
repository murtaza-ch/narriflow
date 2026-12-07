"use client";

import { useEffect, useRef, useState } from "react";
import { Box, Flex, Grid, Image, Stack, Text, chakra } from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { Check, Gem, Plus, Trash2 } from "lucide-react";
import type { SceneTemplateDefinition, SceneTemplateRole } from "@narriflow/validators";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import { useConfirm } from "@narriflow/ui/components/confirm-dialog";
import { Dialog, Portal } from "@narriflow/ui/components/dialog";
import { Input } from "@narriflow/ui/components/input";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { Slider } from "@narriflow/ui/components/slider";
import { Spinner } from "@narriflow/ui/components/spinner";
import { Switch } from "@narriflow/ui/components/switch";
import { toaster } from "@narriflow/ui/components/toaster";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import { useUpgrade, type UpgradePrompt } from "../../_components/upgrade";
import { isUploadedAsset, pickableAssets } from "@/lib/brand-uploads";
import type { UploadLock } from "../_components/upload-lock";
import { isKitLockedFailure, useBrandApi, useIntent } from "../_components/brand-api";
import { SWATCH_RING, type BrandColors } from "../_components/brand-kit-ui";
import {
  SCENE_ROLE_LABEL,
  draftContent,
  draftOfScene,
  formatSeconds,
  mediaContent,
  sceneDefinition,
  sceneDraftReady,
  sceneDurationRange,
  pickedSceneAsset,
  reportSceneFailure,
  sceneAssetProblem,
  sceneDefaultUpdate,
  sceneFailureMessage,
  sceneSummary,
  sceneUpdate,
  textContent,
  type SceneAsset,
  type SceneDraft,
  type SceneMediaKind,
} from "../_components/scene-media";
import { SceneThumb } from "../_components/scene-thumb";
import { LIBRARY_ACCEPT, LibraryUploadStatus, useLibraryUpload } from "../_components/library-upload";

/** A brand scene as the studio lists it. */
export interface StudioScene {
  id: string;
  name: string;
  role: SceneTemplateRole;
  revision: number;
  definition: SceneTemplateDefinition;
  isDefault: boolean;
}

/** What the dialog opens for: a slot (choose or create its scene), a new scene of any role, or one scene's edit. */
export type SceneDialogTarget = { mode: "slot"; role: "intro" | "outro" } | { mode: "new" } | { mode: "edit"; scene: StudioScene };

export interface SceneDialogContext {
  profileId: string;
  scenes: StudioScene[];
  assets: SceneAsset[];
  colors: BrandColors;
  /** The brand font a new text card uses; null uses the system face. */
  font: { id: string; family: string; fingerprint: string } | null;
  canManageDefaults: boolean;
  /** Why the plan can't set defaults, with the upgrade that can. */
  defaultsNotice: { message: string; upgrade: UpgradePrompt } | null;
  /** Set when the plan has no upload entitlement: uploaded files leave the picker and Upload opens the upgrade. */
  uploadLock?: UploadLock | null;
}

const KIND_ITEMS = [
  { label: "Text card", value: "text" },
  { label: "Image", value: "image" },
  { label: "Video", value: "video" },
];
const FIT_ITEMS = [
  { label: "Fill", value: "cover" },
  { label: "Fit", value: "contain" },
];
const ROLE_ITEMS = (["intro", "inline", "outro"] as const).map((value) => ({ label: SCENE_ROLE_LABEL[value], value }));

function initialDraft(target: SceneDialogTarget, context: SceneDialogContext): SceneDraft {
  const text = textContent(context.colors, context.font);
  if (target.mode === "edit") return draftOfScene(target.scene, text);
  const role = target.mode === "slot" ? target.role : "intro";
  return { name: SCENE_ROLE_LABEL[role], role, durationSec: 3, makeDefault: context.canManageDefaults, kind: "text", text, media: null };
}

function dialogTitle(target: SceneDialogTarget) {
  if (target.mode === "edit") return `Edit ${target.scene.name}`;
  if (target.mode === "slot") return target.role === "intro" ? "Intro" : "Outro";
  return "New scene";
}

/**
 * One dialog for the brand's scenes. From a slot it lists the brand's scenes
 * of that role to pick (when the plan has defaults) and creates one: a text
 * card, or an image or video from the brand's assets or a new upload. An
 * upload is used only after its validation passes. Edit changes a scene in
 * place, guarded by its revision.
 */
export function SceneDialog({ target, context, onClosed }: { target: SceneDialogTarget; context: SceneDialogContext; onClosed: () => void }) {
  const { mutations, invalidate } = useBrandApi();
  const createIntent = useIntent<unknown>();
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState(() => initialDraft(target, context));
  const [busyChoice, setBusyChoice] = useState<string | null>(null);
  const editing = target.mode === "edit" ? target.scene : null;
  const choices = target.mode === "slot" && context.canManageDefaults ? context.scenes.filter((scene) => scene.role === target.role && !scene.isDefault) : [];

  const save = useMutation({
    mutationFn: async () => {
      if (editing) {
        // Only what changed: a rename keeps the saved motion, length and default as they are.
        return mutations.updateScene(context.profileId, editing.id, {
          expectedRevision: editing.revision,
          ...sceneUpdate(draft, editing, context.assets),
          ...sceneDefaultUpdate(draft, editing, context.canManageDefaults),
        });
      }
      const makeDefault = context.canManageDefaults && draft.role !== "inline" && draft.makeDefault;
      const definition = sceneDefinition(draft, context.assets);
      const body = { name: draft.name.trim(), role: draft.role, makeDefault, definition };
      // The same draft keeps its idempotency key through retries; a changed one is a new scene.
      const created = await mutations.createScene(context.profileId, body, createIntent.keyFor(body));
      createIntent.complete();
      return created;
    },
    onSuccess: async () => {
      toaster.create({ type: "success", title: editing ? "Scene updated" : "Scene saved" });
      setOpen(false);
      await invalidate();
    },
    onError: (error) => reportSceneFailure(error, "Scene not saved", () => void invalidate()),
  });

  async function choose(scene: StudioScene) {
    setBusyChoice(scene.id);
    try {
      await mutations.updateScene(context.profileId, scene.id, { expectedRevision: scene.revision, makeDefault: true });
      toaster.create({ type: "success", title: `${scene.name} is the ${scene.role}` });
      setOpen(false);
      await invalidate();
    } catch (error) {
      reportSceneFailure(error, "Couldn't change the scene", () => void invalidate());
    } finally {
      setBusyChoice(null);
    }
  }

  const busy = save.isPending || busyChoice !== null;
  return (
    <Dialog.Root
      open={useOpenAfterMount(open)}
      onOpenChange={(details) => {
        if (!details.open && !busy) setOpen(false);
      }}
      onExitComplete={onClosed}
      placement="center"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW="3xl">
            <Dialog.Header>
              <Dialog.Title>{dialogTitle(target)}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap="6">
                {choices.length > 0 ? <SceneChoices scenes={choices} assets={context.assets} busyId={busyChoice} disabled={busy} onChoose={(scene) => void choose(scene)} /> : null}
                <SceneEditor
                  draft={draft}
                  onChange={setDraft}
                  context={context}
                  isNew={editing === null}
                  heading={choices.length > 0 ? "Or create one" : null}
                />
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <Button variant="subtle" disabled={busy} onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button loading={save.isPending} disabled={!sceneDraftReady(draft) || busyChoice !== null} onClick={() => save.mutate()}>
                {editing ? "Update scene" : "Save scene"}
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

/** The brand's other scenes of the slot's role: one click makes it the default. */
function SceneChoices({ scenes, assets, busyId, disabled, onChoose }: { scenes: StudioScene[]; assets: SceneAsset[]; busyId: string | null; disabled: boolean; onChoose: (scene: StudioScene) => void }) {
  return (
    <Stack gap="2.5">
      <Text fontSize="13px" fontWeight="500">
        Use one of yours
      </Text>
      <Flex gap="3" wrap="wrap">
        {scenes.map((scene) => (
          <chakra.button
            key={scene.id}
            type="button"
            aria-label={`Use ${scene.name}`}
            disabled={disabled}
            onClick={() => onChoose(scene)}
            w="88px"
            textAlign="left"
            cursor="pointer"
            borderRadius="l2"
            _disabled={{ cursor: "not-allowed", opacity: 0.6 }}
            _focusVisible={{ outline: "2px solid", outlineColor: "accent.solid", outlineOffset: "2px" }}
            className="group"
          >
            <Box position="relative" borderRadius="l2" overflow="hidden" transition="transform 150ms ease" _groupHover={{ transform: "translateY(-2px)" }}>
              <SceneThumb content={scene.definition.content} mediaUrl={mediaUrlOf(scene.definition, assets)} />
              {busyId === scene.id ? (
                <Flex position="absolute" inset="0" align="center" justify="center" bg="studio.scrim">
                  <Spinner size="sm" />
                </Flex>
              ) : null}
            </Box>
            <Text mt="1.5" fontSize="12.5px" fontWeight="500" truncate>
              {scene.name}
            </Text>
            <Text fontSize="11.5px" color="fg.muted">
              {sceneSummary(scene.definition)}
            </Text>
          </chakra.button>
        ))}
      </Flex>
    </Stack>
  );
}

/** The image or video link a scene shows, from the brand's assets. */
export function mediaUrlOf(definition: SceneTemplateDefinition, assets: SceneAsset[]): string | null {
  const content = definition.content;
  if (content.kind !== "image" && content.kind !== "video") return null;
  return assets.find((asset) => asset.id === content.asset.id)?.accessUrl ?? null;
}

/**
 * The scene's fields beside a large preview: what it shows (a text card, or
 * an image or video picked from the brand's assets or uploaded), its name,
 * where it plays, how long, and whether new clips use it.
 */
export function SceneEditor({ draft, onChange, context, isNew, heading }: { draft: SceneDraft; onChange: (draft: SceneDraft) => void; context: SceneDialogContext; isNew: boolean; heading: string | null }) {
  const set = <K extends keyof SceneDraft>(key: K, value: SceneDraft[K]) => onChange({ ...draft, [key]: value });
  const content = draftContent(draft);
  const pickedAsset = pickedSceneAsset(draft, context.assets);
  const { min: durationMin, max: durationMax, value: duration } = sceneDurationRange(draft, context.assets);
  const palette = uniqueColors([context.colors.primaryColor, context.colors.secondaryColor, context.colors.accentColor, "#FFFFFF", "#000000"]);
  const mediaKind: SceneMediaKind | null = draft.kind === "image" || draft.kind === "video" ? draft.kind : null;

  function pick(asset: SceneAsset) {
    const media = mediaContent(asset, draft.media && draft.media.kind !== "color" ? draft.media.backgroundColor : "#000000", draft.media);
    const next = { ...draft, media, kind: media.kind };
    // A video scene starts as long as its clip allows.
    onChange(media.kind === "video" ? { ...next, durationSec: Math.min(Math.max(draft.durationSec, 1), media.sourceEndSec - media.sourceStartSec) } : next);
  }

  return (
    <Grid templateColumns={{ base: "1fr", md: "minmax(0, 1fr) 220px" }} gap="8" alignItems="start">
      <Stack gap="5" minW="0">
        {heading ? (
          <Text fontSize="13px" fontWeight="500" mb="-2">
            {heading}
          </Text>
        ) : null}
        {isNew ? (
          <SegmentedControl aria-label="Scene content" items={KIND_ITEMS} value={draft.kind === "color" ? "text" : draft.kind} onValueChange={(value) => set("kind", value as SceneDraft["kind"])} alignSelf="flex-start" />
        ) : null}

        {draft.kind === "text" ? (
          <>
            <Field id="scene-text" label="Card text">
              <Input id="scene-text" placeholder="Opening title" value={draft.text.text} onChange={(event) => set("text", { ...draft.text, text: event.target.value.slice(0, 500) })} />
            </Field>
            <Grid templateColumns="1fr 1fr" gap="5">
              <SwatchPicker label="Background" value={draft.text.backgroundColor} options={palette} onChange={(value) => set("text", { ...draft.text, backgroundColor: value })} />
              <SwatchPicker label="Text" value={draft.text.color} options={palette} onChange={(value) => set("text", { ...draft.text, color: value })} />
            </Grid>
          </>
        ) : null}

        {mediaKind ? (
          <>
            <MediaPicker kind={mediaKind} context={context} selectedId={pickedAsset?.id ?? null} onPick={pick} onRemoved={(id) => {
              if (pickedAsset?.id === id) set("media", null);
            }} />
            {content && content.kind !== "text" && content.kind !== "color" ? (
              <Flex gap="5" wrap="wrap" align="center">
                <SegmentedControl aria-label="How it fills the frame" items={FIT_ITEMS} value={content.fit} onValueChange={(value) => set("media", { ...content, fit: value as "cover" | "contain" })} />
                {content.kind === "video" ? (
                  <Checkbox size="sm" checked={!content.muted} onCheckedChange={(checked) => set("media", { ...content, muted: !checked })}>
                    Keep its sound
                  </Checkbox>
                ) : null}
              </Flex>
            ) : null}
          </>
        ) : null}

        <Grid templateColumns={{ base: "1fr", sm: "minmax(0, 1fr) auto" }} gap="5" alignItems="end">
          <Field id="scene-name" label="Name">
            <Input id="scene-name" placeholder="Launch opener" value={draft.name} onChange={(event) => set("name", event.target.value.slice(0, 120))} />
          </Field>
          <Stack gap="1.5">
            <Text fontSize="13px" fontWeight="500">
              Plays as
            </Text>
            <SegmentedControl aria-label="Scene role" items={ROLE_ITEMS} value={draft.role} onValueChange={(value) => set("role", value as SceneTemplateRole)} />
          </Stack>
        </Grid>
        <Slider
          label={content?.kind === "video" ? "Plays the first" : "Duration"}
          showValueText
          min={durationMin}
          max={durationMax}
          step={0.5}
          value={duration}
          onValueChange={(value) => set("durationSec", Array.isArray(value) ? (value[0] ?? durationMin) : value)}
        />
        {draft.role === "inline" ? null : context.canManageDefaults ? (
          <Switch checked={draft.makeDefault} onCheckedChange={(checked) => set("makeDefault", checked)}>
            Use on every new clip
          </Switch>
        ) : context.defaultsNotice ? (
          <PlanLimitNotice message={context.defaultsNotice.message} upgrade={context.defaultsNotice.upgrade} />
        ) : null}
      </Stack>

      <Stack gap="2" position={{ md: "sticky" }} top="0">
        {content ? (
          <SceneThumb large content={content} mediaUrl={pickedAsset?.accessUrl ?? null} />
        ) : (
          <Flex aspectRatio={9 / 16} align="center" justify="center" borderRadius="l2" bg="bg.soft" color="fg.subtle" px="6" textAlign="center">
            <Text fontSize="13px">Pick or upload {draft.kind === "image" ? "an image" : "a video"}</Text>
          </Flex>
        )}
        <Flex justify="space-between" fontSize="12px" color="fg.subtle">
          <Text>{SCENE_ROLE_LABEL[draft.role]}</Text>
          <Text fontFamily="mono" fontVariantNumeric="tabular-nums">
            {formatSeconds(duration)}
          </Text>
        </Flex>
      </Stack>
    </Grid>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <Stack gap="1.5" minW="0">
      <chakra.label htmlFor={id} fontSize="13px" fontWeight="500">
        {label}
      </chakra.label>
      {children}
    </Stack>
  );
}

type PendingUpload = { id: string; choice: number };

/**
 * Counts the person's choices in the picker: a tile, a switch of kind, a
 * delete, a new upload. A finished upload picks itself only when it was the
 * last choice. Counting, not comparing values, so going back to the earlier
 * pick while the upload runs still wins over it.
 */
export class SceneChoiceClock {
  private count = 0;
  choose(): number {
    this.count += 1;
    return this.count;
  }
  isLatest(choice: number): boolean {
    return choice === this.count;
  }
}

/**
 * The brand's images or videos as small tiles, an Upload tile, and delete per
 * tile. An upload goes through the Asset Library engine, so the file lands in
 * the library and its progress shows here and in the tray. Once it is ready
 * it joins the brand's assets and is picked, but only while this picker is
 * still open for the same kit: closed meanwhile, nothing is selected anywhere.
 * Deleting refuses while a clip or a scene uses the file, and says where.
 */
function MediaPicker({ kind, context, selectedId, onPick, onRemoved }: { kind: SceneMediaKind; context: SceneDialogContext; selectedId: string | null; onPick: (asset: SceneAsset) => void; onRemoved: (id: string) => void }) {
  const { mutations, libraryMutations, invalidate } = useBrandApi();
  const { confirm, dialog } = useConfirm();
  const [problem, setProblem] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [awaiting, setAwaiting] = useState<PendingUpload | null>(null);
  const [choices] = useState(() => new SceneChoiceClock());
  // The choice each upload was started at, by task: it picks itself only if no choice came after its own.
  const startedAt = useRef(new Map<string, number>());
  const upload = useLibraryUpload(`${context.profileId}:${kind}`, (asset, event, isCurrent) => {
    const choice = startedAt.current.get(event.taskId);
    startedAt.current.delete(event.taskId);
    if (asset.kind !== "media" || choice === undefined) return;
    void attach(asset.row.id, choice, isCurrent);
  });
  const uploading = upload.busy;
  // Switching between Image and Video is a choice too.
  const shownKind = useRef(kind);
  if (shownKind.current !== kind) {
    shownKind.current = kind;
    choices.choose();
  }
  const lock = context.uploadLock ?? null;
  const { openUpgrade } = useUpgrade();
  // Uploads leave the picker without the entitlement; the file the scene already shows stays so it keeps showing.
  const assets = pickableAssets(context.assets.filter((asset) => asset.kind === kind && !asset.missing), lock === null, selectedId ? [selectedId] : []);
  const word = kind === "image" ? "image" : "video";

  // A validated upload is picked once the refreshed brand lists it, unless the
  // person made another choice meanwhile: the latest choice wins.
  useEffect(() => {
    if (!awaiting) return;
    if (!choices.isLatest(awaiting.choice)) {
      setAwaiting(null);
      return;
    }
    const arrived = context.assets.find((asset) => asset.id === awaiting.id);
    if (arrived) {
      setAwaiting(null);
      const refused = sceneAssetProblem(arrived);
      setProblem(refused);
      if (!refused) onPick(arrived);
    }
  }, [awaiting, context.assets, onPick, choices]);

  function choose(asset: SceneAsset) {
    choices.choose();
    const refused = sceneAssetProblem(asset);
    setProblem(refused);
    if (!refused) onPick(asset);
  }

  function send(file: File) {
    setProblem(null);
    const choice = choices.choose();
    for (const id of upload.start([file], { section: kind })) startedAt.current.set(id, choice);
  }

  /**
   * The ready file joins the brand's assets; the refreshed brand then lists it and it is picked. A picker that closed
   * or left this kind (even to come back) while the file was being added picks nothing.
   */
  async function attach(assetId: string, choice: number, isCurrent: () => boolean) {
    try {
      await mutations.setProfileMembership(context.profileId, { kind: "asset", resourceId: assetId, role: kind, position: context.assets.length });
      // An older upload still joins the brand, but never replaces a newer pending pick.
      if (isCurrent() && choices.isLatest(choice)) setAwaiting({ id: assetId, choice });
      await invalidate();
    } catch (error) {
      if (isKitLockedFailure(error)) reportSceneFailure(error, "The file could not be added.", () => void invalidate());
      else if (isCurrent()) setProblem(sceneFailureMessage(error, "It is in your Asset library, but could not be added to this brand."));
    }
  }

  async function remove(asset: SceneAsset) {
    const confirmed = await confirm({
      title: `Delete ${asset.title}?`,
      description: "It's removed from this brand and every other place it's listed. Clips and scenes that use it keep it, so they block the delete.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    choices.choose();
    setProblem(null);
    setDeleting(asset.id);
    try {
      await libraryMutations.deleteMedia({ id: asset.id, kind: "visual" });
      onRemoved(asset.id);
      await invalidate();
    } catch (error) {
      setProblem(`Couldn't delete ${asset.title}. ${sceneFailureMessage(error)}`);
    } finally {
      setDeleting(null);
    }
  }

  return (
    <Stack gap="2">
      <Grid templateColumns="repeat(auto-fill, minmax(72px, 1fr))" gap="2.5">
        {lock ? (
          lock.upgrade ? (
            <chakra.button
              type="button"
              aria-label={`Upload ${kind === "image" ? "an image" : "a video"} (plan upgrade needed)`}
              aria-haspopup="dialog"
              onClick={() => openUpgrade(lock.upgrade!)}
              display="flex"
              flexDirection="column"
              alignItems="center"
              justifyContent="center"
              gap="1"
              aspectRatio={9 / 16}
              borderRadius="l2"
              bg="bg.soft"
              color="fg.muted"
              fontSize="12px"
              fontWeight="500"
              cursor="pointer"
              transition="background 120ms ease"
              _hover={{ bg: "bg.softHover" }}
              _focusVisible={{ outline: "2px solid", outlineColor: "accent.solid", outlineOffset: "2px" }}
            >
              <Box color="upgrade.fg" display="inline-flex">
                <Gem size={16} aria-hidden />
              </Box>
              Upload
            </chakra.button>
          ) : null
        ) : (
        <chakra.label
          aria-label={`Upload ${kind === "image" ? "an image" : "a video"}`}
          position="relative"
          display="flex"
          flexDirection="column"
          alignItems="center"
          justifyContent="center"
          gap="1"
          aspectRatio={9 / 16}
          borderRadius="l2"
          bg="bg.soft"
          color="fg.muted"
          fontSize="12px"
          fontWeight="500"
          cursor={uploading ? "progress" : "pointer"}
          transition="background 120ms ease"
          _hover={{ bg: "bg.softHover" }}
          _focusWithin={{ outline: "2px solid", outlineColor: "border.focus", outlineOffset: "2px" }}
        >
          {uploading ? <Spinner size="sm" /> : <Plus size={16} />}
          <Text as="span" px="1" textAlign="center" lineClamp={2}>
            {uploading ? (upload.item?.phase === "checking" ? "Checking" : "Uploading") : "Upload"}
          </Text>
          <chakra.input
            type="file"
            accept={LIBRARY_ACCEPT[kind]}
            disabled={uploading}
            srOnly
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) send(file);
            }}
          />
        </chakra.label>
        )}
        {assets.map((asset) => {
          const selected = asset.id === selectedId;
          return (
            <Box key={asset.id} position="relative" className="group">
              <chakra.button
                type="button"
                aria-label={`Use ${asset.title}`}
                aria-pressed={selected}
                onClick={() => choose(asset)}
                display="block"
                w="full"
                aspectRatio={9 / 16}
                borderRadius="l2"
                overflow="hidden"
                bg="bg.soft"
                cursor="pointer"
                outline="2px solid"
                outlineColor={selected ? "accent.solid" : "transparent"}
                outlineOffset="2px"
                transition="outline-color 150ms ease"
                _focusVisible={{ outlineColor: "accent.solid" }}
              >
                {asset.accessUrl ? (
                  kind === "image" ? (
                    <Image src={asset.accessUrl} alt="" w="full" h="full" objectFit="cover" />
                  ) : (
                    <video src={`${asset.accessUrl}#t=0.1`} muted playsInline preload="metadata" aria-hidden style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                  )
                ) : null}
                {selected ? (
                  <Flex position="absolute" top="1" left="1" boxSize="5" align="center" justify="center" borderRadius="full" bg="accent.solid" color="accent.contrast">
                    <Check size={12} />
                  </Flex>
                ) : null}
              </chakra.button>
              {/* Deleting is the Asset Library's delete, which deletes uploads; a generated image is discarded with its generation. */}
              {isUploadedAsset(asset) ? (
                <IconButton
                  size="2xs"
                  variant="subtle"
                  aria-label={`Delete ${asset.title}`}
                  position="absolute"
                  top="1"
                  right="1"
                  loading={deleting === asset.id}
                  disabled={deleting !== null}
                  opacity={{ base: 1, md: 0 }}
                  _groupHover={{ opacity: 1 }}
                  _focusVisible={{ opacity: 1 }}
                  transition="opacity 120ms ease"
                  onClick={() => void remove(asset)}
                >
                  <Trash2 size={12} />
                </IconButton>
              ) : null}
            </Box>
          );
        })}
      </Grid>
      {problem ? (
        <Text fontSize="13px" color="danger.fg" role="alert">
          {problem}
        </Text>
      ) : upload.item ? (
        <LibraryUploadStatus upload={upload} />
      ) : lock && assets.length === 0 ? (
        <PlanLimitNotice message={lock.message} upgrade={lock.upgrade} />
      ) : assets.length === 0 ? (
        <Text fontSize="12.5px" color="fg.muted">
          {kind === "image" ? "PNG, JPG, WebP, SVG or GIF." : "MP4 or MOV. A scene plays up to its first 30 s."} The {word} is checked and added to your Asset library.
        </Text>
      ) : null}
      {dialog}
    </Stack>
  );
}

function uniqueColors(values: (string | null)[]) {
  return [...new Set(values.filter((value): value is string => Boolean(value)).map((value) => value.toUpperCase()))];
}

function SwatchPicker({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (value: string) => void }) {
  return (
    <Stack gap="2">
      <Text fontSize="13px" fontWeight="500">
        {label}
      </Text>
      <Flex role="radiogroup" aria-label={label} gap="2" wrap="wrap">
        {options.map((option) => {
          const selected = option === value.toUpperCase();
          return (
            <chakra.button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={`${label} ${option}`}
              boxSize="8"
              borderRadius="full"
              cursor="pointer"
              outline="2px solid"
              outlineColor={selected ? "accent.solid" : "transparent"}
              outlineOffset="2px"
              boxShadow={SWATCH_RING}
              transition="outline-color 120ms ease, transform 120ms ease"
              _hover={{ transform: "scale(1.08)" }}
              style={{ background: option }}
              onClick={() => onChange(option)}
            />
          );
        })}
      </Flex>
    </Stack>
  );
}
