import { readServiceEnvironment } from "./runtime-environment";
import { readExecutionAdmission } from "./execution-admission";
import { accessibleProjectWhere } from "./project-access";
import type { ActorScope } from "./actor-scope";
import type { Prisma, PrismaClient } from "@prisma/client";
import { getPrismaClient, releaseDatabaseClient } from "@narriflow/db/client";
import {
  ALL_TEXT_OUTPUT_TYPES,
  contentAssetSchema,
  contentCredits,
  transcriptUtteranceSchema,
  type ContentAsset,
  type ContentVersions,
  type GenerateContentSuiteRequest,
  type GeneratedContent,
  type TextOutputType,
} from "@narriflow/validators";
import { holdContentCredits, releaseContentCredits, settleContentCredits } from "./content-credits";
import { OpenAiResponsesError, requestOpenAiText } from "./openai-responses";
import { lockWorkspaceUsage, PROCESSING_USAGE_TRANSACTION, type ProcessingUsage } from "./processing-usage";
import { getProcessingUsage } from "./processing-usage-runtime";
import { workspaceService } from "./workspace.service";
import { requirePlanFeature } from "./plan-features";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import { UnusableAnswerError, writeContentSuite, type AskContentModel, type ContentSuiteInput, type ContentSuiteOutcome } from "./content-suite-writer";

const contentSuiteFailureCatalog = {
  content_changed: "conflict",
  content_generation_expired: "unavailable",
  content_generation_in_progress: "conflict",
  database_unavailable: "unavailable",
  invalid_request: "invalid",
  not_found: "missing",
  openai_bad_output: "unavailable",
  openai_not_configured: "unavailable",
  openai_rate_limited: "rate_limited",
  openai_request_failed: "unavailable",
  transcript_not_ready: "conflict",
} as const satisfies ExpectedDomainFailureCatalog<string>;

type ContentSuiteFailureCode = keyof typeof contentSuiteFailureCatalog;

const contentSuiteSafeMessages: Record<ContentSuiteFailureCode, string> = {
  content_changed: "These pieces changed since you opened them, so nothing was written or charged. Read the new ones first",
  content_generation_expired: "Writing took too long, so nothing was saved or charged. Try again",
  content_generation_in_progress: "This video is already being written. Try again in a few minutes",
  database_unavailable: "Content generation is temporarily unavailable",
  invalid_request: "Choose a supported content type. A note needs a piece that is already written",
  not_found: "Project not found",
  openai_bad_output: "Content generation is temporarily unavailable",
  openai_not_configured: "Content generation is temporarily unavailable",
  openai_rate_limited: "Content generation is busy. Try again in a minute",
  openai_request_failed: "Content generation is temporarily unavailable",
  transcript_not_ready: "The transcript is not ready yet",
};

export class ContentSuiteError extends ExpectedDomainFailureError<ContentSuiteFailureCode> {
  constructor(code: ContentSuiteFailureCode) {
    super({ code, kind: contentSuiteFailureCatalog[code], message: contentSuiteSafeMessages[code] });
    this.name = "ContentSuiteError";
  }
}

function requirePrisma() {
  const prisma = getPrismaClient();
  if (!prisma) {
    throw new ContentSuiteError(
      "database_unavailable",
    );
  }
  return prisma;
}

const contentAssetSelect = { id: true, projectId: true, type: true, content: true, createdAt: true, updatedAt: true } as const;
type ContentAssetRow = { id: string; projectId: string; type: string; content: unknown; createdAt: Date; updatedAt: Date };

function toSnapshot(row: ContentAssetRow): ContentAsset {
  return contentAssetSchema.parse({ ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() });
}

const inShownOrder = (assets: ContentAsset[]) =>
  assets.sort((left, right) => ALL_TEXT_OUTPUT_TYPES.indexOf(left.type) - ALL_TEXT_OUTPUT_TYPES.indexOf(right.type));

/** The failure to tell a member when nothing could be written; null for one that is a fault of ours. */
function writingFailure(error: unknown): ContentSuiteError | null {
  if (error instanceof UnusableAnswerError) return new ContentSuiteError("openai_bad_output");
  if (!(error instanceof OpenAiResponsesError)) return null;
  if (error.code === "openai_rate_limited") return new ContentSuiteError("openai_rate_limited");
  return new ContentSuiteError(error.code === "openai_incomplete" ? "openai_bad_output" : "openai_request_failed");
}

