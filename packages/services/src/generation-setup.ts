import type { ClipAspectRatio, ContentPack, FinishingSettings } from "@narriflow/validators";
import type { FinalizeFinishingOutcome } from "@narriflow/validators/api/ingest";
import type { ActorScope } from "./actor-scope";
import type { FinalizeSetupResult } from "./generation-sequencing";

/**
 * Configure, the second step of a link or Drive import: the person's settings
 * are a draft until they finalize, and finalizing commits them once.
 *
 * - A draft write replaces the draft only while it is still a draft, so a
 *   late "save and finish later" never reopens committed settings.
 * - The first draft-to-committed transition wins. The Content Pack, language
 *   and Finishing commit together; a second finalizer (a double click, a lost
 *   response, another tab) adopts what was committed instead of rewriting it.
 * - Finishing is committed only by the person who started the import. The
 *   ingest hand-off freezes a committed pack's Finishing as the Project's
 *   creator, so the hand-off and Configure act as the same person whichever
 *   reaches the generation first. Anyone else finalizing gets the import
 *   without Finishing and is told why.
 * - Finishing is accepted (plan, delivery, queue) on the transition only.
 */

export interface GenerationSetup {
  contentPack: ContentPack;
  /** As stored on the Project: null means detect the language. */
  languageCode: string | null;
  finishing: FinishingSettings | null;
}

export interface SetupProject {
  ingestStatus: string;
  createdByUserId: string | null;
}

export interface SetupPack extends GenerationSetup {
  id: string;
  draft: boolean;
}

export interface GenerationSetupStore {
  project(scope: ActorScope, projectId: string): Promise<SetupProject | null>;
  /** The Project's latest run, if any; a run means Configure already finished. */
  latestRunId(projectId: string): Promise<string | null>;
  /** The latest Content Pack, with the Project's language. */
  latestPack(projectId: string): Promise<SetupPack | null>;
  /** Replaces the draft while the latest pack is still an unbound draft, or
   * writes the first one. False when the settings are already committed. */
  writeDraft(scope: ActorScope, projectId: string, setup: GenerationSetup): Promise<boolean>;
  /** The draft-to-committed transition, with the language, in one write. False
   * when the latest pack is no longer a draft: another transition won. */
  commit(scope: ActorScope, projectId: string, setup: GenerationSetup): Promise<boolean>;
  ingestStatus(projectId: string): Promise<string>;
}

export interface GenerationSetupDependencies {
  store: GenerationSetupStore;
  notFound(): Error;
  /** The browser's Finishing acceptance (`admitFirstPartyFinishing`). */
  admitFinishing(scope: ActorScope, finishing: FinishingSettings, defaultAspectRatio: ClipAspectRatio): Promise<void>;
  /** Starts the generation for a committed pack once ingest is ready. It
   * freezes the pack's Finishing in the same transaction. */
  trigger(scope: ActorScope, projectId: string, pack: SetupPack): Promise<{ workflowRunId: string }>;
}

export function createGenerationSetup(deps: GenerationSetupDependencies) {
  const { store } = deps;

  /** What the import does with the Finishing this request sent, once settled. */
  function finishingOutcome(requested: FinishingSettings | null, committed: SetupPack, isCreator: boolean): FinalizeFinishingOutcome | undefined {
    if (!requested) return undefined;
    if (committed.finishing) return "committed";
    return isCreator ? undefined : "dropped_not_creator";
  }

  return {
    async finalize(scope: ActorScope, projectId: string, requested: GenerationSetup): Promise<FinalizeSetupResult> {
      const project = await store.project(scope, projectId);
      if (!project) throw deps.notFound();
      const existingRun = await store.latestRunId(projectId);
      // Re-invoked after a successful start (refresh, double-click, SSE re-fire).
      if (existingRun) return { started: true, ingestStatus: project.ingestStatus, workflowRunId: existingRun };

      const isCreator = project.createdByUserId === scope.actorUserId;
      const latest = await store.latestPack(projectId);
      if (!latest || latest.draft) {
        const finishing = requested.finishing && isCreator ? requested.finishing : null;
        if (finishing) await deps.admitFinishing(scope, finishing, requested.contentPack.defaultAspectRatio);
        await store.commit(scope, projectId, { ...requested, finishing });
      }

      // Whichever transition won, continue with what it committed.
      const committed = await store.latestPack(projectId);
      if (!committed || committed.draft) {
        // Only a run binding the pack stops a commit of a draft.
        const boundRun = await store.latestRunId(projectId);
        return { started: true, ingestStatus: project.ingestStatus, workflowRunId: boundRun ?? undefined };
      }
      const finishing = finishingOutcome(requested.finishing, committed, isCreator);

      // Pack committed: only now read ingest state (the ordering invariant).
      const ingestStatus = await store.ingestStatus(projectId);
      if (ingestStatus !== "ready") return { started: false, ingestStatus, ...(finishing && { finishing }) };
      const { workflowRunId } = await deps.trigger(scope, projectId, committed);
      return { started: true, ingestStatus, workflowRunId, ...(finishing && { finishing }) };
    },

    /** "Save and finish later": keeps the settings, including the Finishing
     * switch, as the draft. False once they are committed or a run exists. */
    async saveDraft(scope: ActorScope, projectId: string, setup: GenerationSetup): Promise<boolean> {
      if (!(await store.project(scope, projectId))) throw deps.notFound();
      if (await store.latestRunId(projectId)) return false;
      return store.writeDraft(scope, projectId, setup);
    },
  };
}
