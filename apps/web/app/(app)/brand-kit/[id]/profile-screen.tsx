"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Box, Flex, Grid, Image, Stack, Text, chakra } from "@chakra-ui/react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Lock } from "lucide-react";
import { useParams, useSearchParams } from "next/navigation";
import { brandTitleOrDefault, planUpgradeHighlight, sceneTemplateDefinitionSchema } from "@narriflow/validators";
import { fontCapNote, kitLockedMessage } from "@/lib/brand-uploads";
import { useMediaQuery } from "@/lib/use-media-query";
import { LockedButton, type UpgradePrompt } from "../../_components/upgrade";
import { useWorkspaceBootstrap } from "../../_components/usage";
import { captionBackdropSrc, captionStyleBackdrop } from "../../_shared/caption-preset-backdrops";
import { AccessNote } from "../../settings/_components/access-note";
import { type BrandData, BrandLoadFailure, useBrandApi } from "../_components/brand-api";
import { BrandApiProvider, useBrandScope } from "../_components/brand-api-provider";
import { BrandLookPreview, type PreviewFixes, type PreviewLook, type PreviewScenes } from "../_components/brand-look-preview";
import { Panel } from "../_components/brand-kit-ui";
import { ProfileAudioList } from "../_components/profile-audio-list";
import { ProfileAudioPicker } from "../_components/profile-audio-picker";
import { ProfileColorsPanel, ProfileEditorProvider, ProfilePublishingPanel, ProfileVoicePanel, useProfileEditor, type ProfileEditAccess } from "../_components/profile-editor";
import { ProfileFontRoles } from "../_components/profile-font-roles";
import { ProfileLogoPanel } from "../_components/profile-logo";
import { type UploadLock, uploadLockOf } from "../_components/upload-lock";
import BrandProfileLoading from "./loading";
import { StudioHeader } from "./studio-header";
import { LayoutSection } from "./studio-layout";
import { IntroOutroSection } from "./studio-scenes";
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
  const { canManageBrand, canManageBilling } = access;
  // A kit over the plan's count: it can be applied, made the default or deleted, but not edited. Only a plan
  // that has kits shows it (below that the whole page already explains the plan).
  const kitLocked = access.canAttach && !profile.editable;
  const canAttach = access.canAttach && !kitLocked;
  // Everything that reads `access.canAttach` below sees a locked kit as read-only.
  const editableDetail: Detail = kitLocked ? { ...detail, access: { ...access, canAttach: false } } : detail;
  const showRail = useMediaQuery(STUDIO_RAIL_QUERY);
  const showPreviewColumn = useMediaQuery(STUDIO_PREVIEW_QUERY);
  const current = useCurrentStudioSection();
  const looks = useStudioLooks(editableDetail, params.get("template") ?? undefined);

  // `?section=` (new or old names) scrolls there once the page is drawn.
  const requested = studioSectionFromParam(params.get("section"));
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the section the page opened with.
  useEffect(() => {
    if (requested) scrollToStudioSection(requested, "auto");
  }, []);

  const attachUpgrade: UpgradePrompt | null = canManageBrand && plan.profiles?.requiredTier
    ? { tier: plan.profiles.requiredTier, headline: "Upgrade to build your brand kit", highlight: planUpgradeHighlight(plan.profiles.requiredTier, "brandProfiles"), canManageBilling }
    : null;
  // A plan without the upload entitlement can keep its logo but not add a new one.
  const uploadLock = uploadLockOf(detail.plan.customFonts, "Upgrade to upload your logo", canManageBilling);
  const editAccess: ProfileEditAccess = canAttach ? { mode: "edit" } : attachUpgrade && !kitLocked ? { mode: "locked", upgrade: attachUpgrade } : { mode: "read" };

  const templates = detail.styles.templates;
  const defaultLook = [...templates.mine, ...templates.builtIns].find((template) => template.id === profile.defaultTemplateId) ?? null;
  const fixes: PreviewFixes = {
    // No Fix while a look saves: its draft is read-only until the response. Without a look, a
    // move starts one from the default captions, when the plan has room for another look.
    ...(looks.canEdit && !looks.saving && (looks.current || !looks.createBlocked)
      ? {
          captions: (patch) => looks.edit((input) => ({ ...input, captionPreset: { ...input.captionPreset, ...patch } })),
          title: ({ fontSize, ...patch }) =>
            looks.edit((input) => {
              const title = brandTitleOrDefault(input.title);
              return { ...input, title: { ...title, ...patch, ...(fontSize === undefined ? {} : { style: { ...title.style, fontSize } }) } };
            }),
        }
      : {}),
    ...(editAccess.mode === "edit" && editor.identity.logo
      ? { logo: (patch) => void editor.editIdentity((identity) => (identity.logo ? { ...identity, logo: { ...identity.logo, ...patch } } : identity)) }
      : {}),
  };
  const definitionOf = (id: string | null) => detail.scenes.find((scene) => scene.id === id)?.definition;
  const previewScenes: PreviewScenes = { introSec: durationOf(definitionOf(profile.defaultIntroSceneTemplateId)), outroSec: durationOf(definitionOf(profile.defaultOutroSceneTemplateId)) };
  const preview = <BrandLookPreview look={looks.preview} logo={editor.logo} fixes={fixes} scenes={previewScenes} />;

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
          // Making a locked kit the default is how its owner chooses which kits stay editable.
          canMakeDefault={access.canAttach}
          canDelete={canManageBrand}
          usage={usage ?? { isDefault, recipes: [] }}
          replacements={replacements}
        />
        <AccessNote access={workspace} capability="brand.manage" action="change this brand" mt="4" />
        {kitLocked ? <KitLockedNotice tier={workspace.pricingTier} /> : null}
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
            <ProfileLogoPanel access={editAccess} canClear={canManageBrand} uploadLock={uploadLock} />
          </StudioSection>
          <StudioSection id="colors">
            <ProfileColorsPanel name={profile.name} access={editAccess} />
          </StudioSection>
          <StudioSection id="looks">
            <LooksSection ctl={looks} detail={editableDetail} attachUpgrade={attachUpgrade} />
          </StudioSection>
          <StudioSection id="title">
            <TitleSection ctl={looks} />
          </StudioSection>
          <StudioSection id="layout">
            <LayoutSection layout={profile.layout} access={editAccess} />
          </StudioSection>
          <StudioSection id="intro-outro">
            <IntroOutroSection detail={detail} kitLocked={kitLocked} />
          </StudioSection>
          <StudioSection id="music">
            <MusicSection
              profile={profile}
              canRemove={canManageBrand}
              canAttach={canAttach}
              attachUpgrade={attachUpgrade}
              uploadLock={uploadLockOf(detail.plan.customFonts, "Upgrade to upload your own audio", canManageBilling)}
            />
          </StudioSection>
          <StudioSection id="fonts">
            <FontsSection detail={detail} tier={workspace.pricingTier} canManage={canManageBrand && !kitLocked} />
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

