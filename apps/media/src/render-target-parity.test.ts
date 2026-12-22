import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compositionRenderPlan, EVERY_LAYER_ASSETS, everyLayerPlanInput, planClipComposition } from "@narriflow/composition-plan";
import { applyCaptionPresetLook, captionPresetSchema, getCaptionPresetById } from "@narriflow/validators";
import sharp from "sharp";
import { planRenderCommand } from "../scripts/render-plan";
import { redBlueLimeGif } from "./animated-image.fixtures";
import { bindCompositionPlanAudioInputs, compileCompositionPlanAudioSchedule, compileCompositionPlanVisualLayers } from "./composition-ffmpeg-adapter";
import { compositionOutputExpectation } from "./render-output-validation";
import { ENCODER_CEILING_4K } from "./render-resource-budget";

/**
 * A 4K render is the 1080p one drawn with twice the pixels: reduced back, every part of every frame must match it. One
 * clip draws every layer kind (`everyLayerPlanInput`), so a pixel value left undoubled, a filter that works in frame
 * pixels, or a script blurred for the wrong size shows up here.
 */

/** Half the real plan canvas, for speed. */
const WIDTH = 540;
const HEIGHT = 960;
const FPS = 2;
/** Compared in blocks small enough that a wrong caption glow is not averaged away by the footage around it. */
const BLOCK = 30;
/**
 * The lowest correct blocks score 0.79: a glyph of the text scene or an edge of a moving picture, half a plan pixel apart
 * because the smaller frame rounds it. One undoubled length or a script without `original_size` scores 0.6 or less.
 */
const LOWEST_SSIM = 0.75;

let work: string;
let files: Record<string, string>;

function ffmpeg(args: readonly string[]): Buffer {
	const run = spawnSync("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", ...args], { maxBuffer: 1024 ** 3 });
	if (run.status !== 0) throw new Error(run.stderr.toString().slice(-2000));
	return run.stdout;
}

beforeAll(async () => {
	work = await mkdtemp(join(tmpdir(), "narriflow-render-target-"));
	const path = (name: string) => join(work, name);
	files = {
		[EVERY_LAYER_ASSETS.still]: path("still.png"),
		[EVERY_LAYER_ASSETS.video]: path("overlay.mp4"),
		[EVERY_LAYER_ASSETS.gif]: path("overlay.gif"),
		[EVERY_LAYER_ASSETS.logo]: path("logo.png"),
	};
	// Smooth footage: what differs between the two sizes is then the composition, not how each size samples detail.
	const footage = (width: number, height: number, seed: number) => `gradients=s=${width}x${height}:r=${FPS}:d=12:c0=0x1C2541:c1=0xE9C46A:c2=0x2A9D8F:c3=0xE76F51:nb_colors=4:seed=${seed}:speed=0.02`;
	ffmpeg(["-f", "lavfi", "-i", footage(1920, 1080, 7), "-f", "lavfi", "-i", "sine=f=300:d=12", "-c:v", "libx264", "-crf", "4", "-pix_fmt", "yuv420p", "-c:a", "aac", path("source.mp4")]);
	ffmpeg(["-f", "lavfi", "-i", footage(1280, 720, 3), "-c:v", "libx264", "-crf", "4", "-pix_fmt", "yuv420p", files[EVERY_LAYER_ASSETS.video]!]);
	ffmpeg(["-f", "lavfi", "-i", footage(1600, 1200, 5), "-frames:v", "1", files[EVERY_LAYER_ASSETS.still]!]);
	await writeFile(files[EVERY_LAYER_ASSETS.gif]!, redBlueLimeGif());
	await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"><rect x="10" y="10" width="780" height="380" rx="60" fill="#2563EB"/><circle cx="180" cy="200" r="120" fill="#fff"/></svg>')).png().toFile(files[EVERY_LAYER_ASSETS.logo]!);
}, 60_000);
afterAll(() => rm(work, { recursive: true, force: true }));

function command(captionPreset: string, resolution: "1080p" | "4k") {
	const input = everyLayerPlanInput(resolution, { captionPreset: applyCaptionPresetLook(captionPresetSchema.parse({ emojis: true }), getCaptionPresetById(captionPreset)!) });
	return planRenderCommand({
		planInput: { ...input, targets: input.targets.map((target) => ({ ...target, width: WIDTH, height: HEIGHT })) },
		sourcePath: join(work, "source.mp4"),
		files,
		workDir: join(work, `${captionPreset}-${resolution}`),
		outputPath: join(work, `${captionPreset}-${resolution}.mp4`),
	});
}

