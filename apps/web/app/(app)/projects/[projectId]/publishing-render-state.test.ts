import { describe, expect, test } from "bun:test";
import type { ClipExportSnapshot, ClipSnapshot, SocialPlatform } from "@narriflow/validators";
import { clipRenderState, renderSummary, type ClipRenderState } from "./publishing-render-state";
import { currentPublicationExport, postableExports } from "./publishing-draft";

const on = (...platforms: SocialPlatform[]) => platforms.map((platform) => ({ platform }));
const clip = { id: "clip-a", editorRevision: 3 } as ClipSnapshot;

function exported(
	status: ClipExportSnapshot["status"],
	overrides: Partial<ClipExportSnapshot> & { ratio?: string; hasAsset?: boolean } = {},
): ClipExportSnapshot {
	const { ratio = "9:16", hasAsset = status === "ready" || status === "partial_ready", ...rest } = overrides;
	return {
		id: `export-${status}`,
		clipId: clip.id,
		editorRevision: clip.editorRevision,
		isOlderVersion: false,
		status,
		createdAt: "2026-11-06T10:00:00.000Z",
		variants: [{ id: `variant-${status}`, aspectRatio: ratio, hasAsset, status: hasAsset ? "completed" : status === "failed" ? "failed" : "pending" }],
		...rest,
	} as ClipExportSnapshot;
}

describe("exports a plan may post", () => {
	const marked = exported("ready", { id: "export-marked", watermark: true });
	const clean = exported("ready", { id: "export-clean", watermark: false });

	test("a plan with clean exports never posts one made with the Free-plan watermark", () => {
		for (const tier of ["creator", "pro", "business"] as const) {
			expect(postableExports([marked, clean], tier)).toEqual([clean]);
			// With only the marked export, no video is ready, so the composer offers to prepare one.
			const usable = postableExports([marked], tier);
			expect(currentPublicationExport(clip, "tiktok", usable)).toBeNull();
			expect(clipRenderState(clip, usable, on("tiktok"))).toEqual({ kind: "none" });
		}
	});

	test("a 4K export is never posted, even when it is the clip's latest", () => {
		const sharp = exported("ready", { id: "export-4k", resolution: "4k", watermark: false });
		expect(postableExports([sharp, clean], "pro")).toEqual([clean]);
		const usable = postableExports([sharp], "pro");
		expect(currentPublicationExport(clip, "tiktok", usable, "export-4k")).toBeNull();
		expect(clipRenderState(clip, usable, on("tiktok"))).toEqual({ kind: "none" });
	});

	test("the Free plan keeps its own marked exports", () => {
		expect(postableExports([marked, clean], "free")).toEqual([marked, clean]);
	});
});

test("a format the platform accepts is posted before one whose file is too large", () => {
	const variant = (id: string, aspectRatio: string, sizeBytes: number) => ({ id, aspectRatio, sizeBytes, durationSec: 600, hasAsset: true, status: "completed" });
	const both = (first: number, second: number) =>
		exported("ready", { variants: [variant("tall", "9:16", first), variant("square", "1:1", second)] as ClipExportSnapshot["variants"] });
	const chosen = (first: number, second: number) => currentPublicationExport(clip, "instagram_reels", [both(first, second)])?.variant.id;
	expect([chosen(301_000_000, 280_000_000), chosen(280_000_000, 280_000_000), chosen(301_000_000, 301_000_000)]).toEqual(["square", "tall", "tall"]);
	// The accepted file can be in an older export of the same revision.
	const single = (id: string, sizeBytes: number) => exported("ready", { id: `export-${id}`, variants: [variant(id, "9:16", sizeBytes)] as ClipExportSnapshot["variants"] });
	expect(currentPublicationExport(clip, "instagram_reels", [single("new", 301_000_000), single("old", 280_000_000)])).toMatchObject({ export: { id: "export-old" }, variant: { id: "old" } });
	// The account's own limit decides too, and among accepted files the one the cover came from goes first.
	const tall = [both(280_000_000, 280_000_000)];
	expect(currentPublicationExport(clip, "instagram_reels", tall, undefined, { coverVariantId: "square" })?.variant.id).toBe("square");
	expect(currentPublicationExport(clip, "instagram_reels", [both(280_000_000, 301_000_000)], undefined, { coverVariantId: "square" })?.variant.id).toBe("tall");
	const pages = [single("a", 280_000_000), single("b", 270_000_000)];
	expect(currentPublicationExport(clip, "instagram_reels", pages, "export-b")?.variant.id).toBe("b");
	expect(currentPublicationExport(clip, "instagram_reels", pages, "export-b", { coverVariantId: "a" })?.variant.id).toBe("a");
	const timed = (id: string, durationSec: number) => exported("ready", { id: `export-${id}`, variants: [{ ...variant(id, "9:16", 1), durationSec }] as ClipExportSnapshot["variants"] });
	expect(currentPublicationExport(clip, "tiktok", [timed("new", 60.033333), timed("old", 60)], undefined, { maxDurationSec: 60 })?.variant.id).toBe("old");
});

