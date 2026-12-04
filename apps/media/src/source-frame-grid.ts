/**
 * The one frame grid of a variable-rate source.
 *
 * A source whose frame times are irregular is put on constant-rate slots at
 * `k / R` for integer `k`, anchored at normalized source time 0, never at a
 * seek. The camera detector, the Studio preview proxy and the renderer each
 * seek to their own start and all run this filter, so for any seek the slot at
 * source time `k / R` shows the same frame, and a boundary the detector puts
 * halfway between two adjacent slots splits every consumer's frames the same
 * way. After this stage a variable-rate source behaves like a constant-rate one.
 *
 * **True timestamps.** The grid never rebuilds source time out of a seek. The
 * grid's video input is opened with `-itsoffset` equal to its `-ss`
 * (`sourceFrameGridInputArgs`): FFmpeg shifts every timestamp by
 * `itsoffset - (seek + container start)`, so the two seek terms cancel in
 * integer microseconds before the one rounding to the stream's time base, and
 * a frame carries exactly the pts it has with no seek, minus the container
 * start (normalized source time). That pts is the same for every seek, so the
 * rounding onto a slot (`settb` to the slot clock, exact integer rescaling,
 * half up) is a function of the frame alone: no seek changes which slot a
 * frame lands on, whatever its time base or however close it sits to a tie. `fps`
 * then only fills: it holds the last frame across a gap and keeps the later of
 * two frames on one slot.
 *
 * **Which frame a slot shows.** `fps` fills a slot with the last frame at or
 * before it, so a slot inside a gap in the source's frames shows the frame
 * BEFORE the gap. The grid's input therefore decodes from a keyframe whose
 * first picture is at or before the first slot (`-noaccurate_seek`, which keeps
 * the frames before the seek, instead of the accurate seek that discards
 * them), and the picture before a gap is then never missing. Which keyframe a
 * seek lands on is the demuxer's choice, and for a stream with B-frames it can
 * be one whose decoding time is before the seek and whose presentation time is
 * after it (HEVC in MOV, two B-frames, a gap longer than the reorder delay),
 * so `resolveSourceFrameGridSeek` decodes the first picture of a candidate
 * seek and moves the seek earlier until that picture is at or before the first
 * slot, ultimately to 0. Audio keeps its own exact input. `-t` on the grid's
 * input would count from the keyframe, so the output (or a `trim` after the
 * grid) bounds the window.
 *
 * The first output slot is the first one whose microsecond time is not before
 * the seek (`start_time`), and the chain returns to the seek-relative clock
 * (`PTS-S`), so the first output frame sits up to one slot after the seek, the
 * way the first frame of a constant-rate source sits after it. The video end
 * stays the source's real end: nothing is padded past it. `eof_action=pass`
 * keeps the last frame when its slot lies beyond that end (a window cut
 * mid-source).
 */
import type { WorkerProcessModule } from "./worker-process";

export interface GridFrameRate {
	numerator: number;
	denominator: number;
}

const MICROSECONDS = 1_000_000n;

/** A slot's time in integer microseconds, rounded the way FFmpeg rescales `fps` pts. */
function slotMicroseconds(slot: bigint, rate: GridFrameRate): bigint {
	const den = BigInt(rate.denominator);
	const num = BigInt(rate.numerator);
	return (2n * slot * den * MICROSECONDS + num) / (2n * num);
}

/** The first grid slot whose time is at or after the seek, and its time. */
export function firstGridSlotAtOrAfter(
	seekSec: number,
	rate: GridFrameRate,
): { slot: number; timeUs: number; seekUs: number } {
	const seekUs = BigInt(Math.max(0, Math.round(seekSec * 1_000_000)));
	let slot = (seekUs * BigInt(rate.numerator)) / (BigInt(rate.denominator) * MICROSECONDS);
	if (slot > 0n) slot -= 1n;
	while (slotMicroseconds(slot, rate) < seekUs) slot += 1n;
	return { slot: Number(slot), timeUs: Number(slotMicroseconds(slot, rate)), seekUs: Number(seekUs) };
}

/** A seek as FFmpeg parses it: whole microseconds. */
function seekText(seekSec: number): string {
	return (Math.round(seekSec * 1_000_000) / 1_000_000).toFixed(6);
}

/** The input options of the video input a grid reads. `inputSeekSec` is where
 *  the input starts decoding (`resolveSourceFrameGridSeek`, never later than the
 *  window start); 0 reads from the beginning. `-itsoffset` repeats the seek so
 *  the frames keep their true timestamps (see "True timestamps"). Audio never
 *  reads this input. */
export function sourceFrameGridInputArgs(inputSeekSec: number): string[] {
	if (!(inputSeekSec > 0)) return [];
	const text = seekText(inputSeekSec);
	return ["-noaccurate_seek", "-ss", text, "-itsoffset", text];
}

