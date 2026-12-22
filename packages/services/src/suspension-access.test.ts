import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createDatabaseTestContext } from "@narriflow/db/testing";
import type { PrismaClient } from "@prisma/client";
import { PublicationExecution } from "./publication-execution";
import { bindServiceTestEnvironment } from "./runtime-test-support";
import { WorkspaceService } from "./workspace.service";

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