/** Every frame's luma on the plan canvas. */
async function render(captionPreset: string, resolution: "1080p" | "4k"): Promise<Buffer> {
	const { args } = await command(captionPreset, resolution);
	// Close to lossless: this compares the drawing, not two encodes.
	ffmpeg(args.map((arg, index) => (args[index - 1] === "-crf" ? "4" : arg)));
	return ffmpeg(["-i", args.at(-1)!, "-vf", `scale=${WIDTH}:${HEIGHT}:flags=area,format=gray`, "-f", "rawvideo", "pipe:1"]);
}

/** SSIM of the block at `offset`, over the whole block (the standard constants for 8-bit samples). */
function blockSsim(a: Buffer, b: Buffer, offset: number): number {
	let sumA = 0, sumB = 0, squareA = 0, squareB = 0, product = 0;
	for (let y = 0; y < BLOCK; y++) {
		for (let x = 0; x < BLOCK; x++) {
			const at = offset + y * WIDTH + x;
			const left = a[at]!, right = b[at]!;
			sumA += left; sumB += right; squareA += left * left; squareB += right * right; product += left * right;
		}
	}
	const count = BLOCK * BLOCK;
	const meanA = sumA / count, meanB = sumB / count;
	const [c1, c2] = [6.5025, 58.5225];
	return ((2 * meanA * meanB + c1) * (2 * (product / count - meanA * meanB) + c2)) /
		((meanA * meanA + meanB * meanB + c1) * (squareA / count - meanA * meanA + squareB / count - meanB * meanB + c2));
}

describe("a 4K render reduced to 1080p", () => {
	// Classic captions, and a Scene Style that draws large blurred shapes.
	test.each(["headline", "aura"])("matches the 1080p render everywhere, with %s captions", async (preset) => {
		const [small, large] = [await render(preset, "1080p"), await render(preset, "4k")];
		expect(large.length).toBe(small.length);
		const frameSize = WIDTH * HEIGHT;
		expect(small.length).toBeGreaterThan(20 * frameSize);
		const blocks: { atSec: number; x: number; y: number; ssim: number }[] = [];
		for (let start = 0; start < small.length; start += frameSize) {
			for (let y = 0; y < HEIGHT; y += BLOCK) {
				for (let x = 0; x < WIDTH; x += BLOCK) {
					blocks.push({ atSec: start / frameSize / FPS, x, y, ssim: blockSsim(small, large, start + y * WIDTH + x) });
				}
			}
		}
		expect(blocks.filter(({ ssim }) => ssim < LOWEST_SSIM)).toEqual([]);
	}, 120_000);
});

describe("the 4K command", () => {
	test("every script knows the canvas it was written for, and the encoder has a ceiling", async () => {
		const [small, large] = [(await command("neon", "1080p")).args, (await command("neon", "4k")).args];
		const scripts = (args: readonly string[]) => args.join(" ").match(/\bass='[^']*'[^[]*/g)!;
		expect(scripts(large).length).toBeGreaterThanOrEqual(4);
		expect(scripts(large).filter((filter) => !filter.endsWith(`:original_size=${WIDTH}x${HEIGHT}`))).toEqual([]);
		expect(large.slice(large.indexOf("-crf"), large.indexOf("-crf") + 6)).toEqual(["-crf", "21", "-maxrate", String(ENCODER_CEILING_4K.maxrate), "-bufsize", String(ENCODER_CEILING_4K.bufsize)]);
		expect(small.join(" ")).not.toMatch(/original_size|-maxrate|-bufsize/);
	}, 60_000);

	test("a 4K plan that was not doubled is refused, and the file must be twice the plan canvas", () => {
		const planned = planClipComposition(everyLayerPlanInput("4k"));
		if (planned.status === "invalid") throw new Error(planned.error.code);
		const { plan } = planned;
		expect(() => compileCompositionPlanVisualLayers({ plan, targetId: "vertical" } as never)).toThrow("clip_composition_target_not_scaled");
		const source = { hasVideo: true, hasAudio: true, hasVisualStream: true, width: 1920, height: 1080, durationSec: 10, fps: 30 };
		const audio = bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(plan), {});
		for (const candidate of [plan, compositionRenderPlan(plan)]) {
			expect(compositionOutputExpectation({ plan: candidate, targetId: "vertical", source, audio, hdrAssets: false })).toMatchObject({ width: 2160, height: 3840 });
		}
	});
});
