import { GifWriter } from "omggif";

/** The palette every fixture frame draws one solid colour from: red, blue, lime, white. */
export const FIXTURE_COLORS = [0xff0000, 0x0000ff, 0x00ff00, 0xffffff] as const;

/** A GIF of solid-colour frames: `colorIndex` into {@link FIXTURE_COLORS}, `delayCs` its delay in centiseconds. */
export function solidColorGif(frames: readonly { colorIndex: number; delayCs: number }[], side = 8): Uint8Array {
	const buffer = new Uint8Array(4096 + frames.length * (side * side * 2 + 64));
	const writer = new GifWriter(buffer, side, side, { palette: [...FIXTURE_COLORS], loop: 0 });
	for (const frame of frames) {
		writer.addFrame(0, 0, side, side, new Array<number>(side * side).fill(frame.colorIndex), { delay: frame.delayCs, disposal: 1 });
	}
	return buffer.slice(0, writer.end());
}

/** The three-colour GIF of the plan's experiment: red 100 ms, blue 100 ms, lime 30 ms (one loop is 230 ms). */
export function redBlueLimeGif(): Uint8Array {
	return solidColorGif([
		{ colorIndex: 0, delayCs: 10 },
		{ colorIndex: 1, delayCs: 10 },
		{ colorIndex: 2, delayCs: 3 },
	]);
}
