import { readProjectThumbnails } from "./project-thumbnails";
import { ordinaryClipExportWhere } from "./ordinary-clip-export";
import { freezeAutopilotFinishingAuthority, type AutopilotImportSource } from "./autopilot-finishing-authority";
import { appendProgressRevocation, deliverProgressAfterCommit } from "./progress-outbox";
import { readExecutionAdmission, assertExecutionAdmissionOpen, requireExecutionAdmissionOpen } from "./execution-admission";
import { lockExecutionRecoveryParents } from "./execution-recovery-locks";
import { beginUserProjectPurge } from "./project-retention-execution";
import { hasUnresolvedProviderOutcome } from "./project-provider-outcome";
import {
	audioEventsSchema,
	encodedPauseRangesSchema,
	speechCleanupAnalysisResultSchema,
	transcriptUtteranceSchema,
	type AiCleanupItem,
	type AudioEvent,
	type EncodedPauseRanges,
	type SpeechCleanupAnalysisResult,
	type TranscriptUtterance,
	type ZoomRecordingNotification,
} from "@narriflow/validators";
import { speechCleanupSubject } from "./speech-cleanup-analysis";

/** `ProjectService.getClipSpeechCleanupSource`'s answer. */
export interface ClipSpeechCleanupSource {
	utterances: TranscriptUtterance[] | null;
	pauseRanges: EncodedPauseRanges | null;
	audioEvents: AudioEvent[] | null;
	analysis: {
		analysisId: string;
		/** The clip's current subject: Analyze replays it free. Otherwise an older window's (provenance only). */
		current: boolean;
		status: SpeechCleanupAnalysisResult["status"];
		items: AiCleanupItem[];
	} | null;
}

/**
 * The only language a Project row may hold: a provider code, or null for
 * automatic detection. `auto`, empty and unknown values become null so the
 * transcription stage never receives a value it can't submit.
 */
