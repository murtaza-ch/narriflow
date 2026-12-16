import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { ApiRuntime } from "@narriflow/api-client";
import type { SpareMomentsData } from "@narriflow/api-client/clips";

const browser = new Window({ url: "http://localhost:3000/projects/p1" });
const scope = { userId: "user_test", workspaceId: "11111111-1111-4111-8111-111111111111" };
const PROJECT = "22222222-2222-4222-8222-222222222222";
const FIRST = "33333333-3333-4333-8333-333333333331";
const SECOND = "33333333-3333-4333-8333-333333333332";

const toasts: Array<{ type: string; title: string; description?: string }> = [];
/** The server: what it lists, and how it answers an add. */
let listed: SpareMomentsData;
let answerAdd: (spareId: string) => Promise<Response>;
let reads = 0;
const adds: string[] = [];

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "X-Workspace-Id": scope.workspaceId } });
const refusal = (code: string, status: number) => json({ error: code, message: "server wording", requestId: "req_1" }, status);

const fakeFetch = (async (input: RequestInfo | URL) => {
	const { pathname } = new URL(input instanceof Request ? input.url : String(input));
	const spareId = pathname.match(/spare-moments\/([^/]+)\/add$/)?.[1];
	if (spareId) {
		adds.push(spareId);
		return answerAdd(spareId);
	}
	if (pathname.endsWith("/spare-moments")) {
		reads += 1;
		return json(listed);
	}
	throw new Error(`unexpected request: ${pathname}`);
}) as unknown as typeof fetch;

let runtime: ApiRuntime;
mock.module("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => "/projects/p1", useSearchParams: () => new URLSearchParams() }));
mock.module("@/app/_components/api-provider", () => ({ useApiRuntime: () => runtime, useWorkspaceScope: () => scope }));
mock.module("./processing-panel", () => ({ ProcessingPanel: () => <p>Processing</p> }));
mock.module("@narriflow/ui/components/toaster", () => ({ toaster: { create: (toast: (typeof toasts)[number]) => toasts.push(toast) } }));

let root: Root | null = null;
let host: HTMLElement;

beforeAll(async () => {
	Object.assign(globalThis, {
		window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement,
		Element: browser.Element, Node: browser.Node, Event: browser.Event, MutationObserver: browser.MutationObserver,
		ResizeObserver: browser.ResizeObserver, IntersectionObserver: browser.IntersectionObserver, getComputedStyle: browser.getComputedStyle.bind(browser),
		requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
		cancelAnimationFrame: (id: number) => browser.clearTimeout(id), IS_REACT_ACT_ENVIRONMENT: true,
	});
	const { createApiRuntime } = await import("@narriflow/api-client");
	runtime = createApiRuntime({ baseUrl: "http://api.test", getToken: async () => "token", fetch: fakeFetch });
	runtime.setIdentity(scope.userId);
	runtime.selectWorkspace(scope.workspaceId);
});

afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	browser.document.body.replaceChildren();
	runtime.queryClient.clear();
	toasts.length = 0;
	adds.length = 0;
	reads = 0;
});
afterAll(() => browser.close());

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
const buttons = () => [...host.querySelectorAll("button")] as HTMLButtonElement[];
const trigger = () => buttons().find((button) => button.textContent?.startsWith("More moments found"));
const addButtons = () => buttons().filter((button) => /^(Add clip|Try again): /.test(button.getAttribute("aria-label") ?? ""));
const press = async (button: HTMLButtonElement | undefined) => {
	if (!button) throw new Error("nothing to press");
	await act(async () => {
		button.focus();
		button.click();
	});
	await settle();
};

/** The tab's state: no clips left, or a render run that may have failed, before or after its clips were deleted. */
type TabState = { clips: number; rendering: boolean };
let show: (state: TabState) => Promise<void>;

