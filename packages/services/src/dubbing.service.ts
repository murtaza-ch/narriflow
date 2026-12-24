import { readServiceEnvironment } from "./runtime-environment";
import { collectExistingWorkflowRunDispatch } from "./workflow-dispatch";
import { accessibleProjectWhere } from "./project-access";
import type { ActorScope } from "./actor-scope";
import type { ClipDub, Prisma, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import {
  clipAspectRatioDbSchema,
  clipAspectRatioFromDb,
  clipAspectRatioToDb,
  clipExportDurationSec,
  clipSourceEdgeSec,
  DUB_MAX_CLIP_SECONDS,
  dubCredits,
  dubTargetLanguageSchema,
  dubVoiceSchema,
  planDubSegments,
  requestClipDubSchema,
  workspaceAllowsCapability,
  type ClipAspectRatio,
  resolvePricingTier,
  userErrorMessage,
  type ClipDubQuote,
  type ClipDubSnapshot,
  type RequestClipDubInput,
} from "@narriflow/validators";
import { requirePlanFeature } from "./plan-features";
import { reserveDubCredits } from "./dub-credits";
import { getProcessingUsage } from "./processing-usage-runtime";
import { flushWorkspaceEvents } from "./workspace-event";
import { flushProjectProgressDrains } from "./progress-outbox";
import { releaseExecutionFiles } from "./media-cleanup-release";
import { collectExecutionDispatch } from "./execution-dispatch-runtime";
import { analyticsService } from "./analytics.service";
import { presignDownloadUrl } from "./r2-storage";
import { getLastWorkflowSeq } from "./workflow.service";
import { workspaceService } from "./workspace.service";
import {
  getWorkflowRunLifecycle,
} from "./workflow-run-lifecycle";
import { decodeClipEditorDocumentFromStorage } from "./clip-editor-document-persistence";
import { frozenDubbingRequestSchema, type FrozenDubbingRequest } from "@narriflow/validators/dubbing-execution";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import { requirePrisma } from "./require-prisma";
import { OPENAI_DUB_VOICE_MODEL, OPENAI_TEXT_MODEL } from "./openai-models";
import { assertExecutionAdmissionOpen, requireExecutionAdmissionOpen } from "./execution-admission";
import {
  admitDubExportWithinTransaction,
  assertClipExportDocumentAllowed,
  clipExportService,
  ClipExportError,
  type DubExportTarget,
} from "./clip-export.service";
import { dubCompletedEvent, dubVideoState, dubVoiceSubjectHash, frozenDubbingRequestHash, type DubVideoSource } from "./dubbing-policy";

const LIVE_RUN = ["queued", "running", "waiting"] as const;

const dubbingFailureCatalog = {
  clip_not_found: "missing",
  dub_asset_missing: "missing",
  dub_clip_superseded: "conflict",
  dub_delete_in_progress: "conflict",
  dub_not_found: "missing",
  dub_not_ready: "conflict",
  dub_price_changed: "conflict",
  dubbing_censor_unsupported: "unprocessable",
  dubbing_clip_too_long: "unprocessable",
  dubbing_idempotency_conflict: "conflict",
  dubbing_idempotency_key_required: "invalid",
  dubbing_in_progress: "conflict",
  dub_transcript_empty: "unprocessable",
  dub_transcript_untimed_cut: "unprocessable",
  dub_transcript_too_long: "unprocessable",
} as const satisfies ExpectedDomainFailureCatalog<string>;

export type DubbingFailureCode = keyof typeof dubbingFailureCatalog;

export class DubbingFailureError extends ExpectedDomainFailureError<DubbingFailureCode> {
  constructor(code: DubbingFailureCode, message: string) {
    super({ code, kind: dubbingFailureCatalog[code], message });
    this.name = "DubbingFailureError";
  }
}


const planRefusalMessage = {
  dub_transcript_empty: "The clip has no transcript text to dub.",
  dub_transcript_untimed_cut: "A cut falls inside a transcript line that has no word timing, so the clip cannot be dubbed.",
  dub_transcript_too_long: "The clip has too many sentences to dub.",
} as const satisfies Record<"dub_transcript_empty" | "dub_transcript_untimed_cut" | "dub_transcript_too_long", string>;

function bigintToNumber(value: bigint | number | null) {
  return value === null ? null : Number(value);
}

function aspectRatioFromDb(value: unknown): ClipAspectRatio {
  return clipAspectRatioFromDb[clipAspectRatioDbSchema.parse(value)];
}

const aspectRatioSlug: Record<ClipAspectRatio, string> = {
  "9:16": "9x16",
  "1:1": "1x1",
  "16:9": "16x9",
  "4:5": "4x5",
};

function toDubSnapshot(row: {
  id: string;
  projectId: string;
  clipId: string;
  aspectRatio: unknown;
  targetLanguageCode: string;
  voice: string;
  provider: string;
  model: string;
  status: string;
  transcriptText: string | null;
  translatedText: string | null;
  audioStorageKey: string | null;
  audioSizeBytes: bigint | number | null;
  durationSec: number | null;
  errorCode: string | null;
  completedAt: Date | null;
  createdAt: Date;
} & DubVideoSource): ClipDubSnapshot {
  const video = dubVideoState(row);
  return {
    id: row.id,
    projectId: row.projectId,
    clipId: row.clipId,
    aspectRatio: aspectRatioFromDb(row.aspectRatio),
    targetLanguageCode: dubTargetLanguageSchema.parse(row.targetLanguageCode),
    voice: dubVoiceSchema.parse(row.voice),
    provider: row.provider,
    model: row.model,
    status: row.status as ClipDubSnapshot["status"],
    transcriptText: row.transcriptText,
    translatedText: row.translatedText,
    hasAudioAsset: Boolean(row.audioStorageKey),
    hasVideoAsset: video.storageKey !== null,
    video: video.video,
    audioSizeBytes: bigintToNumber(row.audioSizeBytes),
    renderSizeBytes: bigintToNumber(video.sizeBytes),
    durationSec: row.durationSec,
    errorCode: row.errorCode,
    completedAt: row.completedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The dub's video export, as far as its video state and file go. */
const dubVideoInclude = {
  export: {
    select: {
      id: true,
      status: true,
      errorCode: true,
      variants: { select: { status: true, storageKey: true, sizeBytes: true, errorCode: true }, orderBy: { createdAt: "asc" as const }, take: 1 },
    },
  },
};

type ClipDubWithVideo = ClipDub & { export: DubVideoSource["export"] };

type Db = PrismaClient | Prisma.TransactionClient;
type ParsedDubRequest = ReturnType<typeof requestClipDubSchema.parse>;

const dubSourceInclude = { project: { include: { transcript: { select: { languageCode: true } } } } } as const satisfies Prisma.ClipInclude;
type DubSource = Prisma.ClipGetPayload<{ include: typeof dubSourceInclude }>;

async function loadDubSource(db: Db, scope: ActorScope, projectId: string, clipId: string): Promise<DubSource> {
  const source = await db.clip.findFirst({
    where: { id: clipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
    include: dubSourceInclude,
  });
  if (!source) throw new DubbingFailureError("clip_not_found", "Clip not found.");
  return source;
}

/** The actor's right to dub, read again inside the transaction that accepts it. Returns the Workspace's plan. */
async function requireDubbingAccess(tx: Prisma.TransactionClient, scope: ActorScope) {
  const workspace = await tx.workspace.findUniqueOrThrow({ where: { id: scope.workspaceId }, select: { status: true, ownerUserId: true, pricingTier: true } });
  const membership = await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: scope.workspaceId, userId: scope.actorUserId } }, select: { role: true } });
  const owner = workspace.ownerUserId === scope.actorUserId;
  const actor = await tx.user.findUnique({ where: { id: scope.actorUserId }, select: { deletedAt: true } });
  if (!actor || actor.deletedAt || !owner && !membership || !workspaceAllowsCapability({ role: owner ? "owner" : membership!.role, status: workspace.status }, "processing.consume")) throw new DubbingFailureError("clip_not_found", "Clip not found.");
  requirePlanFeature(workspace.pricingTier, "dubbing");
  return workspace.pricingTier;
}

