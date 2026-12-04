import { clipPreparationInputSchema, type ClipPreparationInput, type ClipPreparationObject, type ClipPreparationResult } from "@narriflow/validators/clip-preparation";
import { shouldPublishLayoutEvidence } from "./clip-layout-evidence-choice";

/** Run statuses that end a preparation's reason to exist (the cancel fence). */
export const RUN_ENDED_STATUSES: ReadonlySet<string> = new Set(["cancelled", "failed"]);

/** What one detached read of live state says; every field is read after the locks. */
export interface PreparationBindingFacts {
  job: { id: string; projectId: string; clipId: string; sourceRevision: number; bindingHash: string; engineHash: string };
  /** `ClipPreparation.input` as stored; null on rows admitted before the column existed. */
  stored: unknown;
  /** This service's engine hash. */
  engineHash: string;
  /** Null when the Project is deleted, expired or inaccessible. */
  project: { sourceRevision: number; ingestReady: boolean; workspaceActive: boolean;
    /** The committed source_video artifact the Project points at, null when it is not a valid ready source. */
    source: ClipPreparationObject | null } | null;
  clipInProject: boolean;
  /** Status of every run that has a group linked to this preparation at its epoch. */
  runStatuses: readonly string[];
}

/**
 * Whether the preparation's analysis is still wanted and still true, whatever
 * happened to the clip's document since admission. Returns the stored input
 * to run against, or null when the job is superseded: the source was replaced
 * or is unavailable, the project or workspace is inaccessible, the clip is
 * gone, the engine changed, or every admitting run is cancelled or failed.
 * A document edit alone passes: it only makes the preparation unrenderable
 * (`admitForGroup` and `readReadyForGroup` still require the exact revision).
 */
export function preparationBindingHolds(facts: PreparationBindingFacts): ClipPreparationInput | null {
  const parsed = clipPreparationInputSchema.safeParse(facts.stored);
  if (!parsed.success) return null;
  const input = parsed.data, { job, project } = facts;
  if (input.preparationId !== job.id || input.bindingHash !== job.bindingHash || input.engineHash !== job.engineHash || input.engineHash !== facts.engineHash ||
    input.projectId !== job.projectId || input.clipId !== job.clipId || input.sourceRevision !== job.sourceRevision) return null;
  if (!project || !project.workspaceActive || !project.ingestReady || project.sourceRevision !== job.sourceRevision || !project.source) return null;
  const live = project.source, admitted = input.source;
  if (live.storageKey !== admitted.storageKey || live.etag !== admitted.etag || live.byteLength !== admitted.byteLength || live.sha256 !== admitted.sha256) return null;
  if (!facts.clipInProject) return null;
  if (!facts.runStatuses.some(status => !RUN_ENDED_STATUSES.has(status))) return null;
  return input;
}

/** Key-order independent, because a stored JSON column does not keep key order. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
}

/**
 * What a finished preparation may write to its Clip.
 * - `preview`: the proxy is a cut of one exact document, so it publishes only
 *   when the clip's revision, model and document are exactly the admitted ones.
 * - `evidence`: depends only on source, range and engine, so it publishes by
 *   coverage of the clip's live window (`shouldPublishLayoutEvidence`).
 */
export function preparationPublication(
  clip: { editorRevision: number; wholeSource: boolean; llmModel: string; layoutEvidence: unknown },
  input: Pick<ClipPreparationInput, "editorRevision" | "wholeSource" | "llmModel" | "document">,
  result: Pick<ClipPreparationResult, "layout">,
  liveDocument: { clipStartSec: number; clipEndSec: number } | null,
): { preview: boolean; evidence: boolean } {
  const preview = liveDocument !== null && clip.editorRevision === input.editorRevision && clip.wholeSource === input.wholeSource &&
    clip.llmModel === input.llmModel && canonicalJson(liveDocument) === canonicalJson(input.document);
  const evidence = liveDocument !== null && shouldPublishLayoutEvidence({ stored: clip.layoutEvidence, incoming: result.layout,
    window: { startSec: liveDocument.clipStartSec, endSec: liveDocument.clipEndSec } });
  return { preview, evidence };
}
