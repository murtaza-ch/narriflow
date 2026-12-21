"use client";

import { useEffect, useState } from "react";

/** The longest `setTimeout` delay; a later due time re-arms when this one fires. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Calls `onDue` once, after `at` (epoch ms) has really passed: a timeout capped
 * at about 24.8 days, or one the host fires early, re-arms for the rest. Never
 * synchronous (at least 1 ms). Returns the cancel.
 */
export function armDue(at: number, onDue: () => void, now: () => number = Date.now): () => void {
	let timer: ReturnType<typeof setTimeout> | null = null;
	const arm = () => {
		timer = setTimeout(() => {
			if (now() >= at) onDue();
			else arm();
		}, Math.min(Math.max(1, at - now()), MAX_TIMEOUT_MS));
	};
	arm();
	return () => {
		if (timer !== null) clearTimeout(timer);
	};
}

/**
 * Renders again once at `at`, through one timeout, never an interval: a
 * scheduled post turns in flight at its due time, so the live read recomputes
 * then. Compute `at` and the in-flight test from one render timestamp.
 */
export function useDueRender(at: number | null): void {
	const [, setFired] = useState(0);
	useEffect(() => {
		if (at === null) return;
		return armDue(at, () => setFired((count) => count + 1));
	}, [at]);
}
