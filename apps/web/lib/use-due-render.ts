"use client";

import { useEffect, useState } from "react";

/** The longest `setTimeout` delay; a later time is re-armed when this one fires. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Renders again once at `at` (epoch ms), through one timeout, never an
 * interval: a scheduled post turns in flight at its due time, so the live read
 * recomputes then. Returns the render's clock.
 */
export function useDueRender(at: number | null): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (at === null) return;
		const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, at - Date.now()), MAX_TIMEOUT_MS));
		return () => clearTimeout(timer);
	}, [at]);
	return Math.max(now, Date.now());
}
