import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { ApiRuntime } from "@narriflow/api-client";
import type { UseProgressStreamOptions } from "@narriflow/api-client/progress";
import type { EditorPackageView } from "@narriflow/validators";
import type { ClipExportDetail } from "@narriflow/validators/api/exports";

// The real export page on a fake API, a captured progress stream, and short clocks
// for the refresh window and the display tick.
const browser = new Window({ url: "http://localhost:3000/projects/p/clips/c/exports/e" });
const scope = { userId: "user_test", workspaceId: "11111111-1111-4111-8111-111111111111" };
const PROJECT = "22222222-2222-4222-8222-222222222222";
const CLIP = "33333333-3333-4333-8333-333333333333";
const EXPORT = "44444444-4444-4444-8444-444444444444";
const TALL = "55555555-5555-4555-8555-555555555551";
const WIDE = "55555555-5555-4555-8555-555555555552";
const PACKAGE = "66666666-6666-4666-8666-666666666661";
const HOUR = 3_600_000;

let runtime: ApiRuntime;
let stream: UseProgressStreamOptions;
const downloads: [string, string][] = [];
const prompts: { tier: string | null }[] = [];
/** Where the page went when it left. */
const left: string[] = [];

mock.module("next/navigation", () => ({
	useRouter: () => ({ push() {}, replace: (path: string) => left.push(path) }),
	useParams: () => ({ projectId: PROJECT, clipId: CLIP, exportId: EXPORT }),
	notFound: () => { throw new Error("not found"); },
}));
mock.module("@/app/_components/api-provider", () => ({ useApiRuntime: () => runtime, useWorkspaceScope: () => scope }));
mock.module("../../../../../../_components/usage", () => ({
	useWorkspaceBootstrap: () => ({ data: { usage: { tier: "pro" }, capabilities: { "content.edit": true, "processing.consume": true, "review.manage": true } }, isError: false, error: null, refetch() {} }),
}));
mock.module("@/lib/download", () => ({ downloadUrl: (url: string, name: string) => downloads.push([url, name]), saveBlob: () => {} }));
const realUpgrade = { ...(await import("../../../../../../_components/upgrade")) };
mock.module("../../../../../../_components/upgrade", () => ({
	...realUpgrade,
	useUpgrade: () => ({ canManageBilling: true, openUpgrade: (prompt: { tier: string | null }) => prompts.push(prompt) }),
}));
const realProgress = { ...(await import("@narriflow/api-client/progress")) };
mock.module("@narriflow/api-client/progress", () => ({
	...realProgress,
	PROGRESS_REFRESH_WINDOW_MS: 20,
	useProgressStream: (_runtime: unknown, _scope: unknown, _project: unknown, options: UseProgressStreamOptions) => {
		stream = options;
	},
}));

/** What the API answers, and what it was asked. */
let server: ClipExportDetail;
let reads = 0;
let posts: { path: string; body: unknown }[] = [];
let answer: (path: string) => Response | Promise<Response>;
/** What a read answers instead of the export, while it is set. */
let failRead: (() => Response) | null = null;
const refusal = (status: number, code: string, message: string, details?: object) => Response.json({ error: code, message, details }, { status });

beforeAll(async () => {
	Object.assign(globalThis, {
		window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement,
		Element: browser.Element, Node: browser.Node, Event: browser.Event, MutationObserver: browser.MutationObserver,
		ResizeObserver: browser.ResizeObserver, CSS: browser.CSS, getComputedStyle: browser.getComputedStyle.bind(browser),
		requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
		cancelAnimationFrame: (id: number) => browser.clearTimeout(id), IS_REACT_ACT_ENVIRONMENT: true,
	});
	const { createApiRuntime } = await import("@narriflow/api-client");
	runtime = createApiRuntime({
		baseUrl: "http://api.test",
		getToken: async () => "token",
		fetch: (async (input: Request | string | URL, init?: RequestInit) => {
			const request = new Request(input, init);
			const path = new URL(request.url).pathname;
			if (request.method === "GET") {
				reads += 1;
				if (failRead) return failRead();
				return Response.json(structuredClone(server));
			}
			posts.push({ path: request.method === "DELETE" ? `DELETE ${path}` : path, body: request.method === "DELETE" ? null : await request.json() });
			return answer(path);
		}) as unknown as typeof fetch,
	});
	runtime.setIdentity(scope.userId);
	runtime.selectWorkspace(scope.workspaceId);
});

