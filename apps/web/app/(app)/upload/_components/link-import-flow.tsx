"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { type BrandTemplateSummary, type DraftFinishing, type GenerationMode, type LinkProviderId } from "@narriflow/validators";
import type { LinkResumeData } from "@narriflow/validators/api/ingest";
import { useIntake } from "../_lib/intake-context";
import { useMarkCommittedEntry } from "../_lib/upload-entry";
import { committedConfigure, linkRecipeDraftKey, writeLinkRecipeDraft } from "../_lib/link-recipe-draft";
import type { ProcessingRange } from "../_lib/recipe-settings";
import type { UploadRecipeContext, UploadRecipeForm } from "../_lib/upload-recipe-form";
import { committedSetup } from "../_lib/configure-draft";
import type { UploadBrandProfile } from "./brand-template-picker";
import type { RecipeLooks } from "./recipe-picker";
import type { DrivePick } from "../_lib/google-drive-picker";
import type { IngestStageStatus } from "../_lib/use-ingest-stream";
import { CommitStep, type CommitStepResult } from "./commit-step";
import { ConfigureStep } from "./configure-step";

/** The draft Step 2 (Configure) rehydrates, from `GET /api/ingest/:projectId/resume`. */
export type { LinkResumeData };

export interface UploadUsageSummary {
  tier: string;
  usedCredits: number;
  reservedCredits: number;
  remainingCredits: number;
  limitCredits: number;
  maxUploadSeconds: number;
  renewsAt: Date | string;
}

interface LinkImportFlowProps {
  /** The upload form, filled from a Recipe; Commit edits it and Configure starts from it. */
  recipeForm: UploadRecipeForm;
  recipeContext: UploadRecipeContext;
  recipeLooks: RecipeLooks;
  linkUrl: string;
  linkProvider: LinkProviderId;
  brandTemplates: {
    builtIns: BrandTemplateSummary[];
    mine: BrandTemplateSummary[];
    effectiveDefaultId: string | null;
  };
  brandProfiles: { items: UploadBrandProfile[]; defaultId: string | null };
  usageSummary: UploadUsageSummary;
  /** Present when the page mounted with `?project=<id>` — skips Step 1
   *  entirely and rehydrates Step 2 from the resumed draft. */
  resumeData: LinkResumeData | null;
  /** A file chosen in the Google Drive Picker; Step 1 imports it instead of a link. */
  driveFile?: DrivePick | null;
  /** Called once Step 1 has handed the source to the server. */
  onCommitted?: () => void;
  /** Step 1 only: back to the composer for another source. */
  onChangeSource?: () => void;
}

/**
 * Link-first Commit → Configure state machine. Owns all state for the link
 * path, independent of the upload shell's file flow.
 */
