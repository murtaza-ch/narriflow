/**
 * The animated image player's request logic (plan D4, "The animated image
 * player"; ticket 30). No React: the canvas component wires it to a canvas.
 *
 * One worker per page hosts the shared GIF decoder. Bytes are fetched once per
 * asset and shared; every player has its own decoder in the worker, opened from
 * those bytes. A player keeps the desired frame (from the playhead) apart from
 * the painted one, and bumps its generation on every change of the desired
 * frame, so an answer that arrives after the playhead moved on is never painted.
 */
import { type AnimatedImageInfo, animatedFrameIndexAt } from "@narriflow/composition-plan/animated-image";

export type AnimatedImageFailure = "fetch_failed" | "worker_failed" | "missing_bytes" | "decode_failed" | string;

/** Messages to the worker. `release` drops the worker's copy of an asset's bytes once no player on the page uses them. */
export type AnimatedImageWorkerRequest =
	| { type: "open"; playerId: number; assetKey: string; bytes?: Uint8Array }
	| { type: "frame"; playerId: number; generation: number; index: number }
	| { type: "close"; playerId: number }
	| { type: "release"; assetKey: string };

export type AnimatedImageWorkerAnswer =
	| { type: "opened"; playerId: number; info: AnimatedImageInfo }
	| { type: "failed"; playerId: number; code: AnimatedImageFailure }
	| { type: "frame"; playerId: number; generation: number; index: number; rgba: ArrayBuffer };

/** What the host needs of a Worker; tests pass a fake they step by hand. */
export interface AnimatedImageWorkerPort {
	postMessage(message: AnimatedImageWorkerRequest, transfer?: Transferable[]): void;
	onmessage: ((event: MessageEvent<AnimatedImageWorkerAnswer>) => void) | null;
	onerror: ((event: Event) => void) | null;
	terminate(): void;
}

export interface AnimatedImagePlayerCallbacks {
	/** The decoder is open; size the canvas to `info.width × info.height`. */
	onOpened(info: AnimatedImageInfo): void;
	/** Draw these pixels (the transferred buffer, not a copy) with `putImageData`. */
	onPaint(pixels: Uint8ClampedArray<ArrayBuffer>, index: number, info: AnimatedImageInfo): void;
	/** Loading or decoding failed. Called at most once; nothing follows it. */
	onFailed(code: AnimatedImageFailure): void;
}

export interface AnimatedImagePlayer {
	/** The media time to show, in integer microseconds (any sign; it wraps around the loop). */
	setMediaUs(mediaUs: number): void;
	/** Unmount: frees the decoder and this player's share of the bytes. Later answers are ignored. */
	close(): void;
}

export interface AnimatedImageHost {
	createPlayer(input: { assetKey: string; url: string } & AnimatedImagePlayerCallbacks): AnimatedImagePlayer;
}

interface SharedBytes {
	users: number;
	bytes: Promise<Uint8Array<ArrayBuffer>>;
	/** The worker that holds these bytes. They were transferred to it, so this page's copy is gone. */
	sentTo: AnimatedImageWorkerPort | null;
}

interface PlayerRoute {
	worker: AnimatedImageWorkerPort | null;
	answer(message: AnimatedImageWorkerAnswer): void;
	fail(code: AnimatedImageFailure): void;
}

