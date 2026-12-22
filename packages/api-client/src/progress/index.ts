import type { ProgressRoutes } from "@narriflow/api/types/progress";
import { type RpcTransport, createRpcClient } from "../rpc";

export type { ProgressRoutes };

/** Typed client for the progress routes. Pass a bound transport (`runtime.transport.scoped(scope)`). */
export function createProgressClient(transport: RpcTransport) {
  return createRpcClient<ProgressRoutes>(transport);
}

export type ProgressClient = ReturnType<typeof createProgressClient>;

export { decodeProgressMessage, isTerminalProgress, terminalProgressIdentity, type ProgressMessage } from "./events";
export {
  PROGRESS_LINGER_MS,
  PROGRESS_REFRESH_WINDOW_MS,
  PROGRESS_TERMINAL_REFRESH_MS,
  createProgressHub,
  type ProgressHub,
  type ProgressHubOptions,
  type ProgressSubscriber,
} from "./hub";
export { invalidateAfterTerminalProgress, rereadingJoinedFirstReads } from "./invalidation";
export { progressHubFor, useProgressStream, type UseProgressStreamOptions, useWorkspaceProgress, workspaceProgressHubFor } from "./react";
export { DOWN_READ_MS, FOLLOW_UP_READS_MS, LIVE_READ_MS, type LiveReadOptions, type LiveReadQuery, liveRead, liveReadDelayMs, nextStreamDown } from "./live-read";
export { PUBLISHING_PROJECT_RESOURCES, PUBLISHING_WORKSPACE_RESOURCES, workspaceNoticeReads } from "./notices";
export { createWorkspaceProgressHub, type WorkspaceProgressHub, type WorkspaceProgressHubOptions } from "./workspace";

export { runProgressSocket, type ProgressSocketOptions, type StreamStatus, type StreamEnd } from "./socket";