export function LinkImportFlow({
  recipeForm,
  recipeContext,
  recipeLooks,
  linkUrl,
  linkProvider,
  brandTemplates,
  brandProfiles,
  usageSummary,
  resumeData,
  driveFile = null,
  onCommitted,
  onChangeSource,
}: LinkImportFlowProps) {
  const router = useRouter();
  const markCommitted = useMarkCommittedEntry();
  const intake = useIntake();
  const [step, setStep] = useState<"commit" | "configure">(
    resumeData ? "configure" : "commit",
  );
  const [projectId, setProjectId] = useState<string | null>(
    resumeData?.projectId ?? null,
  );
  const [title, setTitle] = useState(resumeData?.title ?? "");
  const [mode, setMode] = useState<GenerationMode>(resumeData?.contentPack.mode ?? "clip");
  // The source's processing range, set at Commit. The clip settings live in the
  // shared form: a resumed draft opened it with its own pack.
  const [range, setRange] = useState<ProcessingRange | null>(() =>
    resumeData
      ? { processingStartSec: resumeData.contentPack.processingStartSec, processingEndSec: resumeData.contentPack.processingEndSec }
      : null,
  );
  // The length known when Configure opens; it reads the probed one itself once the import is ready.
  const [sourceDurationSec, setSourceDurationSec] = useState<number | null>(resumeData?.sourceDurationSec ?? null);
  // Finishing is committed in Configure, never at Commit: a resumed draft keeps
  // the switch it was saved with, a fresh one takes the form's.
  const [finishing, setFinishing] = useState<DraftFinishing | null>(resumeData?.finishing ?? null);
  // Set from the server's draft: the resumed one, or the one Commit answers with.
  const [draftVersion, setDraftVersion] = useState(resumeData?.draftVersion ?? 0);
  const [ingestStatus, setIngestStatus] = useState<IngestStageStatus>(
    resumeData?.ingestStatus ?? "queued",
  );
  const [ingestErrorCode, setIngestErrorCode] = useState<string | null>(
    resumeData?.ingestErrorCode ?? null,
  );
  const [sourceMediaUrl, setSourceMediaUrl] = useState(
    resumeData?.sourceMediaUrl ?? linkUrl,
  );
  const [fromDrivePicker, setFromDrivePicker] = useState(
    resumeData?.ingestFromDrivePicker ?? false,
  );

  // Minted once per Step-1 render, never regenerated across re-renders of
  // this component — a resumed (Step-2) mount never needs one at all.
  const commitTokenRef = useRef<string>("");
  if (!commitTokenRef.current && !resumeData) {
    commitTokenRef.current = crypto.randomUUID();
  }

  function handleCommitted(result: CommitStepResult) {
    // Configure opens from the draft and brand the server holds, as a reload
    // would: on a replayed Commit those are the first Commit's, not this
    // form's. Which Recipe the settings came from stays in this tab.
    const { draft } = result;
    const opened = committedConfigure(recipeForm.state, draft, result);
    writeLinkRecipeDraft(linkRecipeDraftKey(intake.scope.workspaceId, result.projectId), opened.kept);
    recipeForm.replace(opened.form);
    setProjectId(result.projectId);
    setTitle(result.title);
    setMode(draft.contentPack.mode);
    setRange({ processingStartSec: draft.contentPack.processingStartSec, processingEndSec: draft.contentPack.processingEndSec });
    setSourceDurationSec(result.sourceDurationSec);
    setFinishing(draft.finishing);
    setDraftVersion(draft.version);
    setSourceMediaUrl(linkUrl);
    setIngestStatus("queued");
    setIngestErrorCode(null);
    setFromDrivePicker(driveFile !== null);
    setStep("configure");
    onCommitted?.();
    // The link now names this import; marked first, so the page keeps this form.
    markCommitted(result.projectId);
    router.replace(`/upload?project=${result.projectId}`, { scroll: false });
  }

  if (step === "commit" || !projectId || !range) {
    return (
      <CommitStep
        linkUrl={linkUrl}
        linkProvider={linkProvider}
        recipeForm={recipeForm}
        recipeContext={recipeContext}
        recipeLooks={recipeLooks}
        brandTemplates={brandTemplates}
        brandProfiles={brandProfiles}
        usageSummary={usageSummary}
        driveFile={driveFile}
        commitToken={commitTokenRef.current}
        onCommitted={handleCommitted}
        onChangeSource={onChangeSource}
      />
    );
  }

  return (
    <ConfigureStep
      projectId={projectId}
      title={title}
      sourceMediaUrl={sourceMediaUrl}
      sourceInput={resumeData?.sourceInput ?? linkUrl}
      initialIngestStatus={ingestStatus}
      initialIngestErrorCode={ingestErrorCode}
      ingestFromDrivePicker={fromDrivePicker}
      mode={mode}
      processingRange={range}
      sourceDurationSec={sourceDurationSec}
      recipeForm={recipeForm}
      recipeContext={recipeContext}
      recipeLooks={recipeLooks}
      initialFinishing={finishing}
      draftVersion={draftVersion}
      canCommitFinishing={resumeData?.canCommitFinishing ?? true}
      initialCommitted={resumeData ? committedSetup(resumeData) : null}
    />
  );
}
