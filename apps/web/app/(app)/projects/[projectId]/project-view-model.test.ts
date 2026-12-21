import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema } from "@narriflow/validators";
import {
	brandApplyRequirement,
	derivePlanFacts,
	deriveProjectView,
	dubbingUpgradeFor,
	type ProjectDetailData,
	type ProjectRecord,
} from "./project-view-model";

function detail(overrides: {
	project?: Partial<ProjectRecord>;
	tier?: string;
	role?: string;
	status?: string;
	personal?: boolean;
	clips?: unknown[];
	pack?: unknown;
	transcriptStatus?: string | null;
	run?: unknown;
	progress?: unknown;
	creditUsage?: unknown;
	ingestAttemptCount?: number;
	usage?: Record<string, unknown>;
	history?: unknown[];
	/** A render run of this Project settled before (the detail's stored fact). */
	settledRenderBatch?: boolean;
}): { data: ProjectDetailData; project: ProjectRecord } {
	const project = {
		id: "p1",
		title: "Show",
		ingestStatus: "ready",
		ingestErrorCode: null,
		sourceType: "upload",
		sourceInput: null,
		sourceMediaUrl: "",
		sourceStorageKey: "key",
		sourceDurationSeconds: 600,
		languageCode: null,
		notifyOnComplete: false,
		brandProfileId: null,
		...overrides.project,
	} as unknown as ProjectRecord;
	const data = {
		tab: "clips",
		access: {
			role: overrides.role ?? "owner",
			status: overrides.status ?? "active",
			pricingTier: overrides.tier ?? "pro",
			isPersonalWorkspace: overrides.personal ?? true,
		},
		snapshot: {
			project,
			progress: overrides.progress ?? { active: false, status: "completed", label: "Done" },
			activeRun: overrides.run ?? null,
			lastSeq: 0,
			ingestAttemptCount: overrides.ingestAttemptCount ?? 0,
			ingestJobType: "ingest",
		},
		transcript:
			overrides.transcriptStatus === null
				? null
				: { status: overrides.transcriptStatus ?? "completed", errorCode: null, completedAt: null },
		clips: overrides.clips ?? [],
		contentPack: overrides.pack === undefined ? { mode: "clip", draft: false } : overrides.pack,
		socialPosts: { items: [], nextCursor: null },
		workflowHistory: overrides.history ?? [],
		hasSettledRenderBatch: overrides.settledRenderBatch ?? false,
		usage: {
			tier: overrides.tier ?? "pro",
			remainingCredits: 40,
			limitCredits: 100,
			maxUploadSeconds: 3600,
			renewsAt: "2026-11-01T00:00:00.000Z",
			...overrides.usage,
		},
		finishing: null,
		creditUsage: overrides.creditUsage ?? null,
		tabData: {},
	} as unknown as ProjectDetailData;
	return { data, project };
}

function view(overrides: Parameters<typeof detail>[0]) {
	const { data, project } = detail(overrides);
	return deriveProjectView(data, project);
}