/** The grid itself, on the input `sourceFrameGridInputArgs` opens, for a window
 *  that starts at `seekSec` of normalized source time: the output is on the
 *  seek-relative clock (time 0 is `seekSec`). */
export function sourceFrameGridFilter(rate: GridFrameRate, seekSec: number): string {
	const first = firstGridSlotAtOrAfter(seekSec, rate);
	const text = rate.denominator === 1 ? `${rate.numerator}` : `${rate.numerator}/${rate.denominator}`;
	return (
		`settb=${rate.denominator}/${rate.numerator},fps=${text}:start_time=${(first.timeUs / 1_000_000).toFixed(6)}:eof_action=pass,` +
		`settb=AVTB,setpts=PTS-${first.seekUs}`
	);
}

/** `a * num / den` rounded to the nearest integer, ties away from zero, like `av_rescale`. */
function rescaleNear(value: bigint, num: bigint, den: bigint): bigint {
	const sign = value < 0n ? -1n : 1n;
	const magnitude = value * sign;
	return sign * ((2n * magnitude * num + den) / (2n * den));
}

/** The slot of a first decoded picture: its true pts in the stream's time base
 *  onto the grid, rounded the way the grid's own `settb` does. */
function slotOfPts(pts: bigint, timeBase: { num: bigint; den: bigint }, rate: GridFrameRate): bigint {
	return rescaleNear(pts, timeBase.num * BigInt(rate.numerator), timeBase.den * BigInt(rate.denominator));
}

/** The pts of the first picture a grid input opened at `seekSec` decodes, in
 *  the stream's time base, and that time base. Null when it decodes none. */
async function firstDecodedPicture(params: {
	workerProcess: Pick<WorkerProcessModule, "execute">;
	sourcePath: string;
	seekSec: number;
	signal: AbortSignal;
	deadlineMs: number;
	inputArgs: readonly string[];
}): Promise<{ pts: bigint; timeBase: { num: bigint; den: bigint } } | null> {
	const result = await params.workerProcess.execute({
		command: "ffmpeg",
		args: [
			"-hide_banner", "-nostats", "-v", "error", ...params.inputArgs, "-i", params.sourcePath,
			"-map", "0:v:0", "-an", "-sn", "-dn", "-frames:v", "1", "-fps_mode", "passthrough", "-f", "framemd5", "-",
		],
		signal: params.signal,
		deadlineMs: params.deadlineMs,
		captureStdout: true,
	});
	const lines = result.stdout.toString("utf8").split("\n");
	const base = lines.map((line) => /^#tb 0: (\d+)\/(\d+)$/.exec(line)).find((match) => match !== null);
	const frame = lines.find((line) => line !== "" && !line.startsWith("#"));
	if (!base || !frame) return null;
	const pts = frame.split(",")[2]?.trim();
	if (!pts || !/^-?\d+$/.test(pts)) return null;
	return { pts: BigInt(pts), timeBase: { num: BigInt(base[1]!), den: BigInt(base[2]!) } };
}

/**
 * Where the grid's video input starts decoding for a window starting at
 * `seekSec`: the latest candidate (1 s, then 2 s, 4 s ... before the window)
 * whose first decoded picture has a slot at or before the window's first slot,
 * or 0. Such a picture is itself a frame at or before the first slot, so the
 * frame the first slot shows (and every slot inside a gap) is among the decoded
 * frames and `fps` never fills a slot with the next picture. The demuxer picks
 * the keyframe, so the candidate is checked by decoding its first picture with
 * the options the grid will use; one decode of one picture per candidate, only
 * for a variable-rate source (a constant-rate source never runs the grid).
 * Never throws for an unreadable candidate: it moves earlier.
 */
export async function resolveSourceFrameGridSeek(params: {
	workerProcess: Pick<WorkerProcessModule, "execute">;
	sourcePath: string;
	seekSec: number;
	rate: GridFrameRate;
	signal: AbortSignal;
	deadlineMs: number;
	/** Input options before `-i` that open the source (the HTTP reconnect flags). */
	openArgs?: readonly string[];
}): Promise<number> {
	const firstSlot = BigInt(firstGridSlotAtOrAfter(params.seekSec, params.rate).slot);
	for (let margin = 1; ; margin *= 2) {
		const candidate = Math.round((params.seekSec - margin) * 1_000_000) / 1_000_000;
		if (!(candidate > 0)) return 0;
		params.signal.throwIfAborted();
		const picture = await firstDecodedPicture({
			workerProcess: params.workerProcess, sourcePath: params.sourcePath, seekSec: candidate, signal: params.signal,
			deadlineMs: params.deadlineMs, inputArgs: [...(params.openArgs ?? []), ...sourceFrameGridInputArgs(candidate)],
		});
		if (picture && slotOfPts(picture.pts, picture.timeBase, params.rate) <= firstSlot) return candidate;
	}
}