async function mount({ canAdd = true, open = true, tab = null }: { canAdd?: boolean; open?: boolean; tab?: TabState | null } = {}) {
	const { createRoot } = await import("react-dom/client");
	const { ChakraProvider } = await import("@chakra-ui/react");
	const { system } = await import("@narriflow/ui/theme");
	const { QueryClientProvider } = await import("@tanstack/react-query");
	const { createRef } = await import("react");
	const { MoreMoments, SelectionNotice } = await import("./more-moments");
	const { ProjectClipsTab } = await import("./project-clips-tab");
	const { UpgradeProvider } = await import("../../_components/upgrade");
	type Tab = Parameters<typeof ProjectClipsTab>[0];
	const area = createRef<HTMLDivElement>();
	const section = (
		<div ref={area} tabIndex={-1} data-area>
			<SelectionNotice projectId={PROJECT} />
			<MoreMoments projectId={PROJECT} canAdd={canAdd} area={area} />
		</div>
	);
	const realTab = ({ clips, rendering }: TabState) => (
		<UpgradeProvider currentTier="pro" billingMode="change_plan" canManageBilling={false}>
			<ProjectClipsTab
				projectId={PROJECT}
				detail={{ clips: Array.from({ length: clips }, (_, index) => ({ id: `clip-${index}` })) } as unknown as Tab["detail"]}
				project={{ id: PROJECT, title: "Show", ingestStatus: "ready", sourceDurationSeconds: 600, languageCode: "en" } as unknown as Tab["project"]}
				view={{
					isDraftPack: false, showProcessingPanel: rendering, activeRun: rendering ? { stage: "clip_rendering" } : null, transcriptReady: true, detectionInFlight: false,
					generationMode: "clip", pricingTier: "pro", canEdit: canAdd,
					advancedSettings: { sourceDurationSec: 600, sourceFrames: [], defaultProcessingStartSec: null, defaultProcessingEndSec: null, defaultCaptionPreset: "brand_default" },
				} as unknown as Tab["view"]}
				campaign={{} as Tab["campaign"]}
				sourceVideoUrl={null}
				canManageBilling={false}
			/>
		</UpgradeProvider>
	);
	host = browser.document.createElement("div") as unknown as HTMLElement;
	browser.document.body.append(host as never);
	root = createRoot(host);
	const render = async (content: React.ReactNode) => {
		await act(async () =>
			root?.render(
				<QueryClientProvider client={runtime.queryClient}>
					<ChakraProvider value={system}>{content}</ChakraProvider>
				</QueryClientProvider>,
			),
		);
		await settle();
	};
	show = (state) => render(realTab(state));
	await render(tab ? realTab(tab) : section);
	if (open) await press(trigger());
}

function serve(count: 1 | 2 = 2) {
	const moments = [
		{ id: FIRST, title: "Why pricing is hard", durationSec: 42.4, score: 78, firstLine: "Nobody tells you this about pricing." },
		{ id: SECOND, title: null, durationSec: 95, score: 64, firstLine: "We almost shut the company down." },
	];
	listed = { spareMoments: moments.slice(0, count), selection: { maxClips: 3, clipsDelivered: 3, belowFloor: false, uncheckedWindows: 0, emptyLengths: [] }, emptyRun: null };
	// Accepting an add takes the moment off the list, as the server does.
	answerAdd = async (spareId) => {
		listed = { ...listed, spareMoments: listed.spareMoments.filter(({ id }) => id !== spareId) };
		return json({ clip: { id: spareId }, workflowRunId: "44444444-4444-4444-8444-444444444444" }, 201);
	};
}

test("the section starts closed with its count, and each row shows its title, length, score and first line", async () => {
	serve();
	await mount({ open: false });
	expect(host.textContent).not.toContain("you asked for up to");
	expect(trigger()?.textContent).toBe("More moments found (2)");
	expect(trigger()?.getAttribute("aria-expanded")).toBe("false");
	expect(host.textContent).not.toContain("Why pricing is hard");

	await press(trigger());
	expect(trigger()?.getAttribute("aria-expanded")).toBe("true");
	const [first, second] = [...host.querySelectorAll("li")].map((row) => row.textContent);
	expect(first).toContain("Why pricing is hard");
	expect(first).toContain("Nobody tells you this about pricing.");
	expect(first).toContain("0:42 · Virality 78");
	// An untitled moment is named by its first line, once.
	expect(second?.split("We almost shut the company down.")).toHaveLength(2);
	expect(addButtons().map((button) => button.textContent)).toEqual(["Add clip", "Add clip"]);
});

test("nothing is shown while the moments load or when there are none", async () => {
	listed = { spareMoments: [], selection: null, emptyRun: null };
	await mount({ open: false });
	expect(reads).toBe(1);
	expect(host.textContent).toBe("");
});

