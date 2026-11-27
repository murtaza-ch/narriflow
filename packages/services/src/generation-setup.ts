import type { ClipAspectRatio, ConfigureDraftRecord, ContentPack, FinishingSettings, StoredGenerationDraft } from "@narriflow/validators";
import type { FinalizeAnswer, FinalizeFinishingOutcome, FinalizeSetupResult, FinalizeStaleDraft, GenerationDraftSaveResult } from "@narriflow/validators/api/ingest";
import type { ActorScope } from "./actor-scope";
import { isExpectedDomainFailure } from "./expected-domain-failure";

/**
 * Configure, the second step of a link or Drive import: the person's settings
 * are a draft until they finalize, and finalizing commits them once.
 *
 * - Commit writes the first draft with the Project. Every draft save names the
 *   draft version it was made against; the store bumps it on each accepted
 *   save and refuses an older one, so a late write never undoes a newer one.
 *   A save after the commit changes nothing. Finalize names the version too:
 *   one made from an older draft commits nothing and answers with the current
 *   draft, so a tab never commits settings it is not showing.
 * - The first draft-to-committed transition wins. The Content Pack, language
 *   and Finishing commit together; every later finalizer (a double click, a
 *   lost response, another tab) adopts what was committed, even when its own
 *   Finishing would now be refused.
 * - Finishing is committed only by the person who started the import. Anyone
 *   else finalizing commits the import without it, and every answer says so.
 * - Every answer carries the committed settings and what the import does with
 *   Finishing, so the browser shows what was accepted, not what it sent.
 * - Once the committed pack has a generation, Configure freezes its Finishing
 *   itself (idempotent, as the Project's creator), whether this request
 *   started the generation, found it started, or the ingest hand-off did. It
 *   never depends on the ingest acknowledgement for that.
 */

export interface SetupProject {
  ingestStatus: string;
  createdByUserId: string | null;
}

export interface SetupPack {
  id: string;
  draft: boolean;
  contentPack: ContentPack;
  /** As stored on the Project: null means detect the language. */
  languageCode: string | null;
  /** What the committed pack runs after its clips are ready. */
  finishing: FinishingSettings | null;
  /** Configure's record: the draft version and the Finishing switch as saved or committed. */
  configure: ConfigureDraftRecord | null;
}

export type DraftWrite = GenerationDraftSaveResult;

/** What the commit did: `closed` when the latest pack is no longer an unbound
 * draft (another transition won), `stale` when the draft moved past the version. */
export type CommitWrite = { committed: true } | { committed: false; reason: "closed" | "stale" };

export interface GenerationSetupStore {
  project(scope: ActorScope, projectId: string): Promise<SetupProject | null>;
  /** The Project's latest run, if any; a run means Configure already finished. */
  latestRunId(projectId: string): Promise<string | null>;
  /** The latest Content Pack, with the Project's language. */
  latestPack(projectId: string): Promise<SetupPack | null>;
  /** Replaces the draft while the latest pack is still an unbound draft at
   * `expectedVersion`, and bumps the version. */
  writeDraft(scope: ActorScope, projectId: string, draft: StoredGenerationDraft, expectedVersion: number): Promise<DraftWrite>;
  /** The draft-to-committed transition, with the language and `finishing` as
   * the pack's Finishing, in one write, while the draft is still at `expectedVersion`. */
  commit(scope: ActorScope, projectId: string, draft: StoredGenerationDraft, finishing: FinishingSettings | null, expectedVersion: number): Promise<CommitWrite>;
  ingestStatus(projectId: string): Promise<string>;
  /** Freezes a committed pack's Finishing onto the generation started for it,
   * as the Project's creator, and applies the transition when that generation
   * already finished. Idempotent; nothing happens without a generation. */
  freezeFinishing(projectId: string, packId: string): Promise<void>;
}

export interface GenerationSetupDependencies {
  store: GenerationSetupStore;
  notFound(): Error;
  /** The browser's Finishing acceptance (`admitFirstPartyFinishing`). */
  admitFinishing(scope: ActorScope, finishing: FinishingSettings, defaultAspectRatio: ClipAspectRatio): Promise<void>;
  /** Starts (or finds) the generation for a committed pack once ingest is ready. */
  trigger(scope: ActorScope, projectId: string, pack: SetupPack): Promise<{ workflowRunId: string }>;
}

/** What a committed pack does with Finishing, read from what its commit kept. */
export function committedFinishingOutcome(pack: Pick<SetupPack, "finishing" | "configure">): FinalizeFinishingOutcome {
  if (pack.finishing) return "applied";
  const kept = pack.configure?.finishing;
  if (!kept) return "none";
  // Switched on but not applied: only someone other than the creator commits that.
  return kept.state === "off" ? "skipped" : "dropped_not_creator";
}

/** The version of the draft a pack holds; a draft without Configure's record is version 0. */
const draftVersion = (pack: Pick<SetupPack, "configure">) => pack.configure?.version ?? 0;