describe("Project view model", () => {
	test("clip lengths are fitted to where the source really ends, not to its whole-second length", () => {
		const { advancedSettings } = view({ project: { sourceDurationSeconds: 30, sourceEdgeSec: 29.999 } });
		expect(advancedSettings).toMatchObject({ sourceDurationSec: 30, sourceEdgeSec: 29.999 });
	});

	test("capabilities follow role and Workspace status, and a paused Workspace explains itself", () => {
		const editor = view({ role: "editor" });
		expect(editor.canEdit).toBe(true);
		expect(editor.viewOnlyNote).toBeNull();

		const viewer = view({ role: "viewer" });
		expect(viewer.canEdit).toBe(false);
		expect(viewer.canPublish).toBe(false);
		expect(viewer.viewOnlyNote?.message).toContain("view access");

		const restrictedOwner = view({ role: "owner", status: "restricted" });
		expect(restrictedOwner.canEdit).toBe(false);
		expect(restrictedOwner.viewOnlyNote?.billingAction).toBe("Manage billing");
	});

	test("a committed pack with no run starts with its own settings, shown read-only", () => {
		const finishing = finishingSettingsSchema.parse({ topClips: 3 });
		const pack = {
			id: "pack-1",
			draft: false,
			finishing,
			...buildGenerationContentPack({ maxClips: 6 }),
			configureDraft: { version: 2, languageCode: "fr", finishing: null },
		};
		const refused = view({ pack, transcriptStatus: null, project: { languageCode: "en" } });
		expect(refused.committedStart).toEqual({ contentPack: buildGenerationContentPack({ maxClips: 6 }), languageCode: "fr", finishing });
		// Once a run exists, or while the pack is a draft, the page's own form applies.
		expect(view({ pack, transcriptStatus: null, run: { status: "failed", stage: "stt" } }).committedStart).toBeNull();
		expect(view({ pack: { ...pack, draft: true }, transcriptStatus: null }).committedStart).toBeNull();
		expect(view({ pack: null, transcriptStatus: null }).committedStart).toBeNull();
	});

	test("a source over the plan length shows the limit before the click, until settlement", () => {
		const over = view({ tier: "free", project: { sourceDurationSeconds: 5000 }, usage: { maxUploadSeconds: 1800 } });
		expect(over.planLimitMessage).toContain("over the 30-min per-video limit");

		const settled = view({
			tier: "free",
			project: { sourceDurationSeconds: 5000 },
			usage: { maxUploadSeconds: 1800 },
			creditUsage: { state: "settled", spentCredits: 10 },
		});
		expect(settled.planLimitMessage).toBeNull();
	});

	test("a credits stop mid-flight names the renewal date in UTC and keeps the processing panel up", () => {
		const blocked = view({
			project: { ingestStatus: "failed", ingestErrorCode: "credits_exhausted" },
			clips: [],
		});
		expect(blocked.quotaBlockedMessage).toContain("credits renew on 2026-11-01 (UTC)");
		expect(blocked.showProcessingPanel).toBe(true);
	});

	test("the retry limit message counts attempts and disables Retry once exhausted", () => {
		const open = view({ ingestAttemptCount: 4 });
		expect(open.ingestAttemptsExhausted).toBe(false);
		const spent = view({ ingestAttemptCount: 5 });
		expect(spent.ingestAttemptsExhausted).toBe(true);
		expect(spent.ingestRetryLimitMessage).toContain("(5/5)");
	});

	test("a draft pack is never read as a running configuration", () => {
		const draft = view({ pack: { mode: "caption_only", draft: true } });
		expect(draft.isDraftPack).toBe(true);
		expect(draft.showProcessingPanel).toBe(false);
	});

	test("a draft whose import failed shows the failure, not the unfinished setup", () => {
		const failed = view({
			pack: { mode: "clip", draft: true },
			project: { ingestStatus: "failed", ingestErrorCode: "source_link_unavailable" },
			clips: [],
		});
		expect(failed.isDraftPack).toBe(true);
		expect(failed.isIngestFailed).toBe(true);
		expect(failed.failedDraftImport).toBe(true);
		// The failure is shown, not worked on: the page never polls a finished import.
		expect(failed.showProcessingPanel).toBe(false);
		expect(view({ pack: { mode: "clip", draft: true } }).failedDraftImport).toBe(false);
	});

	test("a reclaimed source is reported once ingest is ready without a storage key", () => {
		expect(view({ project: { sourceStorageKey: null } }).isSourceExpired).toBe(true);
		expect(view({}).isSourceExpired).toBe(false);
	});

	test("the pipeline lists the five steps in order", () => {
		expect(view({}).steps.map((step) => step.label)).toEqual(["Ingest", "Transcribe", "Detect", "Render", "Publish"]);
	});
});

function clipWith(id: string, ...variants: Array<[status: string, errorCode?: string]>) {
	return {
		id,
		renderVariants: variants.map(([status, errorCode], index) => ({
			aspectRatio: index === 0 ? "9:16" : "1:1",
			resolution: "1080p",
			status,
			errorCode: errorCode ?? null,
			hasAsset: status === "completed",
		})),
	};
}

const failedRenderRun = {
	workflowRunId: "r1",
	stage: "clip_rendering",
	status: "failed",
	progress: 0,
	errorCode: "clip_render_group_failed",
};
const failedRenderProgress = { active: false, status: "failed", label: "Rendering failed" };