export function createAnimatedImageHost(options: {
	createWorker: () => AnimatedImageWorkerPort;
	fetch?: (url: string) => Promise<Response>;
}): AnimatedImageHost {
	const fetchBytes = options.fetch ?? ((url: string) => fetch(url));
	const sharedBytes = new Map<string, SharedBytes>();
	const routes = new Map<number, PlayerRoute>();
	let worker: AnimatedImageWorkerPort | null = null;
	let nextPlayerId = 1;

	function currentWorker(): AnimatedImageWorkerPort {
		if (worker) return worker;
		const created = options.createWorker();
		created.onmessage = (event) => {
			if (worker !== created) return;
			routes.get(event.data.playerId)?.answer(event.data);
		};
		created.onerror = (event) => {
			event.preventDefault?.();
			if (worker !== created) return;
			// A crashed worker took every decoder and every copy of the bytes sent to it with it. Entries
			// whose fetch is still loading were sent nowhere: they stay shared and go to the replacement.
			worker = null;
			for (const [key, entry] of sharedBytes) if (entry.sentTo === created) sharedBytes.delete(key);
			created.terminate();
			for (const route of [...routes.values()]) if (route.worker === created) route.fail("worker_failed");
		};
		worker = created;
		return created;
	}

	function acquireBytes(assetKey: string, url: string): SharedBytes {
		const existing = sharedBytes.get(assetKey);
		if (existing) {
			existing.users += 1;
			return existing;
		}
		const entry: SharedBytes = {
			users: 1,
			sentTo: null,
			bytes: fetchBytes(url).then(async (response) => {
				if (!response.ok) throw new Error(`GIF fetch answered ${response.status}`);
				return new Uint8Array(await response.arrayBuffer());
			}),
		};
		// A failed fetch is not cached: the next attempt (a refreshed URL) fetches again.
		entry.bytes.catch(() => {
			if (sharedBytes.get(assetKey) === entry) sharedBytes.delete(assetKey);
		});
		sharedBytes.set(assetKey, entry);
		return entry;
	}

	function releaseBytes(assetKey: string, entry: SharedBytes): void {
		entry.users -= 1;
		if (entry.users > 0) return;
		// Decide after the current commit: Strict Mode and keyed remounts close a
		// player and open its replacement in one go, and should not fetch again.
		queueMicrotask(() => {
			if (entry.users > 0 || sharedBytes.get(assetKey) !== entry) return;
			sharedBytes.delete(assetKey);
			if (entry.sentTo && entry.sentTo === worker) entry.sentTo.postMessage({ type: "release", assetKey });
		});
	}

	return {
		createPlayer({ assetKey, url, onOpened, onPaint, onFailed }) {
			const playerId = nextPlayerId++;
			const entry = acquireBytes(assetKey, url);
			let state: "loading" | "opening" | "open" | "done" = "loading";
			let info: AnimatedImageInfo | null = null;
			let mediaUs: number | null = null;
			let desiredIndex: number | null = null;
			let paintedIndex: number | null = null;
			let generation = 0;
			let released = false;

			const route: PlayerRoute = {
				worker: null,
				answer(message) {
					if (state === "done") return;
					if (message.type === "failed") {
						route.fail(message.code);
						return;
					}
					if (message.type === "opened") {
						if (state !== "opening") return;
						state = "open";
						info = message.info;
						onOpened(message.info);
						if (mediaUs !== null) follow(mediaUs);
						return;
					}
					if (state !== "open" || !info) return;
					// Paint only the answer to the newest request, and only if the playhead still wants it.
					if (message.generation !== generation || message.index !== desiredIndex) return;
					paintedIndex = message.index;
					onPaint(new Uint8ClampedArray(message.rgba), message.index, info);
				},
				fail(code) {
					if (state === "done") return;
					state = "done";
					finish();
					onFailed(code);
				},
			};
			routes.set(playerId, route);

			function finish(): void {
				routes.delete(playerId);
				if (!released) {
					released = true;
					releaseBytes(assetKey, entry);
				}
			}

			function follow(nextMediaUs: number): void {
				if (!info || !Number.isFinite(nextMediaUs)) return;
				const index = animatedFrameIndexAt(info, Math.round(nextMediaUs));
				if (index === desiredIndex) return;
				desiredIndex = index;
				// Every change of the desired frame invalidates any outstanding answer,
				// including a return to the frame already on screen.
				generation += 1;
				if (index !== paintedIndex) route.worker?.postMessage({ type: "frame", playerId, generation, index });
			}

			entry.bytes.then(
				(bytes) => {
					if (state !== "loading") return;
					const target = currentWorker();
					route.worker = target;
					state = "opening";
					if (entry.sentTo === target) {
						target.postMessage({ type: "open", playerId, assetKey });
					} else if (entry.sentTo === null) {
						entry.sentTo = target;
						target.postMessage({ type: "open", playerId, assetKey, bytes }, [bytes.buffer]);
					} else {
						// The bytes went to a worker that has since crashed, and with them this page's only copy.
						route.fail("worker_failed");
					}
				},
				() => route.fail("fetch_failed"),
			);

			return {
				setMediaUs(next) {
					if (state === "done") return;
					mediaUs = next;
					if (state === "open") follow(next);
				},
				close() {
					if (state === "done") return;
					const wasRegistered = state === "opening" || state === "open";
					state = "done";
					if (wasRegistered && route.worker === worker) route.worker?.postMessage({ type: "close", playerId });
					finish();
				},
			};
		},
	};
}

let pageHost: AnimatedImageHost | null = null;

/** The page's host: one module worker, created when the first player opens. */
export function pageAnimatedImageHost(): AnimatedImageHost {
	pageHost ??= createAnimatedImageHost({
		createWorker: () =>
			new Worker(new URL("./animated-image.worker.ts", import.meta.url), {
				type: "module",
				name: "animated-image",
			}) as unknown as AnimatedImageWorkerPort,
	});
	return pageHost;
}
