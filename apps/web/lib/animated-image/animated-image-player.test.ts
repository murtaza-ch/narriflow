import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
	type AnimatedImageInfo,
	animatedFrameIndexAt,
	openAnimatedImage,
} from "@narriflow/composition-plan/animated-image";
import {
	type AnimatedImageFailure,
	type AnimatedImageWorkerAnswer,
	type AnimatedImageWorkerPort,
	type AnimatedImageWorkerRequest,
	createAnimatedImageHost,
} from "./animated-image-player";

// omggif is a dependency of the shared decoder's package, not of web; resolve it from there.
const { GifWriter } = require(
	Bun.resolveSync("omggif", resolve(import.meta.dir, "../../../../packages/composition-plan")),
) as typeof import("omggif");

/** `frames` frames of `width × height`, each 100 ms, each a different pattern. */
function gifFixture(width: number, height: number, frames: number): Uint8Array<ArrayBuffer> {
	const palette = Array.from({ length: 256 }, (_, index) => (index * 0x010305) & 0xffffff);
	const buffer = new Uint8Array(4096 + width * height * frames * 2);
	const writer = new GifWriter(buffer, width, height, { palette, loop: 0 });
	const pixels = new Array<number>(width * height);
	for (let frame = 0; frame < frames; frame += 1) {
		for (let y = 0; y < height; y += 1) {
			for (let x = 0; x < width; x += 1) pixels[y * width + x] = (x + 3 * y + 17 * frame) % 256;
		}
		writer.addFrame(0, 0, width, height, pixels, { delay: 10 });
	}
	return buffer.slice(0, writer.end());
}

const SMALL = gifFixture(8, 6, 12); // 12 frames of 100 ms: a 1.2 s loop
const SMALL_INFO = openAnimatedImage(SMALL).info;
const LAST = SMALL_INFO.frameCount - 1;
const usOf = (index: number) => SMALL_INFO.startsMs[index]! * 1000 + 50_000;

