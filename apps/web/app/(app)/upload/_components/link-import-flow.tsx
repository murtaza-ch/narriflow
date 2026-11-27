"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type {
  BrandTemplateSummary,
  GenerationMode,
  LinkProviderId,
} from "@narriflow/validators";
import type { LinkResumeData } from "@narriflow/validators/api/ingest";
import { useIntake } from "../_lib/intake-context";
import { linkRecipeDraftKey, writeLinkRecipeDraft } from "../_lib/link-recipe-draft";
import type { ProcessingRange } from "../_lib/recipe-settings";
import {
  type ImportFinishing,
  importGenerationContext,
  submittedFinishing,
  type UploadRecipeContext,
  type UploadRecipeForm,
} from "../_lib/upload-recipe-form";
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
}

/**
 * Link-first Commit → Configure state machine (Phase 1 of the link-to-clips
 * plan). Owns all state for the link path independent of the shared
 * upload-shell state used by the untouched file/RSS flows.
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
}: LinkImportFlowProps) {
  const router = useRouter();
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
  // Finishing is committed in Configure, never at Commit: a resumed draft keeps
  // the Finishing it was saved with, a fresh one takes the form's.
  const [finishing, setFinishing] = useState<ImportFinishing>(() => resumedFinishing(resumeData, recipeContext.finishingAvailable));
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

  async function handleCommitted(result: CommitStepResult) {
    const committedRange = { processingStartSec: result.processingStartSec, processingEndSec: result.processingEndSec };
    // Commit seeds only a skeleton pack, so the form's full settings and its
    // Finishing are saved as the draft before the page names the Project: a
    // reload then reopens Configure as set. A failed write is retried by any
    // later save. Which Recipe they came from stays in this tab.
    await intake.actions
      .saveDraft(result.projectId, { ...importGenerationContext(recipeForm.state, committedRange), finishing: submittedFinishing(recipeForm.finishing) })
      .catch(() => undefined);
    writeLinkRecipeDraft(linkRecipeDraftKey(intake.scope.workspaceId, result.projectId), {
      applied: recipeForm.state.applied,
      brandProfileId: recipeForm.state.settings.brandProfileId,
    });
    setProjectId(result.projectId);
    setTitle(result.title);
    setMode(result.mode);
    setRange(committedRange);
    setFinishing(recipeForm.finishing);
    setSourceMediaUrl(linkUrl);
    setIngestStatus("queued");
    setIngestErrorCode(null);
    setFromDrivePicker(driveFile !== null);
    setStep("configure");
    onCommitted?.();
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
        onCommitted={(result) => void handleCommitted(result)}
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
      recipeForm={recipeForm}
      recipeContext={recipeContext}
      recipeLooks={recipeLooks}
      initialFinishing={finishing}
      canCommitFinishing={resumeData?.canCommitFinishing ?? true}
    />
  );
}

/** The Finishing a resumed draft reopens with. */
export function resumedFinishing(resumeData: LinkResumeData | null, finishingAvailable: boolean): ImportFinishing {
  if (!resumeData?.finishing) return { kind: "none" };
  if (!finishingAvailable) return { kind: "upgrade" };
  return { kind: "runs", finishing: resumeData.finishing, skipped: false, reviewRoundsOnlyInAutopilot: false };
}
