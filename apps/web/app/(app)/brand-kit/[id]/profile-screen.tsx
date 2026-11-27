"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Box, Grid, Image, Stack, Text, chakra } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { AudioLines, ChevronDown } from "lucide-react";
import { useParams, useSearchParams } from "next/navigation";
import { brandTitleOrDefault, planUpgradeHighlight, sceneTemplateDefinitionSchema, type LogoPosition } from "@narriflow/validators";
import { EmptyState } from "@narriflow/ui/components/empty-state";
import { useMediaQuery } from "@/lib/use-media-query";
import { LockedButton, type UpgradePrompt } from "../../_components/upgrade";
import { useWorkspaceBootstrap } from "../../_components/usage";
import { captionBackdropSrc, captionStyleBackdrop } from "../../_shared/caption-preset-backdrops";
import { AccessNote } from "../../settings/_components/access-note";
import { type BrandData, BrandLoadFailure, useBrandApi } from "../_components/brand-api";
import { BrandApiProvider, useBrandScope } from "../_components/brand-api-provider";
import { BrandLookPreview, type PreviewFixes, type PreviewLook } from "../_components/brand-look-preview";
import { Panel, TabToolbar, plural } from "../_components/brand-kit-ui";
import { ProfileAudioList } from "../_components/profile-audio-list";
import { ProfileAudioPicker } from "../_components/profile-audio-picker";
import { ProfileColorsPanel, ProfileEditorProvider, ProfilePublishingPanel, ProfileVoicePanel, useProfileEditor, type ProfileEditAccess } from "../_components/profile-editor";
import { ProfileFontRoles } from "../_components/profile-font-roles";
import { ProfileLogoPanel } from "../_components/profile-logo";
import BrandProfileLoading from "./loading";
import { SceneTemplateManager, type SceneTemplateCard } from "./scene-template-manager";
import { StudioHeader } from "./studio-header";
import { LookSaveBar, LooksSection, TitleSection, useStudioLooks } from "./studio-looks";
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
 * live preview. Profile fields save as they change; a look is edited as a
 * draft (in Looks, Title or the preview's Fix) and saved explicitly, since one
 * look can be the default of live automation.
 */
export function BrandStudio({ detail, workspace }: { detail: Detail; workspace: Workspace }) {
  const params = useSearchParams();
  const editor = useProfileEditor();
  const { profile, isDefault, access, plan, usage, replacements } = detail;
  const { canManageBrand, canManageBilling, canAttach } = access;
  const showRail = useMediaQuery(STUDIO_RAIL_QUERY);
  const showPreviewColumn = useMediaQuery(STUDIO_PREVIEW_QUERY);
  const current = useCurrentStudioSection();
  const looks = useStudioLooks(detail, params.get("template") ?? undefined);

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

  const templates = detail.styles.templates;
  const defaultLook = [...templates.mine, ...templates.builtIns].find((template) => template.id === profile.defaultTemplateId) ?? null;
  const fixes: PreviewFixes = {
    // No Fix while a look saves: its draft is read-only until the response.
    ...(looks.canEdit && looks.current && !looks.saving
      ? {
          captions: (positionY: number) => looks.edit((input) => ({ ...input, captionPreset: { ...input.captionPreset, positionY } })),
          title: (positionY: number) => looks.edit((input) => ({ ...input, title: { ...brandTitleOrDefault(input.title), positionY } })),
        }
      : {}),
    ...(editAccess.mode === "edit" && editor.identity.logo
      ? { logo: (position: LogoPosition) => void editor.editIdentity((identity) => (identity.logo ? { ...identity, logo: { ...identity.logo, position } } : identity)) }
      : {}),
  };
  const preview = <BrandLookPreview look={looks.preview} logo={editor.logo} fixes={fixes} />;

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
        {showPreviewColumn ? null : <PreviewStrip look={looks.preview}>{preview}</PreviewStrip>}
        <Stack gap="5" minW="0">
          <StudioSection id="logo">
            <ProfileLogoPanel access={editAccess} canClear={canManageBrand} />
          </StudioSection>
          <StudioSection id="colors">
            <ProfileColorsPanel name={profile.name} access={editAccess} />
          </StudioSection>
          <StudioSection id="looks">
            <LooksSection ctl={looks} detail={detail} attachUpgrade={attachUpgrade} />
          </StudioSection>
          <StudioSection id="title">
            <TitleSection ctl={looks} />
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
          <LookSaveBar ctl={looks} />
        </Stack>
        {showPreviewColumn ? (
          <Box position="sticky" top="6" minW="0">
            {preview}
          </Box>
        ) : null}
      </Grid>
      {looks.dialogs}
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
