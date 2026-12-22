import { toFolderView } from "../library/folders";
import type { BrowserActorScope } from "../../http/request-policy-runtime";
import {
  hasFeature,
  lowestTierWithFeature,
  planLimits,
  resolvePricingTier,
  workspaceAllowsCapability,
} from "@narriflow/validators";
import type { ProjectListQuery, ProjectTab } from "@narriflow/validators/api/projects";
import type { ClipSnapshot, ProjectPageClip } from "@narriflow/validators";
import { type analyticsService } from "@narriflow/services/analytics.service";
import { type autopilotService } from "@narriflow/services/autopilot.service";
import { type brandProfileService } from "@narriflow/services/brand-profile.service";
import { type clipService } from "@narriflow/services/clip.service";
import { type dubbingService } from "@narriflow/services/dubbing.service";
import { type getProcessingUsage } from "@narriflow/services/processing-usage-runtime";
import { type getProjectFinishing } from "@narriflow/services/generation-finishing-runtime";
import { type presignDownloadUrl } from "@narriflow/services/r2-storage";
import { type readRetentionPlanEnded } from "@narriflow/services/retention-plan-ended";
import { type projectService } from "@narriflow/services/project.service";
import { type reviewService } from "@narriflow/services/review.service";
import { type socialOAuthService } from "@narriflow/services/social-oauth.service";
import { type socialService } from "@narriflow/services/social.service";
import { type workspaceLibraryService } from "@narriflow/services/workspace-library.service";
import { type workspaceService } from "@narriflow/services/workspace.service";

/** The services the screen aggregates call. They stay authoritative; this module only fans out and projects. */
export interface ProjectReadDeps {
  projectService: Pick<
    typeof projectService,
    | "readEventCursor"
    | "getProjectSnapshot"
    | "getTranscriptStatusSnapshot"
    | "getLatestContentPack"
    | "getWorkflowHistory"
    | "hasSettledRenderBatch"
    | "getAuthorizedUsageSummary"
  >;
  workspaceLibraryService: Pick<typeof workspaceLibraryService, "listProjects" | "listRecentProjects" | "listFolders">;
  clipService: Pick<typeof clipService, "listClips">;
  socialService: Pick<typeof socialService, "listProjectPosts">;
  socialOAuthService: Pick<typeof socialOAuthService, "listAccounts">;
  analyticsService: Pick<typeof analyticsService, "getProjectAnalytics">;
  dubbingService: Pick<typeof dubbingService, "listProjectDubs" | "getDubbingAllowance">;
  brandProfileService: Pick<typeof brandProfileService, "listChoices">;
  reviewService: Pick<typeof reviewService, "internalRoom">;
  workspaceService: Pick<typeof workspaceService, "getWorkspace">;
  autopilotService: Pick<typeof autopilotService, "listRules">;
  getProjectFinishing: typeof getProjectFinishing;
  getProcessingUsage: () => Pick<ReturnType<typeof getProcessingUsage>, "projectCreditUsage">;
  presignDownloadUrl: typeof presignDownloadUrl;
  /** Called only when the retention banner shows. */
  readRetentionPlanEnded: (workspaceId: string, now: Date) => ReturnType<typeof readRetentionPlanEnded>;
}

const RECENT_PROJECTS_LIMIT = 8;
/** Long enough for the Trim/Extend dialog to keep playing; the client refetches after `expiresAt`. */
export const SOURCE_URL_TTL_SECONDS = 3600;
/** The Brand Profile picker lists every profile the actor can use, not one 24-row page. */
const BRAND_PICKER_LIMIT = 100;

function brandScopeOf(actor: BrowserActorScope) {
  return {
    actorUserId: actor.actorUserId,
    workspaceId: actor.workspaceId,
    workspaceOwnerUserId: actor.workspaceOwnerUserId,
    role: actor.role,
    status: actor.status,
    pricingTier: actor.pricingTier,
    isPersonalWorkspace: actor.isPersonalWorkspace,
  };
}

function showsRetentionBanner(pricingTier: string): boolean {
  return planLimits(resolvePricingTier(pricingTier)).projectRetentionHours !== null;
}

