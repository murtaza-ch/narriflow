import { describe, expect, mock, test } from "bun:test";

mock.module("@/app/_components/api-provider", () => ({ useApiRuntime: () => ({}), useWorkspaceScope: () => null }));
const { emptyRunNotes, selectionNotes } = await import("./more-moments");

const FOUND = "Found 3 clips (you asked for up to 10).";
const BELOW = "This is the best moment we found, but it is below our usual quality bar.";
const UNCHECKED = "Part of the video could not be checked.";
const selection = { maxClips: 10, clipsDelivered: 3, belowFloor: false, uncheckedWindows: 0, emptyLengths: [] };

describe("what a run says it found", () => {
	test("a limit is answered with the count, and each reason it may look thin follows", () => {
		expect(selectionNotes(selection)).toEqual([FOUND]);
		expect(selectionNotes({ ...selection, uncheckedWindows: 2 })).toEqual([FOUND, UNCHECKED]);
		expect(selectionNotes({ ...selection, clipsDelivered: 1, belowFloor: true, uncheckedWindows: 1 })).toEqual(["Found 1 clip (you asked for up to 10).", BELOW, UNCHECKED]);
	});

	test("a limit that was met needs no note", () => {
		expect(selectionNotes({ ...selection, clipsDelivered: 10 })).toEqual([]);
		expect(selectionNotes({ ...selection, clipsDelivered: 10, uncheckedWindows: 1 })).toEqual([UNCHECKED]);
	});

	test("Auto asked for no number, so only a reason is worth a note", () => {
		expect(selectionNotes({ ...selection, maxClips: null })).toEqual([]);
		expect(selectionNotes({ ...selection, maxClips: null, clipsDelivered: 1, belowFloor: true })).toEqual([BELOW]);
		expect(selectionNotes({ ...selection, maxClips: null, uncheckedWindows: 1 })).toEqual([UNCHECKED]);
	});

	test("weak clips among others are called the best for their length", () => {
		expect(selectionNotes({ ...selection, maxClips: null, belowFloor: true })).toEqual(["Some clips are the best we found for their length, but below our usual quality bar."]);
	});

	test("a chosen length with no clip says why, one sentence for each reason", () => {
		const noted = (emptyLengths: NonNullable<Parameters<typeof selectionNotes>[0]>["emptyLengths"]) => selectionNotes({ ...selection, maxClips: null, emptyLengths });
		expect(noted([{ range: "10_to_15m", reason: "no_cut" }])).toEqual(["We found no 10–15m clips in this video."]);
		expect(noted([{ range: "5_to_10m", reason: "no_cut" }, { range: "10_to_15m", reason: "no_cut" }])).toEqual(["We found no 5–10m or 10–15m clips in this video."]);
		expect(noted([{ range: "3_to_5m", reason: "over_limit" }, { range: "10_to_15m", reason: "search_failed" }])).toEqual([
			"We could not finish looking for 10–15m clips.",
			"Your clip limit left no room for 3–5m clips.",
		]);
	});

	test("a project whose run left no summary says nothing", () => {
		expect(selectionNotes(null)).toEqual([]);
	});
});

describe("what a run with no clip says", () => {
	const NONE = "No clip-worthy moments found. Try adjusting the processing window or moment prompt, then re-run.";

	test("a finished search found nothing, whatever lengths were chosen", () => {
		expect(emptyRunNotes(null)).toEqual([NONE]);
		expect(emptyRunNotes({ uncheckedWindows: 0, emptyLengths: [{ range: "30_to_59s", reason: "no_cut" }] })).toEqual([NONE]);
	});

	test("a search that did not finish is not blamed on the video", () => {
		expect(emptyRunNotes({ uncheckedWindows: 1, emptyLengths: [{ range: "30_to_59s", reason: "no_cut" }, { range: "5_to_10m", reason: "search_failed" }] })).toEqual([
			"We found no clips in the parts of the video we could check. Re-run to check the rest.",
			"We found no 30–59s clips in this video.",
			"We could not finish looking for 5–10m clips.",
		]);
	});
});

// The mounted section needs DOM globals and a real API runtime, so it runs in its own process.
test("More moments, mounted (more-moments.browser.fixture.tsx)", async () => {
	const child = Bun.spawn(["bun", "test", "./more-moments.browser.fixture.tsx"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
	const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
	if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
	expect(code).toBe(0);
}, 120_000);