export function storedLanguageCode(value: unknown): string | null {
	const parsed = sourceLanguageInputSchema.safeParse(value).data;
	if (parsed) return parsed;
	// Retired codes with a registry equivalent (`en_us` -> `en`, `jw` -> `jv`, `tl` -> `fil`).
	return typeof value === "string" ? normalizeProviderLanguageCode(value) : null;
}
import { ZoomError, zoomRecordingIdentity } from "./zoom";
import type { ActorScope } from "./actor-scope";
import { getOperationReceiptExecutor } from "./operation-receipt-runtime";
import { receiptCallback } from "./completion-callback";
import { operationFingerprint, type IntegrationMutation } from "./operation-receipt";
import { getIngestJobLifecycle } from "./ingest-job-lifecycle-runtime";
import { freezeIngestAcquisition } from "./ingest-acquisition";
import { requireYouTubeImport } from "./source-fetch-capability";
import { getProcessingUsage } from "./processing-usage-runtime";
import {
	lockWorkspaceUsage,
	isProcessingUsageFailureCode,
	PROCESSING_USAGE_TRANSACTION,
	ProcessingUsageError,
	processingUsageFailureCatalog,
	type ProcessingUsageSummary,
} from "./processing-usage";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { ingestAcquisitionSchema } from "@narriflow/validators/execution";
import type {
	PrismaClient,
	Project,
	Transcript as PrismaTranscript,
	WorkflowRun as PrismaWorkflowRun,
} from "@prisma/client";
import { getPrismaClient } from "@narriflow/db/client";
import {
	acceptedRecipe,
	type AcceptedRecipe,
	buildRecipeGenerationContext,
	detectLinkProvider,
	youtubeMediaId,
	driveIngestSchema,
	generateProjectRequestSchema,
	googleDriveFileViewUrl,
	linkIngestSchema,
	resolvePricingTier,
	rssImportSchema,
	rssPreviewSchema,
	sourceLanguageCodeSchema,
	normalizeProviderLanguageCode,
	sourceLanguageInputSchema,
	workflowStageUpdatedEventSchema,
	type WorkflowStageUpdatedEvent,
	brandProfileSnapshotSchema,
	contentPackSchema,
	parseStoredContentPack,
	planTranscript,
	sourceProbeSchema,
	deriveProjectListProgress,
	CLIP_PIPELINE_STAGES,
	isClipPipelineStage,
	finishingSettingsSchema,
	type BrandAudioSnapshot,
	type ClipAspectRatio,
	type ContentPack,
	type DriveIngestInput,
	type FinishingSettings,
	type FinishingSettingsInput,
	type GenerateProjectInput,
	type LinkIngestInput,
	type LinkProviderId,
	type RssImportInput,
	SCRIBE_MODEL_ID,
	userErrorMessage,
	type TranscriptExportFormat,
	type TranscriptSnapshot,
	FIRST_CONFIGURE_DRAFT_VERSION,
	storedPackStart,
	type GenerationDraft,
} from "@narriflow/validators";
import {
	RESUMABLE_INGEST_STATUSES,
	type FinalizeAnswer,
	type GenerationDraftSaveResult,
	type LinkResumeData,
	type LinkResumeResult,
} from "@narriflow/validators/api/ingest";
import {
	createDriveTokenCipher,
	googleDriveFileReader,
	type DriveFileReader,
} from "./drive-source";
import { brandTemplateService } from "./brand-template.service";
import { brandProfileService } from "./brand-profile.service";
import type { RecipeUse, ResolvedRecipe } from "./recipe.service";
import type { BrandActorScope } from "./brand-ownership";
import {
	autoTriggerIdempotencyKey,
	isUniqueConstraintError,
} from "./generation-sequencing";
import { fetchRssFeed, redactUrlForDisplay } from "./rss";
import {
	buildTranscriptSnapshot,
	exportTranscript,
} from "./transcript.service";
import { getLastWorkflowSeq, getRecentWorkflowEvents } from "./workflow.service";
import { projectSnapshotSelect, toProjectSnapshot, toWorkflowRunSnapshot, workflowRunSnapshotSelect, type ProjectSnapshot } from "./project-snapshot";
import { projectRetentionService } from "./project-retention.service";
import { accessibleProjectWhere } from "./project-access";
import {
	ExpectedDomainFailureError,
	type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import {
	workspaceService,
	type WorkspaceCapability,
} from "./workspace.service";
import { isExportRun, notExportRun, notPackageRun } from "./render-run-kind";
import { getWorkflowRunLifecycle } from "./workflow-run-lifecycle";
import { appendWorkspaceEvent } from "./workspace-event";
import {
	intakeContentPackData,
	freezeCommittedPackFinishing,
	freezeCommittedPackOnItsGeneration,
	freezeGenerationFinishing,
	settleFinishedGenerationFinishing,
} from "./generation-finishing";
import { admitFirstPartyFinishing } from "./first-party-finishing";
import { committedFinishingOutcome, createGenerationSetup } from "./generation-setup";
import { configureDraftRecord, createPrismaGenerationSetupStore, storedConfigureDraft } from "./generation-setup-runtime";

type ProjectAccessResult = "owned" | "forbidden" | "missing";

/** What a link-style intake contributes to the Project and Ingest Job it creates. */
interface LinkIntakeSource {
	provider: LinkProviderId;
	sourceType: "youtube" | "link";
	/** Stored as the Project's source reference. */
	sourceUrl: string;
	defaultTitle: string;
	/** The source's own duration in whole seconds, when it states one, reserved at admission. */
	declaredSeconds?: number | null;
	job: {
		jobType: "link_import" | "drive_import";
		payload: Prisma.InputJsonValue;
		sourceCredential?: string;
	};
}

const STT_PROVIDER = "elevenlabs";
const STT_PROVIDER_MODEL = SCRIBE_MODEL_ID;
// Defensive upper bound on how many persisted WorkflowEvent rows a single
// project page fetch will ever pull for the Activity tab; the client applies
// its own tighter display cap (PROJECT_EVENT_ROW_LIMIT) on top of this.
const WORKFLOW_HISTORY_FETCH_LIMIT = 200;

/** The row data for writing a pack over a stored one: an absent captionedVideo clears it. */
/** What an intake commits with its Content Pack: the settings, the language,
 * any finishing, and the Recipe they were read from. */
type IntakeGenerationContext = {
	contentPack: ContentPack;
	languageCode: string | null;
	finishing?: FinishingSettings | null;
	recipe?: AcceptedRecipe | null;
};

/** A render run's percent as its events report it. The parent's progress wake
 * leaves the run row alone while children hold it, so the row can trail the
 * latest render event; the event append keeps that percent monotonic. The read
 * stops at the snapshot's cursor, so the percent belongs to an event the client
 * already has and replay starts after it. */
export async function withRenderEventProgress<Run extends Pick<PrismaWorkflowRun, "id" | "projectId" | "stage" | "progress">>(
	prisma: Pick<PrismaClient, "workflowEvent">,
	run: Run | null,
	lastSeq: number,
): Promise<Run | null> {
	if (!run || run.stage !== "clip_rendering") return run;
	const event = await prisma.workflowEvent.findFirst({
		where: { projectId: run.projectId, workflowRunId: run.id, stage: "clip_rendering", seq: { lte: lastSeq } },
		orderBy: { seq: "desc" },
		select: { progress: true },
	});
	return event && event.progress > run.progress ? { ...run, progress: event.progress } : run;
}

/** The live run a Project's progress follows. An export renders beside the clips' own run, so it
 * is followed only when nothing else is live. */
async function liveProjectRun(prisma: Pick<PrismaClient, "workflowRun">, projectId: string) {
	const live = await prisma.workflowRun.findMany({
		where: { projectId, status: { in: ["queued", "running", "waiting"] } },
		orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
		select: { ...workflowRunSnapshotSelect, idempotencyKey: true },
	});
	return live.find((run) => !isExportRun(run)) ?? live[0] ?? null;
}

/**
 * The runs a Project's progress is derived from: the relevant run, and when
 * that is a finished dub or export bundle, the newest clip-pipeline run too,
 * whose outcome stays the Project's. `activeRun` is still the relevant run.
 */
export async function projectProgressRuns<Run extends Pick<PrismaWorkflowRun, "projectId" | "stage" | "status">>(
	prisma: Pick<PrismaClient, "workflowRun">,
	relevantRun: Run | null,
) {
	if (!relevantRun || isClipPipelineStage(relevantRun.stage) || ["queued", "running", "waiting"].includes(relevantRun.status)) {
		return relevantRun ? [relevantRun] : [];
	}
	const pipelineRun = await prisma.workflowRun.findFirst({
		where: { projectId: relevantRun.projectId, stage: { in: [...CLIP_PIPELINE_STAGES] } },
		orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
		select: workflowRunSnapshotSelect,
	});
	return pipelineRun ? [relevantRun, pipelineRun] : [relevantRun];
}

function toTranscriptSnapshot(row: PrismaTranscript): TranscriptSnapshot {
	return buildTranscriptSnapshot({
		projectId: row.projectId,
		status: row.status,
		provider: row.provider,
		providerModel: row.providerModel,
		providerJobId: row.providerJobId,
		languageCode: row.languageCode,
		languageConfidence: row.languageConfidence,
		text: row.text,
		utterancesJson: row.utterancesJson,
		speakerCount: row.speakerCount,
		durationSeconds: row.durationSeconds,
		errorCode: row.errorCode,
		completedAt: row.completedAt ? row.completedAt.toISOString() : null,
		updatedAt: row.updatedAt.toISOString(),
	});
}

export const projectFailureCatalog = {
	idempotency_key_required: "invalid",
	ingest_job_missing: "unavailable",
	generation_settings_conflict: "conflict",
	generation_settings_committed: "conflict",
	link_unsupported_source: "unprocessable",
	project_access_denied: "forbidden",
	project_has_active_publication: "conflict",
	project_has_active_workflow: "conflict",
	project_ingest_not_ready: "conflict",
	project_not_found: "missing",
	project_processing_not_settled: "conflict",
	rss_commit_token_requires_single_episode: "invalid",
	rss_episode_count_invalid: "invalid",
	rss_episode_not_found: "missing",
	rss_ingest_job_missing: "unavailable",
	transcript_not_found: "missing",
	transcript_not_ready: "conflict",
} as const satisfies ExpectedDomainFailureCatalog<string>;

export type ProjectFailureCode = keyof typeof projectFailureCatalog;

export class ProjectServiceError extends ExpectedDomainFailureError<ProjectFailureCode> {
	constructor(code: ProjectFailureCode, message: string) {
		super({ code, kind: projectFailureCatalog[code], message });
		this.name = "ProjectServiceError";
	}
}

// Self-serve project deletion. Errors mirror the getProjectAccess three-way
// discriminator ("missing" -> 404, "forbidden" -> 403) plus two refusals.

export class ProjectNotFoundError extends ExpectedDomainFailureError<"project_not_found"> {
	constructor() {
		super({
			code: "project_not_found",
			kind: projectFailureCatalog.project_not_found,
			message: "Project not found.",
		});
		this.name = "ProjectNotFoundError";
	}
}

export class LinkUnsupportedSourceError extends ExpectedDomainFailureError<"link_unsupported_source"> {
	constructor() {
		super({
			code: "link_unsupported_source",
			kind: projectFailureCatalog.link_unsupported_source,
			message: "This link source is not supported.",
		});
		this.name = "LinkUnsupportedSourceError";
	}
}

export class ProjectAccessDeniedError extends ExpectedDomainFailureError<"project_access_denied"> {
	constructor() {
		super({
			code: "project_access_denied",
			kind: projectFailureCatalog.project_access_denied,
			message: "You don't have access to this project.",
		});
		this.name = "ProjectAccessDeniedError";
	}
}

export class ProjectHasActiveWorkflowError extends ExpectedDomainFailureError<"project_has_active_workflow"> {
	constructor() {
		super({
			code: "project_has_active_workflow",
			kind: projectFailureCatalog.project_has_active_workflow,
			message:
				"This project has a run in progress. Wait for it to finish, then try deleting again.",
		});
		this.name = "ProjectHasActiveWorkflowError";
	}
}

export class ProjectHasActivePublicationError extends ExpectedDomainFailureError<"project_has_active_publication"> {
	constructor() {
		super({
			code: "project_has_active_publication",
			kind: projectFailureCatalog.project_has_active_publication,
			message:
				"This project has a live or uncertain social publication. Resolve it before deleting the project.",
		});
		this.name = "ProjectHasActivePublicationError";
	}
}

/** The Brand Profile an intake path freezes onto its new Project. Without a
 * profile it falls back to the Workspace's default Brand Template. */
type IntakeBrand = {
	profile: Awaited<ReturnType<typeof brandProfileService.resolveForProject>> | null;
	template: Awaited<ReturnType<typeof brandTemplateService.resolveSnapshotForUser>>;
};

/** Refuses (throws) when the chosen profile can't be applied: never imports
 * without the brand, so an approval rule can't be skipped. */
async function resolveIntakeBrand(
	actor: BrandActorScope,
	input: { profileId: string | null; templateId?: string | null },
): Promise<IntakeBrand> {
	const profile = input.profileId
		? await brandProfileService.resolveForProject(actor, {
				profileId: input.profileId,
				templateId: input.templateId,
			})
		: null;
	const template = profile
		? null
		: await brandTemplateService.resolveSnapshotForUser(
				actor.workspaceOwnerUserId,
				input.templateId ?? null,
				{ workspaceId: actor.workspaceId, actorUserId: actor.actorUserId },
			);
	return { profile, template };
}

function intakeBrandColumns(brand: IntakeBrand) {
	return {
		brandTemplateId: brand.profile?.templateId ?? brand.template?.templateId ?? null,
		brandSnapshot: brand.profile?.templateSnapshot
			? (brand.profile.templateSnapshot as unknown as Prisma.InputJsonValue)
			: brand.template
				? (brand.template.snapshot as unknown as Prisma.InputJsonValue)
				: Prisma.JsonNull,
		brandProfileId: brand.profile?.profileId ?? null,
		brandProfileSnapshot: brand.profile?.profileSnapshot
			? (brand.profile.profileSnapshot as unknown as Prisma.InputJsonValue)
			: Prisma.JsonNull,
	};
}

async function recordIntakeBrandApplied(
	tx: Prisma.TransactionClient,
	actor: BrandActorScope,
	projectId: string,
	brand: IntakeBrand,
) {
	if (!brand.profile) return;
	await tx.programAnalyticsEvent.create({
		data: {
			workspaceId: actor.workspaceId,
			actorUserId: actor.actorUserId,
			projectId,
			type: "brand_profile_applied",
			metadata: {
				profileId: brand.profile.profileId,
				...(brand.profile.templateId ? { templateId: brand.profile.templateId } : {}),
				assetKind: "profile",
				planTier: resolvePricingTier(actor.pricingTier),
				outcome: "succeeded",
			},
		},
	});
}

/** Freezes the finishing a generation request asked for onto the generation it
 * admitted or reused. A reused generation keeps the finishing it was frozen
 * with: a request that asks for other settings, or for finishing that already
 * ran, conflicts like a different Content Pack does. One that finished before
 * finishing was asked for will not settle again, so its transition is applied
 * here. */
async function freezeRequestedFinishing(
	tx: Prisma.TransactionClient,
	scope: ActorScope,
	projectId: string,
	originRunId: string,
	finishing: FinishingSettings,
	defaultAspectRatio: ClipAspectRatio,
	reused: boolean,
) {
	const frozen = await freezeGenerationFinishing(tx, {
		workspaceId: scope.workspaceId,
		projectId,
		originRunId,
		actorUserId: scope.actorUserId,
		settings: finishing,
		defaultAspectRatio,
	});
	if (!frozen.created && (!frozen.matches || frozen.ended))
		throw new ProjectServiceError(
			"generation_settings_conflict",
			"Existing generation has different finishing, or finishing already ran. Request a fresh generation with forceRegenerate after current work completes.",
		);
	if (reused && frozen.created)
		await settleFinishedGenerationFinishing(tx, projectId, originRunId);
}

/** The Project's latest pack when it is committed and no run was started for it, with what it starts with. */
async function unboundCommittedPack(tx: Prisma.TransactionClient, projectId: string) {
	const latest = await tx.contentPack.findFirst({
		where: { projectId },
		orderBy: [{ createdAt: "desc" }, { id: "desc" }],
		include: { project: { select: { languageCode: true } }, _count: { select: { workflowRuns: true } } },
	});
	if (!latest || latest.draft || latest._count.workflowRuns > 0) return null;
	return { id: latest.id, start: storedPackStart(latest, latest.project.languageCode) };
}

export class ProjectService {
	private requirePrisma() {
		const prisma = getPrismaClient();

		if (!prisma) {
			throw new Error("Database client unavailable");
		}

		return prisma;
	}

	private requireActor(
		scope: ActorScope,
		capability: WorkspaceCapability = "content.edit",
	) {
		return workspaceService.requireActor(
			scope.actorUserId,
			scope.workspaceId,
			capability,
		);
	}

	private async resolveProjectScope(
		scope: ActorScope,
		capability: WorkspaceCapability = "content.view",
	): Promise<Prisma.ProjectWhereInput> {
		const actor = await this.requireActor(scope, capability);
		return { workspaceId: actor.workspaceId };
	}

	async getProjectAccess(
		scope: ActorScope,
		projectId: string,
	): Promise<ProjectAccessResult> {
		const prisma = this.requirePrisma();

		const projectWhere = await this.resolveProjectScope(scope);
		const project = await prisma.project.findUnique({
			where: { id: projectId },
			select: {
				workspaceId: true,
				expiresAt: true,
				purgeStartedAt: true,
			},
		});

		if (!project) {
			return "missing";
		}

		if (
			project.purgeStartedAt ||
			(project.expiresAt && project.expiresAt.getTime() <= Date.now())
		) {
			return "missing";
		}
		const scopeMatch = await prisma.project.count({
			where: { id: projectId, AND: [projectWhere] },
		});
		return scopeMatch > 0 ? "owned" : "forbidden";
	}

	/**
	 * Self-serve, user-initiated project deletion. The Project disappears from
	 * every read on commit; the retention purge then removes every object its
	 * ledgers know, and deletes the row only after storage acknowledges each key.
	 * The guards run under the same locks as that purge, so no work can start
	 * between the check and the mark.
	 *
	 * Deliberately not deleted: the Brand Profile logo key inside
	 * Project.brandSnapshot (the profile and other Projects share it), Clip.brollUrl
	 * and studioEdits.music.blocks[].url (external URLs, not objects this Project owns).
	 */
	async deleteProject(scope: ActorScope, projectId: string): Promise<void> {
		await this.requireActor(scope, "content.edit");
		const prisma = this.requirePrisma();
		const revocation = await prisma.$transaction(async (tx) => {
			const { epoch } = await requireExecutionAdmissionOpen(tx);
			const owner = await tx.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } });
			if (!owner) throw new ProjectNotFoundError();
			if (owner.workspaceId !== scope.workspaceId) throw new ProjectAccessDeniedError();
			await lockExecutionRecoveryParents(tx, [{ workspaceId: owner.workspaceId, projectId }]);
			const project = await tx.project.findFirst({
				where: { id: projectId, ...accessibleProjectWhere() },
				select: {
					// A queued import has spent nothing yet: the purge cancels it.
					ingestJobs: { where: { status: "running" }, select: { id: true }, take: 1 },
					workflowRuns: { where: { status: { in: ["queued", "running", "waiting"] } }, select: { id: true }, take: 1 },
					socialPosts: {
						where: { status: { in: ["publishing", "processing", "reconciling", "needs_attention"] } },
						select: { id: true },
						take: 1,
					},
				},
			});
			if (!project) throw new ProjectNotFoundError();
			if (project.ingestJobs.length > 0 || project.workflowRuns.length > 0) throw new ProjectHasActiveWorkflowError();
			if (project.socialPosts.length > 0) throw new ProjectHasActivePublicationError();
			// The purge refuses these forever, so the delete must refuse them now.
			if (await hasUnresolvedProviderOutcome(tx, projectId)) throw new ProjectHasActiveWorkflowError();
			// Deleting an intake before settlement returns its reservation at once.
			// Settled usage has no Project foreign key and is unchanged.
			await getProcessingUsage().release(tx, { projectId, reason: "project_deleted" });
			await beginUserProjectPurge(tx, projectId, epoch);
			return appendProgressRevocation(tx, { workspaceId: scope.workspaceId, projectId, error: "project_inaccessible" });
		});
		await deliverProgressAfterCommit(prisma, [revocation]);
	}

	/** Whether any clip of the project has a completed render. A dub's video is not one. */
	private async hasRenderedVideo(projectId: string): Promise<boolean> {
		const render = await this.requirePrisma().clipRender.findFirst({
			where: { status: "completed", clip: { projectId }, OR: [{ exportVariantId: null }, { exportVariant: { export: ordinaryClipExportWhere } }] },
			select: { id: true },
		});
		return render !== null;
	}

	/** The Project's newest event sequence, for a caller that reads facts it covers alongside a snapshot. */
	readEventCursor(projectId: string): Promise<number> {
		return getLastWorkflowSeq(projectId);
	}

	/** `eventCursor`: the cursor the caller started reading before its own facts (`readEventCursor`); read here when absent. */
	async getProjectSnapshot(scope: ActorScope, projectId: string, eventCursor?: Promise<number>) {
		const prisma = this.requirePrisma();

		const projectWhere = await this.resolveProjectScope(scope);
		// The cursor is read before every fact it covers, so it is a lower bound of
		// what the snapshot reflects: an event committed between the reads stays
		// above it and is replayed to the client instead of being masked.
		const lastSeq = await (eventCursor ?? getLastWorkflowSeq(projectId));
		const row = await prisma.project.findFirst({
			where: { id: projectId, AND: [projectWhere, accessibleProjectWhere()] },
			select: projectSnapshotSelect,
		});
		if (!row)
			return {
				project: null,
				progress: null,
				activeRun: null,
				lastSeq: 0,
				ingestAttemptCount: 0,
				ingestJobType: null,
				ingestJob: null,
			};
		const [
			activeWorkflowRun,
			latestRun,
			ingestAttemptCount,
			latestIngestJob,
			hasRenderedVideo,
		] = await Promise.all([
				liveProjectRun(prisma, projectId),
				prisma.workflowRun.findFirst({
					where: { projectId },
					orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
					select: workflowRunSnapshotSelect,
				}),
				// Total ingest attempts so far (original + retries) — lets the project
				// page decide whether "Retry ingest" is still allowed.
				prisma.ingestJob.count({ where: { projectId } }),
				// The latest job's type decides recovery: a Drive Picker import
				// can't be retried, only chosen again. Its identity tells the page
				// which job's events the import's status and clock follow.
				prisma.ingestJob.findFirst({
					where: { projectId },
					orderBy: [{ createdAt: "desc" }, { id: "desc" }],
					select: { jobType: true, id: true, createdAt: true },
				}),
				this.hasRenderedVideo(projectId),
			]);
		const thumbnail = (await readProjectThumbnails(prisma, scope.workspaceId, [toProjectSnapshot(row)])).get(row.id) ?? null;
		const project = { ...toProjectSnapshot(row), thumbnail };
		const relevantRun = await withRenderEventProgress(prisma, activeWorkflowRun ?? latestRun, lastSeq);

		return {
			project,
			progress: deriveProjectListProgress({
				ingestStatus: row.ingestStatus,
				workflowRuns: await projectProgressRuns(prisma, relevantRun),
				hasRenderedVideo,
			}),
			activeRun: relevantRun ? toWorkflowRunSnapshot(relevantRun) : null,
			lastSeq,
			ingestAttemptCount,
			ingestJobType: latestIngestJob?.jobType ?? null,
			ingestJob: latestIngestJob ? { id: latestIngestJob.id, createdAt: latestIngestJob.createdAt.toISOString() } : null,
		};
	}

	/**
	 * Whether a render run of this Project ever settled (completed, partial or
	 * failed): a render after that is a re-render, never the first generation.
	 * An export's own run can settle while the first batch still renders, so it
	 * counts only once no clips' run is live.
	 * A stored fact, unlike the bounded event history. Scoped by Workspace, so
	 * it answers for this Workspace's Projects only; the caller's snapshot read
	 * decides access.
	 */
	async hasSettledRenderBatch(scope: ActorScope, projectId: string): Promise<boolean> {
		const runs = this.requirePrisma().workflowRun;
		const rendering = { projectId, project: { workspaceId: scope.workspaceId }, stage: "clip_rendering" } as const;
		const settled = { ...rendering, status: { in: ["completed", "partial", "failed"] } } satisfies Prisma.WorkflowRunWhereInput;
		if (await runs.findFirst({ where: { ...settled, ...notExportRun }, select: { id: true } })) return true;
		if (!(await runs.findFirst({ where: settled, select: { id: true } }))) return false;
		const live = await runs.findFirst({ where: { ...rendering, status: { in: ["queued", "running", "waiting"] }, ...notExportRun }, select: { id: true } });
		return live === null;
	}

	/**
	 * Persisted WorkflowEvent history for the Activity tab's initial paint. The
	 * read is bounded in SQL; the client applies its own tighter display cap.
	 */
	async getWorkflowHistory(
		scope: ActorScope,
		projectId: string,
	): Promise<WorkflowStageUpdatedEvent[]> {
		const access = await this.getProjectAccess(scope, projectId);
		if (access !== "owned") {
			return [];
		}

		const validated: WorkflowStageUpdatedEvent[] = [];
		for (const event of await getRecentWorkflowEvents(projectId, WORKFLOW_HISTORY_FETCH_LIMIT)) {
			const parsed = workflowStageUpdatedEventSchema.safeParse(event);
			if (parsed.success) {
				validated.push(parsed.data);
			}
		}
		return validated;
	}

	async getIngestSnapshot(scope: ActorScope, projectId: string) {
		await this.requireActor(scope, "content.view");
		const prisma = this.requirePrisma();
		// Read before the facts it covers: a lower bound of what the snapshot reflects.
		const lastSeq = await getLastWorkflowSeq(projectId);
		const [row, activeWorkflowRun, latestRun, hasRenderedVideo] = await Promise.all([
			prisma.project.findFirst({
				where: {
					id: projectId,
					workspaceId: scope.workspaceId,
					...accessibleProjectWhere(),
				},
				select: projectSnapshotSelect,
			}),
			liveProjectRun(prisma, projectId),
			prisma.workflowRun.findFirst({
				where: { projectId },
				orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
				select: workflowRunSnapshotSelect,
			}),
			this.hasRenderedVideo(projectId),
		]);

		if (!row) {
			return null;
		}

		const relevantRun = await withRenderEventProgress(prisma, activeWorkflowRun ?? latestRun, lastSeq);
		return {
			project: toProjectSnapshot(row),
			progress: deriveProjectListProgress({
				ingestStatus: row.ingestStatus,
				workflowRuns: await projectProgressRuns(prisma, relevantRun),
				hasRenderedVideo,
			}),
			activeRun: relevantRun ? toWorkflowRunSnapshot(relevantRun) : null,
			lastSeq,
		};
	}

	/**
	 * Where a person returning to a link import's Configure step (Step 2) lands:
	 * the rehydrated draft, the Project itself once a run already exists (Configure
	 * finished, so nothing is left to resume), or a fresh import when the Project
	 * is missing, is not a link import, or lost its draft pack.
	 */
	async getLinkResume(
		scope: ActorScope,
		projectId: string,
	): Promise<LinkResumeResult> {
		await this.requireActor(scope, "processing.consume");
		const snapshot = await this.getProjectSnapshot(scope, projectId);
		if (!snapshot.project) return { outcome: "restart" };
		if (snapshot.activeRun) return { outcome: "open_project" };
		const pack = await this.getLatestContentPack(scope, projectId);
		const linkImport = snapshot.project.sourceType === "youtube" || snapshot.project.sourceType === "link";
		// The whole draft (settings, language, switch, version) is this one row.
		const draft = pack ? storedConfigureDraft(pack) : null;
		if (pack?.draft === false) {
			// Finalize can commit settings while ingest is still queued. Refreshing
			// then must resume processing, including file/RSS imports with no run
			// yet. A link import whose start was refused once ingest was ready
			// reopens its committed settings read-only, with Try again.
			if (!linkImport || !draft || snapshot.project.ingestStatus !== "ready") return { outcome: "open_project" };
		} else if (!pack || !linkImport || !draft) {
			// queueLinkIngest writes the draft pack atomically with the Project, so
			// a missing one leaves nothing sane to rehydrate.
			return { outcome: "restart" };
		}
		const ingestStatus = (RESUMABLE_INGEST_STATUSES as readonly string[]).includes(
			snapshot.project.ingestStatus,
		)
			? (snapshot.project.ingestStatus as LinkResumeData["ingestStatus"])
			: "queued";
		const committedFinishing = pack.finishing === null ? null : (finishingSettingsSchema.safeParse(pack.finishing).data ?? null);
		return {
			outcome: "resume",
			data: {
				projectId: snapshot.project.id,
				title: snapshot.project.title,
				sourceProvider: snapshot.project.sourceProvider,
				sourceMediaUrl: snapshot.project.sourceMediaUrl,
				sourceInput: snapshot.project.sourceInput,
				languageCode: draft.languageCode,
				sourceDurationSec: snapshot.project.sourceEdgeSec,
				brandProfileId: snapshot.project.brandProfileId,
				brandTemplateId: snapshot.project.brandTemplateId,
				ingestStatus,
				ingestErrorCode: snapshot.project.ingestErrorCode,
				ingestFromDrivePicker: snapshot.ingestJobType === "drive_import",
				contentPack: draft.contentPack,
				finishing: draft.finishing,
				draftVersion: draft.version,
				canCommitFinishing: snapshot.project.createdByUserId === scope.actorUserId,
				committed: pack.draft
					? null
					: { finishing: committedFinishingOutcome({ finishing: committedFinishing, configure: { version: draft.version, languageCode: draft.languageCode, finishing: draft.finishing } }) },
			},
		};
	}

	/**
	 * The title YouTube publishes for a link, for the Commit step's editable
	 * title. Only YouTube links are looked up, always against the fixed oEmbed
	 * host with the link encoded as a parameter. Bounded to ~3s; any failure
	 * (timeout, other provider, private or deleted video) returns null and the
	 * title simply stays editable.
	 */
	async fetchLinkTitle(url: string): Promise<string | null> {
		if (detectLinkProvider(url) !== "youtube") return null;
		try {
			const response = await fetch(
				`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
				{ signal: AbortSignal.timeout(3000) },
			);
			if (!response.ok) return null;
			const payload = (await response.json()) as { title?: unknown };
			const title =
				typeof payload.title === "string" ? payload.title.trim() : "";
			return title || null;
		} catch {
			return null;
		}
	}

	async getWorkflowRun(
		scope: ActorScope,
		projectId: string,
		workflowRunId: string,
	) {
		const projectWhere = await this.resolveProjectScope(scope);
		const prisma = this.requirePrisma();
		const project = await prisma.project.findFirst({
			where: { id: projectId, AND: [projectWhere, accessibleProjectWhere()] },
			select: { id: true },
		});
		if (!project) return { run: null, lastSeq: 0 };
		// Read before the run it covers: a lower bound of what the snapshot reflects.
		const lastSeq = await getLastWorkflowSeq(projectId);
		// Scope by projectId so a run from another tenant's project can't be read
		// by passing a foreign workflowRunId to an owned project's route.
		const dbRun = await prisma.workflowRun.findFirst({
			where: { id: workflowRunId, projectId },
			select: workflowRunSnapshotSelect,
		});

		const run = await withRenderEventProgress(prisma, dbRun, lastSeq);
		return {
			run: run ? toWorkflowRunSnapshot(run) : null,
			lastSeq,
		};
	}

	async getTranscriptSnapshot(scope: ActorScope, projectId: string) {
		await this.requireActor(scope, "content.view");
		const prisma = this.requirePrisma();
		const row = await prisma.transcript.findFirst({
			where: {
				projectId,
				project: {
					workspaceId: scope.workspaceId,
					...accessibleProjectWhere(),
				},
			},
		});

		return row ? toTranscriptSnapshot(row) : null;
	}

	/** Status-only project-page read. Keeps the multi-thousand-word utterance
	 * payload off the Project page's refetches. `completedAt` changes whenever
	 * the words do, so a client holding the full transcript knows when to re-read it. */
	async getTranscriptStatusSnapshot(scope: ActorScope, projectId: string) {
		await this.requireActor(scope, "content.view");
		const prisma = this.requirePrisma();
		return prisma.transcript.findFirst({
			where: {
				projectId,
				project: {
					workspaceId: scope.workspaceId,
					...accessibleProjectWhere(),
				},
			},
			select: { status: true, errorCode: true, completedAt: true },
		});
	}

	/**
	 * Raw utterances for timeline/trim UIs. Deliberately skips the snapshot
	 * zod-parse: utterances were schema-validated when persisted, and
	 * re-validating ~8k word objects on every request added seconds of
	 * latency to an endpoint whose consumer re-normalizes anyway.
	 */
	async getTranscriptUtterancesRaw(scope: ActorScope, projectId: string) {
		await this.requireActor(scope, "content.view");
		const prisma = this.requirePrisma();
		const row = await prisma.transcript.findFirst({
			where: {
				projectId,
				project: {
					workspaceId: scope.workspaceId,
					...accessibleProjectWhere(),
				},
				status: "completed",
			},
			select: { utterancesJson: true },
		});

		return row ? (row.utterancesJson ?? []) : null;
	}

	async getTranscriptExport(
		scope: ActorScope,
		projectId: string,
		format: TranscriptExportFormat,
	) {
		const transcript = await this.getTranscriptSnapshot(scope, projectId);

		if (!transcript) {
			throw new ProjectServiceError(
				"transcript_not_found",
				"Transcript not found.",
			);
		}

		if (transcript.status !== "completed") {
			throw new ProjectServiceError(
				"transcript_not_ready",
				"The transcript is not ready.",
			);
		}

		const slug = (transcript.languageCode ?? "transcript").replace(
			/[^a-zA-Z0-9_-]/g,
			"-",
		);

		return {
			fileName: `${projectId}-${slug}.${format}`,
			body: exportTranscript(transcript, format),
			contentType:
				format === "txt"
					? "text/plain; charset=utf-8"
					: format === "srt"
						? "application/x-subrip; charset=utf-8"
						: "text/vtt; charset=utf-8",
		};
	}

	/**
	 * Regeneration consumes no further minutes, but it requires the Project's
	 * processing to have been settled by its first speech-to-text admission.
	 */
	async assertProjectProcessingSettled(
		scope: ActorScope,
		projectId: string,
	): Promise<void> {
		await this.requireActor(scope, "processing.consume");
		const usage = await this.requirePrisma().processingUsageReservation.findUnique(
			{ where: { projectId }, select: { workspaceId: true, state: true } },
		);
		if (usage?.workspaceId !== scope.workspaceId)
			throw new ProjectNotFoundError();
		if (usage.state !== "settled" && usage.state !== "refunded")
			throw new ProjectServiceError(
				"project_processing_not_settled",
				"This project has not been transcribed yet.",
			);
	}

	/**
	 * Settles the Project's processing minutes inside a speech-to-text admission
	 * transaction, before the Project generation lock. A refusal is recorded on
	 * the Ingest Job and Project in the same transaction and returned so the
	 * caller can commit it before reporting the typed failure.
	 */
	private async settleForGeneration(
		tx: Prisma.TransactionClient,
		workspaceId: string,
		projectId: string,
	): Promise<ExpectedDomainFailureError | null> {
		const project = await tx.project.findFirst({
			where: { id: projectId, workspaceId, ...accessibleProjectWhere() },
			select: { id: true },
		});
		if (!project) throw new ProjectNotFoundError();
		const settlement = await getProcessingUsage().settle(tx, projectId);
		if (settlement.outcome === "not_ready") {
			// A replay after a committed refusal reports the same typed failure.
			const failed = await tx.project.findUniqueOrThrow({
				where: { id: projectId },
				select: { ingestStatus: true, ingestErrorCode: true },
			});
			if (
				failed.ingestStatus === "failed" &&
				isProcessingUsageFailureCode(failed.ingestErrorCode)
			)
				throw new ExpectedDomainFailureError({
					code: failed.ingestErrorCode,
					kind: processingUsageFailureCatalog[failed.ingestErrorCode],
					message:
						userErrorMessage(failed.ingestErrorCode) ??
						"This project can't be processed on the current plan.",
				});
			throw new ProjectServiceError(
				"project_ingest_not_ready",
				"Project ingest is not ready.",
			);
		}
		if (settlement.outcome === "settled") return null;
		await getIngestJobLifecycle().refuseGeneration(
			tx,
			projectId,
			settlement.failure,
		);
		return settlement.failure;
	}

	async triggerGeneration(
		scope: ActorScope,
		projectId: string,
		/** Explicit settings, or the Recipe an integration request named. */
		input: GenerateProjectInput | { forceRegenerate: boolean; recipe: RecipeUse },
		idempotencyKey: string,
		options: {
			existingContentPackId?: string;
			mutation?: IntegrationMutation;
			/** Finishing for this generation. Only integration requests carry it. */
			finishing?: FinishingSettingsInput;
		} = {},
	) {
		const recipeUse = "recipe" in input ? input.recipe : null;
		const parsed = recipeUse ? null : generateProjectRequestSchema.parse(input);
		const forceRegenerate = recipeUse ? (input as { forceRegenerate: boolean }).forceRegenerate : parsed!.forceRegenerate;
		let finishing = options.finishing
			? finishingSettingsSchema.parse(options.finishing)
			: undefined;
		if ((finishing || recipeUse) && !options.mutation)
			throw new Error("Finishing and Recipes are asked for by integration requests only");
		if (recipeUse && finishing)
			throw new Error("A Recipe carries its own finishing");
		await this.requireActor(scope, "processing.consume");
		if (options.mutation) {
			const mutation = options.mutation;
			// An inline request commits its settings now; a Recipe is read when the
			// request is accepted, after any replay lookup.
			let settings: { contentPack: ContentPack; languageCode: string | null } | null = parsed
				? { contentPack: parsed.contentPack, languageCode: parsed.languageCode }
				: null;
			let usedRecipe: ResolvedRecipe | null = null;
			const accepted = await getOperationReceiptExecutor().execute<{
				workflowRunId: string;
				acceptedAt: string;
				initialSeq: number;
				recipe?: { id: string; revision: number };
			}>({
				identity: {
					workspaceId: scope.workspaceId,
					actorUserId: scope.actorUserId,
					command: "generate_clips",
					clientIdempotencyKey: mutation.clientIdempotencyKey,
				},
				input: recipeUse
					? {
							projectId,
							recipeId: recipeUse.id,
							forceRegenerate,
							contentPackId: options.existingContentPackId ?? null,
						}
					: {
							projectId,
							settings: parsed,
							contentPackId: options.existingContentPackId ?? null,
							finishing: finishing ?? null,
						},
				callback: receiptCallback(scope.workspaceId, mutation, (value: { workflowRunId: string }) => ({ kind: "generation", id: value.workflowRunId })),
				authorize: async () => {
					await this.requireActor(scope, "processing.consume");
				},
				beforeAccept: mutation.beforeAccept,
				prepare: recipeUse
					? async () => {
							usedRecipe = await recipeUse.resolve();
							settings = { contentPack: usedRecipe.contentPack, languageCode: usedRecipe.languageCode };
							finishing = usedRecipe.finishing ?? undefined;
						}
					: undefined,
				mutate: async (tx) => {
					const admission = await readExecutionAdmission(tx);
					const { contentPack, languageCode } = settings!;
					const refusal = await this.settleForGeneration(
						tx,
						scope.workspaceId,
						projectId,
					);
					if (refusal) return { refusal };
					await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${projectId}, 0))::text`;
					await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId}::uuid FOR UPDATE`;
					const project = await tx.project.findFirst({
						where: {
							id: projectId,
							workspaceId: scope.workspaceId,
							...accessibleProjectWhere(),
						},
						select: {
							id: true,
							ingestStatus: true,
							transcript: { select: { status: true } },
						},
					});
					if (!project) throw new ProjectNotFoundError();
					if (project.ingestStatus !== "ready")
						throw new ProjectServiceError(
							"project_ingest_not_ready",
							"Project ingest is not ready.",
						);
					if (forceRegenerate) {
						const active = await tx.workflowRun.findFirst({
							where: {
								projectId,
								stage: { in: ["stt", "moment_detection", "clip_rendering"] },
								status: { in: ["queued", "running", "waiting"] },
								...notPackageRun,
							},
							select: { id: true },
						});
						const pendingRender = await tx.clipRender.findFirst({
							where: {
								clip: { projectId },
								exportVariantId: null,
								status: { in: ["pending", "rendering"] },
							},
							select: { id: true },
						});
						if (active || pendingRender) {
							throw new ProjectServiceError(
								"project_has_active_workflow",
								"Generation or rendering is still in progress. Wait for it to finish before requesting a fresh generation.",
							);
						}
					}
					const reusable = !forceRegenerate
						? await tx.workflowRun.findFirst({
								where: {
									projectId,
									stage: "stt",
									...(project.transcript?.status === "completed"
										? {}
										: { status: { in: ["queued", "running", "waiting"] } }),
								},
								orderBy: { updatedAt: "desc" },
								select: { id: true, updatedAt: true },
							})
						: null;
					const contentPackId = options.existingContentPackId ?? null;
					if (!reusable) assertExecutionAdmissionOpen(admission);
					const admitted =
						reusable ??
						(await getWorkflowRunLifecycle().admitTranscript(
							{
								projectId,
								idempotencyKey,
								contentPackId,
								contentPack: contentPackId
									? undefined
									: parseStoredContentPack(contentPack),
								languageCode,
								transcriptProvider: STT_PROVIDER,
								transcriptProviderModel: STT_PROVIDER_MODEL,
							},
							tx,
						));
					const acceptedRun = await tx.workflowRun.findUniqueOrThrow({
						where: { id: admitted.id },
						select: {
							contentPack: true,
							project: { select: { languageCode: true } },
						},
					});
					if (
						!acceptedRun.contentPack ||
						acceptedRun.contentPack.draft ||
						operationFingerprint(
							parseStoredContentPack(acceptedRun.contentPack),
						) !== operationFingerprint(contentPack) ||
						acceptedRun.project.languageCode !== languageCode
					) {
						throw new ProjectServiceError(
							"generation_settings_conflict",
							"Existing generation uses different settings. Request a fresh generation with forceRegenerate after current work completes.",
						);
					}
					if (finishing) {
						await freezeRequestedFinishing(
							tx,
							scope,
							projectId,
							admitted.id,
							finishing,
							contentPack.defaultAspectRatio,
							Boolean(reusable),
						);
					}
					const events = await tx.workflowEvent.aggregate({
						where: { projectId },
						_max: { seq: true },
					});
					return {
						resourceType: "workflow_run",
						resourceId: admitted.id,
						value: {
							workflowRunId: admitted.id,
							acceptedAt:
								reusable?.updatedAt.toISOString() ?? new Date().toISOString(),
							initialSeq: events._max.seq ?? 0,
							...(usedRecipe && { recipe: acceptedRecipe(usedRecipe) }),
						},
					};
				},
			});
			return { ...accepted.value, replayed: accepted.replayed, receiptId: accepted.receiptId };
		}

		// Only explicit settings reach here: a Recipe is an integration input.
		if (!parsed) throw new Error("A Recipe is used by integration requests only");
		if (!idempotencyKey)
			throw new ProjectServiceError(
				"idempotency_key_required",
				"An idempotency key is required.",
			);
		const prisma = this.requirePrisma();
		const outcome = await prisma.$transaction(async (tx) => {
			const admission = await readExecutionAdmission(tx);
			const refusal = await this.settleForGeneration(
				tx,
				scope.workspaceId,
				projectId,
			);
			if (refusal) return { refusal };
			const project = await tx.project.findFirstOrThrow({
				where: { id: projectId },
				select: {
					ingestStatus: true,
					transcript: { select: { status: true } },
				},
			});
			if (project.ingestStatus !== "ready")
				throw new ProjectServiceError(
					"project_ingest_not_ready",
					"Project ingest is not ready.",
				);
			if (!parsed.forceRegenerate) {
				const reusable = await tx.workflowRun.findFirst({
					where: {
						projectId,
						...(project.transcript?.status === "completed"
							? {}
							: { status: { in: ["queued", "running", "waiting"] } }),
					},
					orderBy: { updatedAt: "desc" },
					select: { id: true, updatedAt: true },
				});
				if (reusable) {
					// Configure's pack freezes its Finishing onto a generation that
					// already exists, too, as the ingest hand-off would.
					if (options.existingContentPackId) await freezeCommittedPackOnItsGeneration(tx, { projectId, contentPackId: options.existingContentPackId });
					return { workflowRunId: reusable.id, acceptedAt: reusable.updatedAt };
				}
			}
			// A pack committed for this Project whose start was refused (Configure,
			// an import hand-off) starts as committed, with its language and
			// Finishing: the Project page's start never replaces it with a fresh
			// pack built from the form.
			const committed = options.existingContentPackId || parsed.forceRegenerate ? null : await unboundCommittedPack(tx, projectId);
			// Its settings are fixed: a start that names others is refused, never run without them.
			if (
				committed &&
				(operationFingerprint(committed.start.contentPack) !== operationFingerprint(parseStoredContentPack(parsed.contentPack)) ||
					committed.start.languageCode !== storedLanguageCode(parsed.languageCode))
			)
				throw new ProjectServiceError(
					"generation_settings_committed",
					"This project already has its settings. Start it with those settings.",
				);
			const contentPackId = options.existingContentPackId ?? committed?.id ?? null;
			assertExecutionAdmissionOpen(admission);
			const admitted = await getWorkflowRunLifecycle().admitTranscript(
				{
					projectId,
					idempotencyKey,
					contentPackId,
					contentPack: contentPackId
						? undefined
						: parseStoredContentPack(parsed.contentPack),
					languageCode: committed ? undefined : storedLanguageCode(parsed.languageCode),
					transcriptProvider: STT_PROVIDER,
					transcriptProviderModel: STT_PROVIDER_MODEL,
				},
				tx,
			);
			// Configure committed this pack: its Finishing is frozen with the run it
			// admits, as the ingest hand-off would, whichever reaches it first.
			if (contentPackId) await freezeCommittedPackFinishing(tx, { projectId, contentPackId, originRunId: admitted.id, reused: !admitted.created });
			return { workflowRunId: admitted.id, acceptedAt: new Date() };
		}, PROCESSING_USAGE_TRANSACTION);
		if ("refusal" in outcome) throw outcome.refusal;
		return {
			workflowRunId: outcome.workflowRunId,
			acceptedAt: outcome.acceptedAt.toISOString(),
			initialSeq: await getLastWorkflowSeq(projectId),
		};
	}

	async queueLinkIngest(
		scope: ActorScope,
		input: LinkIngestInput,
		options: {
			generationContext?: IntakeGenerationContext;
			mutation?: IntegrationMutation;
			/** The integration command this intake's receipt belongs to. */
			command?: "submit_video" | "create_captioned_video";
			/** A Recipe supplies the Brand Profile and generation context. */
			recipe?: RecipeUse;
			/** The browser's Configure draft, written as the first draft pack. */
			draft?: GenerationDraft;
		} = {},
	) {
		const parsed = linkIngestSchema.parse(input);
		return this.acceptLinkIntake(
			scope,
			parsed,
			async () => {
				const provider = detectLinkProvider(parsed.url);
				if (!provider || (provider === "youtube" && !youtubeMediaId(parsed.url))) {
					throw new LinkUnsupportedSourceError();
				}
				if (provider === "youtube") await requireYouTubeImport(scope.workspaceId);
				return {
					provider,
					sourceType: provider === "youtube" ? "youtube" : "link",
					sourceUrl: parsed.url,
					defaultTitle: "Link Import",
					job: {
						jobType: "link_import",
						payload: {
							url: parsed.url,
							provider,
							requestedTitle: parsed.title ?? null,
						},
					},
				};
			},
			options,
		);
	}

	/**
	 * A file chosen in the Google Drive Picker. The server reads the file's name,
	 * size, type and duration from Drive, then admits it like a link import. The
	 * browser's short-lived access token is sealed on the Ingest Job and cleared
	 * by every terminal transition.
	 */
	async queueDriveIngest(
		scope: ActorScope,
		input: DriveIngestInput,
		options: { files?: DriveFileReader; draft?: GenerationDraft } = {},
	) {
		const { fileId, accessToken, ...settings } = driveIngestSchema.parse(input);
		return this.acceptLinkIntake(
			scope,
			settings,
			async () => {
				// Sealing first fails fast when the encryption key is missing.
				const cipher = createDriveTokenCipher();
				const file = await (options.files ?? googleDriveFileReader).read({
					fileId,
					accessToken,
				});
				return {
					provider: "gdrive",
					sourceType: "link",
					sourceUrl: googleDriveFileViewUrl(file.fileId),
					defaultTitle:
						file.name.replace(/\.[^/.]+$/, "").trim().slice(0, 200) ||
						"Drive Import",
					declaredSeconds: file.durationSeconds,
					job: {
						jobType: "drive_import",
						payload: { fileId: file.fileId, fileName: file.name },
						sourceCredential: cipher.seal(accessToken),
					},
				};
			},
			{ draft: options.draft },
		);
	}

	private async acceptLinkIntake(
		scope: ActorScope,
		parsed: Omit<LinkIngestInput, "url">,
		resolveSource: () => Promise<LinkIntakeSource>,
		options: {
			generationContext?: IntakeGenerationContext;
			mutation?: IntegrationMutation;
			command?: "submit_video" | "create_captioned_video";
			recipe?: RecipeUse;
			draft?: GenerationDraft;
		},
	) {
		const prisma = this.requirePrisma();
		const actor = await this.requireActor(scope, "processing.consume");
		const { draft } = options;
		// Browser intake writes its Configure draft; integrations commit runnable settings.
		if (!draft === !(options.generationContext || options.recipe)) {
			throw new Error("A link intake carries either the browser's Configure draft or integration settings");
		}
		if (options.recipe && (!options.mutation || options.generationContext || parsed.brandProfileId !== undefined)) {
			throw new Error("A Recipe replaces the generation context and Brand Profile of an integration request");
		}
		const replayExisting = async (existing: Project & { ingestJobs: Array<{ id: string; payload: Prisma.JsonValue }> }) => {
			if (existing.workspaceId !== actor.workspaceId) throw new ProjectNotFoundError();
			const job = existing.ingestJobs[0];
			if (!job) throw new ProjectServiceError("ingest_job_missing", "The ingest job is unavailable.");
			await prisma.$transaction(tx => getIngestJobLifecycle().queueExecutionWithinTransaction(tx, job.id));
			// A replayed Commit answers with the draft the first one stored (and any
			// save since), never the retry's settings, which the server did not take.
			return { project: toProjectSnapshot(existing), queuedJobId: job.id, draft: draft ? await this.storedLinkDraft(existing.id, job.payload) : null };
		};

		// Idempotent replay: the same commit token returns the already-created
		// project instead of importing twice (double-click, retried request).
		if (parsed.commitToken && !options.mutation) {
			const existing = await prisma.project.findUnique({
				where: { commitToken: parsed.commitToken },
				include: { ingestJobs: { orderBy: { createdAt: "desc" }, take: 1 } },
			});
			if (existing) {
				return replayExisting(existing);
			}
		}

		let source: LinkIntakeSource;
		let brand: IntakeBrand;
		let createdAt: Date;
		let pack: ContentPack;
		let generationContext = options.generationContext;
		let usedRecipe: ResolvedRecipe | null = null;
		const prepare = async () => {
			// A named Recipe is read here, after the replay lookup: its settings
			// commit with this intake, and the request fingerprint holds only its ID.
			if (options.recipe) {
				const recipe = await options.recipe.resolve();
				usedRecipe = recipe;
				generationContext = { ...buildRecipeGenerationContext(recipe), recipe: acceptedRecipe(recipe) };
			}
			source = await resolveSource();

			// Assistant intake treats an omitted Brand Profile as the Workspace
			// default, resolved after replay lookup so retries keep their identity.
			// A Recipe states its own choice, including none.
			const profileId = options.recipe
				? usedRecipe!.brandProfileId
				: parsed.brandProfileId === undefined && options.mutation
					? await brandProfileService.getApplicableDefaultId(actor)
					: (parsed.brandProfileId ?? null);
			brand = await resolveIntakeBrand(actor, {
				profileId,
				templateId: parsed.brandTemplateId,
			});
			createdAt = new Date();

			// Browser intake writes its draft and waits for Configure; MCP commits
			// runnable settings in the same transaction as its Project and Ingest Job.
			pack = contentPackSchema.parse(generationContext ? generationContext.contentPack : draft!.contentPack);
		};

		const create = async (tx: Prisma.TransactionClient) => {
			// Admission reserves minutes and capacity under the Workspace usage
			// lock before anything else in the acceptance transaction.
			const projectId = randomUUID();
			await getProcessingUsage().reserve(tx, {
				workspaceId: actor.workspaceId,
				projectId,
				actorUserId: actor.actorUserId,
				intakeKind: "link",
				declaredSeconds: source.declaredSeconds,
			});
			const retention = await projectRetentionService.assignmentForWorkspace(
				tx,
				actor.workspaceId,
				createdAt,
			);
			const createdProject = await tx.project.create({
				data: {
					id: projectId,
					workspaceId: actor.workspaceId,
					createdByUserId: actor.actorUserId,
					updatedByUserId: actor.actorUserId,
					title: parsed.title ?? source.defaultTitle,
					sourceMediaUrl: source.sourceUrl,
					sourceType: source.sourceType,
					sourceProvider: source.provider,
					sourceInput: source.sourceUrl,
					ingestStatus: "queued",
					// As declared; the import replaces it with the probed length.
					sourceDurationSeconds: source.declaredSeconds ?? null,
					languageCode: generationContext
						? generationContext.languageCode
						: storedLanguageCode(draft!.languageCode),
					commitToken: options.mutation ? null : (parsed.commitToken ?? null),
					...intakeBrandColumns(brand),
					createdAt,
					retentionPolicyKey: retention?.retentionPolicyKey ?? null,
					expiresAt: retention?.expiresAt ?? null,
				},
			});
			await recordIntakeBrandApplied(tx, actor, createdProject.id, brand);

			const createdPack = await tx.contentPack.create({
				data: {
					projectId: createdProject.id,
					...(generationContext ? intakeContentPackData(generationContext) : parseStoredContentPack(pack)),
					draft: !generationContext,
					...(draft && { configureDraft: configureDraftRecord({ ...draft, languageCode: storedLanguageCode(draft.languageCode) }, FIRST_CONFIGURE_DRAFT_VERSION) as Prisma.InputJsonValue }),
				},
			});
			const createdJob = await getIngestJobLifecycle().enqueue(tx, {
				projectId: createdProject.id,
				...source.job,
				acquisition: freezeIngestAcquisition({ id: createdPack.id, draft: createdPack.draft, captionedVideo: parseStoredContentPack(createdPack).captionedVideo ?? null }),
			});

			return { project: createdProject, jobId: createdJob.id, draft: draft ? storedConfigureDraft(createdPack) : null };
		};
		if (options.mutation) {
			const mutation = options.mutation;
			const accepted = await getOperationReceiptExecutor().execute({
				identity: {
					workspaceId: actor.workspaceId,
					actorUserId: actor.actorUserId,
					command: options.command ?? "submit_video",
					clientIdempotencyKey: mutation.clientIdempotencyKey,
				},
				input: {
					source: parsed,
					...(options.recipe
						? { recipeId: options.recipe.id }
						: { generationContext: options.generationContext ?? null }),
				},
				callback: receiptCallback(actor.workspaceId, mutation, (value: { queuedJobId: string }) => ({ kind: "intake", id: value.queuedJobId })),
				authorize: async () => {
					await this.requireActor(scope, "processing.consume");
				},
				beforeAccept: mutation.beforeAccept,
				prepare,
				mutate: async (tx) => {
					const created = await create(tx);
					return {
						resourceType: "ingest_job",
						resourceId: created.jobId,
						value: {
							project: toProjectSnapshot(created.project),
							queuedJobId: created.jobId,
							...(usedRecipe && { recipe: acceptedRecipe(usedRecipe) }),
						},
					};
				},
			});
			return { ...accepted.value, replayed: accepted.replayed, receiptId: accepted.receiptId };
		}
		await prepare();
		try {
			const created = await prisma.$transaction(
				create,
				PROCESSING_USAGE_TRANSACTION,
			);
			return {
				project: toProjectSnapshot(created.project),
				queuedJobId: created.jobId,
				draft: created.draft,
			};
		} catch (error) {
			if (isUniqueConstraintError(error) && parsed.commitToken) {
				const winner = await prisma.project.findUnique({
					where: { commitToken: parsed.commitToken },
					include: { ingestJobs: { orderBy: { createdAt: "desc" }, take: 1 } },
				});
				if (winner) return replayExisting(winner);
			}
			throw error;
		}
	}

	async previewRssFeed(scope: ActorScope, rssUrl: string) {
		await this.requireActor(scope, "processing.consume");
		const parsed = rssPreviewSchema.parse({ rssUrl });
		const { getOutboundProbeService } = await import("./outbound-probe-runtime");
		return getOutboundProbeService().admit(scope, { kind: "rss_feed", url: parsed.rssUrl, etag: null, lastModified: null });
	}

	async importFromRss(
		scope: ActorScope,
		input: RssImportInput,
		generationContext?: IntakeGenerationContext,
	) {
		const parsed = rssImportSchema.parse(input);
		// Authorize before performing remote network I/O. importResolvedRssEpisodes
		// repeats this check because it is also called directly by Autopilot.
		await this.requireActor(scope, "processing.consume");
		const feed = await fetchRssFeed(parsed.rssUrl, { scope });
		const episodesById = new Map(
			feed.episodes.map((episode) => [episode.id, episode]),
		);
		const episodes = parsed.episodeIds.map((episodeId) => {
			const episode = episodesById.get(episodeId);
			if (!episode) {
				throw new ProjectServiceError(
					"rss_episode_not_found",
					"RSS episode not found.",
				);
			}
			return episode;
		});

		return this.importResolvedRssEpisodes(
			scope,
			{
				rssUrl: feed.finalUrl,
				episodes,
				titlePrefix: parsed.titlePrefix,
				brandProfileId: parsed.brandProfileId,
				commitToken: parsed.commitToken,
			},
			{
				generationContext,
				// The browser's Finishing is accepted for new work, after the commit-token replay.
				...(generationContext?.finishing && {
					admitNew: () => admitFirstPartyFinishing(scope, generationContext.finishing!, generationContext.contentPack.defaultAspectRatio),
				}),
			},
		);
	}

	async importZoomRecording(scope: ActorScope, input: {
		source: AutopilotImportSource; connectionId: string;
		beforeAutopilotAdmit?: (tx: Prisma.TransactionClient) => Promise<void>;
    confirmIngest?: (ids: readonly string[]) => Promise<void>;
		notification: ZoomRecordingNotification; titlePrefix: string | null;
		recipe: ResolvedRecipe;
	}) {
		const item = input.notification;
		return this.importResolvedMediaEpisodes(scope, {
			sourceInput: zoomRecordingIdentity(item.meetingUuid, item.recordingId),
			episodes: [{ id: zoomRecordingIdentity(item.meetingUuid, item.recordingId), title: item.topic, enclosureUrl: zoomRecordingIdentity(item.meetingUuid, item.recordingId), durationSeconds: item.durationSeconds, mimeType: "video/mp4" }],
			titlePrefix: input.titlePrefix ?? undefined,
			brandProfileId: input.recipe.brandProfileId,
		}, {
			autopilotSource: input.source,
			beforeAutopilotAdmit: input.beforeAutopilotAdmit,
      confirmIngest: input.confirmIngest,
			generationContext: { contentPack: input.recipe.contentPack, languageCode: input.recipe.languageCode, finishing: input.recipe.finishing, recipe: acceptedRecipe(input.recipe) },
			zoom: { connectionId: input.connectionId, meetingUuid: item.meetingUuid, recordingId: item.recordingId },
		});
	}

	/**
	 * Internal authoritative RSS admission path. The caller must supply episodes
	 * returned by fetchRssFeed; public/UI callers go through importFromRss,
	 * which re-fetches and resolves client-submitted IDs server-side.
	 */
	async importResolvedRssEpisodes(
		scope: ActorScope,
		input: {
			rssUrl: string;
			episodes: Array<{
				id: string;
				title: string;
				enclosureUrl: string;
				publishedAt?: string | null;
				durationSeconds?: number | null;
				mimeType?: string | null;
			}>;
			titlePrefix?: string;
			brandProfileId?: string | null;
			commitToken?: string;
		},
		options: {
			generationContext?: IntakeGenerationContext;
			autopilotSource?: AutopilotImportSource;
			beforeAutopilotAdmit?: (tx: Prisma.TransactionClient) => Promise<void>;
    confirmIngest?: (ids: readonly string[]) => Promise<void>;
			admitNew?: () => Promise<void>;
		} = {},
	) {
		const { rssUrl, ...media } = input;
		return this.importResolvedMediaEpisodes(scope, { ...media, sourceInput: rssUrl }, options);
	}

	private async importResolvedMediaEpisodes(
		scope: ActorScope,
		input: {
			sourceInput: string;
			episodes: Array<{
				id: string;
				title: string;
				enclosureUrl: string;
				publishedAt?: string | null;
				durationSeconds?: number | null;
				mimeType?: string | null;
			}>;
			titlePrefix?: string;
			brandProfileId?: string | null;
			commitToken?: string;
		},
		options: {
			generationContext?: IntakeGenerationContext;
			autopilotSource?: AutopilotImportSource;
			beforeAutopilotAdmit?: (tx: Prisma.TransactionClient) => Promise<void>;
    confirmIngest?: (ids: readonly string[]) => Promise<void>;
			zoom?: { connectionId: string; meetingUuid: string; recordingId: string };
			/** Acceptance checks for new work, run after the replay lookups. */
			admitNew?: () => Promise<void>;
		} = {},
	) {
		if (input.episodes.length < 1 || input.episodes.length > 10) {
			throw new ProjectServiceError(
				"rss_episode_count_invalid",
				"Select exactly one RSS episode.",
			);
		}
		if (input.commitToken && input.episodes.length !== 1) {
			throw new ProjectServiceError(
				"rss_commit_token_requires_single_episode",
				"The RSS commit token requires one episode.",
			);
		}

		const prisma = this.requirePrisma();
		const actor = await this.requireActor(scope, "processing.consume");
    const repairIngestWake = async (projectId: string) => {
      const reference = await prisma.$transaction(async tx => {
      const project = await tx.project.findFirst({ where: { id: projectId, workspaceId: actor.workspaceId }, select: { id: true } });
      if (!project) throw new ProjectNotFoundError();
      const job = await tx.ingestJob.findFirst({ where: { projectId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
      if (!job) throw new ProjectServiceError("rss_ingest_job_missing", "The RSS ingest job is unavailable.");
      return getIngestJobLifecycle().queueExecutionWithinTransaction(tx, job.id);
      });
      if (reference) await options.confirmIngest?.([reference.dispatchId]);
    };

		if (options.autopilotSource?.ruleId && input.episodes.length === 1) {
			const existing = await prisma.autopilotEpisode.findUnique({
				where: {
					ruleId_episodeId: {
						ruleId: options.autopilotSource?.ruleId,
						episodeId: input.episodes[0]!.id,
					},
				},
			});
			if (existing) {
        if (existing.projectId) await repairIngestWake(existing.projectId);
        return { count: 0, projects: [] };
      }
		}
		if (input.commitToken) {
			const existing = await prisma.project.findUnique({
				where: { commitToken: input.commitToken },
				include: { ingestJobs: { orderBy: { createdAt: "desc" }, take: 1 } },
			});
			if (existing) {
				if (existing.workspaceId !== actor.workspaceId) {
					throw new ProjectNotFoundError();
				}
				await repairIngestWake(existing.id);
				const queuedJobId = existing.ingestJobs[0]?.id;
				if (!queuedJobId) {
					throw new ProjectServiceError(
						"rss_ingest_job_missing",
						"The RSS ingest job is unavailable.",
					);
				}
				return {
					count: 1,
					projects: [{ project: toProjectSnapshot(existing), queuedJobId }],
				};
			}
		}
		await options.admitNew?.();

    const sourceOwner = options.zoom ? await prisma.zoomConnection.findUnique({where:{id:options.zoom.connectionId},select:{userId:true}}) : null;
		const brand = await resolveIntakeBrand(actor, {
			profileId: input.brandProfileId ?? null,
		});

		const createdProjects: Array<{
			project: ProjectSnapshot;
			queuedJobId: string;
		}> = [];
		// Each episode is admitted in its own transaction. Episodes that don't
		// fit the remaining minutes or capacity are reported, not admitted;
		// Autopilot retries them on its next accepted cycle.
		const notAdmitted: Array<{
			episodeId: string;
			code: ProcessingUsageError["code"];
		}> = [];
		let firstRefusal: ProcessingUsageError | null = null;

		for (const episode of input.episodes) {
			const createdAt = new Date();
			let project: Project;
			let jobId: string;
			try {
				const created = await prisma.$transaction(async (tx) => {
					await requireExecutionAdmissionOpen(tx);
          const intakeActors=[...new Set([actor.actorUserId,...(sourceOwner?[sourceOwner.userId]:[])])].sort();
          for(const user of intakeActors)await tx.$queryRaw`SELECT id FROM "User" WHERE id=${user}::uuid FOR SHARE`;
          for(const user of intakeActors)await tx.$queryRaw`SELECT id FROM "WorkspaceMember" WHERE "workspaceId"=${actor.workspaceId}::uuid AND "userId"=${user}::uuid FOR SHARE`;
          await lockWorkspaceUsage(tx, actor.workspaceId);
          await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id=${actor.workspaceId}::uuid FOR SHARE`;
					const retention = await projectRetentionService.assignmentForWorkspace(
						tx,
						actor.workspaceId,
						createdAt,
					);
					const authority = options.autopilotSource ? await freezeAutopilotFinishingAuthority(tx, { workspaceId: actor.workspaceId, actorUserId: actor.actorUserId, source: options.autopilotSource, recipe: options.generationContext?.recipe, finishing: options.generationContext?.finishing, contentPack: options.generationContext?.contentPack, languageCode: options.generationContext?.languageCode, brandProfileId: input.brandProfileId ?? null }) : null;
					if (options.zoom) {
						await tx.$queryRaw`SELECT "id" FROM "ZoomConnection" WHERE "id" = ${options.zoom.connectionId}::uuid FOR UPDATE`;
						const live = await tx.autopilotRule.findFirst({ where: { id: options.autopilotSource?.ruleId, workspaceId: actor.workspaceId, sourceKind: "zoom", status: "active", zoomConnectionId: options.zoom.connectionId, zoomConnection: { revokedAt: null, refreshOutcomeUnknown: false, accessTokenEncrypted: { not: null }, refreshTokenEncrypted: { not: null }, workspaceId: actor.workspaceId, userId: sourceOwner?.userId ?? "00000000-0000-0000-0000-000000000000" } } });
						if (!live) throw new ZoomError("zoom_rule_changed");
					}
					await options.beforeAutopilotAdmit?.(tx);
					const projectId = randomUUID();
					await getProcessingUsage().reserve(tx, {
						workspaceId: actor.workspaceId,
						projectId,
						actorUserId: actor.actorUserId,
						intakeKind: options.zoom ? "link" : "rss",
						declaredSeconds: episode.durationSeconds ?? null,
					});
					if (options.autopilotSource?.ruleId) {
						// This unique insert is the admission fence. Project, ingest job,
						// generation context, and dedup row commit or roll back together.
						await tx.autopilotEpisode.create({
							data: {
								ruleId: options.autopilotSource?.ruleId,
								episodeId: episode.id,
							},
						});
					}

					const createdProject = await tx.project.create({
						data: {
							id: projectId,
							workspaceId: actor.workspaceId,
							createdByUserId: actor.actorUserId,
							updatedByUserId: actor.actorUserId,
							title: input.titlePrefix
								? `${input.titlePrefix} - ${episode.title}`
								: episode.title,
							sourceMediaUrl: episode.enclosureUrl,
							sourceType: options.zoom ? "zoom" : "rss",
							sourceInput: options.zoom ? input.sourceInput : redactUrlForDisplay(input.sourceInput),
							ingestStatus: "queued",
							sourceMimeType: episode.mimeType ?? null,
							sourceDurationSeconds: episode.durationSeconds ?? null,
							languageCode: storedLanguageCode(options.generationContext?.languageCode),
							commitToken: input.commitToken ?? null,
							...intakeBrandColumns(brand),
							createdAt,
							retentionPolicyKey: retention?.retentionPolicyKey ?? null,
							expiresAt: retention?.expiresAt ?? null,
						},
					});
					await recordIntakeBrandApplied(tx, actor, createdProject.id, brand);

					let acquisition = freezeIngestAcquisition();
					if (options.generationContext) {
						const createdPack = await tx.contentPack.create({
							data: {
								projectId: createdProject.id,
								...intakeContentPackData(options.generationContext),
								// Only this import names a rule: a generation's finishing copies it,
								// and Standing Grants cover finishing by it.
								autopilotRuleId: options.autopilotSource?.ruleId ?? null,
								autopilotAuthority: authority ?? Prisma.DbNull,
							},
						});
						acquisition = freezeIngestAcquisition({ id: createdPack.id, draft: createdPack.draft, captionedVideo: parseStoredContentPack(createdPack).captionedVideo ?? null });
					}
					const createdJob = await getIngestJobLifecycle().enqueue(tx, {
						projectId: createdProject.id,
						jobType: options.zoom ? "zoom_import" : "rss_import",
						payload: options.zoom ? { connectionId: options.zoom.connectionId, meetingUuid: options.zoom.meetingUuid, recordingId: options.zoom.recordingId } : { rssUrl: input.sourceInput, episode },
						acquisition,
					});

					if (options.autopilotSource?.ruleId) {
						await tx.autopilotEpisode.update({
							where: {
								ruleId_episodeId: {
									ruleId: options.autopilotSource?.ruleId,
									episodeId: episode.id,
								},
							},
							data: { projectId: createdProject.id },
						});
						await appendWorkspaceEvent(tx, {
							workspaceId: actor.workspaceId,
							projectId: createdProject.id,
							type: "autopilot.episode_imported",
							subject: {
								ruleId: options.autopilotSource?.ruleId,
								projectId: createdProject.id,
								episodeId: episode.id,
							},
							dedupeKey: `autopilot.episode_imported:${createdProject.id}`,
						});
					}

					return { project: createdProject, jobId: createdJob.id, dispatchIds: [createdJob.dispatchId] };
				}, PROCESSING_USAGE_TRANSACTION);
        await options.confirmIngest?.(created.dispatchIds);
				project = created.project;
				jobId = created.jobId;
			} catch (error) {
				if (error instanceof ProcessingUsageError) {
					notAdmitted.push({ episodeId: episode.id, code: error.code });
					firstRefusal ??= error;
					continue;
				}
				if (isUniqueConstraintError(error)) {
					if (options.autopilotSource?.ruleId) {
						const winner = await prisma.autopilotEpisode.findUnique({
							where: {
								ruleId_episodeId: {
									ruleId: options.autopilotSource?.ruleId,
									episodeId: episode.id,
								},
							},
							include: { project: { include: { ingestJobs: { take: 1 } } } },
						});
						if (winner) { if (winner.projectId) await repairIngestWake(winner.projectId); continue; }
					}
					if (input.commitToken) {
						const winner = await prisma.project.findUnique({
							where: { commitToken: input.commitToken },
							include: {
								ingestJobs: { orderBy: { createdAt: "desc" }, take: 1 },
							},
						});
						if (winner && winner.workspaceId === actor.workspaceId) {
              await repairIngestWake(winner.id);
							const queuedJobId = winner.ingestJobs[0]?.id;
							if (!queuedJobId) {
								throw new ProjectServiceError(
									"rss_ingest_job_missing",
									"The RSS ingest job is unavailable.",
								);
							}
							createdProjects.push({
								project: toProjectSnapshot(winner),
								queuedJobId,
							});
							continue;
						}
					}
				}
				throw error;
			}

			createdProjects.push({
				project: toProjectSnapshot(project),
				queuedJobId: jobId,
			});
		}

		if (createdProjects.length === 0 && firstRefusal) throw firstRefusal;
		return {
			count: createdProjects.length,
			projects: createdProjects,
			notAdmitted,
		};
	}

	async getTranscriptForWorker(projectId: string) {
		const prisma = this.requirePrisma();
		return prisma.transcript.findUnique({
			where: { projectId },
		});
	}

	/**
	 * The Configure draft of the pack a link Commit wrote, named by its ingest
	 * job's acquisition (a retried job keeps it). A later generation's pack,
	 * which has no Configure record, never answers a replay.
	 */
	private async storedLinkDraft(projectId: string, jobPayload: Prisma.JsonValue) {
		const acquisition = jobPayload && typeof jobPayload === "object" && !Array.isArray(jobPayload) ? jobPayload.acquisition : null;
		const packId = ingestAcquisitionSchema.safeParse(acquisition).data?.contentPackId;
		const pack = packId ? await this.requirePrisma().contentPack.findFirst({ where: { id: packId, projectId } }) : null;
		const draft = pack ? storedConfigureDraft(pack) : null;
		// Commit writes the draft with the Project and names it on its job, so a replay always finds it.
		if (!draft) throw new Error("A link Commit's pack has no Configure draft");
		return draft;
	}

	async getLatestContentPack(scope: ActorScope, projectId: string) {
		await this.requireActor(scope, "content.view");
		const prisma = this.requirePrisma();
		return prisma.contentPack.findFirst({
			where: {
				projectId,
				project: {
					workspaceId: scope.workspaceId,
					...accessibleProjectWhere(),
				},
			},
			orderBy: { createdAt: "desc" },
		});
	}

	async getProjectBrandSnapshot(
		scope: ActorScope,
		projectId: string,
	): Promise<unknown | null> {
		await this.requireActor(scope, "content.view");
		const prisma = this.requirePrisma();
		const row = await prisma.project.findFirst({
			where: {
				id: projectId,
				workspaceId: scope.workspaceId,
				...accessibleProjectWhere(),
			},
			select: { brandSnapshot: true },
		});
		return row?.brandSnapshot ?? null;
	}

	/** The brand audio frozen into the Project when its Brand Profile was
	 * applied; empty when there was no profile or it had none. */
	async getProjectBrandAudio(
		scope: ActorScope,
		projectId: string,
	): Promise<BrandAudioSnapshot> {
		await this.requireActor(scope, "content.view");
		const prisma = this.requirePrisma();
		const row = await prisma.project.findFirst({
			where: {
				id: projectId,
				workspaceId: scope.workspaceId,
				...accessibleProjectWhere(),
			},
			select: { brandProfileSnapshot: true },
		});
		const snapshot = brandProfileSnapshotSchema.safeParse(row?.brandProfileSnapshot);
		if (!snapshot.success) return { music: [], sfx: [] };
		const { music, sfx } = snapshot.data.audio;
		const assetIds = [...new Set([...music, ...sfx].map((track) => track.assetId))];
		if (assetIds.length === 0) return { music, sfx };
		// The frozen snapshot outlives a library delete: list only tracks whose row is live (curated or this Workspace's).
		const live = await prisma.audioAsset.findMany({
			where: { id: { in: assetIds }, deletedAt: null, OR: [{ userId: null }, { workspaceId: scope.workspaceId }] },
			select: { id: true },
		});
		const liveIds = new Set(live.map((row) => row.id));
		return {
			music: music.filter((track) => liveIds.has(track.assetId)),
			sfx: sfx.filter((track) => liveIds.has(track.assetId)),
		};
	}

	/**
	 * What the transcription stage does for this run: transcribe the speech, or
	 * complete at once with supplied or empty captions. This is the only place
	 * speech-to-text is skipped; `planTranscript` states the rule.
	 */
	async getTranscriptPlanForWorker(run: {
		projectId: string;
		contentPackId: string | null;
	}) {
		const prisma = this.requirePrisma();
		const project = await prisma.project.findUnique({
			where: { id: run.projectId },
			select: {
				sourceProbe: true,
				sourceDurationSeconds: true,
				languageCode: true,
			},
		});
		const pack = await this.getContentPackForRun(run);
		const probe = sourceProbeSchema.safeParse(project?.sourceProbe);
		return {
			plan: planTranscript({
				captionedVideo: pack ? parseStoredContentPack(pack).captionedVideo : undefined,
				sourceProbe: probe.success ? probe.data : null,
			}),
			durationSeconds: project?.sourceDurationSeconds ?? null,
			// "auto" is a form value, not a transcript language.
			languageCode: sourceLanguageCodeSchema.safeParse(project?.languageCode).data ?? null,
		};
	}

	/** Whether this generation can finish with no speech: a caption-only run needs none. */
	async runAllowsEmptyTranscript(workflowRunId: string): Promise<boolean> {
		const run = await this.requirePrisma().workflowRun.findUnique({
			where: { id: workflowRunId },
			select: { contentPack: { select: { mode: true } } },
		});
		return run?.contentPack?.mode === "caption_only";
	}

	/** The source's exact probed duration. Project.sourceDurationSeconds is rounded. */
	async getSourceProbeDurationForWorker(projectId: string): Promise<number | null> {
		const row = await this.requirePrisma().project.findUnique({
			where: { id: projectId },
			select: { sourceProbe: true },
		});
		const probe = sourceProbeSchema.safeParse(row?.sourceProbe);
		return probe.success ? probe.data.durationSec : null;
	}

	/** The language captions are cased, shaped and directed in: what the
	 * transcript detected, else the language the project asked for. */
	async getCaptionLanguage(scope: ActorScope, projectId: string): Promise<string | null> {
		await this.requireActor(scope, "content.view");
		const row = await this.requirePrisma().project.findFirst({
			where: { id: projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
			select: { languageCode: true, transcript: { select: { languageCode: true } } },
		});
		return row ? (row.transcript?.languageCode ?? row.languageCode ?? null) : null;
	}

	/**
	 * What the Studio's speech cleanup reads for one saved clip:
	 * - `utterances`: the source transcript exactly as the AI analysis reads it
	 *   (`speechCleanupWords` numbers its words), null until it is completed;
	 * - the Pause Ranges of its Source Audio and its tagged audio events, each
	 *   null when not measured (or no longer valid);
	 * - `analysis`: the settled Speech Cleanup Analysis of the clip's current
	 *   subject (`current`, a re-analysis replays it free), else the latest one
	 *   generation linked to this clip (provenance only).
	 */
	async getClipSpeechCleanupSource(scope: ActorScope, projectId: string, clipId: string): Promise<ClipSpeechCleanupSource> {
		await this.requireActor(scope, "content.view");
		const prisma = this.requirePrisma();
		const clip = await prisma.clip.findFirst({
			where: { id: clipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
			select: {
				startSec: true,
				endSec: true,
				project: { select: { transcript: { select: {
					id: true, status: true, selectionContentHash: true, utterancesJson: true, audioEventsJson: true,
					sourceAudio: { select: { pauseRanges: true } },
				} } } },
			},
		});
		const transcript = clip?.project.transcript ?? null;
		const pauseRanges = encodedPauseRangesSchema.safeParse(transcript?.sourceAudio?.pauseRanges);
		const audioEvents = audioEventsSchema.safeParse(transcript?.audioEventsJson);
		const parsedUtterances = transcript?.status === "completed" ? transcriptUtteranceSchema.array().safeParse(transcript.utterancesJson ?? []) : null;
		const utterances = parsedUtterances?.success ? parsedUtterances.data : null;
		let analysis: ClipSpeechCleanupSource["analysis"] = null;
		if (clip && transcript && utterances) {
			const subjectHash = await speechCleanupSubject({
				workspaceId: scope.workspaceId,
				transcriptId: transcript.id,
				transcriptContentHash: transcript.selectionContentHash,
				window: { startSec: clip.startSec, endSec: clip.endSec },
			}).then((subject) => subject.subjectHash, () => null);
			const select = { id: true, subjectHash: true, resultJson: true } as const;
			const row =
				(subjectHash
					? await prisma.speechCleanupAnalysis.findFirst({ where: { subjectHash, workspaceId: scope.workspaceId, state: "settled" }, select })
					: null) ??
				(await prisma.speechCleanupAnalysis.findFirst({
					where: { clipId, workspaceId: scope.workspaceId, state: "settled" },
					orderBy: [{ settledAt: "desc" }, { id: "asc" }],
					select,
				}));
			const result = row ? speechCleanupAnalysisResultSchema.safeParse(row.resultJson) : null;
			if (row && result?.success)
				analysis = { analysisId: row.id, current: row.subjectHash === subjectHash, status: result.data.status, items: result.data.items };
		}
		return {
			utterances,
			pauseRanges: pauseRanges.success ? pauseRanges.data : null,
			audioEvents: audioEvents.success ? audioEvents.data : null,
			analysis,
		};
	}

	async getProjectLanguageCodeForWorker(
		projectId: string,
	): Promise<string | null> {
		const prisma = this.requirePrisma();
		const row = await prisma.project.findUnique({
			where: { id: projectId },
			select: { languageCode: true },
		});
		return storedLanguageCode(row?.languageCode);
	}

	/**
	 * Step 2 (Configure) commit for the link-first split (`generation-setup.ts`).
	 * The first finalize turns the draft into the committed Content Pack, with
	 * its language and any Finishing, then attempts the same idempotent
	 * run-claim the ingest worker uses. Every answer carries the committed
	 * settings.
	 *
	 * ORDERING INVARIANT: the pack commit lands BEFORE ingestStatus is read;
	 * the ingest worker commits ingestStatus = ready BEFORE reading the pack.
	 * At least one side therefore sees both facts, and the deterministic
	 * idempotency key collapses a double-claim to one run.
	 */
	async finalizeGenerationSetup(scope: ActorScope, projectId: string, draft: GenerationDraft, expectedVersion: number): Promise<FinalizeAnswer> {
		await this.requireActor(scope, "processing.consume");
		return this.generationSetup().finalize(scope, projectId, { ...draft, languageCode: storedLanguageCode(draft.languageCode) }, expectedVersion);
	}

	/**
	 * "Save settings and finish later" and the Finishing switch: persists the
	 * Step-2 choices, including the switch, as the project's draft pack without
	 * starting anything, against the draft version the browser last saw.
	 */
	async saveGenerationDraft(scope: ActorScope, projectId: string, draft: GenerationDraft, expectedVersion: number): Promise<GenerationDraftSaveResult> {
		await this.requireActor(scope, "processing.consume");
		return this.generationSetup().saveDraft(scope, projectId, { ...draft, languageCode: storedLanguageCode(draft.languageCode) }, expectedVersion);
	}

	private generationSetup() {
		return createGenerationSetup({
			notFound: () => new ProjectNotFoundError(),
			admitFinishing: admitFirstPartyFinishing,
			store: createPrismaGenerationSetupStore(this.requirePrisma()),
			trigger: (scope, projectId, pack) => {
				const language = sourceLanguageCodeSchema.safeParse(pack.languageCode);
				return this.triggerGeneration(
					scope,
					projectId,
					{ contentPack: pack.contentPack, forceRegenerate: false, languageCode: language.success ? language.data : null },
					autoTriggerIdempotencyKey(projectId, pack.id),
					{ existingContentPackId: pack.id },
				);
			},
		});
	}

	/** A worker reads only the committed ContentPack bound to its claimed run. */
	async getContentPackForRun(run: {
		projectId: string;
		contentPackId: string | null;
	}) {
		const prisma = this.requirePrisma();
		if (!run.contentPackId) return null;
		return prisma.contentPack.findFirst({
			where: { id: run.contentPackId, projectId: run.projectId, draft: false },
		});
	}

	/** Per-project "email me when clips are ready" preference. */
	async setProjectNotifyPreference(
		scope: ActorScope,
		projectId: string,
		notifyOnComplete: boolean,
	): Promise<void> {
		await this.requireActor(scope, "content.edit");
		const prisma = this.requirePrisma();
		const updated = await prisma.project.updateMany({
			where: {
				id: projectId,
				workspaceId: scope.workspaceId,
				...accessibleProjectWhere(),
			},
			data: { notifyOnComplete, updatedByUserId: scope.actorUserId },
		});
		if (updated.count === 0) {
			throw new ProjectNotFoundError();
		}
	}

	/** The Workspace's processing usage projection for every surface. */
	async getUsageSummary(scope: ActorScope): Promise<ProcessingUsageSummary> {
		await this.requireActor(scope, "content.view");
		return getProcessingUsage().summarize(scope.workspaceId);
	}

	/** Bootstrap has just read the live membership, so it neither re-authorizes nor re-reads the plan. */
	async getAuthorizedUsageSummary(context: { workspaceId: string; pricingTier: string }): Promise<ProcessingUsageSummary> {
		return getProcessingUsage().summarizeForTier(context.workspaceId, resolvePricingTier(context.pricingTier));
	}
}

export const projectService = new ProjectService();
