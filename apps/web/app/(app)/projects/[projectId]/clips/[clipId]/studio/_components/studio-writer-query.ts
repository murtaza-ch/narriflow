import { editorClipKey } from "./local-editor-draft";

/**
 * One question over the clip's BroadcastChannel: "does the tab that is writing this clip hold edits the
 * cloud lacks?" The writing tab answers from memory, which is the only place an edit lives when no Device
 * Draft can hold it. Readers and the project page never answer. The localStorage signal fallback does not
 * carry it: no answer is the answer when there is no BroadcastChannel.
 */

export const UNSAVED_QUERY_TIMEOUT_MS = 300;

export function studioChannelName(projectId: string, clipId: string): string {
  return `narriflow:studio:${editorClipKey(projectId, clipId)}`;
}

export type UnsavedQueryEvent = { type: "unsaved-query"; ownerId: string; requestId: string };
export type UnsavedStatusEvent = {
  type: "unsaved-status";
  ownerId: string;
  targetId: string;
  requestId: string;
  dirty: boolean;
};

export function parseUnsavedEvent(value: Record<string, unknown>): UnsavedQueryEvent | UnsavedStatusEvent | null {
  if (
    value.type === "unsaved-query" &&
    typeof value.ownerId === "string" &&
    typeof value.requestId === "string"
  ) {
    return { type: value.type, ownerId: value.ownerId, requestId: value.requestId };
  }
  if (
    value.type === "unsaved-status" &&
    typeof value.ownerId === "string" &&
    typeof value.targetId === "string" &&
    typeof value.requestId === "string" &&
    typeof value.dirty === "boolean"
  ) {
    return {
      type: value.type,
      ownerId: value.ownerId,
      targetId: value.targetId,
      requestId: value.requestId,
      dirty: value.dirty,
    };
  }
  return null;
}

interface ChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
}

function openChannel(name: string): ChannelLike | null {
  try {
    return typeof BroadcastChannel === "undefined" ? null : (new BroadcastChannel(name) as ChannelLike);
  } catch {
    return null;
  }
}

export interface UnsavedQueryOptions {
  timeoutMs?: number;
  /**
   * Listen for the whole window and treat any dirty reply as dirty. For clips whose writer cannot be told
   * apart from a second one (degraded coordination has no lock to be exclusive), where a clean reply that
   * arrives first must not mask another tab's dirty one. A single detected writer is answered by its first reply.
   */
  collectAll?: boolean;
  /** A status from this owner is not an answer: a tab asking about its own clip must not count its own reply. */
  ignoreOwnerId?: string;
}

/**
 * Asks the writing tab of this clip, from any page (the project page has no session). `true` or `false` is
 * the writer's own answer; `null` is no answer within the timeout, or no BroadcastChannel.
 */
export function queryLiveWriterUnsaved(
  projectId: string,
  clipId: string,
  options: UnsavedQueryOptions = {},
): Promise<boolean | null> {
  const { timeoutMs = UNSAVED_QUERY_TIMEOUT_MS, collectAll = false, ignoreOwnerId } = options;
  const channel = openChannel(studioChannelName(projectId, clipId));
  if (!channel) return Promise.resolve(null);
  const ownerId = crypto.randomUUID();
  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    let answered = false;
    const finish = (answer: boolean | null) => {
      clearTimeout(timer);
      channel.close();
      resolve(answer);
    };
    const timer = setTimeout(() => finish(answered ? false : null), timeoutMs);
    channel.addEventListener("message", (event) => {
      const data = event.data;
      if (typeof data !== "object" || data === null) return;
      const parsed = parseUnsavedEvent(data as Record<string, unknown>);
      if (parsed?.type !== "unsaved-status" || parsed.targetId !== ownerId || parsed.requestId !== requestId) return;
      if (parsed.ownerId === ignoreOwnerId) return;
      if (!collectAll || parsed.dirty) {
        finish(parsed.dirty);
        return;
      }
      answered = true;
    });
    channel.postMessage({ type: "unsaved-query", ownerId, requestId } satisfies UnsavedQueryEvent);
  });
}
