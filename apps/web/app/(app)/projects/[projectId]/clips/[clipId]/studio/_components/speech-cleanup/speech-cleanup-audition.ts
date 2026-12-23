import { buildClipCutPlan, intersectRanges, type ClipWindow, type SourceRange, type SpeechCleanupProposalItem } from "@narriflow/validators";

// Listening to a cleanup before it is applied. The editor's player follows the saved document, so
// the review plays the source audio itself, leaving out the planned cuts: nothing is saved and no undo
// step is recorded. "After" skips the clip's cuts and the planned ones; "Before" only the clip's.

/** Seconds heard before and after an item (a bad take also needs its retake, which follows it). */
const LEAD_IN_SEC = 1.5;
const TAIL_SEC = 1.5;
const RETAKE_TAIL_SEC = 4;
/** Where the audition range crops a kept segment, a stub shorter than this is not worth playing. */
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

/** One kept piece on the audio clock: start at context second `when`, reading `offset` s into the media. */
export interface ScheduledPiece {
  readonly when: number;
  readonly offset: number;
  readonly duration: number;
}

/** Kept pieces placed back to back from context second `at`; media time is source time minus `offsetSec`. */
export function auditionSchedule(segments: readonly SourceRange[], offsetSec: number, at: number): ScheduledPiece[] {
  let when = at;
  const pieces: ScheduledPiece[] = [];
  for (const piece of segments) {
    const offset = Math.max(0, piece.startSec - offsetSec);
    const duration = piece.endSec - offsetSec - offset;
    if (duration <= 0) continue;
    pieces.push({ when, offset, duration });
    when += duration;
  }
  return pieces;
}

/** A short ramp at each join, so a cut does not click. */
const FADE_SEC = 0.005;
/** Room for the first piece to be scheduled before it is due. */
const START_DELAY_SEC = 0.05;

/**
 * Plays segments of one media file back to back on the Web Audio clock. Seeking a media element
 * leaks the cut word: the output device already holds a few hundred milliseconds past the seek point
 * on Bluetooth headphones, so a short filler is heard anyway. Scheduled buffer sources join at the
 * exact sample whatever the output latency. The decoded media is kept for the next audition.
 * One audition at a time; `stop` ends it.
 */
export class AuditionPlayer {
  private context: AudioContext | null = null;
  private decoded: { url: string; buffer: Promise<AudioBuffer> } | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private frame = 0;
  private request: AuditionRequest | null = null;
  private startAt = 0;
  private endAt = 0;
  private snapshot: AuditionSnapshot = IDLE_AUDITION;

  constructor(private readonly onChange: (snapshot: AuditionSnapshot) => void) {}

  play(request: AuditionRequest): void {
    this.stop();
    if (request.segments.length === 0) return;
    this.request = request;
    this.emit({ status: "loading", id: request.id, variant: request.variant, progress: 0, failed: false });
    // Created and resumed inside the click, so the browser lets it sound.
    this.context ??= new AudioContext();
    const context = this.context;
    Promise.all([context.resume(), this.buffer(request.url)]).then(
      ([, buffer]) => {
        if (this.request !== request) return;
        if (context.state !== "running") return this.finish(true);
        this.schedule(context, buffer, request);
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
    this.decoded = null;
    void this.context?.close();
    this.context = null;
  }

  private buffer(url: string): Promise<AudioBuffer> {
    if (this.decoded?.url !== url) {
      const buffer = fetch(url, { mode: "cors" })
        .then((response) => {
          if (!response.ok) throw new Error(`audition media ${response.status}`);
          return response.arrayBuffer();
        })
        .then((bytes) => this.context!.decodeAudioData(bytes));
      // A failed load is not kept, so the next Listen tries again.
      buffer.catch(() => {
        if (this.decoded?.buffer === buffer) this.decoded = null;
      });
      this.decoded = { url, buffer };
    }
    return this.decoded.buffer;
  }

  private schedule(context: AudioContext, buffer: AudioBuffer, request: AuditionRequest) {
    const pieces = auditionSchedule(request.segments, request.offsetSec, context.currentTime + START_DELAY_SEC).filter(
      (piece) => piece.offset < buffer.duration,
    );
    if (pieces.length === 0) return this.finish(true);
    for (const piece of pieces) {
      const duration = Math.min(piece.duration, buffer.duration - piece.offset);
      const fade = Math.min(FADE_SEC, duration / 4);
      const gain = context.createGain();
      gain.gain.setValueAtTime(0, piece.when);
      gain.gain.linearRampToValueAtTime(1, piece.when + fade);
      gain.gain.setValueAtTime(1, piece.when + duration - fade);
      gain.gain.linearRampToValueAtTime(0, piece.when + duration);
      gain.connect(context.destination);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.start(piece.when, piece.offset, duration);
      this.sources.push(source);
    }
    const last = pieces[pieces.length - 1]!;
    this.startAt = pieces[0]!.when;
    this.endAt = last.when + Math.min(last.duration, buffer.duration - last.offset);
    this.emit({ ...this.snapshot, status: "playing" });
    this.tick();
  }

  private tick = () => {
    const context = this.context;
    if (!this.request || !context) return;
    // The context clock runs ahead of the speaker by the output latency.
    const heard = context.currentTime - (context.outputLatency || 0);
    if (heard >= this.endAt) return this.finish(false);
    const progress = Math.min(1, Math.max(0, (heard - this.startAt) / (this.endAt - this.startAt)));
    if (Math.abs(progress - this.snapshot.progress) > 0.01) this.emit({ ...this.snapshot, progress });
    this.frame = requestAnimationFrame(this.tick);
  };

  private finish(failed: boolean) {
    cancelAnimationFrame(this.frame);
    this.request = null;
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // Not started yet or already ended.
      }
      source.disconnect();
    }
    this.sources = [];
    this.emit({ ...IDLE_AUDITION, failed });
  }

  private emit(snapshot: AuditionSnapshot) {
    this.snapshot = snapshot;
    this.onChange(snapshot);
  }
}