let root: Root | null = null;
afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	browser.document.body.replaceChildren();
	runtime.queryClient.clear();
	reads = 0;
	failRead = null;
	posts = [];
	downloads.length = 0;
	prompts.length = 0;
	left.length = 0;
});
afterAll(() => browser.happyDOM.close());

const variant = (id: string, aspectRatio: "9:16" | "16:9", extra: object = {}) => ({
	id, aspectRatio, resolution: "1080p" as const, watermark: false, status: "completed" as const, sizeBytes: 9e6, durationSec: 42, errorCode: null,
	hasAsset: true, previewUrl: `https://files.test/${id}?signed=1`, downloadUrl: `https://files.test/${id}?signed=1`, completedAt: "2026-12-23T10:00:00.000Z", ...extra,
});
function page(packages: EditorPackageView[] = [], variants = [variant(TALL, "9:16")], extra: object = {}): ClipExportDetail {
	return {
		id: EXPORT, projectId: PROJECT, clipId: CLIP, clipTitle: "A clip", projectTitle: "A talk", editorRevision: 3, currentEditorRevision: 3,
		isOlderVersion: false, resolution: "1080p", watermark: false, status: "ready", progress: 100, errorCode: null,
		createdAt: "2026-12-23T10:00:00.000Z", completedAt: "2026-12-23T10:00:00.000Z", variants, editorPackages: packages, audioOnly: false, lastSeq: 7, ...extra,
	} as ClipExportDetail;
}
const item = (extra: Partial<EditorPackageView>): EditorPackageView => ({
	id: PACKAGE, variantId: TALL, aspectRatio: "9:16", status: "preparing", progress: 20, sizeBytes: null, expiresAt: null, failure: null, ...extra,
});
const ready = (leftMs = 20 * HOUR) =>
	item({ status: "ready", progress: null, sizeBytes: 312 * 1024 * 1024, expiresAt: new Date(Date.now() + leftMs).toISOString() });

async function open(detail: ClipExportDetail, locked: { requirement: string; tier: "pro" } | null = null, canPrepare = true, canEdit = false) {
	const { createRoot } = await import("react-dom/client");
	const { ChakraProvider } = await import("@chakra-ui/react");
	const { system } = await import("@narriflow/ui/theme");
	const { exportQueries, createExportsClient } = await import("@narriflow/api-client/exports");
	const { ExportDeliveryClient } = await import("./export-delivery-client");
	server = detail;
	const { lastSeq, ...initialExport } = detail;
	const client = createExportsClient(runtime.transport.scoped(scope));
	runtime.queryClient.setQueryData(exportQueries.detail(client, scope, PROJECT, CLIP, EXPORT).queryKey, detail);
	const host = browser.document.createElement("div");
	browser.document.body.append(host);
	root = createRoot(host as unknown as HTMLElement);
	await act(async () =>
		root!.render(
			<QueryClientProvider client={runtime.queryClient}>
				<ChakraProvider value={system}>
					<ExportDeliveryClient
						initialExport={initialExport}
						initialSeq={lastSeq}
						editorPackageRequirement={locked?.requirement ?? null}
						editorPackageUpgrade={locked ? { tier: locked.tier, headline: "Upgrade to edit in your own editor" } : null}
						canEdit={canEdit}
						canPrepare={canPrepare}
						publishingUpgrade={null}
						canSendForReview={false}
						reviewUpgrade={null}
					/>
				</ChakraProvider>
			</QueryClientProvider>,
		),
	);
}
const text = (node: { cloneNode(deep: boolean): unknown } | null | undefined) => {
	if (!node) return "";
	const copy = node.cloneNode(true) as unknown as HTMLElement;
	for (const style of copy.querySelectorAll("style")) style.remove();
	return (copy.textContent ?? "").replace(/\u202f/g, " ");
};
const row = (label: string) => [...browser.document.querySelectorAll("button")].find((button) => text(button).includes(label));
const status = () => text(browser.document.querySelector('[role="status"]'));
const alerts = () => [...browser.document.querySelectorAll('[role="alert"]')].map((node) => text(node));
const settle = (ms = 30) => act(async () => { await Bun.sleep(ms); });
/** Waits, on a busy machine too, until `done` holds; the assertion after it reports a miss. */
const until = async (done: () => boolean) => { for (let i = 0; i < 100 && !done(); i++) await settle(50); };
/** Clicks, then waits until the request it made has been answered and shown. */
const click = async (label: string) => {
	const button = row(label)!;
	await act(async () => { button.click(); await Bun.sleep(30); });
	await until(() => text(row("Preparing your ZIP")) !== "" || !button.hasAttribute("aria-disabled"));
	await settle();
};
const bars = () => [...browser.document.querySelectorAll('[aria-label="ZIP progress"]')];
const videoSrc = () => browser.document.querySelector("video")?.getAttribute("src");
const packageEvent = (seq: number, state: "rendering" | "completed", id = PACKAGE) =>
	({ event: "workflow.stage.updated", projectId: PROJECT, workflowRunId: PROJECT, seq, stage: "clip_rendering", status: "running", progress: 40, errorCode: null,
		emittedAt: new Date().toISOString(), changes: [{ kind: "export", id, clipId: CLIP, status: state }] }) as never;