test("a refused file leaves the retry of another format open", () => {
	const variant = (aspectRatio: string, status: string, sizeBytes: number) => ({ id: aspectRatio, aspectRatio, sizeBytes, durationSec: 600, hasAsset: status === "completed", status });
	const tooLarge = variant("9:16", "completed", 301_000_000), state = (status: ClipExportSnapshot["status"], variants: object[]) =>
		clipRenderState(clip, [exported(status, { variants: variants as ClipExportSnapshot["variants"] })], on("instagram_reels")).kind;
	expect(state("partial_ready", [tooLarge, variant("1:1", "failed", 0)])).toBe("failed");
	expect(state("rendering", [tooLarge, variant("1:1", "rendering", 0)])).toBe("rendering");
	expect(state("ready", [tooLarge])).toBe("refused");
	// YouTube takes the finished file, so only a format Instagram takes is worth a retry.
	const failed = (id: string, aspectRatio: string, createdAt: string) =>
		exported("failed", { id, createdAt, variants: [variant(aspectRatio, "failed", 0)] as ClipExportSnapshot["variants"] });
	expect(clipRenderState(clip, [exported("ready", { id: "done", createdAt: "2026-01-01", variants: [tooLarge] as ClipExportSnapshot["variants"] }),
		failed("square", "1:1", "2026-01-02"), failed("wide", "16:9", "2026-01-03")], on("youtube_shorts", "instagram_reels"))).toEqual({ kind: "failed", exportId: "square" });
	// A render of a format Instagram refuses does not hide that retry either.
	const mixed = exported("rendering", { id: "mixed", createdAt: "2026-01-03", variants: [tooLarge, variant("1:1", "failed", 0), variant("16:9", "rendering", 0)] as ClipExportSnapshot["variants"] });
	expect(clipRenderState(clip, [mixed, failed("square", "1:1", "2026-01-02")], on("youtube_shorts", "instagram_reels"))).toEqual({ kind: "failed", exportId: "square" });
});

test("an account's own length limit decides whether its video is ready", () => {
	const file = (id: string, status: ClipExportSnapshot["status"], durationSec: number | null) => exported(status, { id, variants: [{ id, aspectRatio: "9:16", sizeBytes: 1, durationSec, hasAsset: status === "ready", status: status === "ready" ? "completed" : "failed" }] as ClipExportSnapshot["variants"] });
	const overLimit = [file("long", "ready", 60.033333), file("small", "failed", null)];
	const state = (maxDurationSec?: number) => clipRenderState(clip, overLimit, [{ platform: "tiktok", maxDurationSec }]);
	expect([state(), state(60)]).toEqual([{ kind: "ready" }, { kind: "failed", exportId: "small" }]);
	expect(clipRenderState(clip, overLimit.slice(0, 1), [{ platform: "tiktok", maxDurationSec: 60 }])).toEqual({ kind: "refused" });
	expect(renderSummary([{ kind: "ready" }, { kind: "refused" }])).toBe("1 of 2 videos ready · 1 can't be posted");
	expect(renderSummary([{ kind: "refused" }, { kind: "refused" }])).toBe("2 of 2 videos can't be posted");
});

