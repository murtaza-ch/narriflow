import { useEffect, useRef, useState } from "react";
import { type ExportProgress, reportExportProgress, startExportProgress, tickExportProgress } from "@/lib/export-progress";
import { DISPLAY_TICK_MS } from "@/lib/progress-estimate";

/** What was shown for each job, for a view that leaves one job and comes back to it. */
export type PercentMemory = Map<string, ExportProgress>;

/**
 * The whole percent to show while a job runs, moving between the renderer's
 * reports. With several jobs in turn, `job` names the one shown and `memory`,
 * held by the caller, keeps each one's percent while another is on screen.
 */
export function useExportPercent(reported: number, active: boolean, job = "", memory?: PercentMemory): number {
	const own = useRef<PercentMemory>(new Map());
	const store = memory ?? own.current;
	const [shown, setShown] = useState<{ job: string; percent: number } | null>(null);
	useEffect(() => {
		if (!active) {
			store.delete(job);
			setShown(null);
			return;
		}
		const now = Date.now();
		const before = store.get(job);
		let current = before ? reportExportProgress(before, reported, now) : startExportProgress(reported, now);
		const tick = () => {
			current = tickExportProgress(current, Date.now());
			store.set(job, current);
			const percent = Math.floor(current.shown);
			setShown((previous) => (previous?.job === job && previous.percent === percent ? previous : { job, percent }));
		};
		tick();
		const timer = setInterval(tick, DISPLAY_TICK_MS);
		return () => clearInterval(timer);
	}, [reported, active, job, store]);
	if (!active) return reported;
	return shown?.job === job ? shown.percent : Math.floor(store.get(job)?.shown ?? reported);
}