test("adding waits on its own row, then takes the moment off the list and says it is rendering", async () => {
	serve();
	const accept = answerAdd;
	let release = () => {};
	answerAdd = async (spareId) => {
		await new Promise<void>((resolve) => {
			release = resolve;
		});
		return accept(spareId);
	};
	await mount();
	await press(addButtons()[0]);
	expect(addButtons()[0]?.textContent).toContain("Adding…");
	expect(addButtons().map((button) => button.getAttribute("aria-disabled"))).toEqual(["true", null]);
	// The button keeps the keyboard while it waits, and a second press asks for nothing more.
	expect(browser.document.activeElement as unknown).toBe(addButtons()[0]);
	await press(addButtons()[0]);
	expect(adds).toEqual([FIRST]);

	// Closing and opening the list keeps the row waiting.
	await press(trigger());
	await press(trigger());
	expect(addButtons()[0]?.getAttribute("aria-disabled")).toBe("true");

	await act(async () => release());
	await settle();
	expect(adds).toEqual([FIRST]);
	expect(trigger()?.textContent).toBe("More moments found (1)");
	expect(host.textContent).not.toContain("Why pricing is hard");
	expect(toasts).toEqual([{ type: "success", title: "Clip added", description: "It is rendering now." }]);
	expect(reads).toBeGreaterThan(1);
});

test("two presses before the page can answer the first ask once", async () => {
	serve();
	await mount();
	const [button] = addButtons();
	await act(async () => {
		button?.click();
		button?.click();
	});
	await settle();
	expect(adds).toEqual([FIRST]);
	expect(toasts).toHaveLength(1);
});

test("a keyboard user stays in the section after adding", async () => {
	serve();
	await mount();
	await press(addButtons()[0]);
	expect(browser.document.activeElement as unknown).toBe(trigger());
});

test("the last moment hands the keyboard to the clips area, which outlives the section", async () => {
	for (const outcome of ["added", "gone"]) {
		serve(1);
		if (outcome === "gone")
			answerAdd = async () => {
				listed = { ...listed, spareMoments: [] };
				return refusal("spare_moment_unavailable", 404);
			};
		await mount();
		await press(addButtons()[0]);
		expect(trigger()).toBeUndefined();
		expect(browser.document.activeElement as unknown).toBe(host.querySelector("[data-area]"));
		await act(async () => root?.unmount());
		runtime.queryClient.clear();
	}
});

test("two adds that end together leave the keyboard in the clips area", async () => {
	serve();
	const accept = answerAdd;
	const release: Array<() => void> = [];
	answerAdd = async (spareId) => {
		await new Promise<void>((resolve) => release.push(resolve));
		return accept(spareId);
	};
	await mount();
	await press(addButtons()[0]);
	await press(addButtons()[1]);
	await act(async () => {
		for (const answer of release) answer();
	});
	await settle();
	expect(trigger()).toBeUndefined();
	expect(browser.document.activeElement as unknown).toBe(host.querySelector("[data-area]"));
});

test("with every clip deleted, the run's notes and moments stay, also after a failed render", async () => {
	for (const rendering of [false, true]) {
		serve();
		listed = { ...listed, selection: { maxClips: 10, clipsDelivered: 1, belowFloor: false, uncheckedWindows: 1, emptyLengths: [{ range: "10_to_15m", reason: "search_failed" }] } };
		await mount({ open: false, tab: { clips: 0, rendering } });
		expect(host.textContent?.includes("Processing")).toBe(rendering);
		expect(host.textContent).toContain("Found 1 clip (you asked for up to 10).");
		expect(host.textContent).toContain("Part of the video could not be checked.");
		expect(host.textContent).toContain("We could not finish looking for 10–15m clips.");
		expect(trigger()?.textContent).toBe("More moments found (2)");
		await act(async () => root?.unmount());
		runtime.queryClient.clear();
	}
});

test("adding the first clip keeps the keyboard in the clips area while the page turns to its render", async () => {
	serve();
	const area = () => host.querySelector('[role="region"][aria-label="Clips"]');
	await mount({ tab: { clips: 0, rendering: false } });
	await press(addButtons()[0]);
	// The other moment is still here until the page turns.
	expect(browser.document.activeElement as unknown).toBe(trigger());
	await show({ clips: 1, rendering: true });
	expect(host.textContent).toContain("Processing");
	expect(trigger()).toBeUndefined();
	expect(browser.document.activeElement as unknown).toBe(area());
});

