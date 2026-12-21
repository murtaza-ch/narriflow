import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { ProgressTicketPayload } from "@narriflow/validators/api/progress";
import type { ApiEnv } from "../../http/env";
import { createProgressSocketRoutes } from "./socket";

const PROJECT = "50000000-0000-4000-8000-000000000001";
const WORKSPACE = "workspace-a";
const WEB = "https://web.narriflow.test";

/** The socket routes over a fake channel namespace that records which DO each upgrade reached and what followed. */
function build(projectId: string | null) {
  const calls: string[] = [];
  const ticket = { actorUserId: "actor", workspaceId: WORKSPACE, projectId, nonce: "a".repeat(32) } as ProgressTicketPayload;
  const app = new Hono<ApiEnv>().route("/api", createProgressSocketRoutes({
    allowedOrigins: [WEB], audience: "https://api.narriflow.test/api/progress",
    verify: async (value) => { if (value !== "signed") throw new Error("invalid"); return ticket; },
    replay: async () => { calls.push("sql-replay"); return { events: [], highWater: 0, reset: false }; },
  }));
  const env = { PROJECT_PROGRESS: { getByName: (name: string) => ({
    // Bun cannot construct a 101 Response, so the fake reports one on a real Response.
    fetch: async () => { calls.push(`upgrade:${name}`); return Object.defineProperty(new Response(null), "status", { value: 101 }); },
    open: async (nonce: string) => { calls.push(`open:${nonce.length}`); },
    replay: async () => { calls.push("replay"); },
    abortReplay: async () => {}, revoke: async () => {}, publish: async () => {}, resync: async () => {}, notify: async () => {},
  }) } };
  const request = (path: string) => app.request(`/api${path}?ticket=signed`, { headers: { Origin: WEB, Upgrade: "websocket" } }, env);
  return { calls, request };
}

describe("progress socket routes", () => {
  test("a Workspace ticket opens only the Workspace path, reaches workspace:<id> and is opened (stub.open) with no SQL replay", async () => {
    const workspace = build(null);
    expect((await workspace.request(`/progress/${PROJECT}`)).status).toBe(403);
    expect(workspace.calls).toEqual([]);
    expect((await workspace.request("/progress/workspace")).status).toBe(101);
    expect(workspace.calls).toEqual([`upgrade:workspace:${WORKSPACE}`, "open:32"]);
  });

  test("a Project ticket cannot open the Workspace path", async () => {
    const project = build(PROJECT);
    expect((await project.request("/progress/workspace")).status).toBe(403);
    expect(project.calls).toEqual([]);
    expect((await project.request(`/progress/${PROJECT}`)).status).toBe(101);
    expect(project.calls).toEqual([`upgrade:${PROJECT}`, "sql-replay", "replay"]);
  });
});