/** The quiet state of a kit the plan no longer lets be edited: one line, no error colour. */
function KitLockedNotice({ tier }: { tier: string }) {
  return (
    <Flex align="center" gap="2.5" mt="4" px="4" py="3" borderRadius="l2" bg="bg.soft" color="fg.muted" fontSize="13px" role="status">
      <Lock size={14} aria-hidden />
      <Text as="span">
        <Text as="span" fontWeight="500" color="fg">
          Locked.{" "}
        </Text>
        {kitLockedMessage(tier)}
      </Text>
    </Flex>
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

function FontsSection({ detail, tier, canManage }: { detail: Detail; tier: string; canManage: boolean }) {
  const { profile, plan } = detail;
  const fontRequirement = plan.customFonts;
  return (
    <ProfileFontRoles
      profileId={profile.id}
      memberships={profile.fonts}
      fonts={detail.fonts}
      canManage={canManage}
      capNote={fontCapNote(tier)}
      tier={tier}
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

function MusicSection({ profile, canRemove, canAttach, attachUpgrade, uploadLock }: { profile: Profile; canRemove: boolean; canAttach: boolean; attachUpgrade: UpgradePrompt | null; uploadLock: UploadLock | null }) {
  const picker = canAttach
    ? <ProfileAudioPicker profileId={profile.id} attachedIds={profile.audio.map((audio) => audio.id)} nextPosition={profile.audio.reduce((max, audio) => Math.max(max, audio.position + 1), 0)} uploadLock={uploadLock} />
    : attachUpgrade
      ? <LockedButton size="sm" variant="subtle" prompt={attachUpgrade}>Add audio</LockedButton>
      : null;
  // The picker keeps one place in the tree (the header), so its dialog stays open while the first tracks arrive.
  return (
    <Panel title="Music" count={profile.audio.length} action={picker}>
      {profile.audio.length === 0 ? (
        <Text fontSize="13px" color="fg.muted" mt="-2">
          New clips start with the brand&apos;s default track.
        </Text>
      ) : (
        <ProfileAudioList profileId={profile.id} audio={profile.audio} canRemove={canRemove} canMakeDefault={canAttach} />
      )}
    </Panel>
  );
}

/** A scene's length from its stored definition; null without a scene or one the client can't read. */
function durationOf(definition: unknown): number | null {
  if (definition === undefined) return null;
  const parsed = sceneTemplateDefinitionSchema.safeParse(definition);
  return parsed.success ? parsed.data.durationSec : null;
}
