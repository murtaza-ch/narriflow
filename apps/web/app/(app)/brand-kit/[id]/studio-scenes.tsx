"use client";

import { useEffect, useState } from "react";
import { Box, Flex, Grid, Menu, Portal, Stack, Text, chakra } from "@chakra-ui/react";
import { useMutation } from "@tanstack/react-query";
import { Gem, MoreVertical, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { planUpgradeHighlight, sceneTemplateDefinitionSchema } from "@narriflow/validators";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { useConfirm } from "@narriflow/ui/components/confirm-dialog";
import { Switch } from "@narriflow/ui/components/switch";
import { toaster } from "@narriflow/ui/components/toaster";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import { LockedButton, useUpgrade, type UpgradePrompt } from "../../_components/upgrade";
import { type BrandData, isKitLockedFailure, notifyBrandFailure, useBrandApi } from "../_components/brand-api";
import { Panel } from "../_components/brand-kit-ui";
import { uploadLockOf } from "../_components/upload-lock";
import { SCENE_ROLE_LABEL, formatSeconds, sceneFailureMessage, sceneSummary, type SceneAsset } from "../_components/scene-media";
import { SceneThumb } from "../_components/scene-thumb";
import { SceneDialog, mediaUrlOf, type SceneDialogContext, type SceneDialogTarget, type StudioScene } from "./scene-dialog";

type Detail = BrandData<"profileDetail">;
type SlotRole = "intro" | "outro";

/** The brand's scenes as the studio shows them; rows the client can't read are left out. */
export function studioScenes(detail: Detail): StudioScene[] {
  const { profile } = detail;
  return detail.scenes.flatMap((scene) => {
    const definition = sceneTemplateDefinitionSchema.safeParse(scene.definition);
    if (!definition.success || (scene.role !== "intro" && scene.role !== "inline" && scene.role !== "outro")) return [];
    const isDefault = profile.defaultIntroSceneTemplateId === scene.id || profile.defaultOutroSceneTemplateId === scene.id;
    return [{ id: scene.id, name: scene.name, role: scene.role, revision: scene.revision, definition: definition.data, isDefault }];
  });
}

/**
 * What sits in a slot: the role's default, else nothing (an empty "Add" slot).
 * Every other scene, including all of them on a plan without defaults, is
 * listed under More scenes.
 */
export function slotScene(scenes: readonly StudioScene[], role: SlotRole): StudioScene | null {
  return scenes.find((scene) => scene.role === role && scene.isDefault) ?? null;
}

/** The brand's assets a scene can show. */
export function sceneAssets(detail: Detail): SceneAsset[] {
  return detail.profile.assets.map((asset) => ({
    id: asset.id,
    title: asset.title,
    kind: asset.kind,
    fingerprint: asset.fingerprint,
    accessUrl: asset.accessUrl,
    durationSec: asset.durationSec ?? null,
    missing: asset.missing,
    provenance: asset.provenance,
  }));
}

interface SceneAccess {
  /** `brand.manage`: edit, delete and default switches. */
  canManage: boolean;
  /** The plan creates and edits scenes. */
  canCreate: boolean;
  createUpgrade: UpgradePrompt | null;
  createRequirement: string | null;
  canManageDefaults: boolean;
  defaultsUpgrade: UpgradePrompt | null;
  defaultsRequirement: string | null;
  /** The kit is over the plan's editable count: scenes can be deleted, but nothing is created, edited or switched. */
  locked: boolean;
}

/**
 * Intro and Outro as two named slots, each with the brand's default scene for
 * that role (playing) or an empty slot to add one, and "Use on every new clip"
 * beneath. Every other scene stays listed under More scenes.
 */
export function IntroOutroSection({ detail, kitLocked = false }: { detail: Detail; kitLocked?: boolean }) {
  const { profile, plan, access: detailAccess } = detail;
  const scenes = studioScenes(detail);
  const assets = sceneAssets(detail);
  const [target, setTarget] = useState<SceneDialogTarget | null>(null);
  const [opened, setOpened] = useState(0);

  const access: SceneAccess = {
    canManage: detailAccess.canManageBrand,
    locked: kitLocked,
    canCreate: plan.scenes === null && !kitLocked,
    createRequirement: plan.scenes?.message ?? null,
    createUpgrade: !kitLocked && plan.scenes?.requiredTier ? { tier: plan.scenes.requiredTier, headline: "Upgrade to save reusable scenes", highlight: planUpgradeHighlight(plan.scenes.requiredTier, "brand.scenes"), canManageBilling: detailAccess.canManageBilling } : null,
    canManageDefaults: plan.defaultScenes === null,
    defaultsRequirement: plan.defaultScenes?.message ?? null,
    defaultsUpgrade: plan.defaultScenes?.requiredTier ? { tier: plan.defaultScenes.requiredTier, headline: "Upgrade to set default intros and outros", highlight: planUpgradeHighlight(plan.defaultScenes.requiredTier, "brand.defaultScenes"), canManageBilling: detailAccess.canManageBilling } : null,
  };
  const uploadLock = uploadLockOf(plan.customFonts, "Upgrade to upload images and video", detailAccess.canManageBilling);
  // A new text card starts in the brand font; a font is an upload, so without the entitlement it starts in the system face.
  const activeFont = uploadLock ? null : (profile.fonts.find((font) => !font.missing) ?? null);
  const context: SceneDialogContext = {
    profileId: profile.id,
    scenes,
    assets,
    colors: profile.identity,
    font: activeFont ? { id: activeFont.id, family: activeFont.family, fingerprint: activeFont.fingerprint } : null,
    canManageDefaults: access.canManageDefaults,
    defaultsNotice: access.defaultsRequirement && access.defaultsUpgrade ? { message: access.defaultsRequirement, upgrade: access.defaultsUpgrade } : null,
    uploadLock,
  };
  // A kit that locks while the editor is open closes it for good, so it can't reopen by itself on a later unlock.
  useEffect(() => {
    if (access.locked) setTarget(null);
  }, [access.locked]);
  const open = (next: SceneDialogTarget) => {
    setOpened((count) => count + 1);
    setTarget(next);
  };

  const intro = slotScene(scenes, "intro");
  const outro = slotScene(scenes, "outro");
  const more = scenes.filter((scene) => scene.id !== intro?.id && scene.id !== outro?.id);
  const newScene = access.canManage && access.canCreate ? (
    <Button size="sm" variant="subtle" onClick={() => open({ mode: "new" })}>
      <Plus size={14} /> New scene
    </Button>
  ) : null;

  return (
    <Panel title="Intro & outro" count={scenes.length} action={newScene}>
      {access.canManage && !access.canCreate && !access.createUpgrade && access.createRequirement ? <PlanLimitNotice message={access.createRequirement} upgrade={null} /> : null}
      <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} gap="3">
        {(["intro", "outro"] as const).map((role) => (
          <SceneSlot key={role} role={role} scene={role === "intro" ? intro : outro} scenes={scenes} assets={assets} profileId={profile.id} access={access} onOpen={open} />
        ))}
      </Grid>
      {more.length > 0 ? (
        <Stack gap="2.5">
          <Text fontSize="13px" fontWeight="500" color="fg.muted">
            More scenes
          </Text>
          <Grid templateColumns="repeat(auto-fill, minmax(76px, 1fr))" gap="3" rowGap="4">
            {more.map((scene) => (
              <MoreSceneTile key={scene.id} scene={scene} assets={assets} profileId={profile.id} access={access} onOpen={open} />
            ))}
          </Grid>
        </Stack>
      ) : null}
      {/* A kit that locks while the editor is open (its refusal re-reads the detail) closes the editor; the toast says why. */}
      {target && !access.locked ? <SceneDialog key={opened} target={target} context={context} onClosed={() => setTarget(null)} /> : null}
    </Panel>
  );
}

