import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { ApiRuntime } from "@narriflow/api-client";
import { formatDateTime } from "@/lib/format";
import type { WorkspaceExportItem } from "@narriflow/validators/api/exports";

// The real Exports page on a fake API: which exports offer a delete, and what a confirmed one does.
const browser = new Window({ url: "http://localhost:3000/exports" });
const scope = { userId: "user_test", workspaceId: "11111111-1111-4111-8111-111111111111" };
const uuid = (tail: string) => `00000000-0000-4000-8000-${tail.padStart(12, "0")}`;
const READY = uuid("1"), FAILED = uuid("2"), RENDERING = uuid("3");

let runtime: ApiRuntime;
let search = "";
let canEdit = true;
mock.module("next/navigation", () => ({
	useRouter: () => ({ push() {}, replace() {} }),
	usePathname: () => "/exports",
	useSearchParams: () => new URLSearchParams(search),
}));
mock.module("@/app/_components/api-provider", () => ({ useApiRuntime: () => runtime, useWorkspaceScope: () => scope }));
mock.module("../_components/usage", () => ({
	useWorkspaceBootstrap: () => ({ data: { capabilities: { "content.edit": canEdit, "processing.consume": canEdit } } }),
}));
const realProgress = { ...(await import("@narriflow/api-client/progress")) };
mock.module("@narriflow/api-client/progress", () => ({ ...realProgress, useWorkspaceProgress: () => false }));

let items: WorkspaceExportItem[] = [];
let deletes: string[] = [];
let answer: (id: string) => Response;

const item = (id: string, status: WorkspaceExportItem["status"], title: string): WorkspaceExportItem => ({
	id, projectId: uuid("b1"), clipId: uuid("c1"), status, progress: status === "ready" ? 100 : 40, resolution: "1080p", watermark: false,
	createdAt: "2026-12-24T10:00:00.000Z", completedAt: null, errorCode: null, project: { title: "A talk" }, clip: { title, hookText: "Hook" },
	variants: [{ id: `${id}-v`, aspectRatio: "ratio_9_16", status: status === "ready" ? "completed" : status, sizeBytes: 9e6, hasAsset: status === "ready", previewUrl: null }],
}) as unknown as WorkspaceExportItem;

beforeAll(async () => {
	Object.assign(globalThis, {
		window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement,
		Element: browser.Element, Node: browser.Node, Event: browser.Event, MutationObserver: browser.MutationObserver,
		ResizeObserver: browser.ResizeObserver, IntersectionObserver: browser.IntersectionObserver, CSS: browser.CSS,
		getComputedStyle: browser.getComputedStyle.bind(browser),
		requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
		cancelAnimationFrame: (id: number) => browser.clearTimeout(id), IS_REACT_ACT_ENVIRONMENT: true,
	});
	const { createApiRuntime } = await import("@narriflow/api-client");
	runtime = createApiRuntime({
		baseUrl: "http://api.test",
		getToken: async () => "token",
		fetch: (async (input: Request | string | URL, init?: RequestInit) => {
			const request = new Request(input, init), path = new URL(request.url).pathname;
			if (request.method === "DELETE") {
				const id = path.split("/").at(-1)!;
				deletes.push(path);
				return answer(id);
			}
			return Response.json(path.endsWith("/export-projects") ? { projects: [] } : { items: structuredClone(items), nextCursor: null });
		}) as unknown as typeof fetch,
	});
	runtime.setIdentity(scope.userId);
	runtime.selectWorkspace(scope.workspaceId);
});

let root: Root | null = null;
beforeEach(() => {
	items = [item(READY, "ready", "Big idea"), item(FAILED, "failed", "Second idea"), item(RENDERING, "rendering", "Third idea")];
	answer = (id) => { items = items.filter((row) => row.id !== id); return Response.json({ ok: true }); };
});
afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	browser.document.body.replaceChildren();
	runtime.queryClient.clear();
	deletes = [];
	search = "";
	canEdit = true;
});
afterAll(() => browser.happyDOM.close());