test("preparing, following and finishing a package, without losing focus, the percent or the playing video", async () => {
	await open(page());
	expect(text(row("Prepare for Premiere Pro"))).toContain("Your clip as layers, in one ZIP");
	expect(status()).toBe("");
	expect(stream.enabled).toBe(false);

	answer = () => { server = page([item({ progress: 0 })]); return Response.json({ package: item({ progress: 0 }) }, { status: 202 }); };
	const button = row("Prepare for Premiere Pro")!;
	button.focus();
	await click("Prepare for Premiere Pro");
	expect(posts).toEqual([{ path: expect.stringContaining(`/exports/${EXPORT}/editor-package`), body: { variantId: TALL } }]);
	expect(row("Preparing your ZIP") === button).toBe(true);
	expect(browser.document.activeElement === button).toBe(true);
	expect(text(button)).toContain("You can leave this page");
	expect(button.getAttribute("aria-disabled")).toBe("true");
	expect(status()).toBe("Preparing your ZIP. You can leave this page.");
	expect(bars()).toHaveLength(1);
	expect(bars()[0]!.getAttribute("role")).toBe("progressbar");
	// The finished export keeps the stream open for its package.
	expect(stream.enabled).toBe(true);

	// Several events in one window make one read; one about another export makes none.
	server = page([item({ progress: 40 })], [variant(TALL, "9:16", { previewUrl: "https://files.test/signed-again" })]);
	reads = 0;
	await act(async () => { stream.onEvent!(packageEvent(8, "rendering", WIDE)); });
	await settle(60);
	expect(reads).toBe(0);
	await act(async () => { stream.onEvent!(packageEvent(9, "rendering")); stream.onEvent!(packageEvent(10, "rendering")); });
	await settle(4_600);
	expect(reads).toBe(1);
	expect(Number(bars()[0]!.getAttribute("aria-valuenow"))).toBeGreaterThanOrEqual(40);
	expect(status()).toBe("Preparing your ZIP. You can leave this page.");
	// The read signed a new link to the same file; the player keeps the one it is playing.
	expect(videoSrc()).toBe(`https://files.test/${TALL}?signed=1`);

	// An older answer that lands late does not pull the percent back.
	server = page([item({ progress: 10 })]);
	await act(async () => { stream.onEvent!(packageEvent(11, "rendering")); });
	await settle(600);
	expect(Number(bars()[0]!.getAttribute("aria-valuenow"))).toBeGreaterThanOrEqual(40);

	server = page([ready()]);
	await act(async () => { stream.onEvent!(packageEvent(12, "completed")); });
	await until(() => row("Download ZIP") !== undefined && status().includes("ready"));
	expect(row("Download ZIP") === button).toBe(true);
	expect(browser.document.activeElement === button).toBe(true);
	expect(text(button)).toMatch(/312 MB · until (today|tomorrow), \d+:\d\d [AP]M/);
	expect(button.hasAttribute("aria-disabled")).toBe(false);
	expect(status()).toBe("Your ZIP is ready to download.");
	expect(bars()).toHaveLength(0);
	expect(stream.enabled).toBe(false);
}, 30_000);

