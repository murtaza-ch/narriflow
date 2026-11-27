"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Box, Flex, Grid, Image, Stack, Text, chakra } from "@chakra-ui/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AudioLines, ChevronDown, LayoutTemplate } from "lucide-react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import {
  DEFAULT_BRAND_TITLE,
  DEFAULT_CAPTION_PRESET,
  brandTitleOrDefault,
  planUpgradeHighlight,
  sceneTemplateDefinitionSchema,
  type BrandTitle,
  type CaptionPreset,
  type LogoPosition,
} from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { EmptyState } from "@narriflow/ui/components/empty-state";
import { toaster } from "@narriflow/ui/components/toaster";
import { useMediaQuery } from "@/lib/use-media-query";
import { LockedButton, type UpgradePrompt } from "../../_components/upgrade";
import { useWorkspaceBootstrap } from "../../_components/usage";
import { captionBackdropSrc, captionStyleBackdrop } from "../../_shared/caption-preset-backdrops";
import { AccessNote } from "../../settings/_components/access-note";
import { type BrandData, BrandLoadFailure, failureMessage, useBrandApi } from "../_components/brand-api";
import { BrandApiProvider, useBrandScope } from "../_components/brand-api-provider";
import { BrandLookPreview, type PreviewFixes, type PreviewLook } from "../_components/brand-look-preview";
import { Panel, TabToolbar, plural } from "../_components/brand-kit-ui";
import { ProfileAudioList } from "../_components/profile-audio-list";
import { ProfileAudioPicker } from "../_components/profile-audio-picker";
import { ProfileColorsPanel, ProfileEditorProvider, ProfilePublishingPanel, ProfileVoicePanel, useProfileEditor, type ProfileEditAccess } from "../_components/profile-editor";
import { ProfileFontRoles } from "../_components/profile-font-roles";
import { ProfileLogoPanel } from "../_components/profile-logo";
import { StyleAdder } from "../_components/profile-membership";
import { ProfileStyleGrid } from "../_components/profile-styles";
import BrandProfileLoading from "./loading";
import { SceneTemplateManager, type SceneTemplateCard } from "./scene-template-manager";
import { StudioHeader } from "./studio-header";
import { StudioChips, StudioRail, scrollToStudioSection, useCurrentStudioSection } from "./studio-rail";
import { studioSectionElementId, studioSectionFromParam, studioSectionsDone, type StudioSectionId } from "./studio-sections";

/** Wide enough for the section rail beside the sections and the preview (the app sidebar takes 256 px). */
export const STUDIO_RAIL_QUERY = "(min-width: 1440px)";
/** Wide enough for the sticky preview column; below it the preview is a strip above the sections. */
export const STUDIO_PREVIEW_QUERY = "(min-width: 1280px)";

/** One brand: its studio page, read as one aggregate. */
export function BrandProfileScreen() {
  const scope = useBrandScope();
  const { id: profileId } = useParams<{ id: string }>();
  if (!scope) return <BrandProfileLoading />;
  return (
    <BrandApiProvider key={scope.workspaceId} scope={scope}>
      <BrandProfileContent profileId={profileId} />
    </BrandApiProvider>
  );
}

function BrandProfileContent({ profileId }: { profileId: string }) {
  const { queries, scope } = useBrandApi();
  const detailQuery = useQuery(queries.profileDetail(profileId));
  const bootstrap = useWorkspaceBootstrap(scope);

  // A failed refetch keeps the last profile on screen; only a first load can fail the page.
  if (!detailQuery.data && detailQuery.isError) {
    return <BrandLoadFailure what="This brand" error={detailQuery.error} onRetry={() => void detailQuery.refetch()} />;
  }
  if (bootstrap.isError && !bootstrap.data) {
    return <BrandLoadFailure what="This brand" error={bootstrap.error} onRetry={() => void bootstrap.refetch()} />;
  }
  if (!detailQuery.data || !bootstrap.data) return <BrandProfileLoading />;
  const { profile } = detailQuery.data;
  return (
    <ProfileEditorProvider profileId={profile.id} revision={profile.revision} identity={profile.identity} logoUrl={profile.logoUrl}>
      <BrandStudio detail={detailQuery.data} workspace={bootstrap.data.workspace} />
    </ProfileEditorProvider>
  );
}

type Detail = BrandData<"profileDetail">;
type Profile = Detail["profile"];
type Workspace = NonNullable<ReturnType<typeof useWorkspaceBootstrap>["data"]>["workspace"];

