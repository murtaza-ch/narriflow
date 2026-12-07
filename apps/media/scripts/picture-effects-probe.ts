#!/usr/bin/env bun
/**
 * Picture-effects FFmpeg probe (ticket T8a). Run by hand, not part of the tests.
 *
 *   bun apps/media/scripts/picture-effects-probe.ts <section...>
 *
 * Sections: input clock zoom matrix exact all
 *   input   build the 60 s 1080x1920 30 fps test clip (testsrc2 + moving bar + tone)
 *   clock   does perspective's `in` frame counter stay locked to PTS across cut concat?
 *   zoom    zoom candidates: smoothness (PSNR vs a 4x supersampled reference) and speed
 *   matrix  per effect: wall time for none / whole / enable / segment (1 and 8 windows)
 *   exact   frame-exactness: crc equality enable vs segment, frame count, A/V duration
 *
 * Findings and recipes: .scratch/opus-transitions/ffmpeg-probe.md
 * Every wall time is the minimum of RUNS runs, decoding the clip to `-f null`
 * (no encode, so the filter cost is not hidden behind x264).
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const WORK =
	process.env.PROBE_WORK ??
	"/private/tmp/claude-501/-Users-murtaza-Documents-dev-narriflow/72e35597-5d28-49e3-9a1a-d62e0ef7c28b/scratchpad/ffprobe-work";
const INPUT = join(WORK, "in60.mp4");
const W = 1080;
const H = 1920;
const FPS = 30;
const SECONDS = 60;
const RUNS = Number(process.env.PROBE_RUNS ?? 2);
const ANCHOR = { x: 0.5, y: 0.4 };

mkdirSync(WORK, { recursive: true });

// ---------------------------------------------------------------- process helpers

interface RunResult {
	sec: number;
	/** user + system CPU seconds of the ffmpeg process (steadier than wall time on a busy machine) */
	cpu: number;
	stdout: string;
	stderr: string;
	code: number;
}