/** `GET /api/home`: recent Projects plus the facts the dashboard's cards depend on. */
export async function readHome(deps: ProjectReadDeps, actor: BrowserActorScope) {
  const canCreate = workspaceAllowsCapability(actor.workspace, "content.edit");
  const showRetentionBanner = showsRetentionBanner(actor.workspace.pricingTier);
  const [items, rules, retentionPlanEnded] = await Promise.all([
    deps.workspaceLibraryService.listRecentProjects(actor, RECENT_PROJECTS_LIMIT),
    // Only editors see the Autopilot card.
    canCreate ? deps.autopilotService.listRules(actor) : Promise.resolve([]),
    showRetentionBanner ? deps.readRetentionPlanEnded(actor.workspaceId, new Date()) : Promise.resolve(null),
  ]);
  return {
    firstName: actor.firstName?.trim() || null,
    items,
    canCreate,
    readOnlyReason: (actor.workspace.role === "viewer"
      ? "viewer"
      : actor.workspace.status === "active"
        ? null
        : "paused") as "viewer" | "paused" | null,
    canManageBilling: actor.workspace.role === "owner",
    autopilot: {
      lockedTier: hasFeature(actor.pricingTier, "automation.autopilot")
        ? null
        : lowestTierWithFeature("automation.autopilot"),
      rules: rules.length,
      activeRules: rules.filter((rule) => rule.status === "active" || rule.status === "running").length,
    },
    showRetentionBanner,
    retentionPlanEnded,
  };
}

/** `GET /api/projects/explorer`: the filtered page, the folders and the facts the page chrome needs, in one read. */
export async function readExplorer(deps: ProjectReadDeps, actor: BrowserActorScope, query: ProjectListQuery) {
  const showRetentionBanner = showsRetentionBanner(actor.workspace.pricingTier);
  const [page, folders, retentionPlanEnded] = await Promise.all([
    deps.workspaceLibraryService.listProjects(actor, {
      folderId: query.folder,
      query: query.q,
      status: query.status,
      source: query.source,
      sort: query.sort,
      limit: query.limit,
      cursor: query.cursor,
    }),
    deps.workspaceLibraryService.listFolders(actor),
    showRetentionBanner ? deps.readRetentionPlanEnded(actor.workspaceId, new Date()) : Promise.resolve(null),
  ]);
  const folderViews = folders.map(toFolderView);
  const activeFolder = query.folder ? folderViews.find((folder) => folder.id === query.folder) : undefined;
  return {
    page,
    folders: folderViews,
    activeFolder: activeFolder ? { id: activeFolder.id, name: activeFolder.name } : null,
    filters: {
      q: query.q,
      status: query.status,
      source: query.source,
      sort: query.sort,
      folder: query.folder ?? null,
    },
    access: {
      // Mirrors the folder, move and delete controls' own `content.edit` check.
      canEdit: workspaceAllowsCapability(actor.workspace, "content.edit"),
      canCreate: workspaceAllowsCapability(actor.workspace, "processing.consume"),
      canManageBilling: actor.workspace.role === "owner",
      showRetentionBanner,
      /** Set when a paid plan ended and its Projects still stay: the banner names the plan and the dates. */
      retentionPlanEnded,
    },
  };
}

/** A short-lived grant for the Project's source video, or null once the source was reclaimed. */
export async function readSourceGrant(deps: Pick<ProjectReadDeps, "presignDownloadUrl">, sourceStorageKey: string | null) {
  if (!sourceStorageKey) return null;
  try {
    const url = await deps.presignDownloadUrl({ key: sourceStorageKey, expiresIn: SOURCE_URL_TTL_SECONDS });
    return { url, expiresAt: new Date(Date.now() + SOURCE_URL_TTL_SECONDS * 1000).toISOString() };
  } catch {
    // Non-fatal: the preview degrades to transcript-only.
    return null;
  }
}

/** The Brand Profile summaries the Project's picker draws, without the full aggregates. */
async function readBrandChoices(deps: ProjectReadDeps, actor: BrowserActorScope) {
  const profiles = await deps.brandProfileService.listChoices(brandScopeOf(actor), BRAND_PICKER_LIMIT);
  return profiles.map((profile) => ({
    id: profile.id,
    name: profile.name,
    colors: profile.identity,
    logoUrl: profile.logoUrl,
  }));
}

/** A clip without per-word timings in its transcript lines. */
export function toProjectPageClip(clip: ClipSnapshot): ProjectPageClip {
  return { ...clip, transcriptSlice: clip.transcriptSlice.map(({ words: _words, ...line }) => line) };
}