describe("A failed render never hides the clips", () => {
	test("first run: every render failed, the clips stay with Retry targets and the badge counts renders", () => {
		const first = view({
			run: failedRenderRun,
			progress: failedRenderProgress,
			clips: [clipWith("a", ["failed", "x_unmapped"]), clipWith("b", ["failed"])],
		});
		expect(first.showProcessingPanel).toBe(false);
		expect(first.renderStatus.failedCount).toBe(2);
		expect(first.renderStatus.groups).toEqual([{ aspectRatio: "9:16", resolution: "1080p", clipIds: ["a", "b"] }]);
		expect(first.headerBadge).toEqual({ status: "failed", label: "2 renders failed" });
	});

	test("a re-render of one clip failed: nine rendered clips stay, one retry target, badge says 1 render failed", () => {
		const rendered = Array.from({ length: 9 }, (_, index) => clipWith(`ok${index}`, ["completed"]));
		const failed = view({
			run: failedRenderRun,
			progress: failedRenderProgress,
			clips: [...rendered, clipWith("bad", ["failed", "clip_render_group_failed"])],
		});
		expect(failed.showProcessingPanel).toBe(false);
		expect(failed.renderStatus.failedCount).toBe(1);
		expect(failed.renderStatus.groups[0]?.clipIds).toEqual(["bad"]);
		expect(failed.headerBadge).toEqual({ status: "failed", label: "1 render failed" });
	});

	test("partial: failed and rendered variants of different clips both stay, one group per format", () => {
		const partial = view({
			run: failedRenderRun,
			progress: failedRenderProgress,
			clips: [clipWith("a", ["completed"], ["failed"]), clipWith("b", ["failed"]), clipWith("c", ["completed"])],
		});
		expect(partial.showProcessingPanel).toBe(false);
		expect(partial.renderStatus.groups.map((group) => [group.aspectRatio, group.clipIds])).toEqual([
			["1:1", ["a"]],
			["9:16", ["b"]],
		]);
		expect(partial.headerBadge?.label).toBe("2 renders failed");
	});

	test("once the failed renders are retried the badge clears and a running retry keeps the list", () => {
		const retrying = view({
			run: { ...failedRenderRun, status: "running" },
			progress: { active: true, status: "processing", label: "Rendering" },
			clips: [clipWith("a", ["completed"]), clipWith("b", ["rendering"])],
			settledRenderBatch: true,
		});
		expect(retrying.showProcessingPanel).toBe(false);
		expect(retrying.renderStatus.inFlightCount).toBe(1);
		expect(retrying.headerBadge?.label).toBe("Rendering");
		const settled = view({
			run: failedRenderRun,
			progress: failedRenderProgress,
			clips: [clipWith("a", ["completed"])],
		});
		expect(settled.headerBadge).toBeNull();
	});

	test("re-rendering every clip keeps the list from its first moment, before any new video exists", () => {
		// Admission resets each clip's render row to pending without its file, so
		// no clip has a video yet; the settled earlier batch says it is not the first.
		const clips = Array.from({ length: 20 }, (_, index) => clipWith(`c${index}`, ["pending"]));
		const rerender = view({
			run: { ...failedRenderRun, workflowRunId: "r2", status: "queued", errorCode: null },
			progress: { active: true, status: "queued", label: "Render queued" },
			clips,
			settledRenderBatch: true,
		});
		expect(rerender.showProcessingPanel).toBe(false);
		expect(rerender.renderStatus.inFlightCount).toBe(20);
		// The list shows the work, but the page must still keep itself current.
		expect(rerender.pipelineWorking).toBe(true);
	});

	test("a long re-render keeps the list after its earlier batch left the bounded event history", () => {
		// 50 clips in 4 formats write far more events than the history holds.
		const runningEvents = Array.from({ length: 200 }, (_, seq) => ({
			seq,
			stage: "clip_rendering",
			status: "running",
			workflowRunId: "r2",
		}));
		const rerender = view({
			run: { ...failedRenderRun, workflowRunId: "r2", status: "running", errorCode: null },
			progress: { active: true, status: "processing", label: "Rendering" },
			clips: [clipWith("a", ["completed"]), clipWith("b", ["rendering"])],
			history: runningEvents,
			settledRenderBatch: true,
		});
		expect(rerender.showProcessingPanel).toBe(false);
	});

	test("a project at rest asks for no updates", () => {
		const idle = view({
			run: { ...failedRenderRun, status: "completed", progress: 100, errorCode: null },
			clips: [clipWith("a", ["completed"])],
			settledRenderBatch: true,
		});
		expect(idle.showProcessingPanel).toBe(false);
		expect(idle.pipelineWorking).toBe(false);
	});

	test("the initial render keeps the progress card until the whole batch settles", () => {
		const running = view({
			run: { ...failedRenderRun, status: "running" },
			progress: { active: true, status: "processing", label: "Rendering" },
			clips: [clipWith("a", ["completed"]), clipWith("b", ["rendering"])],
		});
		expect(running.showProcessingPanel).toBe(true);
	});

	test("a failed earlier stage still shows the panel, which has its own retry", () => {
		const failedDetect = view({
			run: { workflowRunId: "r1", stage: "moment_detection", status: "failed", progress: 0, errorCode: "x" },
			progress: { active: false, status: "failed", label: "Detecting failed" },
			clips: [clipWith("a", ["completed"])],
		});
		expect(failedDetect.showProcessingPanel).toBe(true);
	});
});

