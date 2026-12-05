import { describe, expect, test } from "bun:test";
import {
  classifyStudioCloudResponse,
  createBrowserStudioSessionDependencies,
  parseStudioCoordinationEvent,
} from "./studio-editing-session-browser";
import type { StudioCloudHttp } from "./studio-cloud-http";

const unusedCloudHttp: StudioCloudHttp = {
  load: async () => ({ status: 500, body: null }),
  save: async () => ({ status: 500, body: null }),
  reset: async () => ({ status: 500, body: null }),
  keepalive: () => false,
};

test("classifies retryable and terminal editor responses without conflating them", () => {
  expect(classifyStudioCloudResponse(408, null)).toEqual({
    kind: "transient",
    reason: "timeout",
  });
  expect(classifyStudioCloudResponse(425, null)).toEqual({
    kind: "transient",
    reason: "too-early",
  });
  expect(classifyStudioCloudResponse(429, null)).toEqual({
    kind: "transient",
    reason: "rate-limited",
  });
  expect(classifyStudioCloudResponse(503, null)).toEqual({
    kind: "transient",
    reason: "server",
  });
  expect(classifyStudioCloudResponse(401, null)).toEqual({
    kind: "authentication-lost",
  });
  expect(classifyStudioCloudResponse(404, null)).toEqual({ kind: "missing" });
  expect(
    classifyStudioCloudResponse(422, { error: "editor_document_empty_timeline" }),
  ).toEqual({
    kind: "rejected",
    code: "editor_document_empty_timeline",
  });
  expect(
    classifyStudioCloudResponse(422, {
      error: "visual_broll_asset_invalid",
      message: "The selected visual asset could not be verified",
      details: { placementIds: ["a"] },
    }),
  ).toEqual({
    kind: "rejected",
    code: "visual_broll_asset_invalid",
    message: "The selected visual asset could not be verified",
    details: { placementIds: ["a"] },
  });
  expect(
    classifyStudioCloudResponse(409, { details: { currentRevision: 9 } }),
  ).toEqual({ kind: "revision-conflict", currentRevision: 9 });
});

test("a refused Workspace selection is rejected, never read as a revision conflict", () => {
  expect(
    classifyStudioCloudResponse(409, { error: "workspace_selection_changed", message: "Changed" }),
  ).toEqual({ kind: "rejected", code: "workspace_selection_changed", message: "Changed" });
});

describe("browser Studio coordination adapter", () => {
  test("normalizes only complete clip-scoped coordination events", () => {
    expect(
      parseStudioCoordinationEvent({
        type: "takeover-request",
        ownerId: "incoming",
        requestId: "request-1",
      }),
    ).toEqual({
      type: "takeover-request",
      ownerId: "incoming",
      requestId: "request-1",
    });
    expect(
      parseStudioCoordinationEvent({
        type: "handoff-ready",
        ownerId: "outgoing",
        targetId: "incoming",
        requestId: "request-1",
      }),
    ).toEqual({
      type: "handoff-ready",
      ownerId: "outgoing",
      targetId: "incoming",
      requestId: "request-1",
    });
    expect(parseStudioCoordinationEvent({ type: "takeover-request" })).toBeNull();
    expect(parseStudioCoordinationEvent({ type: "unknown", ownerId: "tab" })).toBeNull();
    expect(parseStudioCoordinationEvent("takeover-request")).toBeNull();
  });

  test("reports ownership loss when a held Web Lock is forcibly stolen", async () => {
    const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const localStorageDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "localStorage",
    );
    const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
    const broadcastDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "BroadcastChannel",
    );
    let rejectHeldRequest: ((error: Error) => void) | null = null;
    let ownershipLosses = 0;
    const storage = new Map<string, string>();
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        locks: {
          request: async (
            _name: string,
            _options: LockOptions,
            callback: (lock: Lock | null) => Promise<void>,
          ) => {
            void callback({ name: "clip", mode: "exclusive" } as Lock);
            return new Promise<void>((_resolve, reject) => {
              rejectHeldRequest = reject;
            });
          },
        },
      },
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => { storage.set(key, value); },
        removeItem: (key: string) => { storage.delete(key); },
      },
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        setInterval: () => 1,
        clearInterval: () => undefined,
        setTimeout,
        clearTimeout,
      },
    });
    Object.defineProperty(globalThis, "BroadcastChannel", {
      configurable: true,
      value: undefined,
    });
    try {
      const coordination = createBrowserStudioSessionDependencies(
        { userId: "user", projectId: "project", clipId: "clip" },
        unusedCloudHttp,
      ).coordination;
      expect(await coordination.start({
        onTakeoverRequested: async () => "checkpointed",
        onOwnershipLost: () => { ownershipLosses += 1; },
        isCloudDirty: () => false,
      })).toMatchObject({ kind: "writer" });
      if (!rejectHeldRequest) throw new Error("expected a held Web Lock request");
      rejectHeldRequest(new Error("Lock was stolen"));
      await Promise.resolve();
      await Promise.resolve();
      expect(ownershipLosses).toBe(1);
      coordination.close();
    } finally {
      for (const [name, descriptor] of [
        ["navigator", navigatorDescriptor],
        ["localStorage", localStorageDescriptor],
        ["window", windowDescriptor],
        ["BroadcastChannel", broadcastDescriptor],
      ] as const) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  });
});