const errorDetail = (error: unknown) => (error instanceof Error ? { error: error.name, reason: error.message } : { error: "unknown" });

/**
 * Runs one writing request on credits: holds the full price, writes, then
 * charges for what was written in the transaction that saves it. Whatever
 * throws gives the hold back. No database client is held while the models
 * write: six of them serve a whole isolate (ADR 0034).
 */
export async function writeOnCredits<Outcome extends { failed: readonly unknown[] }, Saved>(
  deps: { database(): PrismaClient; usage(): Pick<ProcessingUsage, "admitFeatureDebit">; releaseDatabase(): Promise<void>; now(): Date },
  request: { workspaceId: string; projectId: string; actorUserId: string; asked: number; subject: string },
  steps: {
    /** Refuses what may not start, under the Workspace usage lock. */
    admit(tx: Prisma.TransactionClient): Promise<void>;
    write(): Promise<Outcome>;
    save(tx: Prisma.TransactionClient, outcome: Outcome): Promise<Saved>;
  },
): Promise<{ outcome: Outcome; saved: Saved; credits: number }> {
  const { asked, subject, ...ids } = request;
  const debitId = await deps.database().$transaction(async (tx) => {
    const admission = await readExecutionAdmission(tx);
    await lockWorkspaceUsage(tx, ids.workspaceId);
    await steps.admit(tx);
    return holdContentCredits(tx, deps.usage(), { ...ids, admission, subject, credits: contentCredits(asked), now: deps.now() });
  }, PROCESSING_USAGE_TRANSACTION);
  if (!debitId) throw new ContentSuiteError("content_generation_in_progress");
  try {
    await deps.releaseDatabase();
    const outcome = await steps.write();
    const credits = contentCredits(asked, outcome.failed.length);
    const saved = await deps.database().$transaction(async (tx) => {
      await lockWorkspaceUsage(tx, ids.workspaceId);
      // A Workspace suspended, closed or restricted meanwhile pays nothing and gets nothing.
      const workspace = await tx.workspace.findUnique({ where: { id: ids.workspaceId }, select: { status: true } });
      if (workspace?.status !== "active") throw new ContentSuiteError("not_found");
      if (!(await settleContentCredits(tx, { debitId, credits, now: deps.now() }))) throw new ContentSuiteError("content_generation_expired");
      return steps.save(tx, outcome);
    }, PROCESSING_USAGE_TRANSACTION);
    return { outcome, saved, credits };
  } catch (error) {
    const reason = error instanceof ContentSuiteError ? error.code : error instanceof Error ? error.name : "unknown";
    try {
      await releaseContentCredits(deps.database(), { debitId, reason, now: deps.now() });
    } catch {
      // The hold stops counting when it expires.
    }
    throw error;
  }
}

/** Refuses a request made from a screen that no longer shows the pieces it would replace. */
export async function requireShownPieces(tx: Prisma.TransactionClient, projectId: string, types: readonly TextOutputType[], replaces: ContentVersions): Promise<void> {
  const pieces = await tx.contentAsset.findMany({ where: { projectId, type: { in: [...types] } }, select: { type: true, updatedAt: true } });
  const saved = new Map<string, string>(pieces.map(({ type, updatedAt }) => [type, updatedAt.toISOString()]));
  if (types.some((type) => saved.get(type) !== replaces[type])) throw new ContentSuiteError("content_changed");
}

/** Writes the formats, and fails only when none of them could be written. */
async function writeFormats(projectId: string, input: ContentSuiteInput, ask: AskContentModel): Promise<ContentSuiteOutcome> {
  let outcome: ContentSuiteOutcome;
  try {
    outcome = await writeContentSuite(input, ask);
  } catch (error) {
    throw writingFailure(error) ?? error;
  }
  for (const { type, error } of outcome.failed) {
    console.warn(JSON.stringify({ level: "warn", message: "content_suite_format_failed", projectId, type, ...errorDetail(error) }));
  }
  if (outcome.written.length === 0) {
    const { error } = outcome.failed[0]!;
    throw writingFailure(error) ?? error;
  }
  return outcome;
}

export class ContentSuiteService {
  async list(scope: ActorScope, projectId: string): Promise<ContentAsset[]> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.view");
    const prisma = requirePrisma();
    const project = await prisma.project.findFirst({
      where: { id: projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      select: { id: true },
    });
    if (!project) throw new ContentSuiteError("not_found");

    const rows = await prisma.contentAsset.findMany({ where: { projectId }, select: contentAssetSelect });
    return inShownOrder(rows.map(toSnapshot));
  }

