import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { AdvancedClipSettings } from "./advanced-clip-settings";

const browser = new Window({ url: "http://localhost:3000/projects/p1" });
let root: Root | null = null;
let form: HTMLFormElement;

beforeAll(() => {
	Object.assign(globalThis, {
		window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement, HTMLInputElement: browser.HTMLInputElement,
		Element: browser.Element, Node: browser.Node, Event: browser.Event, MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
		IntersectionObserver: browser.IntersectionObserver, CSS: browser.CSS, getComputedStyle: browser.getComputedStyle.bind(browser),
		requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
		cancelAnimationFrame: (id: number) => browser.clearTimeout(id), IS_REACT_ACT_ENVIRONMENT: true,
	});
});
afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	browser.document.body.replaceChildren();
});
afterAll(() => browser.close());

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 60)));
const chip = (label: string) => [...form.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Clip length"] button')].find((button) => button.textContent === label);
const chips = () => [...form.querySelectorAll('[role="group"][aria-label="Clip length"] button')].map((button) => button.textContent);
const submitted = (name: string) => [...form.querySelectorAll<HTMLInputElement>(`input[type="hidden"][name="${name}"]`)].map((input) => input.value);
const TOO_SHORT = "The video, or the part of it you chose, is too short for these clip lengths. Choose Auto or a shorter length. Clips of 3 to 5 minutes need 6 minutes of video, 5 to 10 need 10, and 10 to 15 need 20.";

async function mount(props: Partial<Parameters<typeof AdvancedClipSettings>[0]>) {
	const { createRoot } = await import("react-dom/client");
	const { ChakraProvider } = await import("@chakra-ui/react");
	const { system } = await import("@narriflow/ui/theme");
	const { AdvancedClipSettings } = await import("./advanced-clip-settings");
	form = browser.document.createElement("form") as unknown as HTMLFormElement;
	browser.document.body.append(form as never);
	root = createRoot(form);
	await act(async () =>
		root?.render(
			<ChakraProvider value={system}>
				<AdvancedClipSettings sourceLanguageEditable={false} defaultSourceLanguageCode={null} {...props} />
			</ChakraProvider>,
		),
	);
	await act(async () => form.querySelector<HTMLButtonElement>('button[aria-label^="Detection settings"]')?.click());
	await settle();
}

const key = (label: string, name: string) =>
	act(async () => {
		const thumb = form.querySelector<HTMLElement>(`[role="slider"][aria-label="${label}"]`);
		if (!thumb) throw new Error(`no ${label} handle`);
		thumb.focus();
		thumb.dispatchEvent(new browser.KeyboardEvent("keydown", { key: name, bubbles: true }) as unknown as Event);
	});

test("a source that only rounds up to 30 seconds is not offered 30–59s", async () => {
	await mount({ sourceDurationSec: 30, sourceEdgeSec: 29.999 });
	expect(chips()).toEqual(["Auto", "<30s"]);
	await act(async () => root?.unmount());
	await mount({ sourceDurationSec: 30, sourceEdgeSec: 30 });
	expect(chips()).toEqual(["Auto", "<30s", "30–59s"]);
});

test("the lengths follow the timeframe as it moves, and a chosen one comes back when it fits again", async () => {
	await mount({ sourceDurationSec: 61, sourceEdgeSec: 60.4 });
	expect(chips()).toEqual(["Auto", "<30s", "30–59s", "60–89s"]);
	expect([submitted("processingStartSec"), submitted("processingEndSec")]).toEqual([[], []]);
	await act(async () => chip("60–89s")?.click());

	await key("Start time", "ArrowRight");
	await settle();
	// 59.4 seconds are left.
	expect(submitted("processingStartSec")).toEqual(["1"]);
	expect(submitted("processingEndSec")).toEqual([]);
	expect(chips()).toEqual(["Auto", "<30s", "30–59s"]);
	expect(form.textContent).toContain(TOO_SHORT);
	// What stops Detect clips from starting a run that can't make a clip.
	expect(submitted("clipLengthsTooLong")).toEqual(["true"]);

	await key("Start time", "ArrowLeft");
	await settle();
	expect(chips()).toEqual(["Auto", "<30s", "30–59s", "60–89s"]);
	expect(chip("60–89s")?.getAttribute("aria-pressed")).toBe("true");
	expect(form.textContent).not.toContain(TOO_SHORT);
	expect(submitted("clipLengthsTooLong")).toEqual([]);
	expect(submitted("processingStartSec")).toEqual([]);
});

test("the last run's timeframe is where the next one starts, and a source of unknown length takes typed seconds", async () => {
	await mount({ sourceDurationSec: null, defaultProcessingStartSec: 10, defaultProcessingEndSec: 50 });
	expect([submitted("processingStartSec"), submitted("processingEndSec")]).toEqual([["10"], ["50"]]);
	expect(chips()).toEqual(["Auto", "<30s", "30–59s"]);
	await act(async () => {
		const end = form.querySelector<HTMLInputElement>('input[aria-label="End seconds"]')!;
		end.focus();
		Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, "value")!.set!.call(end, "");
		end.dispatchEvent(new browser.Event("input", { bubbles: true }) as unknown as Event);
	});
	await settle();
	expect(submitted("processingEndSec")).toEqual([]);
	expect(chips()).toEqual(["Auto", "<30s", "30–59s", "60–89s", "90s–3m", "3–5m", "5–10m", "10–15m"]);
});