function useSceneWrite() {
  const { mutations, invalidate } = useBrandApi();
  const { confirm, dialog } = useConfirm();
  const write = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: () => invalidate(),
    onError: (error) =>
      isKitLockedFailure(error)
        ? notifyBrandFailure(error, "Couldn't change the scene", () => void invalidate())
        : toaster.create({ type: "error", title: "Couldn't change the scene", description: sceneFailureMessage(error) }),
  });
  async function remove(profileId: string, scene: StudioScene) {
    const confirmed = await confirm({ title: `Delete ${scene.name}?`, description: "Clips that already use it keep their copy.", confirmLabel: "Delete", destructive: true });
    if (confirmed) write.mutate(() => mutations.deleteScene(profileId, scene.id, { expectedRevision: scene.revision }));
  }
  const setDefault = (profileId: string, scene: StudioScene, on: boolean) => write.mutate(() => mutations.updateScene(profileId, scene.id, { expectedRevision: scene.revision, makeDefault: on }));
  return { busy: write.isPending, remove, setDefault, dialog };
}

function SceneSlot({ role, scene, scenes, assets, profileId, access, onOpen }: { role: SlotRole; scene: StudioScene | null; scenes: StudioScene[]; assets: SceneAsset[]; profileId: string; access: SceneAccess; onOpen: (target: SceneDialogTarget) => void }) {
  const label = SCENE_ROLE_LABEL[role];
  const { busy, remove, setDefault, dialog } = useSceneWrite();
  const { openUpgrade } = useUpgrade();

  if (!scene) {
    if (!access.canManage || access.locked) {
      return (
        <Flex align="center" gap="3" p="3" borderRadius="l2" bg="bg.soft" minH="20">
          <Text fontSize="13px" color="fg.muted">
            No {role}
          </Text>
        </Flex>
      );
    }
    // A slot is the role's default: below the plan with defaults it offers that upgrade, in place.
    if (!access.canManageDefaults) {
      return (
        <Stack gap="0" p="3" borderRadius="l2" bg="bg.soft" minH="20" justify="center">
          <Text fontSize="14px" fontWeight="500">
            {label}
          </Text>
          <PlanLimitNotice message={access.defaultsRequirement ?? `A default ${role} isn't on your plan.`} upgrade={access.defaultsUpgrade} canManageBilling={access.defaultsUpgrade?.canManageBilling} />
        </Stack>
      );
    }
    const add = access.canCreate ? () => onOpen({ mode: "slot", role }) : access.createUpgrade ? () => openUpgrade(access.createUpgrade!) : null;
    if (!add) return null;
    return (
      <chakra.button
        type="button"
        onClick={add}
        aria-haspopup="dialog"
        display="flex"
        alignItems="center"
        gap="3"
        p="3"
        minH="20"
        borderRadius="l2"
        bg="bg.soft"
        textAlign="left"
        cursor="pointer"
        transition="background 150ms ease"
        _hover={{ bg: "bg.softHover" }}
        _focusVisible={{ outline: "2px solid", outlineColor: "accent.solid", outlineOffset: "2px" }}
      >
        <Flex boxSize="9" flexShrink={0} align="center" justify="center" borderRadius="full" bg="bg.subtle" color="fg.muted">
          <Plus size={16} />
        </Flex>
        <Stack gap="0" minW="0">
          <Text fontSize="14px" fontWeight="500">
            Add {role}
          </Text>
          <Text fontSize="12.5px" color="fg.muted">
            {role === "intro" ? "Opens each clip" : "Closes each clip"}
          </Text>
        </Stack>
        {!access.canCreate ? (
          <Box ms="auto" color="upgrade.fg" display="inline-flex">
            <Gem size={13} aria-hidden />
          </Box>
        ) : null}
      </chakra.button>
    );
  }

  const others = scenes.filter((other) => other.role === role && other.id !== scene.id);
  const canChoose = access.canManageDefaults && others.length > 0;
  return (
    <Stack gap="3" p="3" borderRadius="l2" bg="bg.soft" minW="0">
      <Flex gap="3" minW="0">
        <Box w="16" flexShrink={0}>
          <SceneThumb content={scene.definition.content} mediaUrl={mediaUrlOf(scene.definition, assets)} />
        </Box>
        <Stack gap="0.5" minW="0" flex="1">
          {/* The role only when the name doesn't already say it ("Intro" over "Intro" reads twice). */}
          {scene.name.trim().toLowerCase() === label.toLowerCase() ? null : (
            <Text fontSize="12px" color="fg.muted">
              {label}
            </Text>
          )}
          <Text fontSize="14px" fontWeight="500" truncate>
            {scene.name}
          </Text>
          <Text fontSize="12px" color="fg.subtle">
            {sceneSummary(scene.definition)}
          </Text>
          {access.canManage ? (
            <Flex gap="1" mt="auto" pt="2" align="center">
              {access.canCreate ? (
                <>
                  <Button size="xs" variant="subtle" disabled={busy} onClick={() => onOpen({ mode: "slot", role })}>
                    {canChoose ? "Change" : `New ${role}`}
                  </Button>
                  <IconButton size="xs" variant="ghost" aria-label={`Edit ${scene.name}`} disabled={busy} onClick={() => onOpen({ mode: "edit", scene })}>
                    <Pencil size={13} />
                  </IconButton>
                </>
              ) : access.createUpgrade ? (
                <LockedButton size="xs" variant="subtle" prompt={access.createUpgrade}>
                  Edit
                </LockedButton>
              ) : null}
              <IconButton size="xs" variant="ghost" aria-label={`Delete ${scene.name}`} disabled={busy} onClick={() => void remove(profileId, scene)}>
                <Trash2 size={13} />
              </IconButton>
            </Flex>
          ) : null}
        </Stack>
      </Flex>
      {access.canManage ? (
        <Stack gap="0">
          {/* Turning a default off is cleanup, allowed on every plan. */}
          <Switch checked={scene.isDefault} disabled={busy || access.locked} onCheckedChange={(on) => setDefault(profileId, scene, on)}>
            Use on every new clip
          </Switch>
          {/* A default kept from a higher plan: new clips don't get it on this one. */}
          {access.canManageDefaults ? null : <PlanLimitNotice message="Not applied on your plan." upgrade={access.defaultsUpgrade} canManageBilling={access.defaultsUpgrade?.canManageBilling} />}
        </Stack>
      ) : (
        <Text fontSize="12.5px" color="fg.muted">
          {access.canManageDefaults ? "Used on every new clip" : "Not applied on your plan"}
        </Text>
      )}
      {dialog}
    </Stack>
  );
}

