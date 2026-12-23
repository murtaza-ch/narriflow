import { EDITOR_PACKAGE_MAX_BYTES } from "@narriflow/validators";
import { WorkflowFailure } from "@narriflow/services/workflow-attempt-contract";
import type { SourceWindow } from "./manifest";

export function tooLarge(): WorkflowFailure {
  return new WorkflowFailure("editor_package_too_large", "permanent", "The Editor Package is over its size limit");
}

const MIB = 1024 * 1024;
/** A streamed ZIP states a file's size after its bytes, and macOS cannot read that for one file of 4 GiB or more. The
 * whole ZIP may be larger. */
export const MAX_FILE_BYTES = 4096 * MIB - 1;
/** Picture and layers: about twice a talking clip's rate. The three sound files together are 0.55 MiB a second. */
const CLIP_BYTES_PER_SEC = 5 * MIB;
const SOURCE_BYTES_PER_SEC = 2.5 * MIB;

/** Scratch to reserve before the work starts: every file of the package, and the largest one twice. */
export function estimatePackageBytes(clipDurationSec: number, window: SourceWindow, fps: number): number {
  return Math.min(EDITOR_PACKAGE_MAX_BYTES, Math.ceil(clipDurationSec * CLIP_BYTES_PER_SEC + (window.frames / fps) * SOURCE_BYTES_PER_SEC));
}
