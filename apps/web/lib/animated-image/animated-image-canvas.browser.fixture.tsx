import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { ReactNode } from "react";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AnimatedImageInfo } from "@narriflow/composition-plan/animated-image";
import type {
	AnimatedImageHost,
	AnimatedImagePlayer,
	AnimatedImagePlayerCallbacks,
	AnimatedImageWorkerAnswer,
	AnimatedImageWorkerPort,
	AnimatedImageWorkerRequest,
} from "./animated-image-player";

const browser = new Window({ url: "http://localhost:3000/" });

let Canvas: typeof import("./animated-image-canvas").AnimatedImageCanvas;
let HostContext: typeof import("./animated-image-canvas").AnimatedImageHostContext;
let FAILED_NOTE: string;
let createAnimatedImageHost: typeof import("./animated-image-player").createAnimatedImageHost;
let root: Root | null = null;
let container: HTMLElement;

const INFO: AnimatedImageInfo = { width: 4, height: 2, frameCount: 3, startsMs: [0, 100, 200], durationMs: 300 };

/** What the 2D context received. */
const drawn: { image: { data: Uint8ClampedArray; width: number; height: number }; x: number; y: number }[] = [];
const reactErrors: unknown[][] = [];

class FakeImageData {
	constructor(
		readonly data: Uint8ClampedArray,
		readonly width: number,
		readonly height: number,
	) {}
}

function installBrowserGlobals() {
	Object.assign(globalThis, {
		window: browser,
		document: browser.document,
		navigator: browser.navigator,
		HTMLElement: browser.HTMLElement,
		HTMLCanvasElement: browser.HTMLCanvasElement,
		Element: browser.Element,
		Node: browser.Node,
		Event: browser.Event,
		ImageData: FakeImageData,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	// happy-dom has no 2D context; record what the component draws.
	browser.HTMLCanvasElement.prototype.getContext = (() => ({
		putImageData: (image: FakeImageData, x: number, y: number) => drawn.push({ image, x, y }),
	})) as never;
	const original = console.error;
	console.error = (...args: unknown[]) => {
		reactErrors.push(args);
		original(...args);
	};
}

interface FakePlayerRecord extends AnimatedImagePlayerCallbacks {
	assetKey: string;
	url: string;
	times: number[];
	closed: boolean;
}

function fakeHost() {
	const players: FakePlayerRecord[] = [];
	const host: AnimatedImageHost = {
		createPlayer(input) {
			const record: FakePlayerRecord = { ...input, times: [], closed: false };
			players.push(record);
			const player: AnimatedImagePlayer = {
				setMediaUs: (mediaUs) => record.times.push(mediaUs),
				close: () => {
					record.closed = true;
				},
			};
			return player;
		},
	};
	return { host, players, live: () => players.filter((player) => !player.closed) };
}

interface Props {
	assetKey?: string;
	url: string | null;
	mediaUs?: number;
	fallbackUrl?: string | null;
}

function element(host: AnimatedImageHost, props: Props): ReactNode {
	return (
		<StrictMode>
			<HostContext.Provider value={host}>
				<Canvas
					assetKey={props.assetKey ?? "asset:fp"}
					url={props.url}
					mediaUs={props.mediaUs ?? 0}
					fallbackUrl={props.fallbackUrl === undefined ? "https://r2.example/thumb.jpg" : props.fallbackUrl}
					style={{ width: 200, height: 100 }}
				/>
			</HostContext.Provider>
		</StrictMode>
	);
}

async function render(host: AnimatedImageHost, props: Props) {
	await act(async () => {
		root ??= createRoot(container);
		root.render(element(host, props));
	});
}

const fallback = () => container.querySelector("img");
const canvas = () => container.querySelector("canvas")!;
const note = () => container.querySelector("p")?.textContent ?? null;

beforeAll(async () => {
	installBrowserGlobals();
	({ AnimatedImageCanvas: Canvas, AnimatedImageHostContext: HostContext, ANIMATED_IMAGE_FAILED_NOTE: FAILED_NOTE } =
		await import("./animated-image-canvas"));
	({ createAnimatedImageHost } = await import("./animated-image-player"));
});

afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	drawn.length = 0;
	reactErrors.length = 0;
	browser.document.body.replaceChildren();
	container = browser.document.createElement("div") as unknown as HTMLElement;
	browser.document.body.append(container as never);
});

afterAll(() => browser.close());

container = browser.document.createElement("div") as unknown as HTMLElement;
browser.document.body.append(container as never);