describe("clip render state", () => {
	test("maps each export status for a chosen platform", () => {
		expect(clipRenderState(clip, [], on("tiktok"))).toEqual({ kind: "none" });
		expect(clipRenderState(clip, [exported("queued")], on("tiktok"))).toEqual({ kind: "queued" });
		expect(clipRenderState(clip, [exported("rendering")], on("tiktok"))).toEqual({ kind: "rendering" });
		expect(clipRenderState(clip, [exported("ready")], on("tiktok"))).toEqual({ kind: "ready" });
		expect(clipRenderState(clip, [exported("failed")], on("tiktok"))).toEqual({ kind: "failed", exportId: "export-failed" });
	});

	test("a finished video reads as ready even with no account chosen", () => {
		expect(clipRenderState(clip, [exported("ready")], [])).toEqual({ kind: "ready" });
		expect(clipRenderState(clip, [exported("rendering")], [])).toEqual({ kind: "rendering" });
	});

	test("reads another clip's exports as no video", () => {
		expect(clipRenderState(clip, [exported("rendering", { clipId: "clip-b" })], on("tiktok"))).toEqual({ kind: "none" });
	});

	test("ignores an export of another revision", () => {
		expect(clipRenderState(clip, [exported("failed", { editorRevision: 2 })], on("tiktok"))).toEqual({ kind: "none" });
		expect(clipRenderState(clip, [exported("ready", { isOlderVersion: true })], on("tiktok"))).toEqual({ kind: "none" });
	});

	test("a usable video outranks a failed or running one", () => {
		const newerFailure = exported("failed", { createdAt: "2026-11-06T11:00:00.000Z" });
		expect(clipRenderState(clip, [newerFailure, exported("ready")], on("tiktok"))).toEqual({ kind: "ready" });
		expect(clipRenderState(clip, [exported("ready"), exported("rendering")], on("tiktok"))).toEqual({ kind: "ready" });
	});

	test("a running render outranks an older failure of the same clip", () => {
		expect(clipRenderState(clip, [exported("failed"), exported("queued")], on("tiktok"))).toEqual({ kind: "queued" });
	});

	test("retries the newest failed export, whatever order they arrive in", () => {
		const older = exported("failed", { id: "older", createdAt: "2026-11-06T09:00:00.000Z" });
		const newer = exported("failed", { id: "newer", createdAt: "2026-11-06T10:00:00.000Z" });
		expect(clipRenderState(clip, [older, newer], on("tiktok"))).toEqual({ kind: "failed", exportId: "newer" });
	});

	test("a format no chosen platform takes never counts", () => {
		const wide = { ratio: "16:9" };
		expect(clipRenderState(clip, [exported("rendering", wide)], on("tiktok"))).toEqual({ kind: "none" });
		expect(clipRenderState(clip, [exported("failed", wide)], on("tiktok"))).toEqual({ kind: "none" });
		expect(clipRenderState(clip, [exported("ready", wide)], on("tiktok"))).toEqual({ kind: "none" });
	});

	test("one platform still waiting keeps the clip rendering", () => {
		const both = [exported("ready", { ratio: "16:9" }), exported("rendering")];
		expect(clipRenderState(clip, both, on("linkedin", "tiktok"))).toEqual({ kind: "rendering" });
	});

	test("a partly failed export with no usable format can be retried", () => {
		const partial = exported("partial_ready", {
			variants: [
				{ id: "wide", aspectRatio: "16:9", hasAsset: true, status: "completed" },
				{ id: "tall", aspectRatio: "9:16", hasAsset: false, status: "failed" },
			] as ClipExportSnapshot["variants"],
		});
		expect(clipRenderState(clip, [partial], on("tiktok"))).toEqual({ kind: "failed", exportId: partial.id });
	});

	test("an unanswered request reads as queued but never hides a video", () => {
		expect(clipRenderState(clip, [], on("tiktok"), { requested: true })).toEqual({ kind: "queued" });
		expect(clipRenderState(clip, [exported("failed")], on("tiktok"), { requested: true })).toEqual({ kind: "queued" });
		expect(clipRenderState(clip, [exported("ready")], on("tiktok"), { requested: true })).toEqual({ kind: "ready" });
	});
});

describe("render summary", () => {
	const of = (...kinds: ClipRenderState["kind"][]) => kinds.map((kind) => ({ kind }) as ClipRenderState);

	test("leads with finished videos, so the rest of the selection never hides them", () => {
		expect(renderSummary([...of("ready", "ready", "ready", "ready", "ready", "ready", "ready", "ready", "ready"), ...of("rendering")])).toBe(
			"9 of 10 videos ready · 1 rendering",
		);
		expect(renderSummary(of("ready", "ready"))).toBe("2 of 2 videos ready");
	});

	test("counts queued and rendering clips together", () => {
		expect(renderSummary(of("queued", "rendering", "rendering", "none"))).toBe("3 of 4 videos rendering");
		expect(renderSummary(of("queued", "rendering", "ready"))).toBe("1 of 3 videos ready · 2 rendering");
	});

	test("adds failures to the lead", () => {
		expect(renderSummary(of("rendering", "failed", "none"))).toBe("1 of 3 videos rendering · 1 failed");
		expect(renderSummary(of("ready", "failed"))).toBe("1 of 2 videos ready · 1 failed");
		expect(renderSummary(of("ready", "rendering", "failed"))).toBe("1 of 3 videos ready · 1 rendering · 1 failed");
		expect(renderSummary(of("failed", "none"))).toBe("1 of 2 videos failed");
	});

	test("has nothing to say for one clip, an untouched selection or a first read still pending", () => {
		expect(renderSummary(of("rendering"))).toBeNull();
		expect(renderSummary(of("none", "none"))).toBeNull();
		expect(renderSummary(of("checking", "checking"))).toBeNull();
	});
});