describe("A dub's run belongs to the Dubbing tab", () => {
	const dubRun = (status: string) => ({
		workflowRunId: "d1",
		stage: "dubbing",
		status,
		progress: 0,
		errorCode: status === "failed" ? "dub_narration_unfit" : null,
	});

	test("a failed dub on a project with no clips left opens neither the processing card nor the header", () => {
		const afterDub = view({ run: dubRun("failed"), progress: { active: false, status: "ready", label: "Ready" } });
		expect(afterDub.runFailed).toBe(false);
		expect(afterDub.showProcessingPanel).toBe(false);
		expect(afterDub.headerBadge).toBeNull();
	});

	test("a dub that starts mid-render keeps the first generation's card and the page current", () => {
		// The newer dub is the relevant run, so the render's state comes from the clips' rows.
		const first = view({
			run: dubRun("running"),
			progress: { active: true, status: "processing", label: "Dubbing" },
			clips: [clipWith("a", ["completed"]), clipWith("b", ["rendering"])],
		});
		expect(first.render.status).toBe("running");
		expect(first.showProcessingPanel).toBe(true);
		expect(first.pipelineWorking).toBe(true);
		const rerender = view({
			run: dubRun("running"),
			progress: { active: true, status: "processing", label: "Dubbing" },
			clips: [clipWith("a", ["completed"]), clipWith("b", ["pending"])],
			settledRenderBatch: true,
		});
		expect(rerender.showProcessingPanel).toBe(false);
		expect(rerender.pipelineWorking).toBe(true);
	});

	test("a running dub is not clip work in flight", () => {
		const dubbing = view({
			run: dubRun("running"),
			progress: { active: true, status: "processing", label: "Dubbing" },
			clips: [clipWith("a", ["completed"])],
			settledRenderBatch: true,
		});
		expect(dubbing.runInFlight).toBe(false);
		expect(dubbing.showProcessingPanel).toBe(false);
		expect(dubbing.pipelineWorking).toBe(false);
	});
});

describe("Plan facts", () => {
	test("branding a shared Workspace needs Business even where Pro brands a personal one", () => {
		expect(brandApplyRequirement({ pricingTier: "pro", isPersonalWorkspace: true })).toBeNull();
		const shared = brandApplyRequirement({ pricingTier: "pro", isPersonalWorkspace: false });
		expect(shared?.requiredTier).toBe("business");
		expect(shared?.message).toBe("Branding in a shared Workspace needs the Business plan.");
		expect(brandApplyRequirement({ pricingTier: "business", isPersonalWorkspace: false })).toBeNull();
	});

	test("the free plan is offered the upgrades that unlock publishing and repurposing", () => {
		const free = derivePlanFacts("free", true);
		expect(free.publishingUpgrade?.tier).toBeDefined();
		expect(free.contentSuiteRequirement).not.toBeNull();
		expect(free.brandUpgrade?.headline).toBe("Upgrade to brand your clips");
		const business = derivePlanFacts("business", true);
		expect(business.publishingUpgrade).toBeNull();
		expect(business.contentSuiteRequirement).toBeNull();
	});

	test("the same inputs yield equal facts, so a memoized result keeps panel props stable", () => {
		expect(derivePlanFacts("pro", false)).toEqual(derivePlanFacts("pro", false));
	});

	test("dubbing: no offer when the plan dubs and has room, an offer once the allowance is spent", () => {
		const room = { used: 1, remaining: 5 } as unknown as ProjectDetailData["tabData"]["dubAllowance"];
		const spent = { used: 5, remaining: 0 } as unknown as ProjectDetailData["tabData"]["dubAllowance"];
		expect(dubbingUpgradeFor("business", room)).toBeNull();
		expect(dubbingUpgradeFor("free", null)?.headline).toBe("Upgrade to dub your clips");
		expect(dubbingUpgradeFor("creator", spent)).not.toBeUndefined();
	});
});
