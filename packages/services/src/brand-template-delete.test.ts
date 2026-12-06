import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { BrandTemplateService } from "./brand-template.service";
import { workspaceService } from "./workspace.service";

const WORKSPACE = "00000000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-000000000002";
const LOOK = "00000000-0000-4000-8000-000000000100";
const scope = { actorUserId: OWNER, workspaceId: WORKSPACE };

/** The rows a delete touches, logged in the order the transaction writes them. */
function fakePrisma() {
  const log: string[] = [];
  let transactions = 0;
  const write = (name: string) => async (args: unknown) => {
    log.push(`${name} ${JSON.stringify(args)}`);
    return { count: 1 };
  };
  const tx = {
    $queryRaw: async () => { log.push("lock owner"); return []; },
    brandTemplate: { update: write("template.update") },
    brandProfile: { updateMany: write("profile.updateMany") },
    brandProfileTemplate: { deleteMany: write("membership.deleteMany") },
    workspace: { updateMany: write("workspace.updateMany") },
  };
  const client = {
    brandTemplate: { findFirst: async () => ({ id: LOOK, isBuiltIn: false, workspaceId: WORKSPACE }) },
    $transaction: async (body: (client: typeof tx) => Promise<unknown>) => {
      transactions += 1;
      return body(tx);
    },
  };
  return { log, client, transactions: () => transactions };
}

describe("deleting a look", () => {
  let actorSpy: ReturnType<typeof spyOn>;
  beforeEach(() => {
    actorSpy = spyOn(workspaceService, "requireActor").mockResolvedValue({} as never);
  });
  afterEach(() => actorSpy.mockRestore());

  test("every Brand Profile loses the look as a member and as its default, in the delete's transaction", async () => {
    const prisma = fakePrisma();
    const service = new BrandTemplateService();
    (service as unknown as { requirePrisma: () => unknown }).requirePrisma = () => prisma.client;
    await service.softDelete(scope, LOOK);

    expect(prisma.transactions()).toBe(1);
    const writes = prisma.log.map((entry) => entry.slice(0, entry.indexOf(" ")));
    // The owner lock first, then the template row and the Workspace default, then the profile rows before
    // their membership row: the one lock order every kit writer follows (the default switch takes the owner
    // lock and the Workspace row before its kit).
    expect(writes).toEqual(["lock", "template.update", "workspace.updateMany", "profile.updateMany", "profile.updateMany", "membership.deleteMany"]);
    expect(prisma.log.filter((entry) => entry === "lock owner")).toHaveLength(1);
    expect(prisma.log[3]).toBe(
      `profile.updateMany ${JSON.stringify({ where: { OR: [{ defaultTemplateId: LOOK }, { templates: { some: { templateId: LOOK } } }] }, data: { revision: { increment: 1 }, updatedByUserId: OWNER } })}`,
    );
    expect(prisma.log[4]).toBe(`profile.updateMany ${JSON.stringify({ where: { defaultTemplateId: LOOK }, data: { defaultTemplateId: null } })}`);
    expect(prisma.log[5]).toBe(`membership.deleteMany ${JSON.stringify({ where: { templateId: LOOK } })}`);
  });
});