/**
 * The brand studio: header, the section rail, one column of sections and the
 * live preview. Profile fields save as they change; the look shown is the
 * brand's default, and a Fix in the preview edits a draft of it that is saved
 * explicitly, since one look can be the default of live automation.
 */
export function BrandStudio({ detail, workspace }: { detail: Detail; workspace: Workspace }) {
  const params = useSearchParams();
  const editor = useProfileEditor();
  const { mutations, invalidate } = useBrandApi();
  const { profile, isDefault, access, plan, usage, replacements } = detail;
  const { canManageBrand, canManageBilling, canAttach } = access;
  const highlightId = params.get("template") ?? undefined;
  const showRail = useMediaQuery(STUDIO_RAIL_QUERY);
  const showPreviewColumn = useMediaQuery(STUDIO_PREVIEW_QUERY);
  const current = useCurrentStudioSection();

  // `?section=` (new or old names) scrolls there once the page is drawn.
  const requested = studioSectionFromParam(params.get("section"));
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the section the page opened with.
  useEffect(() => {
    if (requested) scrollToStudioSection(requested, "auto");
  }, []);

  const attachUpgrade: UpgradePrompt | null = canManageBrand && plan.profiles?.requiredTier
    ? { tier: plan.profiles.requiredTier, headline: "Upgrade to build your brand kit", highlight: planUpgradeHighlight(plan.profiles.requiredTier, "brandProfiles"), canManageBilling }
    : null;
  const editAccess: ProfileEditAccess = canAttach ? { mode: "edit" } : attachUpgrade ? { mode: "locked", upgrade: attachUpgrade } : { mode: "read" };

  // The default look and its unsaved draft.
  const templates = detail.styles.templates;
  const defaultLook = [...templates.mine, ...templates.builtIns].find((template) => template.id === profile.defaultTemplateId) ?? null;
  const lookKey = defaultLook ? `${defaultLook.id}:${defaultLook.updatedAt}` : "none";
  const savedLook: PreviewLook = defaultLook
    ? { preset: defaultLook.captionPreset, title: brandTitleOrDefault(defaultLook.title), seed: defaultLook.name }
    : { preset: DEFAULT_CAPTION_PRESET, title: DEFAULT_BRAND_TITLE, seed: profile.name };
  const [draft, setDraft] = useState<{ key: string; preset: CaptionPreset; title: BrandTitle } | null>(null);
  const lookDirty = draft !== null && draft.key === lookKey;
  const look: PreviewLook = lookDirty ? { ...savedLook, preset: draft.preset, title: draft.title } : savedLook;
  const canEditLook = canAttach && defaultLook !== null && !defaultLook.isBuiltIn;
  const saveLook = useMutation({
    mutationFn: () => mutations.updateTemplate(defaultLook!.id, { captionPreset: look.preset, title: look.title }),
    onSuccess: async () => {
      setDraft(null);
      await invalidate();
    },
    onError: (error) => toaster.create({ type: "error", title: "Could not save the look", description: failureMessage(error) }),
  });

  const fixes: PreviewFixes = {
    ...(canEditLook
      ? {
          captions: (positionY: number) => setDraft({ key: lookKey, preset: { ...look.preset, positionY }, title: look.title }),
          title: (positionY: number) => setDraft({ key: lookKey, preset: look.preset, title: { ...look.title, positionY } }),
        }
      : {}),
    ...(editAccess.mode === "edit" && editor.identity.logo
      ? { logo: (position: LogoPosition) => void editor.editIdentity((identity) => (identity.logo ? { ...identity, logo: { ...identity.logo, position } } : identity)) }
      : {}),
  };
  const lookBar = lookDirty ? (
    <Flex w="full" align="center" gap="2" px="3" py="2" borderRadius="l2" bg="bg.subtle" fontSize="13px">
      <Text flex="1" minW="0" color="fg.muted" truncate>
        {defaultLook?.name} changed
      </Text>
      <Button size="xs" variant="ghost" disabled={saveLook.isPending} onClick={() => setDraft(null)}>
        Reset
      </Button>
      <Button size="xs" loading={saveLook.isPending} onClick={() => saveLook.mutate()}>
        Save look
      </Button>
    </Flex>
  ) : null;
  const preview = <BrandLookPreview look={look} logo={editor.logo} fixes={fixes} footer={lookBar} />;

  const done = studioSectionsDone({
    hasLogo: editor.identity.logo !== null,
    defaultLook: defaultLook ? { title: defaultLook.title } : null,
    defaultIntroSceneTemplateId: profile.defaultIntroSceneTemplateId,
    defaultOutroSceneTemplateId: profile.defaultOutroSceneTemplateId,
    audio: profile.audio,
    fonts: profile.fonts,
    voice: profile.voice,
  });

  return (
    <Stack gap={{ base: "4", md: "6" }}>
      <Box animation="fade-up" animationFillMode="backwards">
        <StudioHeader
          profile={profile}
          isDefault={isDefault}
          canRename={canAttach}
          canMakeDefault={canAttach}
          canDelete={canManageBrand}
          usage={usage ?? { isDefault, recipes: [] }}
          replacements={replacements}
        />
        <AccessNote access={workspace} capability="brand.manage" action="change this brand" mt="4" />
      </Box>

      {showRail ? null : <StudioChips done={done} current={current} />}

      <Grid
        templateColumns={showRail ? "168px minmax(0, 1fr) 300px" : showPreviewColumn ? "minmax(0, 1fr) 300px" : "minmax(0, 1fr)"}
        gap={showPreviewColumn ? "8" : "5"}
        alignItems="start"
        animation="fade-up"
        animationFillMode="backwards"
        style={{ animationDelay: "60ms" }}
      >
        {showRail ? <StudioRail done={done} current={current} /> : null}
        {showPreviewColumn ? null : <PreviewStrip look={look}>{preview}</PreviewStrip>}
        <Stack gap="5" minW="0">
          <StudioSection id="logo">
            <ProfileLogoPanel access={editAccess} canClear={canManageBrand} />
          </StudioSection>
          <StudioSection id="colors">
            <ProfileColorsPanel name={profile.name} access={editAccess} />
          </StudioSection>
          <StudioSection id="looks">
            <Panel title="Looks">
              <StylesSection detail={detail} highlightId={highlightId} attachUpgrade={attachUpgrade} />
            </Panel>
          </StudioSection>
          <StudioSection id="title">
            <TitleSection look={defaultLook} />
          </StudioSection>
          <StudioSection id="intro-outro">
            <Panel title="Intro & outro">
              <ScenesSection detail={detail} />
            </Panel>
          </StudioSection>
          <StudioSection id="music">
            <Panel title="Music">
              <AudioSection profile={profile} canRemove={canManageBrand} canAttach={canAttach} attachUpgrade={attachUpgrade} />
            </Panel>
          </StudioSection>
          <StudioSection id="fonts">
            <FontsSection detail={detail} />
          </StudioSection>
          <StudioSection id="voice">
            <ProfileVoicePanel voice={profile.voice} access={editAccess} />
          </StudioSection>
          <StudioSection id="publishing">
            <PublishingSection detail={detail} access={editAccess} />
          </StudioSection>
        </Stack>
        {showPreviewColumn ? (
          <Box position="sticky" top="6" minW="0">
            {preview}
          </Box>
        ) : null}
      </Grid>
    </Stack>
  );
}

