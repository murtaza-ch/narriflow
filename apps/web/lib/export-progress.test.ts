import { describe, expect, test } from "bun:test";
import { type ExportProgress, reportExportProgress, startExportProgress, tickExportProgress } from "./export-progress";

/** Plays reports (`[second, percent]`) and returns the whole percent on screen at each second. */
function play(reports: readonly (readonly [number, number])[], until: number): number[] {
	let progress: ExportProgress = startExportProgress(0, 0);
	const shown: number[] = [];
	for (let tick = 0; tick <= until * 4; tick++) {
		const now = tick * 250;
		for (const [second, percent] of reports) if (second * 1000 === now) progress = reportExportProgress(progress, percent, now);
		progress = tickExportProgress(progress, now);
		if (tick % 4 === 0) shown.push(Math.floor(progress.shown));
	}
	return shown;
}

/** Longest run of seconds without the whole percent moving. */
function longestStill(shown: readonly number[]): number {
	let longest = 0, still = 0;
	for (let i = 1; i < shown.length; i++) {
		still = shown[i] === shown[i - 1] ? still + 1 : 0;
		longest = Math.max(longest, still);
	}
	return longest;
}

// The reports of a real 85 s 4K export on dev, 23 Dec 2026, by seconds after the click. It was ready at 303.
const REAL_4K = [[28, 5], [84, 9], [99, 18], [118, 27], [138, 36], [161, 45], [180, 54], [200, 63], [222, 72], [242, 81]] as const;

describe("the export percent between reports", () => {
	const shown = play(REAL_4K, 302);

	test("never falls, and keeps moving through a long encode", () => {
		for (let i = 1; i < shown.length; i++) expect(shown[i]!).toBeGreaterThanOrEqual(shown[i - 1]!);
		expect(longestStill(shown.slice(99, 242))).toBeLessThanOrEqual(5);
	});

	test("never shows less than was reported, nor reaches the next report before it comes", () => {
		for (const [index, [second, percent]] of REAL_4K.entries()) {
			const until = REAL_4K[index + 1]?.[0] ?? 302;
			const next = REAL_4K[index + 1]?.[1] ?? 100;
			for (let at = second + 2; at < until; at++) {
				expect(shown[at]!).toBeGreaterThanOrEqual(percent);
				expect(shown[at]!).toBeLessThan(next);
			}
		}
	});

	test("rises by a few points a second at most", () => {
		for (let i = 1; i < shown.length; i++) expect(shown[i]! - shown[i - 1]!).toBeLessThanOrEqual(10);
	});
});

test("without another report the percent waits below 100", () => {
	let progress = startExportProgress(90, 0);
	for (let now = 0; now < 600_000; now += 250) progress = tickExportProgress(progress, now);
	expect(progress.shown).toBeGreaterThan(95);
	expect(progress.shown).toBeLessThan(99);
});

test("a retry starts over from its own percent", () => {
	const later = tickExportProgress(startExportProgress(72, 0), 10_000);
	expect(reportExportProgress(later, 0, 11_000)).toEqual(startExportProgress(0, 11_000));
});