function MoreSceneTile({ scene, assets, profileId, access, onOpen }: { scene: StudioScene; assets: SceneAsset[]; profileId: string; access: SceneAccess; onOpen: (target: SceneDialogTarget) => void }) {
  const { busy, remove, setDefault, dialog } = useSceneWrite();
  const { openUpgrade } = useUpgrade();
  const slotRole = scene.role === "inline" ? null : scene.role;
  const actions = access.canManage
    ? [
        access.canCreate ? (
          <Menu.Item key="edit" value="edit" onClick={() => onOpen({ mode: "edit", scene })}>
            <Pencil size={14} /> Edit
          </Menu.Item>
        ) : null,
        slotRole && access.locked ? null : slotRole && access.canManageDefaults ? (
          <Menu.Item key="default" value="default" onClick={() => setDefault(profileId, scene, true)}>
            <Star size={14} /> Use as the {slotRole}
          </Menu.Item>
        ) : slotRole && access.defaultsUpgrade ? (
          <Menu.Item key="default" value="default" onClick={() => openUpgrade(access.defaultsUpgrade!)}>
            <Star size={14} /> Use as the {slotRole}
            <Box as="span" ms="auto" color="upgrade.fg" display="inline-flex">
              <Gem size={12} aria-hidden />
            </Box>
          </Menu.Item>
        ) : null,
        <Menu.Item key="delete" value="delete" color="danger.fg" onClick={() => void remove(profileId, scene)}>
          <Trash2 size={14} /> Delete
        </Menu.Item>,
      ].filter(Boolean)
    : [];
  return (
    <Stack gap="1.5" minW="0">
      <SceneThumb content={scene.definition.content} mediaUrl={mediaUrlOf(scene.definition, assets)} />
      <Flex align="flex-start" justify="space-between" gap="1" minW="0">
        <Stack gap="0" minW="0">
          <Text fontSize="12.5px" fontWeight="500" truncate>
            {scene.name}
          </Text>
          <Text fontSize="11.5px" color="fg.muted" truncate>
            {SCENE_ROLE_LABEL[scene.role]} · {formatSeconds(scene.definition.durationSec)}
          </Text>
        </Stack>
        {actions.length > 0 ? (
          <Menu.Root positioning={{ placement: "bottom-end", gutter: 4 }}>
            <Menu.Trigger asChild>
              <IconButton size="xs" variant="ghost" aria-label={`Actions for ${scene.name}`} disabled={busy}>
                <MoreVertical size={14} />
              </IconButton>
            </Menu.Trigger>
            <Portal>
              <Menu.Positioner>
                <Menu.Content>{actions}</Menu.Content>
              </Menu.Positioner>
            </Portal>
          </Menu.Root>
        ) : null}
      </Flex>
      {dialog}
    </Stack>
  );
}