/** The dubs people have. A removed one stays only while other dubs play its voice (`deleteDub`); a request may still
 * find its voice (`findDubVoice`, the free voices of a quote), and nothing else may find it. */
const listedDubWhere = { removedAt: null } as const satisfies Prisma.ClipDubWhereInput;

/** A dub belongs to one editor revision: an edited clip is a new dub, though it may play the same voice. */
function dubIdentity(source: DubSource, request: ParsedDubRequest) {
  return { clipId: source.id, targetLanguageCode: request.targetLanguageCode, voice: request.voice, aspectRatio: clipAspectRatioToDb[request.aspectRatio], editorRevision: source.editorRevision };
}
const currentDubWhere = (source: DubSource, request: ParsedDubRequest) =>
  ({ ...dubIdentity(source, request), ...listedDubWhere, status: { in: ["queued", "processing", "completed"] } }) satisfies Prisma.ClipDubWhereInput;

type DubPlan = Pick<FrozenDubbingRequest, "segments" | "editedDurationSec" | "sourceLanguageCode"> & { credits: number };
const dubTranscript = (plan: Pick<DubPlan, "segments">) => plan.segments.map((segment) => segment.text).join(" ");

/** What a dub of the clip as it is now says, and what it costs. Throws the refusal when the clip cannot be dubbed. */
function planClipDub(source: DubSource, pricingTier: string): DubPlan {
  const document = decodeClipEditorDocumentFromStorage(source, { durationSec: clipSourceEdgeSec(source.project), wholeSource: source.wholeSource });
  // Translated words have no source word ids, so there is nothing to mask or beep.
  if (document.censorSegments.some((segment) => segment.enabled)) throw new DubbingFailureError("dubbing_censor_unsupported", "Dubbing is not available for clips with Auto Censor edits.");
  // The dub's video is an export of this document: refuse before paid work what the export would refuse.
  assertClipExportDocumentAllowed(resolvePricingTier(pricingTier), document);
  // Before the segment plan: a long clip has too many segments as well, and cutting down to those would not be enough.
  if (clipExportDurationSec({ startSec: document.clipStartSec, endSec: document.clipEndSec, deletedRanges: document.deletedRanges, sceneBlocks: document.sceneBlocks }) > DUB_MAX_CLIP_SECONDS)
    throw new DubbingFailureError("dubbing_clip_too_long", `Dubbing takes clips of up to ${DUB_MAX_CLIP_SECONDS / 60} minutes. Trim this clip and try again.`);
  const plan = planDubSegments(document, source.project.transcript?.languageCode ?? null);
  if (plan.kind === "refused") throw new DubbingFailureError(plan.code, planRefusalMessage[plan.code]);
  return { segments: [...plan.segments], editedDurationSec: plan.editedDurationSec, credits: dubCredits(plan.editedDurationSec),
    sourceLanguageCode: source.project.languageCode ?? source.project.transcript?.languageCode ?? null };
}

