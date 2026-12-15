import { describe, expect, mock, test } from "bun:test";

mock.module("@/app/_components/api-provider", () => ({ useApiRuntime: () => ({}), useWorkspaceScope: () => null }));
const { selectionNotes } = await import("./more-moments");

const FOUND = "Found 3 clips (you asked for up to 10).";
const BELOW = "This is the best moment we found, but it is below our usual quality bar.";
const UNCHECKED = "Part of the video could not be checked.";
const selection = { maxClips: 10, clipsDelivered: 3, belowFloor: false, uncheckedWindows: 0 };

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

	test("a project whose run left no summary says nothing", () => {
		expect(selectionNotes(null)).toEqual([]);
	});
});

// The mounted section needs DOM globals and a real API runtime, so it runs in its own process.
test("More moments, mounted (more-moments.browser.fixture.tsx)", async () => {
	const child = Bun.spawn(["bun", "test", "./more-moments.browser.fixture.tsx"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
	const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
	if (code !== 0) throw new Error(`${stdout}\n${stderr}`);
	expect(code).toBe(0);
}, 120_000);
