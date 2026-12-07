import { mkdir, readFile, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
	AnimatedImageError,
	type AnimatedImageInfo,
	animatedFrameSchedule,
	assertAnimatedImageLimits,
	type FrameRate,
	openAnimatedImage,
} from "@narriflow/composition-plan/animated-image";
import sharp from "sharp";

/**
 * Animated image export (plan D4, "Export (FFmpeg)"): FFmpeg never reads a GIF. The shared decoder writes
 * each frame the render needs once as a PNG, and every overlay slice or Scene Block gets a directory of
 * symlinks, one per output frame, that FFmpeg reads as a constant-rate image sequence. Frames are written
 * one at a time and the links are a few bytes each, so disk and memory follow the GIF, not the render length.
 */

/** One image sequence FFmpeg reads for a slice: `frameCount` links, link 0 for output frame `firstOutputFrame`. */
export interface AnimatedFrameSequence {
	/** `<dir>/s_%06d.png`; empty when `frameCount` is 0. */
	readonly pattern: string;
	readonly frameRate: FrameRate;
	readonly firstOutputFrame: number;
	/** 0 when the slice is shorter than one frame interval and holds no frame instant: it gets no input and no stage. */
	readonly frameCount: number;
}

/**
 * Decodes the GIF once and writes the frames in `needed` as <dir>/f_<index>.png (RGBA, fast compression).
 * `needed` may be a function of the GIF's info, so the caller can derive the schedule without opening the file
 * twice. A GIF that does not parse or decode is an `AnimatedImageError`; file-system failures are thrown as they are.
 */
export async function writeAnimatedFrames(
	gifPath: string,
	dir: string,
	needed: ReadonlySet<number> | ((info: AnimatedImageInfo) => ReadonlySet<number>),
): Promise<AnimatedImageInfo> {
	const image = openAnimatedImage(await readFile(gifPath));
	// Validation already held these limits; a tampered download must not decode past them.
	assertAnimatedImageLimits(image.info);
	const { width, height, frameCount } = image.info;
	const indexes = [...(typeof needed === "function" ? needed(image.info) : needed)].sort((a, b) => a - b);
	await mkdir(dir, { recursive: true });
	for (const index of indexes) {
		if (!Number.isInteger(index) || index < 0 || index >= frameCount) {
			throw new RangeError(`Frame ${index} is not in 0..${frameCount - 1}.`);
		}
		let pixels: Uint8ClampedArray;
		try {
			// Ascending order: the decoder only moves forward.
			pixels = image.frame(index);
		} catch (error) {
			throw new AnimatedImageError("malformed", `Frame ${index} does not decode: ${error instanceof Error ? error.message : String(error)}`);
		}
		await sharp(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength), { raw: { width, height, channels: 4 } })
			.png({ compressionLevel: 1 })
			.toFile(join(dir, `f_${index}.png`));
	}
	return image.info;
}

const LINK_BATCH = 256;

/** Makes <dir>/s_000000.png … as symlinks to the frame PNGs, one per entry of `frameIndexes`. Returns the `%06d` pattern path. */
export async function linkFrameSequence(framesDir: string, dir: string, frameIndexes: readonly number[]): Promise<string> {
	await mkdir(dir, { recursive: true });
	const absoluteFrames = resolve(framesDir);
	for (let start = 0; start < frameIndexes.length; start += LINK_BATCH) {
		const batch = frameIndexes.slice(start, start + LINK_BATCH);
		await Promise.all(
			batch.map((frame, offset) => symlink(join(absoluteFrames, `f_${frame}.png`), join(dir, `s_${String(start + offset).padStart(6, "0")}.png`))),
		);
	}
	return join(dir, "s_%06d.png");
}

/** The output rate as an exact fraction: the adapter's rational text parsed, or a number as thousandths (29.97 -> 29970/1000; an integer is itself). */
export function frameRateFraction(rate: number | string): { numerator: number; denominator: number } {
	if (typeof rate === "number") {
		if (Number.isInteger(rate) && rate > 0) return { numerator: rate, denominator: 1 };
		const numerator = Math.round(rate * 1000);
		if (!Number.isSafeInteger(numerator) || numerator <= 0) throw new RangeError(`Frame rate ${rate} is not a positive number.`);
		return { numerator, denominator: 1000 };
	}
	const match = /^(\d+)(?:\/(\d+))?$/.exec(rate);
	const numerator = match ? Number(match[1]) : Number.NaN;
	const denominator = match ? Number(match[2] ?? 1) : Number.NaN;
	if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || numerator <= 0 || denominator <= 0) {
		throw new RangeError(`Frame rate "${rate}" is not a positive fraction.`);
	}
	return { numerator, denominator };
}

/** One sequence a render needs: `id` names it for the caller, the range is the slice's (a Scene Block's is 0 to its length, from media time 0). */
export interface AnimatedSequenceRequest {
	readonly id: string;
	readonly sourceRef: string;
	readonly activeStartSec: number;
	readonly activeEndSec: number;
	readonly sourceStartSec: number;
}

/**
 * Opens each distinct GIF once, writes only the frames the union of its requests' schedules uses, and links one
 * sequence per distinct schedule (two requests with the same range share it). Everything goes under `workDir`.
 */
export async function prepareAnimatedSequences(input: {
	workDir: string;
	/** GIF file by `sourceRef`. */
	gifs: ReadonlyMap<string, string>;
	requests: readonly AnimatedSequenceRequest[];
	frameRate: FrameRate;
}): Promise<Map<string, AnimatedFrameSequence>> {
	const sequences = new Map<string, AnimatedFrameSequence>();
	const linked = new Map<string, AnimatedFrameSequence>();
	const bySource = new Map<string, AnimatedSequenceRequest[]>();
	for (const request of input.requests) {
		if (!input.gifs.has(request.sourceRef)) throw new Error("clip_composition_animated_image_file_missing");
		bySource.set(request.sourceRef, [...(bySource.get(request.sourceRef) ?? []), request]);
	}
	let sourceNumber = 0;
	for (const [sourceRef, requests] of bySource) {
		const framesDir = join(input.workDir, `animated-frames-${sourceNumber++}`);
		const schedules = new Map<string, { firstOutputFrame: number; frameIndexes: number[] }>();
		const signatureOf = (request: AnimatedSequenceRequest) => `${sourceRef}|${request.activeStartSec}|${request.activeEndSec}|${request.sourceStartSec}`;
		await writeAnimatedFrames(input.gifs.get(sourceRef)!, framesDir, (info) => {
			const needed = new Set<number>();
			for (const request of requests) {
				const signature = signatureOf(request);
				if (schedules.has(signature)) continue;
				const schedule = animatedFrameSchedule(info, { ...request, frameRate: input.frameRate });
				schedules.set(signature, schedule);
				for (const index of schedule.frameIndexes) needed.add(index);
			}
			return needed;
		});
		for (const request of requests) {
			const signature = signatureOf(request);
			let sequence = linked.get(signature);
			if (!sequence) {
				const { firstOutputFrame, frameIndexes } = schedules.get(signature)!;
				sequence = {
					pattern:
						frameIndexes.length === 0 ? "" : await linkFrameSequence(framesDir, join(input.workDir, `animated-sequence-${linked.size}`), frameIndexes),
					frameRate: input.frameRate,
					firstOutputFrame,
					frameCount: frameIndexes.length,
				};
				linked.set(signature, sequence);
			}
			sequences.set(request.id, sequence);
		}
	}
	return sequences;
}