/**
 * `GET /api/projects/:id/detail?tab=`: what the Project screen needs on every
 * tab, plus the active tab's own data. Every read starts together (the clips
 * once the event cursor is read), so the browser makes one request, and a
 * tab's data is read only when that tab is open.
 * The transcript is only its status; the transcript tab reads the full
 * transcript on its own. Returns null when the Project vanished between
 * admission and the read.
 */
export async function readProjectDetail(
  deps: ProjectReadDeps,
  actor: BrowserActorScope,
  projectId: string,
  tab: ProjectTab,
) {
  const canManageReview = workspaceAllowsCapability({ role: actor.role, status: actor.status }, "review.manage");
  // A support session writes nothing and takes no download grant: the review room
  // records expiry as it reads, and the source URL is the whole upload.
  const viewOnly = actor.supportSession !== undefined;
  const needsAccounts = tab === "posts" || tab === "clips";
  // The event cursor is read before the clips start, so the clips never predate
  // it: an event at or below the cursor a viewer holds is already in them.
  const eventCursor = deps.projectService.readEventCursor(projectId);
  const snapshotRead = deps.projectService.getProjectSnapshot(actor, projectId, eventCursor);

  const [
    snapshot,
    transcript,
    clips,
    contentPack,
    socialPosts,
    workflowHistory,
    hasSettledRenderBatch,
    usage,
    finishing,
    creditUsage,
    analytics,
    socialAccounts,
    workspace,
    dubs,
    dubAllowance,
    brandChoices,
    reviewRoom,
    sourceVideo,
  ] = await Promise.all([
    snapshotRead,
    // Status only: the transcript tab reads the full transcript on its own, so
    // progress refetches never move megabytes of words.
    deps.projectService.getTranscriptStatusSnapshot(actor, projectId),
    eventCursor.then(() => deps.clipService.listClips(actor, projectId)),
    deps.projectService.getLatestContentPack(actor, projectId),
    deps.socialService.listProjectPosts(actor, projectId),
    deps.projectService.getWorkflowHistory(actor, projectId),
    // Whether a render is a re-render: from stored runs, not the bounded history above.
    deps.projectService.hasSettledRenderBatch(actor, projectId),
    // Admission already read the membership and the plan; the snapshot read re-checks `content.view`.
    deps.projectService.getAuthorizedUsageSummary({ workspaceId: actor.workspaceId, pricingTier: actor.pricingTier }),
    deps.getProjectFinishing({ workspaceId: actor.workspaceId, projectId }),
    // The period settlement checks, excluding this Project's own reservation.
    deps.getProcessingUsage().projectCreditUsage(projectId),
    tab === "analytics" ? deps.analyticsService.getProjectAnalytics(actor, projectId) : Promise.resolve(null),
    needsAccounts ? deps.socialOAuthService.listAccounts(actor) : Promise.resolve([]),
    needsAccounts ? deps.workspaceService.getWorkspace(actor.actorUserId, actor.workspaceId) : Promise.resolve(null),
    tab === "dubbing" ? deps.dubbingService.listProjectDubs(actor, projectId) : Promise.resolve([]),
    tab === "dubbing" ? deps.dubbingService.getDubbingAllowance(actor) : Promise.resolve(null),
    tab === "clips" ? readBrandChoices(deps, actor) : Promise.resolve([]),
    tab === "review" && !viewOnly
      ? deps.reviewService.internalRoom(actor.workspaceId, projectId, canManageReview ? "manage" : "view")
      : Promise.resolve(null),
    tab === "clips" && !viewOnly
      ? snapshotRead.then((read) => readSourceGrant(deps, read.project?.sourceStorageKey ?? null))
      : Promise.resolve(null),
  ]);

  if (!snapshot.project) return null;
  return {
    tab,
    access: {
      role: actor.role,
      status: actor.status,
      pricingTier: usage.tier,
      isPersonalWorkspace: actor.isPersonalWorkspace,
    },
    snapshot,
    transcript,
    // Word timings are most of each clip's bytes, and this response is refetched on every progress change.
    clips: clips.map(toProjectPageClip),
    contentPack,
    socialPosts,
    workflowHistory,
    hasSettledRenderBatch,
    usage,
    finishing,
    creditUsage,
    tabData: {
      analytics,
      socialAccounts,
      workspaceTimezone: workspace?.timezone ?? null,
      dubs,
      dubAllowance,
      brandChoices,
      reviewRoom,
      sourceVideo,
    },
  };
}