/** Runs ffmpeg under `/usr/bin/time -p` so the CPU seconds (user + sys) come back with the wall time. */
function run(command: string, args: string[], captureStdout = true): Promise<{ stdout: string; stderr: string; code: number }> {
	return new Promise((resolve) => {
		const child = spawn(command, args, { stdio: ["ignore", captureStdout ? "pipe" : "ignore", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout?.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr?.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("close", (code) => resolve({ stdout, stderr, code: code ?? -1 }));
	});
}

async function ffmpeg(args: string[], loglevel = "error"): Promise<RunResult> {
	const started = performance.now();
	const r = await run("/usr/bin/time", ["-p", "ffmpeg", "-hide_banner", "-nostdin", "-v", loglevel, "-y", ...args]);
	const user = /^user\s+([\d.]+)$/m.exec(r.stderr);
	const sys = /^sys\s+([\d.]+)$/m.exec(r.stderr);
	const cpu = user && sys ? Number(user[1]) + Number(sys[1]) : Number.NaN;
	const stderr = r.stderr.replace(/^(real|user|sys)\s+[\d.]+\n?/gm, "");
	return { sec: (performance.now() - started) / 1000, cpu, stdout: r.stdout, stderr, code: r.code };
}

async function ffprobeJson(args: string[]): Promise<any> {
	const r = await run("ffprobe", ["-v", "error", "-of", "json", ...args]);
	return JSON.parse(r.stdout);
}

/** Minimum wall time over RUNS runs of `ffmpeg -i input -an -filter_complex g -map [vout] -f null -`. */
async function bench(label: string, graph: string, opts: { runs?: number; input?: string[] } = {}) {
	const args = [
		...(opts.input ?? ["-i", INPUT]),
		"-an",
		"-filter_complex",
		graph,
		"-map",
		"[vout]",
		"-f",
		"null",
		"-",
	];
	const times: number[] = [];
	const cpus: number[] = [];
	for (let i = 0; i < (opts.runs ?? RUNS); i++) {
		const r = await ffmpeg(args);
		if (r.code !== 0) {
			log(`FAIL ${label}: ${r.stderr.trim().split("\n").slice(-3).join(" | ")}`);
			return { label, sec: Number.NaN, cpu: Number.NaN, error: r.stderr };
		}
		times.push(r.sec);
		cpus.push(r.cpu);
	}
	const sec = Math.min(...times);
	const cpu = Math.min(...cpus);
	log(`${label.padEnd(58)} wall ${sec.toFixed(2)} s  cpu ${cpu.toFixed(2)} s`);
	record({ kind: "time", label, sec, cpu, times, cpus });
	return { label, sec, cpu, error: null as string | null };
}

/** Per-frame `pts crc` lines of the graph output (framecrc), for exactness checks. */
async function frameCrcs(graph: string, input: string[] = ["-i", INPUT]): Promise<string[] | null> {
	const r = await ffmpeg([...input, "-an", "-filter_complex", graph, "-map", "[vout]", "-f", "framecrc", "-"]);
	if (r.code !== 0) {
		log(`framecrc failed: ${r.stderr.trim().split("\n").slice(-2).join(" | ")}`);
		return null;
	}
	const tb = /#tb 0: (\d+)\/(\d+)/.exec(r.stdout);
	const tbSec = tb ? Number(tb[1]) / Number(tb[2]) : 1;
	return r.stdout
		.split("\n")
		.filter((line) => /^0,/.test(line))
		.map((line) => {
			const f = line.split(",").map((x) => x.trim());
			return `${(Number(f[2]) * tbSec).toFixed(5)} ${f[5]}`; // pts in seconds (timebase-independent), crc
		});
}

function log(line: string) {
	console.log(line);
}

function record(entry: Record<string, unknown>) {
	appendFileSync(join(WORK, "results.jsonl"), `${JSON.stringify(entry)}\n`);
}

const f6 = (x: number) => x.toFixed(6);

// ---------------------------------------------------------------- input

async function sectionInput() {
	if (existsSync(INPUT)) {
		log(`input exists: ${INPUT}`);
		return;
	}
	const r = await ffmpeg([
		"-f",
		"lavfi",
		"-i",
		`testsrc2=s=${W}x${H}:r=${FPS}:d=${SECONDS}`,
		"-f",
		"lavfi",
		"-i",
		`color=white:s=48x${H}:r=${FPS}:d=${SECONDS}`,
		"-f",
		"lavfi",
		"-i",
		`sine=f=440:r=48000:d=${SECONDS}`,
		"-filter_complex",
		`[0:v][1:v]overlay=x='mod(t*300,${W - 48})':y=0,format=yuv420p[v]`,
		"-map",
		"[v]",
		"-map",
		"2:a",
		"-c:v",
		"libx264",
		"-preset",
		"veryfast",
		"-crf",
		"14",
		"-g",
		"30",
		"-c:a",
		"aac",
		"-b:a",
		"128k",
		"-shortest",
		INPUT,
	]);
	log(`built ${INPUT} in ${r.sec.toFixed(1)} s (exit ${r.code})`);
}

// ---------------------------------------------------------------- effect definitions

interface Win {
	/** clip seconds, frame aligned */
	s: number;
	e: number;
}

/** What an effect chain builder receives. `off` is the clip time of local t=0
 *  (0 for the whole stream, the window start for a segment). */
interface ChainCtx {
	inL: string;
	outL: string;
	wins: Win[];
	off: number;
	/** add timeline `enable=` to every filter that supports it */
	gate: boolean;
	/** whole-stream cost proxy: the filter does its work on every frame */
	whole: boolean;
	tag: string;
}

interface Effect {
	id: string;
	label: string;
	/** every filter in the chain supports timeline `enable` */
	gateable: boolean;
	chain: (c: ChainCtx) => string;
}

/** Time in clip seconds inside a filter that has `t`. */
const tExpr = (off: number) => `(t+${f6(off)})`;
/** Time inside `perspective`, which has no `t`: 1-based `in`. */
const inExpr = (off: number) => `((in-1)/${FPS}+${f6(off)})`;

/** Half-open window [s, e) tested at frame centres: gte/lt with a half-frame margin, so a frame whose t is a tick
 *  below its grid time is still counted, and the frame at t=e (first one after the window) is not. */
const inWin = (time: string, s: number, e: number) => `gte(${time},${f6(s - 0.5 / FPS)})*lt(${time},${f6(e - 0.5 / FPS)})`;
const enableExpr = (wins: Win[], off: number) => `'${wins.map((w) => inWin(tExpr(off), w.s, w.e)).join("+")}'`;
const enableOpt = (c: ChainCtx) => (c.gate ? `:enable=${enableExpr(c.wins, c.off)}` : "");

/** Normalised window progress, clamped (0 outside the window). */
const progress = (time: string, w: Win) => `clip((${time}-${f6(w.s)})/${f6(w.e - w.s)},0,1)`;
/** tri(p) eased with a sine: 0 outside, 1 at the cut. */
const bump = (time: string, w: Win) => `(0.5-0.5*cos(PI*(1-abs(2*${progress(time, w)}-1))))`;
const bumpSum = (time: string, wins: Win[]) => wins.map((w) => bump(time, w)).join("+");

/** perspective corners for a pose (scale sx, sy about the anchor, no translate), on a w x h picture. */
function perspectiveCorners(sx: string, sy: string, w = W, h = H): string {
	const x0 = `(${w}*${ANCHOR.x}*(1-1/(${sx})))`;
	const y0 = `(${h}*${ANCHOR.y}*(1-1/(${sy})))`;
	const x1 = `(${x0}+${w}/(${sx}))`;
	const y1 = `(${y0}+${h}/(${sy}))`;
	return `x0='${x0}':y0='${y0}':x1='${x1}':y1='${y0}':x2='${x0}':y2='${y1}':x3='${x1}':y3='${y1}'`;
}

const zoomPush: Effect = {
	id: "zoom",
	label: "Push in (scale 1->1.65->1, perspective linear)",
	gateable: true,
	chain: (c) => {
		const z = `1+0.65*(${bumpSum(inExpr(c.off), c.wins)})`;
		return `${c.inL}perspective=eval=frame:${perspectiveCorners(z, z)}:interpolation=linear${enableOpt(c)}${c.outL}`;
	},
};

const stretch: Effect = {
	id: "stretch",
	label: "Stretch (scaleX 1->2.1->1, perspective)",
	gateable: true,
	chain: (c) => {
		const sx = `1+1.1*(${bumpSum(inExpr(c.off), c.wins)})`;
		return `${c.inL}perspective=eval=frame:${perspectiveCorners(sx, "1")}:interpolation=linear${enableOpt(c)}${c.outL}`;
	},
};

/** Slide offset in px (negative = picture moves left), the D3 shape: 0 -> -0.92W at the cut, +0.92W -> 0 after. */
function slideOffset(time: string, w: Win): string {
	const p = progress(time, w);
	return `if(lt(${p},0.5),-0.92*${W}*(0.5-0.5*cos(PI*2*${p})),0.92*${W}*(0.5+0.5*cos(PI*(2*${p}-1))))*gt(${p},0)*lt(${p},1)`;
}
const slideSum = (time: string, wins: Win[]) => wins.map((w) => `(${slideOffset(time, w)})`).join("+");

/** Mirrored slide as overlays: picture at x=d, a hflipped copy on each side. Every filter takes `enable`. */
const slideOverlay: Effect = {
	id: "slide-overlay",
	label: "Slide left, mirrored fill: split + hflip + 3 overlays",
	gateable: true,
	chain: (c) => {
		const d = slideSum(tExpr(c.off), c.wins);
		const en = enableOpt(c);
		const t = c.tag;
		return [
			`${c.inL}split=4[${t}b][${t}p][${t}f0][${t}f1]`,
			`[${t}f0]hflip${en ? `=${en.slice(1)}` : ""}[${t}fl]`,
			`[${t}f1]hflip${en ? `=${en.slice(1)}` : ""}[${t}fr]`,
			`[${t}b][${t}fl]overlay=x='(${d})-${W}':y=0:eval=frame:shortest=0${en}[${t}o1]`,
			`[${t}o1][${t}fr]overlay=x='(${d})+${W}':y=0:eval=frame:shortest=0${en}[${t}o2]`,
			`[${t}o2][${t}p]overlay=x='${d}':y=0:eval=frame:shortest=0${en}${c.outL}`,
		].join(";");
	},
};

/** Same slide as one wide strip [flip|pic|flip] cropped at x(t). No filter here takes `enable`. */
const slideStrip: Effect = {
	id: "slide-strip",
	label: "Slide left, mirrored fill: split + hflip + hstack + crop x(t)",
	gateable: false,
	chain: (c) => {
		const d = slideSum(tExpr(c.off), c.wins);
		const t = c.tag;
		return [
			`${c.inL}split=2[${t}a][${t}b]`,
			`[${t}b]hflip,split=2[${t}f1][${t}f2]`,
			`[${t}f1][${t}a][${t}f2]hstack=inputs=3,crop=w=${W}:h=${H}:x='${W}-(${d})':y=0${c.outL}`,
		].join(";");
	},
};

/** gblur sigma ramp driven by sendcmd [expr] with TI = progress inside each interval. */
const SIGMA_PEAK = 33.5; // 3.1% of 1080
const blurSendcmd: Effect = {
	id: "blur-sendcmd",
	label: "Blur: sendcmd [expr] ramp -> gblur (sigma peak 33.5 px)",
	gateable: true,
	chain: (c) => {
		const cmds = c.wins
			.map(
				(w) =>
					`${f6(w.s - c.off)}-${f6(w.e - c.off)} [expr] gblur@${c.tag} sigma '${SIGMA_PEAK}*sin(PI*TI)+0.01'`,
			)
			.join(";");
		const en = c.gate ? `:enable=${enableExpr(c.wins, c.off)}` : "";
		const sigma = c.whole ? "20" : "0.01";
		return `${c.inL}sendcmd=c='${cmds}',gblur@${c.tag}=sigma=${sigma}:steps=1${en}${c.outL}`;
	},
};

/** gblur at fixed sigma steps, each enabled on a sub-interval (no sendcmd). */
function blurSteps(filter: "gblur" | "boxblur", stepsPerWindow = 6): Effect {
	return {
		id: `blur-${filter}-steps`,
		label: `Blur: ${stepsPerWindow} fixed-${filter} steps per window, enable only`,
		gateable: true,
		chain: (c) => {
			const parts: string[] = [];
			let label = c.inL;
			let n = 0;
			const sources = c.whole ? [{ s: 0, e: SECONDS }] : c.wins;
			for (const w of sources) {
				const d = w.e - w.s;
				const k = c.whole ? 1 : stepsPerWindow;
				for (let i = 0; i < k; i++) {
					const a = w.s + (d * i) / k;
					const b = w.s + (d * (i + 1)) / k;
					const mid = (i + 0.5) / k;
					const sigma = c.whole ? 20 : SIGMA_PEAK * Math.sin(Math.PI * mid);
					const next = i === k - 1 && w === sources[sources.length - 1] ? c.outL : `[${c.tag}s${n + 1}]`;
					const en = `:enable='${inWin(tExpr(c.off), a, b)}'`;
					const opts =
						filter === "gblur"
							? `gblur=sigma=${sigma.toFixed(2)}:steps=1${en}`
							: `boxblur=luma_radius=${Math.max(1, Math.round(sigma * 1.2))}:luma_power=2:chroma_radius=${Math.max(1, Math.round(sigma * 0.6))}:chroma_power=2${en}`;
					parts.push(`${label}${opts}${next}`);
					label = next;
					n++;
				}
			}
			return parts.join(";");
		},
	};
}

/** Quarter-resolution blur (scale is not gateable, so segment/whole only). */
const blurQuarter: Effect = {
	id: "blur-quarter",
	label: "Blur: scale /4 -> gblur sendcmd ramp -> scale x4",
	gateable: false,
	chain: (c) => {
		const cmds = c.wins
			.map(
				(w) =>
					`${f6(w.s - c.off)}-${f6(w.e - c.off)} [expr] gblur@${c.tag} sigma '${(SIGMA_PEAK / 4).toFixed(2)}*sin(PI*TI)+0.01'`,
			)
			.join(";");
		return `${c.inL}scale=${W / 4}:${H / 4}:flags=bilinear,sendcmd=c='${cmds}',gblur@${c.tag}=sigma=${c.whole ? 5 : 0.01}:steps=1,scale=${W}:${H}:flags=bilinear${c.outL}`;
	},
};

/** Colour cover(s): color source + alpha fade + overlay(enable). `color` is e.g. black, white, 0xFFE6BF. */
function flashCover(color: string, peak = 1): Effect {
	return {
		id: `cover-${color}`,
		label: `Cover ${color}: color + fade alpha + overlay(enable)${peak < 1 ? `, peak ${peak}` : ""}`,
		gateable: true,
		chain: (c) => {
			const parts: string[] = [];
			let label = c.inL;
			const t = c.tag;
			if (c.whole) {
				// naive proxy: one full-length half-transparent cover blended on every frame
				parts.push(
					`color=c=${color}:s=${W}x${H}:r=${FPS}:d=${SECONDS},format=yuva420p,lutyuv=a='val*0.5'[${t}c]`,
					`${label}[${t}c]overlay=eof_action=pass:shortest=0${c.outL}`,
				);
				return parts.join(";");
			}
			c.wins.forEach((w, i) => {
				const d = w.e - w.s;
				const cover = `[${t}c${i}]`;
				// lutyuv on the alpha plane: colorchannelmixer converts yuva420p to RGB and back (measured +25 ms CPU per frame)
				const alphaPeak = peak < 1 ? `,lutyuv=a='val*${peak}'` : "";
				parts.push(
					`color=c=${color}:s=${W}x${H}:r=${FPS}:d=${f6(d)},format=yuva420p,` +
						`fade=t=in:st=0:d=${f6(d / 2)}:alpha=1,fade=t=out:st=${f6(d / 2)}:d=${f6(d / 2)}:alpha=1${alphaPeak},` +
						`setpts=PTS+${f6(w.s - c.off)}/TB${cover}`,
				);
				const next = i === c.wins.length - 1 ? c.outL : `[${t}m${i}]`;
				const en = c.gate ? `:enable='${inWin(tExpr(c.off), w.s, w.e)}'` : "";
				parts.push(`${label}${cover}overlay=eof_action=pass:repeatlast=0:shortest=0${en}${next}`);
				label = next;
			});
			return parts.join(";");
		},
	};
}

/** Wink: two black bars close from top and bottom, then open. Overlays of a color source with y(t). */
const wink: Effect = {
	id: "wink",
	label: "Wink bars: 2x color overlay with y(t) expressions",
	gateable: true,
	chain: (c) => {
		const t = c.tag;
		const k = `(${bumpSum(tExpr(c.off), c.wins)})`;
		const end = c.whole ? SECONDS : Math.max(...c.wins.map((w) => w.e)) - c.off + 0.1;
		const start = c.whole ? 0 : Math.min(...c.wins.map((w) => w.s)) - c.off;
		const en = enableOpt(c);
		return [
			`color=c=black:s=${W}x${H / 2}:r=${FPS}:d=${f6(end)},setpts=PTS+${f6(Math.max(0, start))}/TB,split=2[${t}t][${t}b]`,
			`${c.inL}[${t}t]overlay=x=0:y='-${H / 2}+${H / 2}*${k}':eval=frame:eof_action=pass:repeatlast=0:shortest=0${en}[${t}o]`,
			`[${t}o][${t}b]overlay=x=0:y='${H}-${H / 2}*${k}':eval=frame:eof_action=pass:repeatlast=0:shortest=0${en}${c.outL}`,
		].join(";");
	},
};

/** Cross-fade / dip to black: fade out to black then in, each enabled on its half. */
const dip: Effect = {
	id: "dip",
	label: "Dip to black: fade out + fade in, each with enable",
	gateable: true,
	chain: (c) => {
		const parts: string[] = [];
		let label = c.inL;
		let n = 0;
		const next = (last: boolean) => (last ? c.outL : `[${c.tag}d${++n}]`);
		c.wins.forEach((w, i) => {
			const d = w.e - w.s;
			const half = d / 2;
			// fade-in paints every frame before its start black, so each half must be enabled on its own half, in every mode
			const outEn = `:enable='${inWin(tExpr(c.off), w.s, w.s + half)}'`;
			const inEn = `:enable='${inWin(tExpr(c.off), w.s + half, w.e)}'`;
			const a = next(false);
			parts.push(`${label}fade=t=out:st=${f6(w.s - c.off)}:d=${f6(half)}${outEn}${a}`);
			const b = next(i === c.wins.length - 1);
			parts.push(`${a}fade=t=in:st=${f6(w.s - c.off + half)}:d=${f6(half)}${inEn}${b}`);
			label = b;
		});
		return parts.join(";");
	},
};

const EFFECTS: Effect[] = [
	zoomPush,
	stretch,
	slideOverlay,
	slideStrip,
	blurSendcmd,
	blurSteps("gblur"),
	blurSteps("boxblur"),
	blurQuarter,
	flashCover("black"),
	flashCover("0xFFE6BF", 0.85),
	wink,
	dip,
];

// ---------------------------------------------------------------- mechanisms

const winAt = (startSec: number, durSec = 0.5): Win => ({ s: startSec, e: startSec + durSec });
const ONE: Win[] = [winAt(20)];
const EIGHT: Win[] = [4, 11, 18, 25, 32, 39, 46, 53].map((s) => winAt(s));

const frameOf = (sec: number) => Math.round(sec * FPS);

/** (b) split the picture into [before][window][after]..., process only the windows, concat back. */
function segmentGraph(effect: Effect, wins: Win[], opts: { renumber: boolean }): string {
	const bounds: { a: number; b: number; win: Win | null }[] = [];
	let cursor = 0;
	for (const w of wins) {
		const fa = frameOf(w.s);
		const fb = frameOf(w.e);
		if (fa > cursor) bounds.push({ a: cursor, b: fa, win: null });
		bounds.push({ a: fa, b: fb, win: w });
		cursor = fb;
	}
	if (cursor < SECONDS * FPS) bounds.push({ a: cursor, b: SECONDS * FPS, win: null });

	const parts: string[] = [];
	parts.push(`[0:v]split=${bounds.length}${bounds.map((_, i) => `[sg${i}]`).join("")}`);
	const outs: string[] = [];
	bounds.forEach((seg, i) => {
		parts.push(`[sg${i}]trim=start_frame=${seg.a}:end_frame=${seg.b},setpts=PTS-STARTPTS[st${i}]`);
		if (seg.win) {
			parts.push(
				effect.chain({
					inL: `[st${i}]`,
					outL: `[ef${i}]`,
					wins: [seg.win],
					off: seg.win.s,
					gate: false,
					whole: false,
					tag: `w${i}`,
				}),
			);
			outs.push(`[ef${i}]`);
		} else outs.push(`[st${i}]`);
	});
	parts.push(`${outs.join("")}concat=n=${outs.length}:v=1:a=0${opts.renumber ? `,setpts=N/${FPS}/TB` : ""}[vout]`);
	return parts.join(";");
}

type Mode = "none" | "whole" | "enable" | "segment";

function graphFor(effect: Effect, mode: Mode, wins: Win[]): string | null {
	switch (mode) {
		case "none":
			return "[0:v]null[vout]";
		case "whole":
			return effect.chain({ inL: "[0:v]", outL: "[vout]", wins, off: 0, gate: false, whole: true, tag: "x" });
		case "enable":
			if (!effect.gateable) return null;
			return effect.chain({ inL: "[0:v]", outL: "[vout]", wins, off: 0, gate: true, whole: false, tag: "x" });
		case "segment":
			return segmentGraph(effect, wins, { renumber: true });
	}
}

// ---------------------------------------------------------------- section: matrix

async function sectionMatrix(only?: string[]) {
	log("\n## Matrix: wall time over 60 s (decode + filter, -f null)\n");
	const base = await bench("baseline decode only", "[0:v]null[vout]", { runs: Math.max(RUNS, 3) });
	const rows: string[] = [];
	for (const effect of EFFECTS) {
		if (only && only.length > 0 && !only.some((o) => effect.id.includes(o))) continue;
		const cells: Record<string, { sec: number; cpu: number } | null> = {};
		for (const [mode, wins, key] of [
			["whole", ONE, "whole"],
			["enable", ONE, "enable x1"],
			["segment", ONE, "segment x1"],
			["enable", EIGHT, "enable x8"],
			["segment", EIGHT, "segment x8"],
		] as [Mode, Win[], string][]) {
			const graph = graphFor(effect, mode, wins);
			if (!graph) {
				cells[key] = null;
				continue;
			}
			const r = await bench(`${effect.id} ${key}`, graph);
			cells[key] = Number.isNaN(r.sec) ? null : { sec: r.sec, cpu: r.cpu };
		}
		const fmt = (v: { sec: number; cpu: number } | null | undefined) => (v == null ? "n/a" : `${v.sec.toFixed(1)} (${v.cpu.toFixed(1)})`);
		rows.push(
			`| ${effect.id} | ${fmt(base)} | ${fmt(cells.whole)} | ${fmt(cells["enable x1"])} | ${fmt(cells["segment x1"])} | ${fmt(cells["enable x8"])} | ${fmt(cells["segment x8"])} |`,
		);
	}
	log("\nwall s (cpu s), min of runs\n\n| effect | none | whole | enable x1 | segment x1 | enable x8 | segment x8 |\n|---|---|---|---|---|---|---|");
	for (const row of rows) log(row);
	writeFileSync(join(WORK, "matrix.md"), rows.join("\n"));
}

// ---------------------------------------------------------------- section: exact

/** Frame-exactness: enable vs segment must produce the same pts and crcs; plus a muxed A/V duration check. */
async function sectionExact(only: string[] = []) {
	log("\n## Exactness\n");
	const reference = await frameCrcs("[0:v]null[vout]");
	if (!reference) return;
	log(`reference frames: ${reference.length}, last pts ${reference[reference.length - 1]?.split(" ")[0]}`);
	for (const effect of EFFECTS) {
		if (only.length > 0 && !only.some((o) => effect.id.includes(o))) continue;
		const results: Record<string, string[] | null> = {};
		for (const [mode, wins, key] of [
			["enable", ONE, "enable x1"],
			["segment", ONE, "segment x1"],
			["enable", EIGHT, "enable x8"],
			["segment", EIGHT, "segment x8"],
		] as [Mode, Win[], string][]) {
			const graph = graphFor(effect, mode, wins);
			results[key] = graph ? await frameCrcs(graph) : null;
		}
		const ptsOk = (key: string) => {
			const r = results[key];
			return r ? r.length === reference.length && r.every((line, i) => line.split(" ")[0] === reference[i]!.split(" ")[0]) : null;
		};
		const changed = (key: string) => {
			const r = results[key];
			return r ? r.filter((line, i) => line.split(" ")[1] !== reference[i]!.split(" ")[1]).length : null;
		};
		const same = (a: string, b: string) => {
			const ra = results[a];
			const rb = results[b];
			if (!ra || !rb) return "n/a";
			let diff = 0;
			for (let i = 0; i < Math.max(ra.length, rb.length); i++) if (ra[i] !== rb[i]) diff++;
			return diff === 0 ? "identical" : `${diff} frames differ`;
		};
		const line =
			`${effect.id.padEnd(18)} frames x1 seg=${results["segment x1"]?.length ?? "-"} x8 seg=${results["segment x8"]?.length ?? "-"} ` +
			`pts==ref seg1:${ptsOk("segment x1")} seg8:${ptsOk("segment x8")} en1:${ptsOk("enable x1")} en8:${ptsOk("enable x8")} | ` +
			`changed frames seg1=${changed("segment x1")} seg8=${changed("segment x8")} | enable-vs-segment x1: ${same("enable x1", "segment x1")}, x8: ${same("enable x8", "segment x8")}`;
		log(line);
		record({ kind: "exact", effect: effect.id, line });
	}

	// Muxed A/V check: 8 zoom + 8 dip windows through the segment mechanism, x264 like the adapter (-r 30).
	for (const effect of [zoomPush, slideOverlay, dip].filter((e) => only.length === 0 || only.some((o) => e.id.includes(o)))) {
		const out = join(WORK, `exact-${effect.id}.mp4`);
		const graph = segmentGraph(effect, EIGHT, { renumber: true });
		const r = await ffmpeg([
			"-i",
			INPUT,
			"-filter_complex",
			graph,
			"-map",
			"[vout]",
			"-map",
			"0:a:0",
			"-c:v",
			"libx264",
			"-preset",
			"ultrafast",
			"-crf",
			"23",
			"-pix_fmt",
			"yuv420p",
			"-r",
			`${FPS}`,
			"-c:a",
			"copy",
			out,
		]);
		const probe = await ffprobeJson(["-count_frames", "-show_entries", "stream=codec_type,nb_read_frames,duration,start_time", out]);
		const v = probe.streams.find((s: any) => s.codec_type === "video");
		const a = probe.streams.find((s: any) => s.codec_type === "audio");
		const line = `mux ${effect.id} x8 segment: encode ${r.sec.toFixed(1)} s, video frames ${v?.nb_read_frames} duration ${v?.duration} start ${v?.start_time}; audio duration ${a?.duration} start ${a?.start_time}`;
		log(line);
		record({ kind: "mux", line });
	}
}

// ---------------------------------------------------------------- section: clock

interface ShowInfoFrame {
	n: number;
	pts: number;
}

/** Stage-input frames from showinfo: its `n` is the same 0-based ordinal as perspective's `in - 1`. */
async function stageFrames(graph: string): Promise<ShowInfoFrame[]> {
	const r = await ffmpeg(["-i", INPUT, "-an", "-filter_complex", graph, "-map", "[vout]", "-f", "null", "-"], "info");
	const frames: ShowInfoFrame[] = [];
	for (const m of r.stderr.matchAll(/n:\s*(\d+)\s+pts:\s*(-?\d+)\s+pts_time:([-\d.]+)/g)) {
		frames.push({ n: Number(m[1]), pts: Number(m[3]) });
	}
	return frames;
}

function drift(frames: ShowInfoFrame[]) {
	let maxAbs = 0;
	let off = 0;
	let outOfRound = 0;
	for (const f of frames) {
		const d = (f.pts - f.n / FPS) * FPS; // in frames
		maxAbs = Math.max(maxAbs, Math.abs(d));
		if (Math.abs(d) > 0.5) off++;
		if (Math.abs(d) > 0.001) outOfRound++;
	}
	const last = frames[frames.length - 1];
	return {
		frames: frames.length,
		maxDriftFrames: Number(maxAbs.toFixed(3)),
		framesOffByHalfOrMore: off,
		framesNotOnGrid: outOfRound,
		lastPts: last ? Number(last.pts.toFixed(4)) : null,
	};
}

/** The adapter's cut path (`buildCutConcatFilter`): select kept source spans, subtract removed time from PTS. */
function cutSelect(removed: [number, number][]): string {
	const kept: [number, number][] = [];
	let cursor = 0;
	for (const [a, b] of removed) {
		kept.push([cursor, a]);
		cursor = b;
	}
	kept.push([cursor, SECONDS]);
	const keptExpr = kept.map(([a, b]) => `gte(t,${f6(a)})*lt(t,${f6(b)})`).join("+");
	let prev = 0;
	const gaps: string[] = [];
	let editedStart = 0;
	for (const [a, b] of kept) {
		const removedSec = a - editedStart;
		const gap = removedSec - prev;
		prev = removedSec;
		if (Math.abs(gap) >= 1e-6) gaps.push(`${gap.toFixed(6)}*gte(T,${a.toFixed(6)})`);
		editedStart += b - a;
	}
	return `settb=AVTB,select='${keptExpr}',setpts='PTS-(${gaps.join("+") || "0"})/TB'`;
}

/** Scene trims + concat on the (edited) timeline, as `compileCompositionPlanVideo` does: trim, setpts=PTS-STARTPTS, concat. */
function sceneConcat(bounds: number[], tail: string): string {
	const n = bounds.length - 1;
	const parts = [`split=${n}${Array.from({ length: n }, (_, i) => `[sc${i}]`).join("")}`];
	const outs: string[] = [];
	for (let i = 0; i < n; i++) {
		parts.push(`[sc${i}]trim=start=${f6(bounds[i]!)}:end=${f6(bounds[i + 1]!)},setpts=PTS-STARTPTS[sd${i}]`);
		outs.push(`[sd${i}]`);
	}
	parts.push(`${outs.join("")}concat=n=${n}:v=1:a=0${tail}`);
	return parts.join(";");
}

/** Per-recipe stage metrics: ordinal vs PTS agreement, duplicate PTS, frames just below their grid time. */
function stageMetrics(frames: ShowInfoFrame[]) {
	const d = drift(frames);
	let duplicatePts = 0;
	let belowGrid = 0;
	let nonMonotonic = 0;
	frames.forEach((f, i) => {
		if (i > 0 && Math.abs(f.pts - frames[i - 1]!.pts) < 1e-9) duplicatePts++;
		if (i > 0 && f.pts < frames[i - 1]!.pts - 1e-9) nonMonotonic++;
		// a frame whose t sits an FFmpeg tick below n/30 is missed by an exact between(t, n/30, ...)
		if (f.pts < f.n / FPS - 2e-5 && Math.abs(f.pts - f.n / FPS) < 0.5 / FPS) belowGrid++; // pts_time prints 6 digits; one 1/15360 tick is 6.5e-5
	});
	return { ...d, duplicatePts, belowGrid, nonMonotonic };
}

async function sectionClock() {
	log("\n## Clock: does (in-1)/fps equal PTS at the picture-effects stage?\n");

	// 0. direct check that perspective's `in` is the showinfo ordinal + 1: a step at in-1 == 30 equals enable from t=1.
	const stepA = await frameCrcs(
		`[0:v]perspective=eval=frame:x0='if(gte(in-1,30),40,0)':y0=0:x1=${W}:y1=0:x2=0:y2=${H}:x3=${W}:y3=${H}[vout]`,
	);
	const stepB = await frameCrcs(
		`[0:v]perspective=x0=40:y0=0:x1=${W}:y1=0:x2=0:y2=${H}:x3=${W}:y3=${H}:enable='gte(t,1)'[vout]`,
	);
	if (stepA && stepB) {
		let diff = 0;
		for (let i = 0; i < stepA.length; i++) if (stepA[i] !== stepB[i]) diff++;
		log(`perspective step at (in-1)>=30 vs enable gte(t,1): ${diff} of ${stepA.length} frames differ (0 = in is the 1-based ordinal and matches t=1.0 on a clean source)`);
		record({ kind: "clock-direct", diff, frames: stepA.length });
	}

	// Aligned cut (12 frames) and unaligned cuts (sub-frame phase). Scene boundaries on the edited timeline.
	const cutAligned: [number, number][] = [[10.0, 10.4], [30.0, 30.733333], [45.5, 46.1]];
	const cutUnaligned: [number, number][] = [[10.0, 10.41], [30.0, 30.745], [45.5, 46.113]];
	const editedLen = (cuts: [number, number][]) => SECONDS - cuts.reduce((s, [a, b]) => s + (b - a), 0);
	const scenesUncut = [0, 12.3333333, 31.7666667, SECONDS];
	const scenesUncutUnaligned = [0, 12.3, 31.77, SECONDS];
	const sceneEdited = (cuts: [number, number][], x: number[]) => [0, ...x, editedLen(cuts)];

	// Part 1: the adapter's pipelines as they stand (no stage recipe).
	const variants: { name: string; graph: string }[] = [
		{ name: "uncut, concat, no setpts", graph: `[0:v]${sceneConcat(scenesUncut, "")}[vout]` },
		{ name: "uncut, unaligned scene bounds, concat, no setpts", graph: `[0:v]${sceneConcat(scenesUncutUnaligned, "")}[vout]` },
		{ name: "uncut, concat + setpts=N/30/TB (adapter uncut path)", graph: `[0:v]${sceneConcat(scenesUncut, `,setpts=N/${FPS}/TB`)}[vout]` },
		{ name: "CUT aligned (12-frame gaps), select+setpts, scenes, concat (adapter cut path)", graph: `[0:v]${cutSelect(cutAligned)},${sceneConcat(sceneEdited(cutAligned, [14.2, 33.1]), "")}[vout]` },
		{ name: "CUT unaligned (ms gaps), select+setpts, scenes, concat (adapter cut path)", graph: `[0:v]${cutSelect(cutUnaligned)},${sceneConcat(sceneEdited(cutUnaligned, [14.2, 33.1]), "")}[vout]` },
	];
	log("### As the adapter builds it today\n");
	log("| pipeline | frames | max drift (frames) | frames with ordinal != PTS | last pts |\n|---|---|---|---|---|");
	for (const v of variants) {
		const frames = await stageFrames(`${v.graph.replace(/\[vout\]$/, "[pre]")};[pre]showinfo=checksum=0[vout]`);
		const m = stageMetrics(frames);
		log(`| ${v.name} | ${m.frames} | ${m.maxDriftFrames} | ${m.framesNotOnGrid} | ${m.lastPts} |`);
		record({ kind: "clock", variant: v.name, ...m });
	}

	// Part 2: stage recipes placed right before the picture-effects stage, on the CUT unaligned pipeline
	// (worst case) and on a clean uncut pipeline.
	const recipes: { name: string; stage: string }[] = [
		{ name: "none", stage: "" },
		{ name: "setpts=N/30/TB", stage: `setpts=N/${FPS}/TB` },
		{ name: "fps=30", stage: `fps=${FPS}` },
		{ name: "fps=30,setpts=N/30/TB", stage: `fps=${FPS},setpts=N/${FPS}/TB` },
		{ name: "settb=1/30,setpts=N", stage: `settb=1/${FPS},setpts=N` },
		{ name: "fps=30,settb=1/30,setpts=N", stage: `fps=${FPS},settb=1/${FPS},setpts=N` },
	];
	const bases = [
		{ name: "uncut", graph: sceneConcat(scenesUncutUnaligned, "") },
		{ name: "CUT unaligned", graph: `${cutSelect(cutUnaligned)},${sceneConcat(sceneEdited(cutUnaligned, [14.2, 33.1]), "")}` },
	];
	log("\n### Stage recipes in front of the effects stage\n");
	log("| base | recipe | frames | max drift (frames) | ordinal != PTS | duplicate PTS | frames t < n/30 by a tick | non-monotonic |\n|---|---|---|---|---|---|---|---|");
	for (const base of bases) {
		for (const recipe of recipes) {
			const tail = recipe.stage ? `,${recipe.stage}` : "";
			const frames = await stageFrames(`[0:v]${base.graph}${tail}[pre];[pre]showinfo=checksum=0[vout]`);
			const m = stageMetrics(frames);
			log(`| ${base.name} | ${recipe.name} | ${m.frames} | ${m.maxDriftFrames} | ${m.framesNotOnGrid} | ${m.duplicatePts} | ${m.belowGrid} | ${m.nonMonotonic} |`);
			record({ kind: "clock-recipe", base: base.name, recipe: recipe.name, ...m });
		}
	}
}

// ---------------------------------------------------------------- section: zoom

/** One zoom schedule used by every candidate: slow push 1 -> 1.12 over 3 s, smoothstep, anchor (0.5, 0.4). */
const ZOOM_SEC = 3;
const ZOOM_FRAMES = ZOOM_SEC * FPS;
const ZOOM_MAX = 1.12;
// Easing is spelled out: st()/ld() inside a product evaluates operands in an unspecified order.
const smooth = (p: string) => `((${p})*(${p})*(3-2*(${p})))`;
const zExpr = (time: string) => `(1+${ZOOM_MAX - 1}*${smooth(`clip(${time}/${ZOOM_SEC},0,1)`)})`;

function zoomCandidates(): { id: string; label: string; graph: string }[] {
	const z = zExpr("t");
	const zIn = zExpr("((in-1)/30)");
	const ax = ANCHOR.x;
	const ay = ANCHOR.y;
	const src = "[0:v]";
	// crop's iw/ih are the sizes at init, not the per-frame sizes a scale eval=frame produces, so spell the scaled size out.
	const sw = (w: number) => `max(2,round(${w}*${z}/2)*2)`;
	const sh = (h: number) => `max(2,round(${h}*${z}/2)*2)`;
	return [
		{
			id: "perspective-linear",
			label: "perspective eval=frame, linear",
			graph: `${src}perspective=eval=frame:${perspectiveCorners(zIn, zIn)}:interpolation=linear,format=yuv420p[cand]`,
		},
		{
			id: "perspective-cubic",
			label: "perspective eval=frame, cubic",
			graph: `${src}perspective=eval=frame:${perspectiveCorners(zIn, zIn)}:interpolation=cubic,format=yuv420p[cand]`,
		},
		{
			id: "scale-crop (adapter today)",
			label: "scale eval=frame (even w/h, bicubic) + crop",
			graph: `${src}scale=w='max(2,round(iw*${z}/2)*2)':h='max(2,round(ih*${z}/2)*2)':eval=frame,crop=${W}:${H}:x='(${sw(W)}-${W})*${ax}':y='(${sh(H)}-${H})*${ay}',format=yuv420p[cand]`,
		},
		{
			id: "scale-crop-lanczos",
			label: "scale eval=frame flags=lanczos + crop",
			graph: `${src}scale=w='max(2,round(iw*${z}/2)*2)':h='max(2,round(ih*${z}/2)*2)':eval=frame:flags=lanczos,crop=${W}:${H}:x='(${sw(W)}-${W})*${ax}':y='(${sh(H)}-${H})*${ay}',format=yuv420p[cand]`,
		},
		{
			id: "supersample2x scale+crop",
			label: "scale to 2x once, scale eval=frame at 2x + fixed crop on the 2x grid, area-downscale",
			graph: `${src}scale=${W * 2}:${H * 2}:flags=bicubic,scale=w='max(2,round(iw*${z}/2)*2)':h='max(2,round(ih*${z}/2)*2)':eval=frame,crop=${W * 2}:${H * 2}:x='(${sw(W * 2)}-${W * 2})*${ax}':y='(${sh(H * 2)}-${H * 2})*${ay}',scale=${W}:${H}:flags=area,format=yuv420p[cand]`,
		},
		{
			id: "zoompan",
			label: "zoompan d=1 z(in_time) centred on the anchor",
			graph: `${src}zoompan=z='${zExpr("in_time")}':x='iw*${ax}-iw/zoom*${ax}':y='ih*${ay}-ih/zoom*${ay}':d=1:s=${W}x${H}:fps=${FPS},format=yuv420p[cand]`,
		},
	];
}

async function sectionZoom() {
	log("\n## Zoom candidates: slow push 1 -> 1.12 over 3 s (90 frames), anchor (0.5, 0.4)\n");
	const input = ["-ss", "20", "-t", String(ZOOM_SEC), "-i", INPUT];
	const candidates = zoomCandidates();

	// Reference: lanczos 4x supersample once, then perspective at 4x (sub-pixel corners, the zoom is continuous), area downscale.
	// crop() cannot be the reference: its w/h are evaluated once at init, so a varying crop size is impossible.
	const zIn = zExpr("((in-1)/30)");
	const reference =
		`[0:v]format=yuv444p,scale=${W * 4}:${H * 4}:flags=lanczos,` +
		`perspective=eval=frame:${perspectiveCorners(zIn, zIn, W * 4, H * 4)}:interpolation=linear,` +
		`scale=${W}:${H}:flags=area,format=yuv420p`;

	// Distinct integer scale sizes the scale+crop recipes visit.
	const widths = new Set<number>();
	const heights = new Set<number>();
	for (let n = 0; n < ZOOM_FRAMES; n++) {
		const p = Math.min(1, Math.max(0, n / FPS / ZOOM_SEC));
		const zz = 1 + (ZOOM_MAX - 1) * p * p * (3 - 2 * p);
		widths.add(Math.max(2, Math.round((W * zz) / 2) * 2));
		heights.add(Math.max(2, Math.round((H * zz) / 2) * 2));
	}
	log(`scale+crop visits ${widths.size} distinct widths and ${heights.size} distinct heights over ${ZOOM_FRAMES} frames (zoom range ${(ZOOM_MAX - 1) * 100}% = ${Math.round(W * (ZOOM_MAX - 1))} px of width)`);
	record({ kind: "zoom-distinct", widths: widths.size, heights: heights.size });

	// Timing of each candidate on the 90 frames (min of 3), then PSNR vs reference.
	log("\n| candidate | s / 90 frames | ms / frame | PSNR-Y mean | PSNR-Y min | PSNR-Y stdev | mean abs frame-to-frame PSNR change |\n|---|---|---|---|---|---|---|");
	const refPath = join(WORK, "zoom-ref.nut");
	const refRun = await ffmpeg([...input, "-an", "-filter_complex", `${reference}[o]`, "-map", "[o]", "-c:v", "ffv1", "-f", "nut", refPath]);
	log(`reference render: ${refRun.sec.toFixed(1)} s (exit ${refRun.code}) ${refRun.code ? refRun.stderr.slice(-300) : ""}`);
	const decodeOnly: number[] = [];
	for (let i = 0; i < 3; i++) decodeOnly.push((await ffmpeg([...input, "-an", "-filter_complex", "[0:v]null[vout]", "-map", "[vout]", "-f", "null", "-"])).sec);
	log(`decode only, 90 frames: ${Math.min(...decodeOnly).toFixed(2)} s (subtract from the rows below)`);
	for (const cand of candidates) {
		const times: number[] = [];
		let failed = false;
		for (let i = 0; i < 3; i++) {
			const r = await ffmpeg([...input, "-an", "-filter_complex", cand.graph.replace("[cand]", "[vout]"), "-map", "[vout]", "-f", "null", "-"]);
			if (r.code !== 0) {
				log(`| ${cand.id} | FAIL ${r.stderr.trim().split("\n").slice(-1)[0]} |`);
				failed = true;
				break;
			}
			times.push(r.sec);
		}
		if (failed) continue;
		const stats = join(WORK, `psnr-${cand.id.replace(/\W+/g, "_")}.log`);
		const psnr = await ffmpeg([
			...input,
			"-i",
			refPath,
			"-an",
			"-filter_complex",
			`${cand.graph.replace("[cand]", "[c]")};[c][1:v]psnr=stats_file=${stats}[vout]`,
			"-map",
			"[vout]",
			"-f",
			"null",
			"-",
		]);
		let line = "";
		if (psnr.code === 0 && existsSync(stats)) {
			const ys = readFileSync(stats, "utf8")
				.split("\n")
				.map((l) => /psnr_y:([\d.inf]+)/.exec(l)?.[1])
				.filter(Boolean)
				.map((v) => (v === "inf" ? 100 : Number(v)));
			const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
			const sd = Math.sqrt(ys.reduce((a, b) => a + (b - mean) ** 2, 0) / ys.length);
			const jitter = ys.slice(1).reduce((a, v, i) => a + Math.abs(v - ys[i]!), 0) / (ys.length - 1);
			line = `${mean.toFixed(2)} | ${Math.min(...ys).toFixed(2)} | ${sd.toFixed(2)} | ${jitter.toFixed(2)}`;
			record({ kind: "zoom", id: cand.id, secPer90: Math.min(...times), psnrMean: mean, psnrMin: Math.min(...ys), sd, jitter, frames: ys.length });
		} else line = `psnr failed: ${psnr.stderr.trim().split("\n").slice(-1)[0]}`;
		const best = Math.min(...times);
		log(`| ${cand.id} | ${best.toFixed(2)} | ${((best / ZOOM_FRAMES) * 1000).toFixed(1)} | ${line} |`);
	}

	// Window-length scaling for the recommended recipe: perspective enable vs segment, one window of 0.2/0.5/2/5 s.
	log("\n### perspective window length scaling (60 s clip)\n");
	for (const dur of [0.2, 0.5, 2, 5]) {
		const wins = [winAt(20, dur)];
		await bench(`zoom perspective enable  ${dur}s window`, graphFor(zoomPush, "enable", wins)!);
		await bench(`zoom perspective segment ${dur}s window`, graphFor(zoomPush, "segment", wins)!);
	}
	// And the cost of interpolation choice per frame inside a window.
	await bench("zoom perspective CUBIC enable 0.5s window", zoomPush.chain({ inL: "[0:v]", outL: "[vout]", wins: ONE, off: 0, gate: true, whole: false, tag: "x" }).replace("interpolation=linear", "interpolation=cubic"));
}

// ---------------------------------------------------------------- section: frames

/** One contact sheet per effect (frames 3, 7, 11 of the 0.5 s window at 20 s) to eyeball the picture, plus
 *  slide overlay-vs-strip equality. Sheets land in the work dir as sheet-<effect>.png. */
async function sectionFrames() {
	for (const effect of EFFECTS) {
		const graph = graphFor(effect, "segment", ONE)!.replace(
			"[vout]",
			`[v];[v]select='eq(n,603)+eq(n,607)+eq(n,611)',scale=360:-1,tile=3x1[vout]`,
		);
		const out = join(WORK, `sheet-${effect.id}.png`);
		const r = await ffmpeg(["-i", INPUT, "-an", "-filter_complex", graph, "-map", "[vout]", "-frames:v", "1", out]);
		log(`${r.code === 0 ? "wrote" : "FAIL "} ${out}${r.code ? ` ${r.stderr.slice(-200)}` : ""}`);
	}
	// overlay chain vs strip crop: same pixels?
	const a = frameCrcs(graphFor(slideOverlay, "segment", ONE)!);
	const b = frameCrcs(graphFor(slideStrip, "segment", ONE)!);
	const [ra, rb] = await Promise.all([a, b]);
	if (ra && rb) log(`slide overlay vs strip: ${ra.filter((l, i) => l !== rb[i]).length} of ${ra.length} frames differ`);
}

// ---------------------------------------------------------------- section: smoke

/** Every effect graph in every mode must at least run; reports FFmpeg's first error line. */
async function sectionSmoke() {
	for (const effect of EFFECTS) {
		for (const mode of ["whole", "enable", "segment"] as Mode[]) {
			for (const wins of [ONE, EIGHT]) {
				const graph = graphFor(effect, mode, wins);
				if (!graph) continue;
				const r = await ffmpeg(["-t", "24", "-i", INPUT, "-an", "-filter_complex", graph, "-map", "[vout]", "-f", "null", "-"]);
				log(`${r.code === 0 ? "ok  " : "FAIL"} ${effect.id} ${mode} x${wins.length}${r.code === 0 ? "" : ` ${r.stderr.trim().split("\n").slice(-2).join(" | ").slice(-200)}`}`);
			}
		}
	}
}

// ---------------------------------------------------------------- main

const sections = process.argv.slice(2);
const want = (name: string) => sections.includes("all") || sections.includes(name);
if (sections.length === 0) {
	console.log("usage: bun picture-effects-probe.ts input|clock|zoom|matrix|exact|all [matrix filter...]");
	process.exit(1);
}
await sectionInput();
if (sections.includes("smoke")) await sectionSmoke();
if (want("clock")) await sectionClock();
if (want("zoom")) await sectionZoom();
if (want("matrix")) await sectionMatrix(sections.filter((s) => !["all", "input", "clock", "zoom", "matrix", "exact"].includes(s)));
if (sections.includes("frames")) await sectionFrames();
if (want("exact")) await sectionExact(sections.filter((s) => !["all", "input", "clock", "zoom", "matrix", "exact", "smoke"].includes(s)));
