import { readServiceEnvironment } from "./runtime-environment";
import { requireExecutionAdmissionOpen } from "./execution-admission";
import { accessibleProjectWhere } from "./project-access";
import type { ActorScope } from "./actor-scope";
import { getPrismaClient } from "@narriflow/db/client";
import {
  ALL_TEXT_OUTPUT_TYPES,
  contentGenerationRequirement,
  processingPeriodStart,
  resolvePricingTier,
  contentAssetSchema,
  transcriptUtteranceSchema,
  type ContentAsset,
  type GeneratedContent,
  type TextOutputType,
} from "@narriflow/validators";
import { OpenAiResponsesError, requestOpenAiText } from "./openai-responses";
import { workspaceService } from "./workspace.service";
import { PlanRequirementError, requirePlanFeature } from "./plan-features";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import { UnusableAnswerError, writeContentSuite, type AskContentModel, type ContentSuiteOutcome } from "./content-suite-writer";

const contentSuiteFailureCatalog = {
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
 * Takes one of the Workspace's monthly content-suite calls (UTC calendar month,
 * no credits) or refuses with the upgrade-prompt failure. Counting and the
 * insert share one advisory lock per Workspace, so concurrent calls cannot both
 * take the last one.
 */
export async function reserveContentGeneration(
  prisma: NonNullable<ReturnType<typeof getPrismaClient>>,
  workspaceId: string,
  pricingTier: string,
  now: Date,
): Promise<string> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`content-generations:${workspaceId}`}, 0)) IS NULL AS "locked"`;
    const used = await tx.contentGeneration.count({
      where: { workspaceId, createdAt: { gte: processingPeriodStart(now) } },
    });
    const requirement = contentGenerationRequirement(pricingTier, used);
    if (requirement) {
      throw new PlanRequirementError({
        code: "plan_limit_reached",
        message: requirement.message,
        currentTier: resolvePricingTier(pricingTier),
        requiredTier: requirement.requiredTier,
        limit: "contentGenerations",
        used,
        max: requirement.max,
      });
    }
    const row = await tx.contentGeneration.create({ data: { workspaceId, createdAt: now }, select: { id: true } });
    return row.id;
  });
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

  /**
   * Writes the formats asked for and replaces what the Project had of each.
   * One format that is already written is written again from its current
   * version, with `note` saying what to change. A format that fails is named in
   * `failed` and keeps its old piece; the call fails only when none succeeds,
   * and then it doesn't count against the month.
   */
  async generate(
    scope: ActorScope,
    projectId: string,
    types: readonly TextOutputType[] = ALL_TEXT_OUTPUT_TYPES,
    note: string | null = null,
  ): Promise<GeneratedContent> {
    const prisma = requirePrisma();
    const actor = await workspaceService.requireActor(
      scope.actorUserId,
      scope.workspaceId,
      "processing.consume",
    );

    if (types.length === 0 || new Set(types).size !== types.length) throw new ContentSuiteError("invalid_request");
    const only = types.length === 1 ? types[0]! : null;

    const project = await prisma.project.findFirst({
      where: { id: projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      select: {
        id: true,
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

    const apiKey = readServiceEnvironment().OPENAI_API_KEY;
    if (!apiKey) throw new ContentSuiteError("openai_not_configured");

    await prisma.$transaction(requireExecutionAdmissionOpen);
    const generationId = await reserveContentGeneration(prisma, scope.workspaceId, actor.pricingTier, new Date());
    const giveBack = () => prisma.contentGeneration.deleteMany({ where: { id: generationId } }).catch(() => undefined);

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

    let outcome: ContentSuiteOutcome;
    try {
      outcome = await writeContentSuite({
        title: project.title,
        durationSec: transcript.durationSeconds ?? utterances.at(-1)!.endSec,
        languageCode: transcript.languageCode,
        utterances,
        types,
        rewrite: current && { current, note },
      }, ask);
    } catch (error) {
      await giveBack();
      throw writingFailure(error) ?? error;
    }

    for (const { type, error } of outcome.failed) {
      console.warn(JSON.stringify({ level: "warn", message: "content_suite_format_failed", projectId, type, ...errorDetail(error) }));
    }
    if (outcome.written.length === 0) {
      await giveBack();
      const { error } = outcome.failed[0]!;
      throw writingFailure(error) ?? error;
    }

    const rows = await prisma.$transaction(
      outcome.written.map(({ type, content }) =>
        prisma.contentAsset.upsert({
          where: { projectId_type: { projectId, type } },
          create: { projectId, type, content },
          update: { content },
          select: contentAssetSelect,
        }),
      ),
    );
    return { assets: inShownOrder(rows.map(toSnapshot)), failed: outcome.failed.map(({ type }) => type) };
  }
}

export const contentSuiteService = new ContentSuiteService();