  /** What the writers need, read before any credit is held. */
  private async readWriting(scope: ActorScope, projectId: string, types: readonly TextOutputType[], note: string | null): Promise<ContentSuiteInput> {
    const prisma = requirePrisma();
    const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "processing.consume");
    if (types.length === 0 || new Set(types).size !== types.length) throw new ContentSuiteError("invalid_request");
    const only = types.length === 1 ? types[0]! : null;

    const project = await prisma.project.findFirst({
      where: { id: projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      select: {
        title: true,
        transcript: { select: { status: true, languageCode: true, durationSeconds: true, utterancesJson: true } },
        contentAssets: { where: { type: { in: only ? [only] : [] } }, select: contentAssetSelect },
      },
    });
    if (!project) throw new ContentSuiteError("not_found");

    requirePlanFeature(actor.pricingTier, "content.repurposing");

    const current = project.contentAssets[0] ? toSnapshot(project.contentAssets[0]) : null;
    if (note && !current) throw new ContentSuiteError("invalid_request");

    const transcript = project.transcript;
    const utterances = transcript?.status === "completed" ? transcriptUtteranceSchema.array().parse(transcript.utterancesJson ?? []) : [];
    if (!transcript || utterances.length === 0) throw new ContentSuiteError("transcript_not_ready");

    return {
      title: project.title,
      durationSec: transcript.durationSeconds ?? utterances.at(-1)!.endSec,
      languageCode: transcript.languageCode,
      utterances,
      types,
      rewrite: current && { current, note },
    };
  }

  /**
   * Writes the formats asked for, on the Workspace's credits, and replaces what
   * the Project had of each. One format that is already written is written again
   * from its current version, with `note` saying what to change. A format that
   * fails is named in `failed`, keeps its old piece and costs a credit less. The
   * call fails only when none succeeds, and then it is free.
   */
  async generate(scope: ActorScope, projectId: string, { types, note, replaces }: GenerateContentSuiteRequest): Promise<GeneratedContent> {
    const input = await this.readWriting(scope, projectId, types, note || null);

    const apiKey = readServiceEnvironment().OPENAI_API_KEY;
    if (!apiKey) throw new ContentSuiteError("openai_not_configured");

    const ask: AskContentModel = (call) => requestOpenAiText({
      apiKey,
      maxOutputTokens: call.maxOutputTokens,
      timeoutMs: call.timeoutMs,
      body: {
        model: call.model,
        reasoning: call.reasoning,
        input: [{ role: "system", content: call.system }, { role: "user", content: call.user }],
        text: { format: { type: "json_schema", name: call.name, strict: true, schema: call.answer } },
      },
    });

    const subject = types.length === 1
      ? input.rewrite ? "Rewriting this piece" : "Writing this piece"
      : types.length === ALL_TEXT_OUTPUT_TYPES.length ? "Writing all six formats" : "Writing these formats";
    const { outcome, saved, credits } = await writeOnCredits(
      { database: requirePrisma, usage: getProcessingUsage, releaseDatabase: releaseDatabaseClient, now: () => new Date() },
      { workspaceId: scope.workspaceId, projectId, actorUserId: scope.actorUserId, asked: types.length, subject },
      {
        admit: async (tx) => {
          // Read again under the lock: the plan may have changed since the request came in.
          const { pricingTier } = await tx.workspace.findUniqueOrThrow({ where: { id: scope.workspaceId }, select: { pricingTier: true } });
          requirePlanFeature(pricingTier, "content.repurposing");
          await requireShownPieces(tx, projectId, types, replaces);
        },
        write: () => writeFormats(projectId, input, ask),
        save: async (tx, { written }) => {
          const project = await tx.project.findFirst({
            where: { id: projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
            select: { id: true },
          });
          if (!project) throw new ContentSuiteError("not_found");
          const rows: ContentAssetRow[] = [];
          for (const { type, content } of written) {
            rows.push(await tx.contentAsset.upsert({
              where: { projectId_type: { projectId, type } },
              create: { projectId, type, content },
              update: { content },
              select: contentAssetSelect,
            }));
          }
          return rows;
        },
      },
    );
    return { assets: inShownOrder(saved.map(toSnapshot)), failed: outcome.failed.map(({ type }) => type), credits };
  }
}

export const contentSuiteService = new ContentSuiteService();