test("a failed background read keeps the page and its row; losing access replaces it", async () => {
	const { createRoot } = await import("react-dom/client");
	const { ChakraProvider } = await import("@chakra-ui/react");
	const { system } = await import("@narriflow/ui/theme");
	const { ExportDeliveryScreen } = await import("./export-delivery-screen");
	server = page([item({ progress: 40 })]);
	const host = browser.document.createElement("div");
	browser.document.body.append(host);
	root = createRoot(host as unknown as HTMLElement);
	await act(async () =>
		root!.render(
			<QueryClientProvider client={runtime.queryClient}>
				<ChakraProvider value={system}>
					<ExportDeliveryScreen />
				</ChakraProvider>
			</QueryClientProvider>,
		),
	);
	await until(() => row("Preparing your ZIP") !== undefined);
	const button = row("Preparing your ZIP")!;
	button.focus();
	const failed = async (seq: number, response: () => Response) => {
		failRead = response;
		reads = 0;
		await act(async () => { stream.onEvent!(packageEvent(seq, "rendering")); });
		await until(() => runtime.queryClient.getQueryCache().getAll().some((query) => query.state.status === "error"));
		await settle();
		expect(reads).toBeGreaterThan(0);
	};
	await failed(8, () => refusal(400, "validation_failed", "Bad request"));
	expect(row("Preparing your ZIP") === button).toBe(true);
	expect(browser.document.activeElement === button).toBe(true);
	failRead = null;
	await act(async () => { stream.onEvent!(packageEvent(9, "rendering")); });
	await until(() => runtime.queryClient.getQueryCache().getAll().every((query) => query.state.status === "success"));
	await failed(10, () => refusal(403, "capability_denied", "Not allowed"));
	expect(row("Preparing your ZIP")).toBeUndefined();
	expect(alerts().join()).toContain("You don't have access to download this export.");
}, 30_000);

test("a download uses its link at once", async () => {
	await open(page([ready()]));
	expect(status()).toBe("");
	answer = () => Response.json({ downloadUrl: "https://files.test/zip", fileName: "a-clip-editor-package.zip", linkExpiresAt: "", packageExpiresAt: "" });
	await click("Download ZIP");
	expect(posts[0]!.path).toEndWith("/editor-package/download");
	expect(posts[0]!.body).toEqual({ variantId: TALL });
	expect(downloads).toEqual([["https://files.test/zip", "a-clip-editor-package.zip"]]);
});

test("the row starts over by itself when the package ends", async () => {
	await open(page([ready(1_500)]));
	expect(row("Download ZIP")).toBeDefined();
	await until(() => row("Download ZIP") === undefined && status() !== "");
	expect(row("Download ZIP")).toBeUndefined();
	expect(row("Prepare for Premiere Pro")).toBeDefined();
	expect(status()).toBe("Your ZIP is no longer available. You can prepare it again.");
	expect(reads).toBe(0);
});

test("a download refused because the package ended reads the page again and says why", async () => {
	await open(page([ready()]));
	const message = "This editor package is no longer stored. Prepare it again to download it.";
	answer = () => { server = page(); return refusal(404, "editor_package_expired", message); };
	await click("Download ZIP");
	await until(() => row("Prepare for Premiere Pro") !== undefined);
	expect(row("Prepare for Premiere Pro")).toBeDefined();
	expect(alerts()).toEqual([message]);
	expect(downloads).toEqual([]);
});

test("a failed package says why and can be tried again", async () => {
	const message = "The editor package came out incomplete, so it wasn't saved. Try again.";
	await open(page([item({ status: "failed", progress: null, failure: { code: "editor_package_incomplete", message } })]));
	expect(text(browser.document.body)).toContain(message);
	answer = () => Response.json({ package: item({ id: WIDE, progress: 0 }) }, { status: 202 });
	await click("Try again");
	expect(row("Preparing your ZIP")).toBeDefined();
	expect(text(browser.document.body)).not.toContain(message);
});

test("a refusal shows the server's message inline and keeps the row", async () => {
	await open(page());
	const busy = "Other editor packages are still being prepared. Try again in a few minutes.";
	answer = () => refusal(429, "editor_package_busy", busy);
	await click("Prepare for Premiere Pro");
	expect(alerts()).toEqual([busy]);
	expect(row("Prepare for Premiere Pro")).toBeDefined();
	expect(prompts).toEqual([]);
	answer = () => refusal(402, "plan_feature_required", "Editor packages need the Pro plan.", { feature: "export.timelines", currentTier: "creator", requiredTier: "pro" });
	await click("Prepare for Premiere Pro");
	expect(prompts).toMatchObject([{ tier: "pro" }]);
});

test("a format that is not finished or is too long says so instead of failing", async () => {
	await open(page([], [variant(TALL, "9:16", { hasAsset: false, status: "rendering", previewUrl: null, downloadUrl: null, durationSec: null })], { status: "rendering", progress: 30 }));
	expect(text(row("Prepare for Premiere Pro"))).toContain("Available once the export is ready");
	expect(row("Prepare for Premiere Pro")!.disabled).toBe(true);
	await act(async () => root!.unmount());
	runtime.queryClient.clear();
	await open(page([], [variant(TALL, "9:16", { durationSec: 601 })]));
	expect(text(row("Prepare for Premiere Pro"))).toContain("Only for clips of up to 10 minutes");
	expect(row("Prepare for Premiere Pro")!.disabled).toBe(true);
});