describe("AnimatedImageCanvas", () => {
	test("while the URL is unresolved the thumbnail fills the box and no player starts", async () => {
		const { host, players } = fakeHost();
		await render(host, { url: null });
		expect(players).toHaveLength(0);
		expect(fallback()?.getAttribute("src")).toBe("https://r2.example/thumb.jpg");
		expect(fallback()?.getAttribute("alt")).toBe("");
		expect(note()).toBeNull();
	});

	test("the canvas is an image without a label of its own", async () => {
		const { host } = fakeHost();
		await render(host, { url: "https://r2.example/a.gif" });
		expect(canvas().getAttribute("role")).toBe("img");
		expect(canvas().getAttribute("aria-label")).toBeNull();
		expect(canvas().getAttribute("alt")).toBeNull();
	});

	test("the thumbnail stays until the first frame is painted; the canvas takes the GIF's size and follows mediaUs", async () => {
		const { host, live } = fakeHost();
		await render(host, { url: "https://r2.example/a.gif", mediaUs: 250_000 });
		const player = live()[0]!;
		expect(live()).toHaveLength(1);
		expect(player).toMatchObject({ assetKey: "asset:fp", url: "https://r2.example/a.gif" });
		expect(player.times.at(-1)).toBe(250_000);
		await act(async () => player.onOpened(INFO));
		expect([canvas().width, canvas().height]).toEqual([4, 2]);
		expect(fallback()).not.toBeNull();
		expect(canvas().style.visibility).toBe("hidden");

		const pixels = new Uint8ClampedArray(4 * 2 * 4).fill(7);
		await act(async () => player.onPaint(pixels, 2, INFO));
		expect(drawn).toHaveLength(1);
		// An ImageData over the painted buffer itself, at the origin.
		expect(drawn[0]!.image.data).toBe(pixels);
		expect([drawn[0]!.image.width, drawn[0]!.image.height, drawn[0]!.x, drawn[0]!.y]).toEqual([4, 2, 0, 0]);
		expect(fallback()).toBeNull();
		expect(canvas().style.visibility).toBe("visible");

		await render(host, { url: "https://r2.example/a.gif", mediaUs: 3_600_000_000 });
		expect(player.times.at(-1)).toBe(3_600_000_000);
		expect(live()).toHaveLength(1);
	});

	test("a failure shows the thumbnail with the note; a new URL retries once; the same URL does not loop", async () => {
		const { host, live, players } = fakeHost();
		await render(host, { url: "https://r2.example/a.gif?sig=1" });
		await act(async () => live()[0]!.onFailed("fetch_failed"));
		expect(note()).toBe(FAILED_NOTE);
		expect(fallback()).not.toBeNull();
		const before = players.length;

		await render(host, { url: "https://r2.example/a.gif?sig=1", mediaUs: 100_000 });
		expect(players).toHaveLength(before);
		expect(note()).toBe(FAILED_NOTE);

		await render(host, { url: "https://r2.example/a.gif?sig=2" });
		expect(live()).toHaveLength(1);
		expect(live()[0]!.url).toBe("https://r2.example/a.gif?sig=2");
		expect(note()).toBeNull();
		expect(fallback()).not.toBeNull();

		await act(async () => live()[0]!.onFailed("worker_failed"));
		expect(note()).toBe(FAILED_NOTE);
	});

	test("a new URL while healthy keeps the player", async () => {
		const { host, live, players } = fakeHost();
		await render(host, { url: "https://r2.example/a.gif?sig=1" });
		const count = players.length;
		await render(host, { url: "https://r2.example/a.gif?sig=2" });
		expect(players).toHaveLength(count);
		expect(live()).toHaveLength(1);
	});

	test("the note shows on a subtle fill when there is no thumbnail", async () => {
		const { host, live } = fakeHost();
		await render(host, { url: "u", fallbackUrl: null });
		expect(fallback()).toBeNull();
		await act(async () => live()[0]!.onFailed("malformed"));
		expect(note()).toBe(FAILED_NOTE);
	});

	test("a different asset starts a new player", async () => {
		const { host, live } = fakeHost();
		await render(host, { url: "u1", assetKey: "a:1" });
		await render(host, { url: "u2", assetKey: "b:1" });
		expect(live().map((player) => player.assetKey)).toEqual(["b:1"]);
	});
});

describe("AnimatedImageCanvas with the real request logic", () => {
	class Port implements AnimatedImageWorkerPort {
		onmessage: ((event: MessageEvent<AnimatedImageWorkerAnswer>) => void) | null = null;
		onerror: ((event: Event) => void) | null = null;
		sent: AnimatedImageWorkerRequest[] = [];
		postMessage(message: AnimatedImageWorkerRequest) {
			this.sent.push(message);
		}
		terminate() {}
		answer(message: AnimatedImageWorkerAnswer) {
			this.onmessage?.({ data: message } as MessageEvent<AnimatedImageWorkerAnswer>);
		}
	}

	function realHost() {
		const port = new Port();
		const fetched: string[] = [];
		const host = createAnimatedImageHost({
			createWorker: () => port,
			fetch: async (url) => {
				fetched.push(url);
				return new Response(new Uint8Array([71, 73, 70]));
			},
		});
		return { host, port, fetched };
	}

	const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

	test("two canvases of the same asset cause one fetch", async () => {
		const { host, fetched } = realHost();
		await act(async () => {
			root = createRoot(container);
			root.render(
				<HostContext.Provider value={host}>
					<Canvas assetKey="same:1" url="u" mediaUs={0} fallbackUrl={null} />
					<Canvas assetKey="same:1" url="u" mediaUs={500_000} fallbackUrl={null} />
				</HostContext.Provider>,
			);
		});
		await flush();
		expect(fetched).toEqual(["u"]);
	});

	test("unmounting with a request in flight: no paint, no error, no state update", async () => {
		const { host, port } = realHost();
		await render(host, { url: "u", mediaUs: 150_000 });
		await flush();
		const open = port.sent.findLast((message) => message.type === "open")!;
		await act(async () => port.answer({ type: "opened", playerId: open.playerId, info: INFO }));
		const request = port.sent.findLast((message) => message.type === "frame")!;
		expect(request).toMatchObject({ type: "frame", playerId: open.playerId, index: 1 });
		await act(async () => root?.unmount());
		root = null;
		expect(port.sent).toContainEqual({ type: "close", playerId: open.playerId });
		if (request.type !== "frame") throw new Error("expected a frame request");
		port.answer({ ...request, rgba: new ArrayBuffer(4 * 2 * 4) });
		await flush();
		expect(drawn).toHaveLength(0);
		expect(reactErrors).toEqual([]);
	});
});
