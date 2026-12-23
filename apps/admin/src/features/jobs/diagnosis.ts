/** What happened to a job, what staff can do next, and where its credits went. */
import type { AdminJobRow } from "@narriflow/validators/admin/jobs";
import { formatAge, formatNumber } from "../../lib/format";
import { causeWords } from "./words";

type Credits = AdminJobRow["credits"];

/** State and number in words, for a table cell. */
export function creditsWords(credits: Credits): string {
  if (!credits) return "—";
  const amount = credits.settled === null ? null : formatNumber(credits.settled);
  if (credits.state === "settled") return amount === null ? "Charged" : `${amount} charged`;
  if (credits.state === "refunded") return amount === null ? "Refunded" : `${amount} refunded`;
  if (credits.state === "reserved") return "Held";
  if (credits.state === "released") return "Not charged";
  return credits.state;
}

/** The same as a sentence. Credits belong to the video, not to one job. */
export function creditsSentence(credits: Credits): string | null {
  if (!credits) return null;
  const amount =
    credits.settled === null ? "Credits" : `${formatNumber(credits.settled)} ${credits.settled === 1 ? "credit" : "credits"}`;
  const were = credits.settled === 1 ? "was" : "were";
  if (credits.state === "settled") return `${amount} ${were} charged for this video.`;
  if (credits.state === "refunded") return `${amount} for this video ${were} refunded.`;
  if (credits.state === "reserved") return "Credits for this video are still held.";
  if (credits.state === "released") return "Nothing was charged: the held credits were released.";
  return null;
}

type Job = Pick<AdminJobRow, "kind" | "type" | "status" | "errorCode" | "stuck" | "waitingSince" | "progress" | "actions">;

export const waitingForCapacity = (job: Pick<AdminJobRow, "kind" | "status" | "waitingSince">): boolean =>
  job.kind === "renders" && job.status === "queued" && job.waitingSince !== null;

const WORKING = new Set(["running", "rendering"]);

/** The one line under a status: why, how far or how long. */
export function reasonLine(job: Job & Pick<AdminJobRow, "updatedAt">, now: Date = new Date()): string | null {
  if (job.errorCode) return causeWords(job.errorCode);
  if (job.stuck) return `No change for ${formatAge(new Date(job.updatedAt), now)}`;
  if (waitingForCapacity(job)) {
    const age = formatAge(new Date(job.waitingSince as string), now);
    return age === "now" ? "Just started waiting" : `Waiting ${age}`;
  }
  if (WORKING.has(job.status) && job.progress !== null) return `${job.progress}% done`;
  return null;
}

const FAILED = new Set(["failed", "partial", "partial_ready", "needs_attention"]);
const NOUN = { imports: "import", runs: "run", renders: "render", exports: "export", posts: "post" } as const;

/** Import failures caused by the source itself: reading it again changes nothing. */
const BAD_SOURCE = new Set([
  "source_media_invalid",
  "source_audio_video_mismatch",
  "source_live_unsupported",
  "source_too_long",
  "ingest_max_duration_exceeded",
  "ingest_unsupported_format",
  "unsupported_format",
  "private_video",
]);

export interface Diagnosis {
  /** Null when there is nothing wrong to name. */
  cause: string | null;
  next: string | null;
}

export function diagnose(job: Job & Pick<AdminJobRow, "updatedAt">, now: Date = new Date()): Diagnosis {
  const failed = FAILED.has(job.status);
  if (!failed && !job.errorCode) {
    if (job.stuck) {
      return {
        cause: `No change for ${formatAge(new Date(job.updatedAt), now)}`,
        next: "Unfinished work this old is usually not coming back on its own. Check the last attempt below.",
      };
    }
    if (waitingForCapacity(job)) {
      // The status badge already names the wait.
      return { cause: null, next: "It starts when a render slot frees up." };
    }
    return { cause: null, next: null };
  }

  const cause = job.errorCode ? causeWords(job.errorCode) : "No error was recorded";
  return { cause, next: nextStep(job) };
}

function nextStep({ kind, type, errorCode, actions }: Job): string {
  if (actions.includes("recheck") || actions.includes("publish_again")) {
    return "The platform never confirmed the post. Recheck first: it asks about the same submission and posts nothing. Publish again can post it twice.";
  }
  if (actions.includes("retry")) {
    if (kind === "posts") return "Retry publishes the same post to the same account now.";
    if (kind === "exports") return "Retry renders only the failed outputs again. Finished outputs are kept.";
    const reuse = "Retry reads the same stored file or link again and reserves the video's credits again.";
    return errorCode && BAD_SOURCE.has(errorCode)
      ? `The source itself looks like the problem, so ask the customer for a new copy. ${reuse}`
      : reuse;
  }
  if (kind === "imports" && type === "drive_import") return "Retry is not possible: the customer has to pick the file from Drive again.";
  if (kind === "runs" || kind === "renders") return `Staff cannot retry ${NOUN[kind]}s.`;
  return `This ${NOUN[kind]} cannot be retried now.`;
}