async function planDubVoice(source: DubSource, pricingTier: string, request: ParsedDubRequest) {
  const plan = planClipDub(source, pricingTier);
  return { ...plan, voiceSubjectHash: await dubVoiceSubjectHash({ ...plan, targetLanguageCode: request.targetLanguageCode, voice: request.voice, model: OPENAI_DUB_VOICE_MODEL }) };
}

/** The clip's own dub that made this voice. A dub that only plays one is never the answer, so a voice is always one step away. */
function findDubVoice(db: Db, clipId: string, voiceSubjectHash: string) {
  return db.clipDub.findFirst({
    where: { clipId, voiceSubjectHash, status: "completed", voiceDubId: null, audioArtifactId: { not: null }, timingArtifactId: { not: null } },
    orderBy: { createdAt: "asc" },
  });
}

/** Hands a dub's video to a render run in a transaction that is not the lifecycle's, so nothing else collects its events. */
async function admitDubVideo(tx: Prisma.TransactionClient, target: DubExportTarget) {
  await admitDubExportWithinTransaction(tx, target);
  await flushWorkspaceEvents(tx);
  for (const id of await flushProjectProgressDrains(tx)) collectExecutionDispatch(tx, id);
}

export class DubbingService {
  async listProjectDubs(
    scope: ActorScope,
    projectId: string,
  ): Promise<ClipDubSnapshot[]> {
    const prisma = requirePrisma();
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.view");
    const rows = await prisma.clipDub.findMany({
      where: { projectId, ...listedDubWhere, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      include: dubVideoInclude,
      orderBy: [{ createdAt: "desc" }],
    });
    return rows.map(toDubSnapshot);
  }

  async requestClipDub(
    scope: ActorScope,
    projectId: string,
    idempotencyKey: string,
    input: RequestClipDubInput,
  ): Promise<{
    dub: ClipDubSnapshot;
    workflowRunId: string | null;
    acceptedAt: string;
    initialSeq: number;
  }> {
    if (!idempotencyKey) {
      throw new DubbingFailureError(
        "dubbing_idempotency_key_required",
        "An idempotency key is required.",
      );
    }

    const prisma = requirePrisma();
    const actor = await workspaceService.requireActor(
      scope.actorUserId,
      scope.workspaceId,
      "processing.consume",
    );
    requirePlanFeature(actor.pricingTier, "dubbing");

    const parsed = requestClipDubSchema.parse(input);
    const source = await loadDubSource(prisma, scope, projectId, parsed.clipId);
    const accepted = async (dub: ClipDubWithVideo, workflowRunId: string | null) => ({
      dub: toDubSnapshot(dub),
      workflowRunId,
      acceptedAt: dub.updatedAt.toISOString(),
      initialSeq: await getLastWorkflowSeq(projectId),
    });

    // An accepted dub replays without another charge: completed returns its
    // output, a live one returns the run that owns it. The same request again
    // keeps the dub it made, also when the clip was edited since.
    const existing = await prisma.clipDub.findFirst({ where: { workflowRun: { projectId, idempotencyKey, stage: "dubbing" }, ...listedDubWhere, status: { not: "failed" } }, include: dubVideoInclude })
      ?? await prisma.clipDub.findFirst({ where: currentDubWhere(source, parsed), include: dubVideoInclude });
    if (existing?.status === "completed") return accepted(existing, null);
    if (existing) {
      const run = existing.workflowRunId === null ? null : await prisma.workflowRun.findFirst({
        where: { id: existing.workflowRunId, projectId, stage: "dubbing", status: { in: [...LIVE_RUN] } },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (!run) throw new DubbingFailureError("dubbing_in_progress", "The accepted dubbing request is being reconciled.");
      await prisma.$transaction(tx => collectExistingWorkflowRunDispatch(tx, run.id));
      return accepted(existing, run.id);
    }

    // The same words in this voice were paid for before: play them again, free.
    const planned = await planDubVoice(source, actor.pricingTier, parsed);
    if (await findDubVoice(prisma, source.id, planned.voiceSubjectHash)) {
      const reused = await this.reuseDubVoice(prisma, scope, projectId, parsed);
      if (reused) return accepted(reused, null);
    }

    const environment = readServiceEnvironment();
    const translationModel = environment.OPENAI_DUB_TRANSLATION_MODEL ?? environment.OPENAI_CONTENT_MODEL ?? environment.OPENAI_CLIP_MODEL ?? OPENAI_TEXT_MODEL;
    let admitted;
    try {
      // The dub row, its credits, and the Workflow Run commit together.
      admitted = await getWorkflowRunLifecycle().admitWithHandoff(
        { projectId, idempotencyKey, stage: "dubbing" },
        async (tx, run) => {
          if (!run.created) {
            const live = await tx.workflowRun.findFirst({
              where: { id: run.id, status: { in: [...LIVE_RUN] } },
              select: { id: true },
            });
            if (!live) {
              throw new DubbingFailureError(
                "dubbing_idempotency_conflict",
                "This request key was already used. Send a new one.",
              );
            }
          }
          // The same request again: whatever the clip's revision is now, it keeps its dub.
          const own = await tx.clipDub.findFirst({ where: { workflowRunId: run.id, ...listedDubWhere }, include: dubVideoInclude });
          if (own) return own;
          if (!run.created) throw new DubbingFailureError("dubbing_idempotency_conflict", "This request key already identifies a different dubbing request.");
          const admission = await requireExecutionAdmissionOpen(tx);
          const pricingTier = await requireDubbingAccess(tx, scope);
          // The clip this transaction sees may be newer than the one read above, so its price is worked out again.
          const source = await loadDubSource(tx, scope, projectId, parsed.clipId);
          if (await tx.clipDub.findFirst({ where: currentDubWhere(source, parsed), select: { id: true } }))
            throw new DubbingFailureError("dubbing_in_progress", "Another accepted dubbing request owns this clip and voice.");
          const plan = await planDubVoice(source, pricingTier, parsed);
          if (plan.credits > parsed.quotedCredits || await findDubVoice(tx, source.id, plan.voiceSubjectHash))
            throw new DubbingFailureError("dub_price_changed", "The clip changed, so the price of this dub is different now. Check it and try again.");
          const id = randomUUID();
          const request = frozenDubbingRequestSchema.parse({ version: 1, kind: "dubbing_request", dubId: id, workflowRunId: run.id,
            projectId, workspaceId: scope.workspaceId, actorUserId: scope.actorUserId, clipId: source.id, editorRevision: source.editorRevision, sourceRevision: source.project.sourceRevision,
            segments: plan.segments, editedDurationSec: plan.editedDurationSec, sourceLanguageCode: plan.sourceLanguageCode,
            targetLanguageCode: parsed.targetLanguageCode, voice: parsed.voice, aspectRatio: parsed.aspectRatio, provider: "openai", model: OPENAI_DUB_VOICE_MODEL, translationModel });
          const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`;
          if (!clock) throw Error("dubbing_clock_unavailable");
          const acceptedRun = await tx.workflowRun.findUniqueOrThrow({ where: { id: run.id }, select: { deploymentEpoch: true } });
          const dub = await tx.clipDub.create({ data: { ...dubIdentity(source, parsed), id, projectId, model: request.model, status: "queued", transcriptText: dubTranscript(plan), workflowRunId: run.id,
            frozenRequest: request, requestHash: await frozenDubbingRequestHash(request), voiceSubjectHash: plan.voiceSubjectHash, createdAt: clock.now, operationDeadlineAt: new Date(clock.now.getTime() + 45 * 60_000), deploymentEpoch: acceptedRun.deploymentEpoch } });
          await reserveDubCredits(tx, getProcessingUsage(), { admission, workspaceId: scope.workspaceId, actorUserId: scope.actorUserId, projectId, clipId: source.id, dubId: dub.id, credits: plan.credits });
          return { ...dub, export: null };
        },
      );
    } catch (error) {
      if (error instanceof Error && error.message === "workflow_stage_admission_busy") {
        throw new DubbingFailureError(
          "dubbing_in_progress",
          "Another dub for this project is still processing. Try again when it finishes.",
        );
      }
      throw error;
    }

    return {
      dub: toDubSnapshot(admitted.handoff),
      workflowRunId: admitted.id,
      acceptedAt: new Date().toISOString(),
      initialSeq: await getLastWorkflowSeq(projectId),
    };
  }

  /**
   * A dub that plays a voice the clip already has: born completed, free, with a
   * video of its own. Null when no voice fits the clip as this transaction sees it.
   */
  private async reuseDubVoice(prisma: PrismaClient, scope: ActorScope, projectId: string, request: ParsedDubRequest): Promise<ClipDubWithVideo | null> {
    return prisma.$transaction(async (tx) => {
      const admission = await getWorkflowRunLifecycle().lockRenderAdmissionWithinTransaction(tx, projectId, scope.workspaceId);
      assertExecutionAdmissionOpen(admission);
      const pricingTier = await requireDubbingAccess(tx, scope);
      const source = await loadDubSource(tx, scope, projectId, request.clipId);
      const current = await tx.clipDub.findFirst({ where: currentDubWhere(source, request), include: dubVideoInclude });
      if (current) return current.status === "completed" ? current : null;
      const plan = await planDubVoice(source, pricingTier, request);
      const voice = await findDubVoice(tx, source.id, plan.voiceSubjectHash);
      if (!voice) return null;
      const now = new Date();
      const { id } = await tx.clipDub.create({ data: { ...dubIdentity(source, request), projectId, model: voice.model, status: "completed", voiceDubId: voice.id, voiceSubjectHash: plan.voiceSubjectHash,
        transcriptText: dubTranscript(plan), translatedText: voice.translatedText, audioStorageKey: voice.audioStorageKey, audioSizeBytes: voice.audioSizeBytes, durationSec: voice.durationSec,
        startedAt: now, completedAt: now, deploymentEpoch: admission.epoch }, select: { id: true } });
      await tx.projectAnalyticsEvent.create({ data: dubCompletedEvent({ ...request, projectId }) });
      await admitDubVideo(tx, { dubId: id, projectId, workspaceId: scope.workspaceId, actorUserId: scope.actorUserId, clipId: source.id, aspectRatio: request.aspectRatio, editorRevision: source.editorRevision });
      return tx.clipDub.findUniqueOrThrow({ where: { id }, include: dubVideoInclude });
    });
  }

  /** What dubbing a clip costs as it is now, and the voices it already has. */
  async quoteClipDub(scope: ActorScope, projectId: string, clipId: string): Promise<ClipDubQuote> {
    const prisma = requirePrisma();
    const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.view");
    const source = await loadDubSource(prisma, scope, projectId, clipId);
    let plan: DubPlan;
    try {
      requirePlanFeature(actor.pricingTier, "dubbing");
      plan = planClipDub(source, actor.pricingTier);
    } catch (error) {
      if (error instanceof ExpectedDomainFailureError) return { kind: "refused", message: error.message };
      throw error;
    }
    const voices = await prisma.clipDub.findMany({
      where: { clipId, status: "completed", voiceDubId: null, voiceSubjectHash: { not: null } },
      select: { targetLanguageCode: true, voice: true, voiceSubjectHash: true },
    });
    const freeVoices: Extract<ClipDubQuote, { kind: "priced" }>["freeVoices"] = [];
    for (const row of voices) {
      const spoken = { targetLanguageCode: dubTargetLanguageSchema.parse(row.targetLanguageCode), voice: dubVoiceSchema.parse(row.voice) };
      if (await dubVoiceSubjectHash({ ...plan, ...spoken, model: OPENAI_DUB_VOICE_MODEL }) === row.voiceSubjectHash) freeVoices.push(spoken);
    }
    return { kind: "priced", credits: plan.credits, freeVoices };
  }

  /**
   * Starts the dub's video again: queues its failed export for another render,
   * or creates the export when the dub has none (its admission was refused at
   * completion). A video that is rendering or ready is returned as it is. The
   * dub is paid for, so its owner may render it on any plan.
   */
  async renderDubVideo(scope: ActorScope, projectId: string, dubId: string): Promise<ClipDubSnapshot> {
    const prisma = requirePrisma();
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "processing.consume");
    const load = () => prisma.clipDub.findFirst({
      where: { id: dubId, projectId, ...listedDubWhere, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      include: dubVideoInclude,
    });
    const dub = await load();
    if (!dub) throw new DubbingFailureError("dub_not_found", "Dub not found.");
    if (dub.status !== "completed") throw new DubbingFailureError("dub_not_ready", "The dub is not ready.");
    const { video } = dubVideoState(dub);
    if (video.status === "rendering" || video.status === "ready") return toDubSnapshot(dub);
    if (dub.export) {
      await clipExportService.retryDubExport(scope, projectId, dub.clipId, dub.export.id);
    } else {
      try {
        await prisma.$transaction(async (tx) => {
          assertExecutionAdmissionOpen(await getWorkflowRunLifecycle().lockRenderAdmissionWithinTransaction(tx, projectId, scope.workspaceId));
          // A delete takes the same lock: a dub deleted since the read above gets no video.
          if (!await tx.clipDub.findFirst({ where: { id: dub.id, ...listedDubWhere }, select: { id: true } })) throw new DubbingFailureError("dub_not_found", "Dub not found.");
          await admitDubVideo(tx, {
            dubId: dub.id,
            projectId,
            workspaceId: scope.workspaceId,
            actorUserId: scope.actorUserId,
            clipId: dub.clipId,
            aspectRatio: aspectRatioFromDb(dub.aspectRatio),
            editorRevision: dub.editorRevision,
          });
        });
      } catch (error) {
        if (error instanceof ClipExportError && error.code === "editor_revision_conflict") {
          throw new DubbingFailureError("dub_clip_superseded", "The clip was edited after this dub was made. Dub it again: it is free while the words are the same.");
        }
        throw error;
      }
    }
    const updated = await load();
    if (!updated) throw new DubbingFailureError("dub_not_found", "Dub not found.");
    return toDubSnapshot(updated);
  }

  /**
   * Permanently deletes one dub: its video and, unless another dub of the clip
   * plays it, its voice. A voice that is still played keeps its row, hidden
   * (`removedAt`), until the last dub that plays it is deleted. Credits are not
   * refunded. Refused while the dub or its video is being made.
   */
  async deleteDub(scope: ActorScope, projectId: string, dubId: string): Promise<void> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.edit");
    await requirePrisma().$transaction(async (tx) => {
      const where = { id: dubId, projectId, ...listedDubWhere, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } } satisfies Prisma.ClipDubWhereInput;
      if (!await tx.clipDub.findFirst({ where, select: { id: true } })) throw new DubbingFailureError("dub_not_found", "Dub not found.");
      // Dubs, their videos and reused voices start under this lock, so none can start until this commits.
      await getWorkflowRunLifecycle().lockRenderAdmissionWithinTransaction(tx, projectId, scope.workspaceId);
      const dub = await tx.clipDub.findFirst({
        where,
        select: { id: true, status: true, updatedAt: true, workflowRunId: true, workflowRun: { select: { status: true } }, reuses: { select: { id: true }, take: 1 },
          export: { select: { id: true, variants: { select: { status: true, storageKey: true } } } },
          voiceDub: { select: { id: true, removedAt: true, workflowRunId: true, reuses: { where: { id: { not: dubId } }, select: { id: true }, take: 1 } } } },
      });
      if (!dub) throw new DubbingFailureError("dub_not_found", "Dub not found.");
      const video = dub.export?.variants ?? [];
      if (dub.status === "queued" || dub.status === "processing" || LIVE_RUN.some((status) => status === dub.workflowRun?.status) ||
        video.some((variant) => variant.status === "pending" || variant.status === "rendering")) throw new DubbingFailureError("dub_delete_in_progress", userErrorMessage("dub_delete_in_progress")!);

      if (dub.reuses.length > 0) {
        if (dub.export) await tx.clipExport.delete({ where: { id: dub.export.id } });
        // `updatedAt` stays: the dub metrics read it as the time the dub finished.
        await tx.clipDub.update({ where: { id: dub.id }, data: { removedAt: new Date(), updatedAt: dub.updatedAt } });
      } else {
        // The last dub that plays a removed dub's voice takes that voice with it.
        const unplayedVoice = dub.voiceDub?.removedAt && dub.voiceDub.reuses.length === 0 ? dub.voiceDub : null;
        const gone = unplayedVoice ? [dub, unplayedVoice] : [dub];
        await tx.clipDub.deleteMany({ where: { id: { in: gone.map((row) => row.id) } } });
        // Everything a dubbing run made: the voice and the evidence behind it.
        await releaseExecutionFiles(tx, { attempt: { dispatch: { subjectKind: "workflow_run", subjectId: { in: gone.flatMap((row) => row.workflowRunId ?? []) } } } });
      }
      await releaseExecutionFiles(tx, { storageKey: { in: video.flatMap((variant) => variant.storageKey ?? []) } });
    });
  }

  async getDubDownloadUrl(
    scope: ActorScope,
    projectId: string,
    dubId: string,
    asset: "video" | "audio" = "video",
  ): Promise<{ downloadUrl: string; expiresInSeconds: number; fileName: string }> {
    const prisma = requirePrisma();
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.download");
    const dub = await prisma.clipDub.findFirst({
      where: { id: dubId, projectId, ...listedDubWhere, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      include: { clip: true, ...dubVideoInclude },
    });

    if (!dub) {
      throw new DubbingFailureError("dub_not_found", "Dub not found.");
    }
    if (dub.status !== "completed") {
      throw new DubbingFailureError("dub_not_ready", "The dub is not ready.");
    }

    // The video is the dub export's file, ready only once its render finished.
    const key = asset === "audio" ? dub.audioStorageKey : dubVideoState(dub).storageKey;
    if (!key) {
      throw new DubbingFailureError(
        "dub_asset_missing",
        `The ${asset} asset is missing.`,
      );
    }

    const aspectRatio = aspectRatioFromDb(dub.aspectRatio);
    const extension = asset === "audio" ? "mp3" : "mp4";
    const fileName = `dub-clip-${dub.clip.index + 1}-${dub.targetLanguageCode}-${dub.voice}-${aspectRatioSlug[aspectRatio]}.${extension}`;
    const downloadUrl = await presignDownloadUrl({ key, fileName });

    await analyticsService.recordProjectEvent({
      projectId,
      clipId: dub.clipId,
      type: "dub_download_opened",
      metadata: {
        asset,
        languageCode: dub.targetLanguageCode,
        voice: dub.voice,
        aspectRatio,
      },
    });

    return {
      downloadUrl,
      expiresInSeconds: 3600,
      fileName,
    };
  }
}

export const dubbingService = new DubbingService();
