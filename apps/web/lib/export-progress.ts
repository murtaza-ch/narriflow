/**
 * The percent an export shows between the renderer's reports, which come about
 * every 9 points: 15 to 60 seconds apart on a long export. It moves on from the
 * last report at the pace of the ones before it, slows before it reaches the
 * next one, and never falls while the render runs.
 */
import { advanceDisplay } from "./progress-estimate";

/** Before the encode reports, an export is at 0 (waiting for a renderer) or 5 (reading the video). */
const STARTED = 5;
const FIRST_ENCODE_REPORT = 9;
/** Points between two encode reports, less a little, so the estimate waits below the next one. */
const REPORT_ROOM = 8;
/** Points per second in each part, measured on a 4K export; two encode reports then give the real pace. */
const WAITING_PACE = 0.15;
const READING_PACE = 0.06;
const ENCODE_PACE = 0.3;
/** The share of the room covered at full pace; the rest is eased. */
const STEADY_SHARE = 0.5;
/** Only a ready export shows more. */
const CEILING = 99;

export interface ExportProgress {
	/** The last reported percent, and when it arrived (epoch ms). */
	percent: number;
	at: number;
	/** Points per second. */
	pace: number;
	/** The percent on screen. */
	shown: number;
}

export function startExportProgress(percent: number, now: number): ExportProgress {
	const pace = percent < STARTED ? WAITING_PACE : percent < FIRST_ENCODE_REPORT ? READING_PACE : ENCODE_PACE;
	return { percent, at: now, pace, shown: percent };
}

/** A read of the export. A lower percent is a retry, which starts over. */
export function reportExportProgress(progress: ExportProgress, percent: number, now: number): ExportProgress {
	if (percent === progress.percent) return progress;
	if (percent < progress.percent) return startExportProgress(percent, now);
	const seconds = (now - progress.at) / 1000;
	const measured = progress.percent >= FIRST_ENCODE_REPORT && seconds > 0;
	return {
		...startExportProgress(percent, now),
		...(measured ? { pace: (percent - progress.percent) / seconds } : {}),
		shown: progress.shown,
	};
}

function roomAfter(percent: number): number {
	const next = percent < STARTED ? STARTED : percent < FIRST_ENCODE_REPORT ? FIRST_ENCODE_REPORT : percent + REPORT_ROOM + 1;
	return Math.max(0, Math.min(next - 1, CEILING) - percent);
}

/** One display tick. */
export function tickExportProgress(progress: ExportProgress, now: number): ExportProgress {
	const room = roomAfter(progress.percent);
	const steady = room * STEADY_SHARE;
	const moved = progress.pace * Math.max(0, (now - progress.at) / 1000);
	const ahead = moved <= steady ? moved : room - (room - steady) * Math.exp(-(moved - steady) / (room - steady));
	const shown = advanceDisplay(progress.shown, progress.percent + (room > 0 ? ahead : 0));
	return shown === progress.shown ? progress : { ...progress, shown };
}
