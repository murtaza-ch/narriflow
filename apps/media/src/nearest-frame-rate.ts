/**
 * The one rule that puts a variable-rate source on a constant frame grid.
 *
 * The camera detector places a switch halfway between the two native frames
 * around it (`layout-evidence-runtime.ts`), and every consumer reads that
 * boundary as "output slot t shows the new camera once t reaches it". That
 * holds only if slot t shows the native frame *nearest* in time. `fps` alone
 * does not: it rounds each frame onto a slot, so a slot with no landing frame
 * repeats the earlier one, and a slot with two keeps the later one, even when
 * the other frame is closer. A switch beside a missing frame then lands one
 * slot off, and the crop meets the wrong camera's footage.
 *
 * Nearest-frame is exact with a retime and a causal hold. Each frame moves to
 * the midpoint between it and its predecessor, which is where its nearest
 * cell begins, and `fps` with `round=up` shows a frame from the first slot at
 * or after its new time. A slot at or past a detector boundary therefore
 * shows the frame after it, and an earlier slot the frame before it, for any
 * seek, rate or gap. `start_time=0` keeps the requested window start as the
 * origin; the first frame, with no predecessor, keeps its own time. `settb`
 * first, so the half-sum is not cut to the source's coarse tick (a 1/600
 * container would move it by most of a millisecond).
 *
 * The retime moves the last frame earlier too, and `fps` ends the stream at
 * the last frame's retimed time plus its length, which would cut half the
 * previous gap off the tail (a quarter second after a 2 fps stretch). One
 * cloned frame placed at the last frame's true end, before the retime, restores
 * that end to within a slot; the render's own `-t` bounds the rest.
 *
 * The render's constant-rate stage and the Studio preview proxy both use this
 * string, so the proxy lands on the same side of every boundary.
 */
export function nearestFrameRateFilter(rate: { numerator: number; denominator: number }): string {
	const text = rate.denominator === 1 ? `${rate.numerator}` : `${rate.numerator}/${rate.denominator}`;
	return `settb=AVTB,tpad=stop_mode=clone:stop=1,setpts='if(isnan(PREV_INPTS),PTS,(PTS+PREV_INPTS)/2)',fps=${text}:start_time=0:round=up`;
}