class FakePort implements AnimatedImageWorkerPort {
	onmessage: ((event: MessageEvent<AnimatedImageWorkerAnswer>) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;
	readonly sent: AnimatedImageWorkerRequest[] = [];
	readonly transfers: Transferable[][] = [];
	terminated = false;
	postMessage(message: AnimatedImageWorkerRequest, transfer: Transferable[] = []): void {
		this.sent.push(message);
		this.transfers.push(transfer);
	}
	terminate(): void {
		this.terminated = true;
	}
	answer(message: AnimatedImageWorkerAnswer): void {
		this.onmessage?.({ data: message } as MessageEvent<AnimatedImageWorkerAnswer>);
	}
	frames(playerId?: number) {
		return this.sent.filter(
			(message): message is Extract<AnimatedImageWorkerRequest, { type: "frame" }> =>
				message.type === "frame" && (playerId === undefined || message.playerId === playerId),
		);
	}
	lastFrame(playerId?: number) {
		const all = this.frames(playerId);
		return all[all.length - 1];
	}
	opens() {
		return this.sent.filter(
			(message): message is Extract<AnimatedImageWorkerRequest, { type: "open" }> => message.type === "open",
		);
	}
	/** Answers a frame request with a recognisable buffer. */
	answerFrame(request: { playerId: number; generation: number; index: number }): ArrayBuffer {
		const rgba = new ArrayBuffer(SMALL_INFO.width * SMALL_INFO.height * 4);
		new Uint8Array(rgba).fill(request.index);
		this.answer({ type: "frame", ...request, rgba });
		return rgba;
	}
}

function okResponse(bytes: Uint8Array) {
	return new Response(bytes.slice());
}

function setup(options: { response?: () => Promise<Response> } = {}) {
	const ports: FakePort[] = [];
	const fetched: string[] = [];
	const host = createAnimatedImageHost({
		createWorker: () => {
			const port = new FakePort();
			ports.push(port);
			return port;
		},
		fetch: (url) => {
			fetched.push(url);
			return options.response ? options.response() : Promise.resolve(okResponse(SMALL));
		},
	});
	return { host, ports, fetched, port: () => ports[ports.length - 1]! };
}

function recorder() {
	const painted: { index: number; buffer: ArrayBuffer }[] = [];
	const failures: AnimatedImageFailure[] = [];
	const opened: AnimatedImageInfo[] = [];
	return {
		painted,
		failures,
		opened,
		callbacks: {
			onOpened: (info: AnimatedImageInfo) => opened.push(info),
			onPaint: (pixels: Uint8ClampedArray<ArrayBuffer>, index: number) => painted.push({ index, buffer: pixels.buffer }),
			onFailed: (code: AnimatedImageFailure) => failures.push(code),
		},
		lastPainted: () => painted[painted.length - 1]?.index,
	};
}

const settle = () => new Promise((resolveTick) => setTimeout(resolveTick, 0));

/** A player opened on the fake worker, with frame `index` painted. */
async function openPlayer(context: ReturnType<typeof setup>, index = 0, assetKey = "asset:fp") {
	const record = recorder();
	const player = context.host.createPlayer({ assetKey, url: "https://r2.example/a.gif", ...record.callbacks });
	player.setMediaUs(usOf(index));
	await settle();
	const port = context.port();
	const open = port.opens().at(-1)!;
	port.answer({ type: "opened", playerId: open.playerId, info: SMALL_INFO });
	const request = port.lastFrame(open.playerId)!;
	expect(request.index).toBe(index);
	port.answerFrame(request);
	expect(record.lastPainted()).toBe(index);
	return { player, record, port, playerId: open.playerId };
}

describe("shared bytes", () => {
	test("two players of one asset cause one fetch; bytes go to the worker once; each player opens its own decoder", async () => {
		const context = setup();
		const first = recorder();
		const second = recorder();
		const a = context.host.createPlayer({ assetKey: "asset:fp", url: "https://r2.example/a.gif", ...first.callbacks });
		const b = context.host.createPlayer({ assetKey: "asset:fp", url: "https://r2.example/a.gif", ...second.callbacks });
		await settle();
		expect(context.fetched).toHaveLength(1);
		expect(context.ports).toHaveLength(1);
		const opens = context.port().opens();
		expect(opens).toHaveLength(2);
		expect(opens[0]!.playerId).not.toBe(opens[1]!.playerId);
		expect(opens[0]!.bytes).toBeInstanceOf(Uint8Array);
		expect(opens[1]!.bytes).toBeUndefined();
		// The bytes are transferred, not copied.
		expect(context.port().transfers[0]).toEqual([opens[0]!.bytes!.buffer]);
		a.close();
		b.close();
	});

	test("the bytes are dropped when the last player unmounts, and the next player fetches again", async () => {
		const context = setup();
		const a = await openPlayer(context);
		const b = await openPlayer(context);
		a.player.close();
		await settle();
		expect(context.port().sent.some((message) => message.type === "release")).toBe(false);
		b.player.close();
		await settle();
		expect(context.port().sent.slice(-2)).toEqual([
			{ type: "close", playerId: b.playerId },
			{ type: "release", assetKey: "asset:fp" },
		]);
		const c = await openPlayer(context);
		expect(context.fetched).toHaveLength(2);
		expect(context.port().opens().at(-1)!.bytes).toBeInstanceOf(Uint8Array);
		c.player.close();
	});

	test("closing and reopening in one go (Strict Mode, a keyed remount) keeps the bytes", async () => {
		const context = setup();
		const a = await openPlayer(context);
		a.player.close();
		const b = await openPlayer(context);
		expect(context.fetched).toHaveLength(1);
		expect(context.port().sent.some((message) => message.type === "release")).toBe(false);
		expect(context.port().opens().at(-1)!.bytes).toBeUndefined();
		b.player.close();
	});

	test("a player that mounts while the bytes are still loading shares the fetch and sends no bytes", async () => {
		let resolveFetch: (response: Response) => void = () => {};
		const context = setup({ response: () => new Promise((done) => (resolveFetch = done)) });
		const a = context.host.createPlayer({ assetKey: "k", url: "u", ...recorder().callbacks });
		const b = context.host.createPlayer({ assetKey: "k", url: "u", ...recorder().callbacks });
		resolveFetch(okResponse(SMALL));
		await settle();
		expect(context.fetched).toHaveLength(1);
		expect(context.port().opens().map((open) => open.bytes !== undefined)).toEqual([true, false]);
		a.close();
		b.close();
	});
});

describe("desired and painted frames", () => {
	test("each change of the desired frame bumps the generation; a request goes out only when desired differs from painted", async () => {
		const context = setup();
		const { player, port, playerId } = await openPlayer(context, 0);
		const before = port.frames(playerId).length;
		player.setMediaUs(usOf(0) + 10_000); // same frame: nothing
		expect(port.frames(playerId)).toHaveLength(before);
		player.setMediaUs(usOf(3));
		const toThree = port.lastFrame(playerId)!;
		expect(toThree.index).toBe(3);
		player.setMediaUs(usOf(0)); // back to the painted frame: no request, but a new generation
		expect(port.frames(playerId)).toHaveLength(before + 1);
		player.setMediaUs(usOf(5));
		expect(port.lastFrame(playerId)!.generation).toBe(toThree.generation + 2);
		player.close();
	});

	test("A painted, scrub to B, back to A before B answers: B's answer is dropped and A stays", async () => {
		const context = setup();
		const { player, record, port, playerId } = await openPlayer(context, 2);
		player.setMediaUs(usOf(7));
		const toB = port.lastFrame(playerId)!;
		player.setMediaUs(usOf(2));
		port.answerFrame(toB);
		expect(record.lastPainted()).toBe(2);
		expect(record.painted).toHaveLength(1);
		player.close();
	});

	test("the same sequence across the loop boundary: last frame, frame 0, last frame", async () => {
		const context = setup();
		const { player, record, port, playerId } = await openPlayer(context, LAST);
		const loopUs = SMALL_INFO.durationMs * 1000;
		player.setMediaUs(loopUs + 10_000); // wraps to frame 0
		const toZero = port.lastFrame(playerId)!;
		expect(toZero.index).toBe(0);
		player.setMediaUs(loopUs - 10_000); // the last frame again
		port.answerFrame(toZero);
		expect(record.lastPainted()).toBe(LAST);
		expect(record.painted).toHaveLength(1);
		player.close();
	});

	test("requests A then B; A's answer after B was sent is not painted, B's is", async () => {
		const context = setup();
		const { player, record, port, playerId } = await openPlayer(context, 0);
		player.setMediaUs(usOf(4));
		const toA = port.lastFrame(playerId)!;
		player.setMediaUs(usOf(9));
		const toB = port.lastFrame(playerId)!;
		port.answerFrame(toA);
		expect(record.lastPainted()).toBe(0);
		const buffer = port.answerFrame(toB);
		expect(record.lastPainted()).toBe(9);
		// The transferred buffer itself is painted: no copy on the main thread.
		expect(record.painted.at(-1)!.buffer).toBe(buffer);
		player.close();
	});

	test("a time set before the decoder opens is requested once it opens", async () => {
		const context = setup();
		const record = recorder();
		const player = context.host.createPlayer({ assetKey: "k", url: "u", ...record.callbacks });
		player.setMediaUs(usOf(6));
		await settle();
		const port = context.port();
		expect(port.frames()).toHaveLength(0);
		port.answer({ type: "opened", playerId: port.opens()[0]!.playerId, info: SMALL_INFO });
		expect(record.opened).toEqual([SMALL_INFO]);
		expect(port.lastFrame()!.index).toBe(6);
		player.close();
	});

	test("an hour past the loop and negative times paint the wrapped frame", async () => {
		const context = setup();
		const { player, port, playerId } = await openPlayer(context, 0);
		const hour = 3_600_000_000 + usOf(5);
		player.setMediaUs(hour);
		expect(port.lastFrame(playerId)!.index).toBe(animatedFrameIndexAt(SMALL_INFO, hour));
		player.setMediaUs(-60_000); // 1.14 s into the 1.2 s loop
		expect(port.lastFrame(playerId)!.index).toBe(LAST);
		player.close();
	});
});

describe("unmount and failure", () => {
	test("close sends close and a late answer is ignored", async () => {
		const context = setup();
		const { player, record, port, playerId } = await openPlayer(context, 0);
		player.setMediaUs(usOf(5));
		const pending = port.lastFrame(playerId)!;
		player.close();
		expect(port.sent).toContainEqual({ type: "close", playerId });
		port.answerFrame(pending);
		expect(record.painted).toHaveLength(1);
		expect(record.failures).toEqual([]);
	});

	test("closing while the bytes are loading opens nothing and frees the bytes", async () => {
		const context = setup();
		const record = recorder();
		const player = context.host.createPlayer({ assetKey: "k", url: "u", ...record.callbacks });
		player.close();
		await settle();
		expect(context.ports).toHaveLength(0);
		expect(record.failures).toEqual([]);
	});

	test("a fetch error and a non-OK response fail the player without opening a worker", async () => {
		for (const response of [() => Promise.reject(new TypeError("offline")), () => Promise.resolve(new Response("", { status: 403 }))]) {
			const context = setup({ response });
			const record = recorder();
			const player = context.host.createPlayer({ assetKey: "k", url: "u", ...record.callbacks });
			player.setMediaUs(0);
			await settle();
			expect(record.failures).toEqual(["fetch_failed"]);
			expect(context.ports).toHaveLength(0);
			player.close();
		}
	});

	test("bytes that are not a GIF: failed from the worker, then no request loop", async () => {
		const context = setup({ response: () => Promise.resolve(new Response("<html>nope</html>")) });
		const record = recorder();
		const player = context.host.createPlayer({ assetKey: "k", url: "u", ...record.callbacks });
		player.setMediaUs(0);
		await settle();
		const port = context.port();
		port.answer({ type: "failed", playerId: port.opens()[0]!.playerId, code: "malformed" });
		expect(record.failures).toEqual(["malformed"]);
		player.setMediaUs(usOf(3));
		player.setMediaUs(usOf(4));
		expect(port.frames()).toHaveLength(0);
		player.close();
		expect(port.sent.filter((message) => message.type === "close")).toHaveLength(0);
	});

	test("a worker crash fails every player on it; the next player gets a new worker and fetches again", async () => {
		const context = setup();
		const a = await openPlayer(context);
		const b = await openPlayer(context);
		const crashed = context.port();
		crashed.onerror?.(new Event("error"));
		expect(a.record.failures).toEqual(["worker_failed"]);
		expect(b.record.failures).toEqual(["worker_failed"]);
		expect(crashed.terminated).toBe(true);
		a.player.close();
		b.player.close();
		expect(crashed.sent.filter((message) => message.type === "close")).toHaveLength(0);
		const c = await openPlayer(context);
		expect(context.ports).toHaveLength(2);
		expect(context.fetched).toHaveLength(2);
		expect(context.port().opens()[0]!.bytes).toBeInstanceOf(Uint8Array);
		c.player.close();
	});
});

describe("a worker crash while another asset is still loading", () => {
	test("the loading asset keeps its entry: the replacement worker opens it, shares it, and releases it on the last unmount", async () => {
		const ports: FakePort[] = [];
		const fetched: string[] = [];
		let resolveB: (response: Response) => void = () => {};
		const host = createAnimatedImageHost({
			createWorker: () => {
				const port = new FakePort();
				ports.push(port);
				return port;
			},
			fetch: (url) => {
				fetched.push(url);
				return url === "b" ? new Promise<Response>((resolve) => (resolveB = resolve)) : Promise.resolve(okResponse(SMALL));
			},
		});
		const a = recorder();
		const playerA = host.createPlayer({ assetKey: "A", url: "a", ...a.callbacks });
		await settle();
		const first = ports[0]!;
		expect(first.opens().map((open) => open.assetKey)).toEqual(["A"]);
		const b = recorder();
		const playerB = host.createPlayer({ assetKey: "B", url: "b", ...b.callbacks });
		playerB.setMediaUs(0);
		first.onerror?.(new Event("error"));
		expect(a.failures).toEqual(["worker_failed"]);
		expect(b.failures).toEqual([]);

		resolveB(okResponse(SMALL));
		await settle();
		expect(ports).toHaveLength(2);
		const replacement = ports[1]!;
		const open = replacement.opens().find((message) => message.assetKey === "B")!;
		expect(open.bytes).toBeInstanceOf(Uint8Array);
		replacement.answer({ type: "opened", playerId: open.playerId, info: SMALL_INFO });
		expect(b.opened).toHaveLength(1);

		// Reopening B while the first player is mounted shares the entry: no second fetch, no second copy of the bytes.
		const again = recorder();
		const playerB2 = host.createPlayer({ assetKey: "B", url: "b", ...again.callbacks });
		await settle();
		expect(fetched.filter((url) => url === "b")).toHaveLength(1);
		const reopen = replacement.opens().filter((message) => message.assetKey === "B")[1]!;
		expect(reopen.bytes).toBeUndefined();

		playerB.close();
		playerB2.close();
		await settle();
		expect(replacement.sent.filter((message) => message.type === "close").map((message) => message.playerId)).toEqual([open.playerId, reopen.playerId]);
		expect(replacement.sent.filter((message) => message.type === "release")).toEqual([{ type: "release", assetKey: "B" }]);
		playerA.close();
	});
});

describe("the real worker", () => {
	const workers: Worker[] = [];
	afterEach(() => {
		for (const worker of workers.splice(0)) worker.terminate();
	});
	function realWorker(): Worker {
		const worker = new Worker(new URL("./animated-image.worker.ts", import.meta.url).href, { type: "module" });
		workers.push(worker);
		return worker;
	}

	function untilAnswer(worker: Worker, predicate: (answer: AnimatedImageWorkerAnswer) => boolean) {
		return new Promise<AnimatedImageWorkerAnswer>((done) => {
			const listener = (event: MessageEvent<AnimatedImageWorkerAnswer>) => {
				if (!predicate(event.data)) return;
				worker.removeEventListener("message", listener);
				done(event.data);
			};
			worker.addEventListener("message", listener);
		});
	}

	test("a backward step paints the same picture as the shared decoder", async () => {
		const bytes = gifFixture(64, 48, 50);
		const expected = openAnimatedImage(bytes);
		const info = expected.info;
		const painted: { index: number; pixels: Uint8ClampedArray }[] = [];
		const host = createAnimatedImageHost({
			createWorker: () => realWorker() as unknown as AnimatedImageWorkerPort,
			fetch: () => Promise.resolve(okResponse(bytes)),
		});
		let wake: () => void = () => {};
		const player = host.createPlayer({
			assetKey: "real:1",
			url: "u",
			onOpened: () => {},
			onPaint: (pixels, index) => {
				painted.push({ index, pixels });
				wake();
			},
			onFailed: (code) => {
				throw new Error(`failed ${code}`);
			},
		});
		const paintOf = (index: number) =>
			new Promise<void>((done) => {
				wake = () => painted.at(-1)?.index === index && done();
				player.setMediaUs(info.startsMs[index]! * 1000);
			});
		await paintOf(40);
		await paintOf(10);
		expect(painted.map((entry) => entry.index)).toEqual([40, 10]);
		expect(painted[1]!.pixels).toEqual(expected.frame(10));
		player.close();
	}, 60_000);

	test("requests that arrive while it decodes replace the waiting one: only the newest is decoded next", async () => {
		const bytes = gifFixture(240, 240, 80);
		const worker = realWorker();
		const answers: AnimatedImageWorkerAnswer[] = [];
		worker.addEventListener("message", (event: MessageEvent<AnimatedImageWorkerAnswer>) => answers.push(event.data));
		const opened = untilAnswer(worker, (answer) => answer.type === "opened");
		worker.postMessage({ type: "open", playerId: 1, assetKey: "heavy", bytes });
		await opened;
		const last = untilAnswer(worker, (answer) => answer.type === "frame" && answer.index === 30);
		worker.postMessage({ type: "frame", playerId: 1, generation: 1, index: 79 }); // 80 frame decodes: tens of ms
		await Bun.sleep(5);
		for (const [generation, index] of [
			[2, 10],
			[3, 20],
			[4, 30],
		] as const) {
			worker.postMessage({ type: "frame", playerId: 1, generation, index });
		}
		await last;
		expect(answers.filter((answer) => answer.type === "frame").map((answer) => answer.type === "frame" && answer.index)).toEqual([79, 30]);
	}, 60_000);

	test("a scrub across 200 positions decodes far fewer than 200 frames and ends on the last position", async () => {
		const bytes = gifFixture(200, 200, 60);
		const info = openAnimatedImage(bytes).info;
		let decoded = 0;
		const host = createAnimatedImageHost({
			createWorker: () => {
				const worker = realWorker();
				worker.addEventListener("message", (event: MessageEvent<AnimatedImageWorkerAnswer>) => {
					if (event.data.type === "frame") decoded += 1;
				});
				return worker as unknown as AnimatedImageWorkerPort;
			},
			fetch: () => Promise.resolve(okResponse(bytes)),
		});
		let painted = -1;
		let wake: () => void = () => {};
		const player = host.createPlayer({
			assetKey: "real:scrub",
			url: "u",
			onOpened: () => {},
			onPaint: (_pixels, index) => {
				painted = index;
				wake();
			},
			onFailed: (code) => {
				throw new Error(`failed ${code}`);
			},
		});
		player.setMediaUs(0);
		await new Promise<void>((done) => (wake = () => painted === 0 && done()));
		decoded = 0;
		// Back and forth across the loop, like a hand on the playhead, with a tick every ten moves.
		let finalUs = 0;
		for (let step = 0; step < 200; step += 1) {
			finalUs = Math.round(Math.abs(Math.sin(step / 7)) * (info.durationMs - 1) * 1000);
			player.setMediaUs(finalUs);
			if (step % 10 === 9) await Bun.sleep(1);
		}
		const target = animatedFrameIndexAt(info, finalUs);
		if (painted !== target) await new Promise<void>((done) => (wake = () => painted === target && done()));
		expect(painted).toBe(target);
		expect(decoded).toBeLessThan(60);
		player.close();
	}, 60_000);
});
