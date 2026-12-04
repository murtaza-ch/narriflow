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
 * **Which frame a slot shows.** `fps` fills a slot with the last frame that
 * rounds to it or before it, so a slot inside a gap in the source's frames
 * shows the frame BEFORE the gap. A seek must therefore keep that predecessor.
 * Input `-ss` normally discards every frame before the seek ("accurate seek"),
 * which fills a window opening inside a gap with the NEXT frame, possibly for
 * many slots. Every consumer reads the grid's video from an input opened with
 * `sourceFrameGridInputArgs` instead: `-noaccurate_seek` decodes from the
 * last keyframe at or before the seek, and that keyframe is itself a frame at
 * or before the seek, so the predecessor of the first slot is never earlier
 * than it. Audio keeps its own accurate input; `-t` on the grid's input would
 * count from the keyframe, so the output (or a `trim` after the grid) bounds
 * the window. One source layout defeats this and cannot be repaired from the
 * filter graph: a stream with B-frames whose keyframe packet carries a
 * decoding time before the seek and a presentation time after it, which a
 * demuxer that seeks by decoding time then lands on (a gap longer than the
 * reorder delay). Its window starts after the predecessor.
 *
 * With the input seek `S`, every decoded frame's pts is source time minus `S`.
 * The chain restores source time (`PTS+S`), lets `fps` round each frame onto a
 * slot (no `start_time` on its own would leave the first slot at the first
 * frame; `start_time` here only names the first slot at or after the seek, so
 * a window opening in a frame gap is filled with the predecessor instead of
 * starting late), then returns to the seek-relative clock (`PTS-S`). The first
 * output frame therefore sits up to one slot after the seek, the way the first
 * frame of a constant-rate source sits after it. The video end stays the
 * source's real end: `fps` ends the stream at the last frame's end, nothing is
 * padded past it. `eof_action=pass` keeps the last frame when its slot lies
 * beyond that end (a window cut mid-source), which the default rounding would
 * drop, one frame short of the slots inside the window.
 *
 * **Half-slot frames.** A frame exactly half a slot from two slots (a 2 fps
 * source on a 15 fps grid) is a rounding tie, and the seek shifts timestamps
 * by a different amount for every `S` (rounded to the stream's own time base,
 * and `start_time` is a rounded microsecond): left alone, the tie flips from
 * one seek to the next. A fixed bias of an eighth of a slot added before the
 * rounding turns every tie into a plain round-up with a margin far larger than
 * those errors (33 microseconds at 1/15360, half a millisecond at 1/1000, 0.8
 * ms at 1/600, against 4 ms at 30 fps). Frames on a slot are unaffected.
 *
 * All arithmetic is exact: `settb=AVTB` makes the pts integer microseconds, so
 * the offsets are integer literals (a `S/TB` expression would be a float that
 * `setpts` truncates), and the first slot is the first whose microsecond time
 * is not before the seek, so no frame lands at a negative time.
 */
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

/** An eighth of a slot, in whole microseconds: see "Half-slot frames" above. */
export function gridTieBiasMicroseconds(rate: GridFrameRate): number {
	return Number((MICROSECONDS * BigInt(rate.denominator)) / (8n * BigInt(rate.numerator)));
}

/** The input options of the video input a grid reads: decode from the last
 *  keyframe at or before `seekSec` instead of discarding the frames before it
 *  (see "Which frame a slot shows"). Audio never reads this input. */
export function sourceFrameGridInputArgs(seekSec: number): string[] {
	return ["-noaccurate_seek", "-ss", String(seekSec)];
}

export function sourceFrameGridFilter(rate: GridFrameRate, seekSec: number): string {
	const first = firstGridSlotAtOrAfter(seekSec, rate);
	const text = rate.denominator === 1 ? `${rate.numerator}` : `${rate.numerator}/${rate.denominator}`;
	return (
		`settb=AVTB,setpts=PTS+${first.seekUs + gridTieBiasMicroseconds(rate)},fps=${text}:start_time=${(first.timeUs / 1_000_000).toFixed(6)}:eof_action=pass,` +
		`settb=AVTB,setpts=PTS-${first.seekUs}`
	);
}
