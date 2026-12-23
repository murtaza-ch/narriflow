import { afterAll, expect, spyOn, test } from "bun:test";
import { createDatabaseTestContext } from "@narriflow/db/testing";
import type { PrismaClient } from "@prisma/client";
import { bindServiceTestEnvironment } from "./runtime-test-support";
import { workspaceService } from "./workspace.service";
import { ZoomService } from "./zoom.service";

const globals = createDatabaseTestContext();
const actor = spyOn(workspaceService, "requireActor").mockResolvedValue({ role: "owner", status: "active" } as never);
afterAll(() => actor.mockRestore());

test("connections are read with the admitted role, not the member's own", bindServiceTestEnvironment(globals.bind(async () => {
  const row = { id: "c1", userId: "someone-else", displayName: "Host", revokedAt: null, refreshOutcomeUnknown: false };
  globals.client = { zoomConnection: { findMany: async () => [row] } } as unknown as PrismaClient;
  const scope = { actorUserId: "owner", workspaceId: "workspace" };
  const zoom = new ZoomService();
  expect((await zoom.listConnections(scope))[0]!.canDisconnect).toBe(true);
  // A support session on an owner reads as a viewer.
  expect((await zoom.listConnections({ ...scope, role: "viewer" }))[0]!.canDisconnect).toBe(false);
})));