/** A section's anchor: the rail scrolls here, clear of the sticky chip row. */
function StudioSection({ id, children }: { id: StudioSectionId; children: ReactNode }) {
  return (
    <Box id={studioSectionElementId(id)} scrollMarginTop={{ base: "112px", lg: "72px" }}>
      {children}
    </Box>
  );
}

/** Narrow screens: the preview as a short strip above the sections; a tap opens it in place. */
function PreviewStrip({ look, children }: { look: PreviewLook; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Box bg="bg.subtle" borderRadius="l3" overflow="hidden">
      <chakra.button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        display="flex"
        alignItems="center"
        gap="3"
        w="full"
        p="2.5"
        pe="4"
        textAlign="left"
        cursor="pointer"
        _focusVisible={{ outline: "2px solid", outlineColor: "border.focus", outlineOffset: "-2px" }}
      >
        <Box w="9" aspectRatio={9 / 16} borderRadius="6px" overflow="hidden" flexShrink={0} bg="studio.subtle">
          <Image src={captionBackdropSrc(captionStyleBackdrop(look.preset, look.seed))} alt="" w="full" h="full" objectFit="cover" />
        </Box>
        <Text flex="1" fontSize="14px" fontWeight="500">
          Preview
        </Text>
        <Box color="fg.muted" transition="transform 180ms ease" transform={open ? "rotate(180deg)" : undefined}>
          <ChevronDown size={16} />
        </Box>
      </chakra.button>
      {open ? (
        <Box px="4" pb="5" pt="1">
          {children}
        </Box>
      ) : null}
    </Box>
  );
}

