/**
 * The page's GIF decoder (ticket 30). Each player has its own decoder, opened
 * from bytes shared per asset. The message handler never decodes: it records
 * the newest request per player and the drain decodes one frame per task,
 * yielding between jobs so requests that arrived during a decode replace the
 * waiting ones before the next decode starts.
 */
import {
	type AnimatedImage,
	AnimatedImageError,
	assertAnimatedImageLimits,
	openAnimatedImage,
} from "@narriflow/composition-plan/animated-image";
import type { AnimatedImageWorkerAnswer, AnimatedImageWorkerRequest } from "./animated-image-player";

interface WorkerScope {
	postMessage(message: AnimatedImageWorkerAnswer, transfer?: Transferable[]): void;
	onmessage: ((event: MessageEvent<AnimatedImageWorkerRequest>) => void) | null;
}

const scope = globalThis as unknown as WorkerScope;
const bytesByAsset = new Map<string, Uint8Array>();
const decoders = new Map<number, AnimatedImage>();
/** At most one waiting request per player, oldest first. */
const waiting = new Map<number, { generation: number; index: number }>();

// A message posted to ourselves queues behind the requests that arrived during
// a decode, without setTimeout's nested-timer clamp.
const yieldChannel = new MessageChannel();
let drainQueued = false;
yieldChannel.port1.onmessage = () => {
	drainQueued = false;
	decodeOne();
	queueDrain();
};

function queueDrain(): void {
	if (drainQueued || waiting.size === 0) return;
	drainQueued = true;
	yieldChannel.port2.postMessage(null);
}

function decodeOne(): void {
	const next = waiting.entries().next();
	if (next.done) return;
	const [playerId, request] = next.value;
	waiting.delete(playerId);
	const decoder = decoders.get(playerId);
	if (!decoder) return;
	let pixels: Uint8ClampedArray;
	try {
		pixels = decoder.frame(request.index);
	} catch {
		decoders.delete(playerId);
		scope.postMessage({ type: "failed", playerId, code: "decode_failed" });
		return;
	}
	const rgba = pixels.buffer as ArrayBuffer;
	scope.postMessage({ type: "frame", playerId, generation: request.generation, index: request.index, rgba }, [rgba]);
}

function open(playerId: number, assetKey: string, sent: Uint8Array | undefined): void {
	if (sent) bytesByAsset.set(assetKey, sent);
	const bytes = bytesByAsset.get(assetKey);
	if (!bytes) {
		scope.postMessage({ type: "failed", playerId, code: "missing_bytes" });
		return;
	}
	try {
		const decoder = openAnimatedImage(bytes);
		assertAnimatedImageLimits(decoder.info);
		decoders.set(playerId, decoder);
		scope.postMessage({ type: "opened", playerId, info: decoder.info });
	} catch (error) {
		const code = error instanceof AnimatedImageError ? error.code : "malformed";
		scope.postMessage({ type: "failed", playerId, code });
	}
}

scope.onmessage = (event) => {
	const message = event.data;
	switch (message.type) {
		case "open":
			open(message.playerId, message.assetKey, message.bytes);
			return;
		case "frame":
			if (!decoders.has(message.playerId)) return;
			// A newer request replaces the waiting one and goes to the back of the line.
			waiting.delete(message.playerId);
			waiting.set(message.playerId, { generation: message.generation, index: message.index });
			queueDrain();
			return;
		case "close":
			decoders.delete(message.playerId);
			waiting.delete(message.playerId);
			return;
		case "release":
			bytesByAsset.delete(message.assetKey);
			return;
	}
};
