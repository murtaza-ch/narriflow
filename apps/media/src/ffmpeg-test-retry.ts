import { WorkerProcessFailure } from "./worker-process";

/** FFmpeg 7.1's filter scheduler can abort a cut graph when many encodes share the CPU
 *  (trac 10959, 11624, 10990). Production retries it as `worker_command_failed`. */
const FILTER_SCHEDULER_ABORT = "Assertion best_input >= 0 failed";

/** Test-only: runs an FFmpeg command and re-runs it once when, and only when, it hit the
 *  filter-scheduler abort. A second abort, or any other failure, fails the test. */
export async function executeFfmpegForTest<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (!(error instanceof WorkerProcessFailure) || !error.diagnostic.includes(FILTER_SCHEDULER_ABORT)) throw error;
		console.warn(JSON.stringify({ level: "warn", message: "ffmpeg_filter_scheduler_abort_rerun" }));
		return run();
	}
}