/** The default look's title, found here; its controls stay in the look's editor until the look editor moves into the studio. */
function TitleSection({ look }: { look: Detail["styles"]["templates"]["mine"][number] | null }) {
  if (!look) {
    return (
      <Panel title="Title">
        <Text fontSize="13px" color="fg.muted">
          The title comes with a look. Make a look the default to set it.
        </Text>
      </Panel>
    );
  }
  const title = brandTitleOrDefault(look.title);
  const where = title.positionY <= 25 ? "top" : title.positionY >= 70 ? "bottom" : "middle";
  return (
    <Panel
      title="Title"
      action={
        look.isBuiltIn ? null : (
          <Button asChild size="sm" variant="subtle">
            <Link href={`/brand-kit/styles/${look.id}`}>Edit title</Link>
          </Button>
        )
      }
    >
      <Text fontSize="13px" color="fg.muted">
        {title.enabled
          ? `New clips open with their AI title at the ${where}, ${title.durationSec === null ? "for the whole clip" : `for ${title.durationSec} s`}.`
          : "New clips open without a title."}
      </Text>
    </Panel>
  );
}

function FontsSection({ detail }: { detail: Detail }) {
  const { profile, plan } = detail;
  const fontRequirement = plan.customFonts;
  return (
    <ProfileFontRoles
      profileId={profile.id}
      memberships={profile.fonts}
      fonts={detail.fonts}
      canManage={detail.access.canManageBrand}
      requirement={fontRequirement?.message ?? null}
      upgrade={fontRequirement?.requiredTier ? { tier: fontRequirement.requiredTier, headline: "Upgrade to use custom fonts", canManageBilling: detail.access.canManageBilling } : null}
    />
  );
}

function PublishingSection({ detail, access }: { detail: Detail; access: ProfileEditAccess }) {
  // Approval rules are a plan feature (brand-profile.service.ts); below it the panel explains the upgrade.
  const requirement = detail.plan.governance;
  const governance = requirement
    ? {
        message: requirement.message,
        upgrade: requirement.requiredTier
          ? { tier: requirement.requiredTier, headline: "Upgrade to require approval before publishing", highlight: planUpgradeHighlight(requirement.requiredTier, "brand.governance"), canManageBilling: detail.access.canManageBilling }
          : null,
      }
    : null;
  return <ProfilePublishingPanel approvalRule={detail.profile.approvalRule} access={access} governance={governance} />;
}

function StylesSection({ detail, highlightId, attachUpgrade }: { detail: Detail; highlightId?: string; attachUpgrade: UpgradePrompt | null }) {
  const { profile, access } = detail;
  const { canManageBrand: canManage, canAttach, canManageBilling } = access;
  const { templates, available, createRequirement } = detail.styles;
  // Same gate as the Brand kit page's "New style".
  const createUpgrade: UpgradePrompt | null = createRequirement?.requiredTier
    ? { tier: createRequirement.requiredTier, headline: "Upgrade to save your own caption styles", highlight: planUpgradeHighlight(createRequirement.requiredTier, "brandTemplates"), canManageBilling }
    : null;
  const presets = new Map<string, CaptionPreset>([...templates.builtIns, ...templates.mine].map((template) => [template.id, template.captionPreset]));
  const nextPosition = profile.templates.reduce((max, template) => Math.max(max, template.position + 1), 0);
  const createHref = canManage && createRequirement === null ? "/brand-kit/styles/new" : undefined;
  const canAdd = canAttach && (available.length > 0 || createHref);
  const lockedCreate = canAttach && available.length === 0 && !createHref && createUpgrade
    ? <LockedButton prompt={createUpgrade}>Create a style</LockedButton>
    : null;
  const lockedAttach = attachUpgrade ? <LockedButton prompt={attachUpgrade}>Add style</LockedButton> : null;
  const defaultStyle = profile.templates.find((template) => template.id === profile.defaultTemplateId);

  if (profile.templates.length === 0) {
    return (
      <EmptyState
        icon={<LayoutTemplate size={18} />}
        title="No caption styles yet"
        description={canAttach && available.length === 0 && !createHref && createRequirement ? createRequirement.message : "Add a caption style to this profile. New projects with this profile use its default style."}
        action={canAdd ? <StyleAdder variant="button" profileId={profile.id} styles={available} nextPosition={nextPosition} createHref={createHref} /> : lockedCreate ?? lockedAttach ?? undefined}
      />
    );
  }
  return (
    <Stack gap="5">
      <TabToolbar
        summary={defaultStyle ? `${plural(profile.templates.length, "style")} · new projects use ${defaultStyle.name}` : `${plural(profile.templates.length, "style")} · no default yet${canAttach ? ". Make one the default from its menu so new projects start with it." : ""}`}
        action={canAdd ? null : lockedCreate ?? lockedAttach}
      />
      <ProfileStyleGrid
        profileId={profile.id}
        styles={profile.templates.map((template) => ({ id: template.id, name: template.name, preset: presets.get(template.id) ?? null }))}
        defaultId={profile.defaultTemplateId}
        highlightId={highlightId}
        canSetDefault={canAttach}
        canRemove={canManage}
        adder={canAdd ? <StyleAdder profileId={profile.id} styles={available} nextPosition={nextPosition} createHref={createHref} /> : null}
      />
    </Stack>
  );
}

