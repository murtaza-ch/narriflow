import { transcriptUtteranceSchema } from "@narriflow/validators";
import { readExecutionAdmission } from "./execution-admission";
import { accessibleProjectWhere } from "./project-access";
import { lockWorkspaceUsage, PROCESSING_USAGE_TRANSACTION, ProcessingUsage } from "./processing-usage";
import { requirePrisma } from "./require-prisma";
import { readServiceEnvironment } from "./runtime-environment";
import { SPEECH_CLEANUP_MODEL } from "./openai-models";
import { createSpeechCleanupAnalyzer, SPEECH_CLEANUP_MAX_OUTPUT_TOKENS, type SpeechCleanupClip } from "./speech-cleanup-analysis";
import { requestTaggingReport } from "./transcript-tagging-request";
import { workspaceService } from "./workspace.service";

/** Production Speech Cleanup Analysis for one request: the current database
 *  client, the Worker's OpenAI key and `SPEECH_CLEANUP_MODEL`. */
export function speechCleanupAnalyzer() {
  const prisma = requirePrisma();
  const apiKey = readServiceEnvironment().OPENAI_API_KEY;
  return createSpeechCleanupAnalyzer({
    // The route admits `processing.consume`; the analysis also edits the clip.
    authorize: async (scope) => { await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.edit"); },
    async loadClip(scope, projectId, clipId): Promise<SpeechCleanupClip | null> {
      const clip = await prisma.clip.findFirst({
        where: { id: clipId, projectId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
        select: {
          startSec: true, endSec: true, editorRevision: true,
          project: { select: { workspaceId: true, transcript: {
            select: { id: true, status: true, selectionContentHash: true, languageCode: true, utterancesJson: true },
          } } },
        },
      });
      if (!clip) return null;
      const transcript = clip.project.transcript;
      return {
        workspaceId: clip.project.workspaceId,
        projectId,
        clipId,
        editorRevision: clip.editorRevision,
        window: { startSec: clip.startSec, endSec: clip.endSec },
        transcript: transcript && {
          id: transcript.id,
          status: transcript.status,
          contentHash: transcript.selectionContentHash,
          languageCode: transcript.languageCode,
          utterances: transcript.status === "completed" ? transcriptUtteranceSchema.array().parse(transcript.utterancesJson ?? []) : [],
        },
      };
    },
    // After the usage lock, as every row lock: the Clip row FOR SHARE holds off a trim until the settlement commits.
    // Regeneration replaces clips under the usage lock, so it waits for the settlement too.
    async lockClipSubject(tx, clip) {
      const [row] = await tx.$queryRaw<Array<{ startSec: number; endSec: number }>>`
        SELECT c."startSec", c."endSec" FROM "Clip" c JOIN "Project" p ON p."id" = c."projectId"
        WHERE c."id" = ${clip.clipId}::uuid AND c."projectId" = ${clip.projectId}::uuid AND p."workspaceId" = ${clip.workspaceId}::uuid
        FOR SHARE OF c`;
      if (!row) return null;
      const transcript = await tx.transcript.findUnique({ where: { projectId: clip.projectId }, select: { id: true, status: true, selectionContentHash: true } });
      return { window: { startSec: row.startSec, endSec: row.endSec },
        transcript: transcript && { id: transcript.id, status: transcript.status, contentHash: transcript.selectionContentHash } };
    },
    transaction: (fn) => prisma.$transaction(fn, PROCESSING_USAGE_TRANSACTION),
    db: prisma,
    readAdmission: (tx) => readExecutionAdmission(tx),
    lockUsage: (tx, workspaceId) => lockWorkspaceUsage(tx, workspaceId, "exclusive"),
    usage: new ProcessingUsage({ prisma }),
    requestModel: apiKey
      ? (input) => requestTaggingReport(
          { apiKey, deadline: input.deadline, maxOutputTokens: SPEECH_CLEANUP_MAX_OUTPUT_TOKENS, signal: input.signal },
          SPEECH_CLEANUP_MODEL,
          { system: input.system, user: input.user, schemaName: "speech_cleanup", schema: input.schema },
        )
      : null,
    modelVersion: `${SPEECH_CLEANUP_MODEL.model}:${SPEECH_CLEANUP_MODEL.reasoningEffort}`,
    now: () => Date.now(),
    newToken: () => crypto.randomUUID(),
  });
}
