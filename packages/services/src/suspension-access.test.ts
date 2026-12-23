import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createDatabaseTestContext } from "@narriflow/db/testing";
import type { PrismaClient } from "@prisma/client";
import { PublicationExecution } from "./publication-execution";
import { OutboundDeliveryService } from "./outbound-delivery";
import { bindServiceTestEnvironment } from "./runtime-test-support";
import { WorkspaceService } from "./workspace.service";
import { actorAllowed } from "./zoom-execution";

const globals = createDatabaseTestContext();
const previous = globals.client;
afterAll(bindServiceTestEnvironment(globals.bind(() => { globals.client = previous; })));

const secret = `nf_${"k".repeat(40)}`;
const service = new WorkspaceService();

/** An API key whose `userId` and creator are two different people, so each is checked on its own. */
const keyRow = (suspended: { user?: boolean; creator?: boolean }) => ({
  id: "key",
  userId: "owner",
  createdByUserId: "admin",
  workspaceId: "workspace",
  name: "CI",
  scopes: [],
  hashedSecret: createHash("sha256").update(secret).digest("hex"),
  revokedAt: null,
  lastUsedAt: new Date(),
  userDeletedAt: null,
  userSuspendedAt: suspended.user ? new Date() : null,
  creatorId: "admin",
  creatorDeletedAt: null,
  creatorSuspendedAt: suspended.creator ? new Date() : null,
});

test("an API key stops while its user or its creator is suspended", bindServiceTestEnvironment(globals.bind(async () => {
  for (const [suspended, admitted] of [[{}, true], [{ user: true }, false], [{ creator: true }, false]] as const) {
    globals.client = { $queryRaw: async () => [keyRow(suspended)] } as unknown as PrismaClient;
    expect(Boolean(await service.authenticateApiKey(secret))).toBe(admitted);
  }
})));

test("an invite to a suspended or closed Workspace has no preview", bindServiceTestEnvironment(globals.bind(async () => {
  for (const [status, visible] of [["active", true], ["restricted", true], ["suspended", false], ["closed", false]] as const) {
    globals.client = {
      workspaceInvite: {
        findUnique: async () => ({
          acceptedAt: null,
          revokedAt: null,
          expiresAt: new Date(Date.now() + 60_000),
          workspace: { name: "Studio", status },
        }),
      },
    } as unknown as PrismaClient;
    expect(Boolean(await service.getInvitePreview("token"))).toBe(visible);
  }
})));

test("a post that comes due in a suspended Workspace is not sent", async () => {
  const publication = new PublicationExecution({} as PrismaClient, {} as never);
  const tx = {
    workspaceMember: {
      findUnique: async () => ({ role: "owner", user: { deletedAt: null }, workspace: { status: "suspended" } }),
    },
  };
  await expect(
    // biome-ignore lint/complexity/useLiteralKeys: bracket access is how TypeScript reaches a private method.
    publication["actor"](tx as never, { workspaceId: "workspace", projectId: "project" } as never, false, "owner"),
  ).rejects.toMatchObject({ code: "publication_workspace_restricted" });
});

/** A member as a row read returns them, suspended or not. */
const memberRow = (suspendedAt: Date | null) => ({
  role: "owner",
  user: { deletedAt: null, suspendedAt },
  workspace: { id: "workspace", name: "Studio", ownerUserId: "owner", status: "active", pricingTier: "business", personalOwnerUserId: null },
});

test("a suspended person is no actor, for a service or for Zoom", bindServiceTestEnvironment(globals.bind(async () => {
  for (const [suspendedAt, admitted] of [[null, true], [new Date(), false]] as const) {
    const tx = { workspaceMember: { findUnique: async () => memberRow(suspendedAt) } };
    globals.client = tx as unknown as PrismaClient;
    expect(Boolean(await service.findActor("owner", "workspace"))).toBe(admitted);
    expect(await actorAllowed(tx as never, "workspace", "owner")).toBe(admitted);
  }
})));

test("work accepted before a suspension goes on, unless the Workspace itself is stopped", bindServiceTestEnvironment(globals.bind(async () => {
  for (const [status, admitted] of [["active", true], ["suspended", false]] as const) {
    const row = memberRow(new Date());
    globals.client = { workspaceMember: { findUnique: async () => ({ ...row, workspace: { ...row.workspace, status } }) } } as unknown as PrismaClient;
    const accepted = service.requireActor("owner", "workspace", "processing.consume", { acceptedWork: true });
    expect(await accepted.then(() => true, () => false)).toBe(admitted);
    expect(await service.requireActor("owner", "workspace", "processing.consume").then(() => true, () => false)).toBe(false);
  }
})));

test("a suspended person cannot send a webhook", async () => {
  const delivery = new OutboundDeliveryService({} as never, {} as never);
  for (const [suspendedAt, outcome] of [[null, "allowed"], [new Date(), "outbound_delivery_missing"]] as const) {
    const tx = {
      workspace: { findUnique: async () => memberRow(null).workspace },
      user: { findUnique: async () => ({ deletedAt: null, suspendedAt }) },
      workspaceMember: { findUnique: async () => memberRow(suspendedAt) },
    };
    // biome-ignore lint/complexity/useLiteralKeys: bracket access is how TypeScript reaches a private method.
    const result = delivery["actor"](tx as never, { workspaceId: "workspace", actorUserId: "owner" });
    expect(await result.then(() => "allowed", (error) => error.code)).toBe(outcome);
  }
});

test("a suspended Workspace holds its completion callbacks instead of sending or dropping them", async () => {
  const registered: string[] = [];
  const delivery = new OutboundDeliveryService({} as never, {} as never);
  Object.assign(delivery, { register: async (_tx: unknown, row: { id: string }) => [row.id] });
  const at = new Date();
  const row = {
    id: "delivery",
    workspaceId: "workspace",
    targetKind: "completion_callback",
    targetId: "callback",
    eventId: "event",
    urlFingerprint: "url",
    expiresAt: new Date(at.getTime() + 3_600_000),
  };
  let status = "suspended";
  // No webhook subscription table: a callback has no subscription to move.
  const tx = {
    completionCallback: {
      findUnique: async () => ({ workspaceId: "workspace", urlFingerprint: "url", state: "pending", eventId: "event", payload: {} }),
    },
    workspace: { findUnique: async () => ({ status, pricingTier: "business" }) },
    outboundDelivery: {
      update: async ({ data }: { data: { status: string } }) => {
        registered.push(data.status);
        return row;
      },
    },
  };
  // biome-ignore lint/complexity/useLiteralKeys: bracket access is how TypeScript reaches a private method.
  const transition = () => delivery["transitionPolicy"](tx as never, row as never, at);
  expect(await transition()).toMatchObject({ kind: "terminal", disposition: { disposition: "superseded" }, dispatchIds: ["delivery"] });
  expect(registered).toEqual(["queued"]);
  status = "active";
  expect(await transition()).toBeNull();
});