test("a project that only has audio says so on every plan, and offers no upgrade", async () => {
	for (const locked of [null, { requirement: "Editor packages need the Pro plan.", tier: "pro" as const }]) {
		await open(page([], [variant(TALL, "9:16")], { audioOnly: true }), locked);
		expect(text(row("Prepare for Premiere Pro"))).toContain("This project only has audio");
		expect(row("Prepare for Premiere Pro")!.disabled).toBe(true);
		expect(text(browser.document.body)).not.toContain("Editor packages need the Pro plan.");
		await act(async () => root!.unmount());
		runtime.queryClient.clear();
	}
});

test("a plan without packages offers the upgrade, and still downloads one made before", async () => {
	const locked = { requirement: "Editor packages need the Pro plan.", tier: "pro" as const };
	await open(page(), locked);
	await click("Prepare for Premiere Pro");
	expect(prompts).toMatchObject([{ tier: "pro" }]);
	expect(posts).toEqual([]);
	expect(text(browser.document.body)).toContain(locked.requirement);
	await act(async () => root!.unmount());
	runtime.queryClient.clear();
	await open(page([ready()]), locked);
	expect(row("Download ZIP")).toBeDefined();
	expect(text(browser.document.body)).not.toContain(locked.requirement);
});

test("a member who can't start renders sees no offer, and can download a package someone made", async () => {
	await open(page(), null, false);
	expect(text(browser.document.body)).not.toContain("Edit in your own editor");
	await act(async () => root!.unmount());
	runtime.queryClient.clear();
	await open(page([ready(300)]), null, false);
	expect(row("Download ZIP")).toBeDefined();
	await until(() => row("Prepare for Premiere Pro") !== undefined);
	expect(text(row("Prepare for Premiere Pro"))).toContain("Ask an owner, admin or editor to prepare it");
	expect(row("Prepare for Premiere Pro")!.disabled).toBe(true);
});

test("each format has its own package, and its percent resumes when it is picked again", async () => {
	await open(page([item({ progress: 50 })], [variant(TALL, "9:16"), variant(WIDE, "16:9")]));
	await settle(2_200);
	const before = Number(bars()[0]!.getAttribute("aria-valuenow"));
	const pick = (ratio: string) => act(async () => {
		[...browser.document.querySelectorAll('input[type="radio"]')].find((input) => text((input as unknown as HTMLElement).closest("label") as never).includes(ratio))!
			.dispatchEvent(new browser.MouseEvent("click", { bubbles: true }));
		await Bun.sleep(30);
	});
	await pick("16:9");
	expect(row("Prepare for Premiere Pro")).toBeDefined();
	expect(bars()).toHaveLength(0);
	await pick("9:16");
	expect(Number(bars()[0]!.getAttribute("aria-valuenow"))).toBeGreaterThanOrEqual(before);
}, 20_000);

test("deleting asks first, then leaves for the Exports page without reading the deleted export again", async () => {
	await open(page(), null, true, true);
	answer = () => Response.json({ ok: true });
	await click("Delete");
	await until(() => row("Delete export") !== undefined);
	expect(text(browser.document.body)).toContain('Delete this export of "A clip"?');
	expect(text(browser.document.querySelector('[role="alertdialog"]')!)).toMatch(/9:16.* · 1080p · [A-Z][a-z]{2} \d+, 2026\D+\d\d:\d\d/);
	expect(posts).toEqual([]);
	const before = reads;
	await click("Delete export");
	await until(() => left.length > 0);
	expect(posts).toEqual([{ path: `DELETE /api/workspace/exports/${EXPORT}`, body: null }]);
	expect(left).toEqual(["/exports"]);
	expect(reads).toBe(before);
}, 20_000);

test("a refused delete keeps the page and says why in the dialog", async () => {
	await open(page(), null, true, true);
	answer = () => refusal(409, "export_has_publication_history", "server words");
	await click("Delete");
	await until(() => row("Delete export") !== undefined);
	await click("Delete export");
	await until(() => text(browser.document.body).includes("it's kept as the record"));
	expect(left).toEqual([]);
	expect(row("Delete export")!.disabled).toBe(false);
}, 20_000);

test("an export that is still rendering, or a member who can't edit, gets no delete", async () => {
	await open(page([], [variant(TALL, "9:16", { status: "rendering", hasAsset: false })], { status: "rendering", progress: 40 }), null, true, true);
	expect(row("Delete")).toBeUndefined();
	await act(async () => root!.unmount());
	runtime.queryClient.clear();
	await open(page());
	expect(row("Delete")).toBeUndefined();
});