const settle = (ms = 30) => act(async () => { await Bun.sleep(ms); });
const until = async (done: () => boolean) => { for (let i = 0; i < 100 && !done(); i++) await settle(50); };
const page = () => browser.document.body.textContent ?? "";
const buttons = (label: string) => [...browser.document.querySelectorAll("button")].filter((button) => button.getAttribute("aria-label") === label || (button.textContent ?? "").trim() === label);
const press = async (button: { click(): void }) => { await act(async () => { button.click(); await Bun.sleep(30); }); };
const confirmButton = () => browser.document.querySelector('[role="alertdialog"]') ? buttons("Delete export").find((button) => button.closest('[role="alertdialog"]')) : undefined;

async function open() {
	const { createRoot } = await import("react-dom/client");
	const { ChakraProvider } = await import("@chakra-ui/react");
	const { system } = await import("@narriflow/ui/theme");
	const { ExportsScreen } = await import("./exports-screen");
	const host = browser.document.createElement("div");
	browser.document.body.append(host);
	root = createRoot(host as unknown as HTMLElement);
	await act(async () => root!.render(<QueryClientProvider client={runtime.queryClient}><ChakraProvider value={system}><ExportsScreen /></ChakraProvider></QueryClientProvider>));
	await until(() => page().includes("Big idea"));
}

for (const view of ["grid", "list"]) {
	test(`${view}: a finished or failed export can be deleted, a rendering one can't, and the card goes`, async () => {
		search = `view=${view}`;
		await open();
		expect(buttons("Delete export")).toHaveLength(2);
		await press(buttons("Delete export")[0]!);
		await until(() => confirmButton() !== undefined);
		expect(page()).toContain('Delete this export of "Big idea"?');
		// The same words as the row, so two exports of one clip can be told apart.
		expect(browser.document.querySelector('[role="alertdialog"]')?.textContent).toContain(`9:16 · 1080p · ${formatDateTime("2026-12-24T10:00:00.000Z")}`);
		expect(deletes).toEqual([]);
		await press(confirmButton()!);
		await until(() => !browser.document.querySelector(`a[href$="${READY}"]`));
		expect(deletes).toEqual([`/api/workspace/exports/${READY}`]);
		expect(browser.document.querySelector(`a[href$="${READY}"]`)).toBeNull();
		expect(browser.document.querySelector(`a[href$="${FAILED}"]`)).not.toBeNull();
	}, 20_000);
}

test("an export someone else already deleted counts as deleted", async () => {
	answer = (id) => { items = items.filter((row) => row.id !== id); return Response.json({ error: "export_not_found", message: "Export not found" }, { status: 404 }); };
	await open();
	await press(buttons("Delete export")[0]!);
	await until(() => confirmButton() !== undefined);
	await press(confirmButton()!);
	await until(() => !browser.document.querySelector(`a[href$="${READY}"]`));
	expect(browser.document.querySelector(`a[href$="${READY}"]`)).toBeNull();
}, 20_000);

test("a refusal stays in the dialog, and asking about another export starts clean", async () => {
	answer = () => Response.json({ error: "export_has_open_proposal", message: "server words" }, { status: 409 });
	await open();
	await press(buttons("Delete export")[0]!);
	await until(() => confirmButton() !== undefined);
	await press(confirmButton()!);
	await until(() => page().includes("Reject the post"));
	expect(browser.document.querySelector('[role="alertdialog"] [role="alert"]')?.textContent).toContain("A post waiting in your publishing queue uses this export.");
	expect(browser.document.querySelector(`a[href$="${READY}"]`)).not.toBeNull();
	await press(buttons("Cancel")[0]!);
	await press(buttons("Delete export")[1]!);
	await until(() => page().includes("Second idea\"?"));
	expect(browser.document.querySelector('[role="alertdialog"] [role="alert"]')).toBeNull();
}, 20_000);

test("a member who can't edit gets no delete", async () => {
	canEdit = false;
	await open();
	expect(buttons("Delete export")).toHaveLength(0);
});
