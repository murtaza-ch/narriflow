import { getPrismaClient, releaseDatabaseClient } from "@narriflow/db/client";
import { readServiceEnvironment } from "./runtime-environment";
import { getWorkflowRunLifecycle } from "./workflow-run-lifecycle";
import { getPerformanceGuidance } from "./performance-guidance-runtime";
import { deliverExecutionDispatches } from "./execution-dispatch-runtime";
import { createClipSelectionPreparation } from "./clip-selection-preparation";
import { createClipSelectionLifecycle } from "./clip-selection-window";
import { createClipSelectionControl } from "./clip-selection-control";
import { createClipSelectionProvider } from "./clip-selection-provider";
import { createClipSelectionStorage } from "./clip-selection-storage";
import { OPENAI_CLIP_EDITOR, OPENAI_TEXT_MODEL } from "./openai-models";
import { tagCaptionEmojis } from "./clip-emoji-tagging";
import { reserveGenerationSpeechCleanup, type GenerationCleanupPorts } from "./generation-speech-cleanup";
import { ProcessingUsage } from "./processing-usage";
import { releaseSpeechCleanupHolds, SPEECH_CLEANUP_MAX_OUTPUT_TOKENS } from "./speech-cleanup-analysis";
import { SPEECH_CLEANUP_MODEL } from "./openai-models";
import { requestTaggingReport } from "./transcript-tagging-request";

/** A required positive-integer setting; a missing one names itself instead of becoming NaN. */
function requiredLimit(settings: Record<string, string | undefined>, name: string) {
  const value = Number(settings[name]);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be set to a positive integer`);
  return value;
}

/** Fresh invocation services. No provider key, database client or capsule crosses a sleep. Every port reads
 * the invocation's client when it runs and keeps no reference, so `releaseDatabase` leaves none reachable. */
export function getClipSelectionControl() {
  const database = () => {
    const client = getPrismaClient();
    if (!client) throw new Error("Selection requires a database scope");
    return client;
  };
  database();
  const settings = readServiceEnvironment();
  const storage = createClipSelectionStorage({ accountId: settings.R2_ACCOUNT_ID ?? "", bucket: settings.R2_BUCKET ?? "", accessKeyId: settings.R2_ACCESS_KEY_ID ?? "", secretAccessKey: settings.R2_SECRET_ACCESS_KEY ?? "" });
  const configuredOutputTokens = Number(settings.OPENAI_CLIP_MAX_OUTPUT_TOKENS);
  // These are the original detector settings. Request/token concurrency caps
  // below are required explicit configuration and have no default.
  const provider = { model: settings.OPENAI_CLIP_MODEL ?? OPENAI_TEXT_MODEL, reasoningEffort: "medium", maxOutputTokens: Number.isFinite(configuredOutputTokens) && configuredOutputTokens > 0 ? Math.round(configuredOutputTokens) : 32000 };
  const apiKey = settings.OPENAI_API_KEY ?? "";
  const emojiTagger = { tag: (input: Parameters<typeof tagCaptionEmojis>[0]) => tagCaptionEmojis(input, { apiKey }) };
  const speechCleanup: GenerationCleanupPorts = {
    reserve: input => reserveGenerationSpeechCleanup(database(), { usage: new ProcessingUsage({ prisma: database() }), newToken: () => crypto.randomUUID() }, input),
    requestModel: apiKey ? input => requestTaggingReport({ apiKey, deadline: input.deadline, maxOutputTokens: SPEECH_CLEANUP_MAX_OUTPUT_TOKENS, signal: input.signal }, SPEECH_CLEANUP_MODEL,
      { system: input.system, user: input.user, schemaName: "speech_cleanup", schema: input.schema }) : null,
    release: (holds, reason) => releaseSpeechCleanupHolds(database(), { holds, reason, now: new Date() }),
    modelVersion: `${SPEECH_CLEANUP_MODEL.model}:${SPEECH_CLEANUP_MODEL.reasoningEffort}`,
    releaseDatabase: releaseDatabaseClient,
    now: () => Date.now(),
  };
  return createClipSelectionControl({ preparation: createClipSelectionPreparation({ database, storage, provider, editorProvider: OPENAI_CLIP_EDITOR,
    guidance: { promptLine: workspaceId => getPerformanceGuidance().promptLine(workspaceId) }, emojiTagger,
    releaseDatabase: releaseDatabaseClient }),
    lifecycle: createClipSelectionLifecycle({ database, maxInFlightRequests: requiredLimit(settings, "OPENAI_SELECTION_MAX_IN_FLIGHT_REQUESTS"), maxEstimatedTokens: requiredLimit(settings, "OPENAI_SELECTION_MAX_ESTIMATED_TOKENS") }),
    finalization: { finalizeClipSelection: (reference, prepared) => getWorkflowRunLifecycle().finalizeClipSelection(reference, prepared),
      refuseClipSelection: (reference, code) => getWorkflowRunLifecycle().refuseClipSelection(reference, code) },
    storage, deliver: deliverExecutionDispatches, releaseDatabase: releaseDatabaseClient, speechCleanup,
    provider: { generate: input => createClipSelectionProvider({ ...input.configuration, apiKey }).generate(input) },
    observeProvider: input => console.warn(JSON.stringify({ level: "info", message: "clip_selection_provider_limits", ...input })),
  });
}