/** The draft a finalize was not made from, as the tab shows it. */
function staleAnswer(pack: SetupPack): FinalizeStaleDraft {
  return {
    stale: true,
    draft: { contentPack: pack.contentPack, languageCode: pack.languageCode, finishing: pack.configure?.finishing ?? null, version: draftVersion(pack) },
  };
}

export function createGenerationSetup(deps: GenerationSetupDependencies) {
  const { store } = deps;

  function answer(pack: SetupPack, run: Pick<FinalizeSetupResult, "started" | "ingestStatus" | "workflowRunId" | "startFailure">): FinalizeSetupResult {
    return {
      ...run,
      committed: { contentPack: pack.contentPack, languageCode: pack.languageCode, finishing: pack.configure?.finishing ?? null },
      finishing: committedFinishingOutcome(pack),
    };
  }

  /** Commits the draft unless another finalizer already has, or the draft moved past `expectedVersion`. */
  async function commitOnce(
    scope: ActorScope,
    projectId: string,
    requested: StoredGenerationDraft,
    isCreator: boolean,
    draft: SetupPack,
    expectedVersion: number,
  ): Promise<"committed" | "closed" | "stale"> {
    if (draftVersion(draft) !== expectedVersion) return "stale";
    const finishing = requested.finishing?.state === "on" && isCreator ? requested.finishing.settings : null;
    if (finishing) {
      try {
        await deps.admitFinishing(scope, finishing, requested.contentPack.defaultAspectRatio);
      } catch (error) {
        // A losing finalizer adopts the winner instead of refusing settings the
        // import already committed without. Only a refusal is adopted; any
        // other failure is reported as it is.
        if (!isExpectedDomainFailure(error)) throw error;
        const now = await store.latestPack(projectId);
        if (now && !now.draft) return "closed";
        throw error;
      }
    }
    const write = await store.commit(scope, projectId, requested, finishing, expectedVersion);
    return write.committed ? "committed" : write.reason;
  }

  return {
    async finalize(scope: ActorScope, projectId: string, requested: StoredGenerationDraft, expectedVersion: number): Promise<FinalizeAnswer> {
      const project = await store.project(scope, projectId);
      if (!project) throw deps.notFound();

      // Re-invoked after a start (refresh, double-click, SSE re-fire): repair
      // the Finishing freeze and answer with what was committed.
      const existingRun = await store.latestRunId(projectId);
      if (existingRun) {
        const pack = await store.latestPack(projectId);
        if (!pack) throw deps.notFound();
        if (!pack.draft) await store.freezeFinishing(projectId, pack.id);
        return answer(pack, { started: true, ingestStatus: project.ingestStatus, workflowRunId: existingRun });
      }

      const latest = await store.latestPack(projectId);
      // Commit writes the draft with the Project, so no pack means nothing to finalize.
      if (!latest) throw deps.notFound();
      const outcome = latest.draft
        ? await commitOnce(scope, projectId, requested, project.createdByUserId === scope.actorUserId, latest, expectedVersion)
        : "closed";

      // Whichever transition won, continue with what it committed.
      const committed = await store.latestPack(projectId);
      if (!committed) throw deps.notFound();
      // Still a draft, and a newer one than this tab's: show it instead.
      if (outcome === "stale" && committed.draft) return staleAnswer(committed);
      if (committed.draft) {
        // Only a run binding the pack stops a commit of a draft.
        const boundRun = await store.latestRunId(projectId);
        return answer(committed, { started: true, ingestStatus: project.ingestStatus, workflowRunId: boundRun ?? undefined });
      }

      // Pack committed: only now read ingest state (the ordering invariant).
      const ingestStatus = await store.ingestStatus(projectId);
      if (ingestStatus !== "ready") return answer(committed, { started: false, ingestStatus });
      let workflowRunId: string;
      try {
        ({ workflowRunId } = await deps.trigger(scope, projectId, committed));
      } catch (error) {
        // The settings stay committed; the person sees why it didn't start and retries the same settings.
        if (!isExpectedDomainFailure(error)) throw error;
        const details = error.details as Record<string, unknown> | undefined;
        return answer(committed, {
          started: false,
          ingestStatus,
          startFailure: { code: error.code, message: error.message, ...(details && { details }), ...(error.retryAfterSeconds && { retryAfterSeconds: error.retryAfterSeconds }) },
        });
      }
      await store.freezeFinishing(projectId, committed.id);
      return answer(committed, { started: true, ingestStatus, workflowRunId });
    },

    /** "Save and finish later" and the Finishing switch: keeps the settings,
     * including the switch, as the draft, made against `expectedVersion`. */
    async saveDraft(scope: ActorScope, projectId: string, draft: StoredGenerationDraft, expectedVersion: number): Promise<GenerationDraftSaveResult> {
      if (!(await store.project(scope, projectId))) throw deps.notFound();
      return store.writeDraft(scope, projectId, draft, expectedVersion);
    },
  };
}