test("a render or a list refresh that arrives before the answer to an add keeps the keyboard too", async () => {
	for (const arrives of ["render", "list"]) {
		serve();
		const release: Array<() => void> = [];
		answerAdd = () => new Promise((_resolve, reject) => release.push(() => reject(new TypeError("network down"))));
		await mount({ tab: { clips: 0, rendering: false } });
		await press(addButtons()[0]);
		if (arrives === "render") await show({ clips: 1, rendering: true });
		else {
			listed = { ...listed, spareMoments: listed.spareMoments.slice(1) };
			await act(async () => runtime.queryClient.invalidateQueries());
			await settle();
			expect(trigger()?.textContent).toBe("More moments found (1)");
		}
		const keeper = arrives === "render" ? host.querySelector('[role="region"][aria-label="Clips"]') : trigger();
		expect(browser.document.activeElement as unknown).toBe(keeper);
		await act(async () => {
			for (const answer of release) answer();
		});
		await settle();
		expect(browser.document.activeElement as unknown).toBe(keeper);
		await act(async () => root?.unmount());
		runtime.queryClient.clear();
	}
});

test("an add that ends after someone has moved on leaves them where they are", async () => {
	serve();
	const accept = answerAdd;
	let release = () => {};
	answerAdd = async (spareId) => {
		await new Promise<void>((resolve) => {
			release = resolve;
		});
		return accept(spareId);
	};
	await mount();
	await press(addButtons()[0]);
	const other = addButtons()[1];
	await act(async () => other?.focus());
	await act(async () => release());
	await settle();
	expect(trigger()?.textContent).toBe("More moments found (1)");
	expect(browser.document.activeElement as unknown).toBe(other);
});

test("a moment another member added first is a success, and the last one takes the section with it", async () => {
	serve(1);
	answerAdd = async (spareId) => {
		listed = { ...listed, spareMoments: [] };
		return json({ clip: { id: spareId }, workflowRunId: null }, 201);
	};
	await mount();
	await press(addButtons()[0]);
	expect(toasts).toEqual([{ type: "success", title: "Clip added", description: "It was already in this project." }]);
	expect(trigger()).toBeUndefined();
});

test("a moment that is gone leaves the list without asking for a page refresh", async () => {
	serve();
	answerAdd = async () => {
		listed = { ...listed, spareMoments: listed.spareMoments.slice(1) };
		return refusal("spare_moment_unavailable", 404);
	};
	await mount();
	const before = reads;
	await press(addButtons()[0]);
	expect(trigger()?.textContent).toBe("More moments found (1)");
	expect(toasts).toMatchObject([{ type: "info", title: "That moment is no longer available" }]);
	expect(reads).toBeGreaterThan(before);
});

test("a conflict explains itself on the row, and Try again adds it", async () => {
	serve();
	const accept = answerAdd;
	answerAdd = async () => refusal("spare_moment_conflict", 409);
	await mount();
	const before = reads;
	await press(addButtons()[0]);
	expect(host.querySelector('[role="alert"]')?.textContent).toBe("This project's clips changed while we were adding that moment. Please try again.");
	expect(addButtons().map((button) => button.textContent)).toEqual(["Try again", "Add clip"]);
	expect(reads).toBeGreaterThan(before);

	answerAdd = accept;
	await press(addButtons()[0]);
	expect(host.querySelector('[role="alert"]')).toBeNull();
	expect(trigger()?.textContent).toBe("More moments found (1)");
});

test("a lost connection keeps the moment with a plain reason", async () => {
	serve();
	answerAdd = async () => {
		throw new TypeError("network down");
	};
	await mount();
	await press(addButtons()[0]);
	expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not add this clip. Please try again.");
	expect(trigger()?.textContent).toBe("More moments found (2)");
});

test("someone who can't change the project reads the moments without a button that would be refused", async () => {
	serve();
	await mount({ canAdd: false });
	expect(host.textContent).toContain("Why pricing is hard");
	expect(addButtons()).toEqual([]);
});