function ScenesSection({ detail }: { detail: Detail }) {
  const { profile, plan } = detail;
  const sceneCards: SceneTemplateCard[] = detail.scenes.flatMap((scene) => {
    const definition = sceneTemplateDefinitionSchema.safeParse(scene.definition);
    if (!definition.success || (scene.role !== "intro" && scene.role !== "inline" && scene.role !== "outro")) return [];
    return [{ id: scene.id, name: scene.name, role: scene.role, revision: scene.revision, fingerprint: scene.fingerprint, definition: definition.data, isDefault: profile.defaultIntroSceneTemplateId === scene.id || profile.defaultOutroSceneTemplateId === scene.id }];
  });
  const scenesRequirement = plan.scenes;
  const defaultsRequirement = plan.defaultScenes;
  const createUpgrade: UpgradePrompt | null = scenesRequirement?.requiredTier
    ? { tier: scenesRequirement.requiredTier, headline: "Upgrade to save reusable scenes", highlight: planUpgradeHighlight(scenesRequirement.requiredTier, "brand.scenes") }
    : null;
  const defaultsUpgrade: UpgradePrompt | null = defaultsRequirement?.requiredTier
    ? { tier: defaultsRequirement.requiredTier, headline: "Upgrade to set default intros and outros", highlight: planUpgradeHighlight(defaultsRequirement.requiredTier, "brand.defaultScenes") }
    : null;
  return (
    <SceneTemplateManager
      profileId={profile.id}
      scenes={sceneCards}
      fonts={profile.fonts.map((font) => ({ id: font.id, family: font.family, fingerprint: font.fingerprint, missing: font.missing }))}
      colors={profile.identity}
      canManage={detail.access.canManageBrand}
      canManageDefaults={defaultsRequirement === null}
      createRequirement={scenesRequirement?.message ?? null}
      createUpgrade={createUpgrade}
      defaultsRequirement={defaultsRequirement?.message ?? null}
      defaultsUpgrade={defaultsUpgrade}
    />
  );
}

function AudioSection({ profile, canRemove, canAttach, attachUpgrade }: { profile: Profile; canRemove: boolean; canAttach: boolean; attachUpgrade: UpgradePrompt | null }) {
  const picker = canAttach
    ? <ProfileAudioPicker profileId={profile.id} attachedIds={profile.audio.map((audio) => audio.id)} nextPosition={profile.audio.reduce((max, audio) => Math.max(max, audio.position + 1), 0)} />
    : attachUpgrade
      ? <LockedButton prompt={attachUpgrade}>Add audio</LockedButton>
      : null;
  // The picker keeps one place in the tree, so its dialog stays open while the first tracks arrive.
  return (
    <Stack gap="5">
      <TabToolbar summary={profile.audio.length ? `${plural(profile.audio.length, "track")} · new clips start with the first music track` : "Music and sound effects for this brand"} action={picker} />
      {profile.audio.length === 0 ? (
        <EmptyState icon={<AudioLines size={18} />} title="No brand audio yet" description="Add music or sound effects. New clips with this profile start with its first music track." />
      ) : (
        <ProfileAudioList profileId={profile.id} audio={profile.audio} canRemove={canRemove} />
      )}
    </Stack>
  );
}
