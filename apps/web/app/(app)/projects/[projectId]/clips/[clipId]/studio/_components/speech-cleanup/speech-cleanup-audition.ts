import { buildClipCutPlan, intersectRanges, type ClipWindow, type SourceRange, type SpeechCleanupProposalItem } from "@narriflow/validators";

// Listening to a cleanup before it is applied. The editor's player follows the saved document, so
// the review plays the source audio itself, skipping the planned cuts: nothing is saved and no undo
// step is recorded. "After" skips the clip's cuts and the planned ones; "Before" only the clip's.

/** Seconds heard before and after an item (a bad take also needs its retake, which follows it). */
const LEAD_IN_SEC = 1.5;
const TAIL_SEC = 1.5;
const RETAKE_TAIL_SEC = 4;
/** Where the audition range crops a kept segment, a stub shorter than this is not worth a seek. */
const MIN_PIECE_SEC = 0.04;

/** The source range an item's audition covers, inside the clip. */
export function auditionRange(item: Pick<SpeechCleanupProposalItem, "startSec" | "endSec" | "category">, window: ClipWindow): SourceRange {
  const tail = item.category === "bad_take" ? RETAKE_TAIL_SEC : TAIL_SEC;
  return { startSec: Math.max(window.startSec, item.startSec - LEAD_IN_SEC), endSec: Math.min(window.endSec, item.endSec + tail) };
}

/**
 * The pieces of `range` that play once `skip` is cut from the clip, in order: the kept segments of
 * the render's cut plan (`buildClipCutPlan`, which drops kept slivers under its 100 ms floor and joins
 * near-adjacent cuts), cropped to `range`. So a preview plays what Apply and export keep.
 */
export function auditionSegments(range: SourceRange, skip: readonly SourceRange[], window: ClipWindow): SourceRange[] {
  const kept = buildClipCutPlan([...skip], window).segments.map((segment) => ({ startSec: segment.sourceStartSec, endSec: segment.sourceEndSec }));
  return intersectRanges(kept, [range]).filter((piece) => piece.endSec - piece.startSec >= MIN_PIECE_SEC);
}

/** Seconds of audio the segments play. */
export function playedSeconds(segments: readonly SourceRange[]): number {
  return segments.reduce((sum, piece) => sum + (piece.endSec - piece.startSec), 0);
}

export interface AuditionSnapshot {
  readonly status: "idle" | "loading" | "playing";
  /** What plays: an item id, or "preview" for the whole cleaned clip. */
  readonly id: string | null;
  readonly variant: "before" | "after";
  /** 0–1 through the audition. */
  readonly progress: number;
  /** The media could not play (no proxy yet, blocked autoplay, a network error). */
  readonly failed: boolean;
}

export const IDLE_AUDITION: AuditionSnapshot = { status: "idle", id: null, variant: "after", progress: 0, failed: false };

export interface AuditionRequest {
  readonly id: string;
  readonly variant: "before" | "after";
  /** Media URL and the source second its t=0 holds (the preview proxy's start). */
  readonly url: string;
  readonly offsetSec: number;
  readonly segments: readonly SourceRange[];
}

/**
 * Plays segments of one media file in order, seeking across the gaps on animation frames (timeupdate
 * fires too rarely to land a join). One audition at a time; `stop` ends it.
 */
export class AuditionPlayer {
  private media: HTMLAudioElement | null = null;
  private frame = 0;
  private request: AuditionRequest | null = null;
  private index = 0;
  private total = 0;
  private done = 0;
  private snapshot: AuditionSnapshot = IDLE_AUDITION;

  constructor(private readonly onChange: (snapshot: AuditionSnapshot) => void) {}

  play(request: AuditionRequest): void {
    this.stop();
    if (request.segments.length === 0) return;
    const media = this.element();
    this.request = request;
    this.index = 0;
    this.done = 0;
    this.total = playedSeconds(request.segments);
    if (media.src !== request.url) media.src = request.url;
    media.currentTime = Math.max(0, request.segments[0]!.startSec - request.offsetSec);
    this.emit({ status: "loading", id: request.id, variant: request.variant, progress: 0, failed: false });
    media.play().then(
      () => {
        if (this.request !== request) return;
        this.emit({ ...this.snapshot, status: "playing" });
        this.tick();
      },
      () => {
        if (this.request !== request) return;
        this.finish(true);
      },
    );
  }

  stop(): void {
    if (!this.request) return;
    this.finish(false);
  }

  dispose(): void {
    this.stop();
    if (this.media) {
      this.media.removeAttribute("src");
      this.media.load();
      this.media = null;
    }
  }

  private element(): HTMLAudioElement {
    if (!this.media) {
      this.media = new Audio();
      this.media.preload = "auto";
    }
    return this.media;
  }

  private tick = () => {
    const request = this.request;
    const media = this.media;
    if (!request || !media) return;
    const piece = request.segments[this.index]!;
    const sourceSec = media.currentTime + request.offsetSec;
    if (media.ended || sourceSec >= piece.endSec - 0.01) {
      this.done += piece.endSec - piece.startSec;
      this.index += 1;
      const next = request.segments[this.index];
      if (!next) return this.finish(false);
      media.currentTime = Math.max(0, next.startSec - request.offsetSec);
    } else if (this.total > 0) {
      const progress = Math.min(1, (this.done + Math.max(0, sourceSec - piece.startSec)) / this.total);
      if (Math.abs(progress - this.snapshot.progress) > 0.01) this.emit({ ...this.snapshot, progress });
    }
    this.frame = requestAnimationFrame(this.tick);
  };

  private finish(failed: boolean) {
    cancelAnimationFrame(this.frame);
    this.request = null;
    this.media?.pause();
    this.emit({ ...IDLE_AUDITION, failed });
  }

  private emit(snapshot: AuditionSnapshot) {
    this.snapshot = snapshot;
    this.onChange(snapshot);
  }
}
