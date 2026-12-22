import { describe, expect, test } from "bun:test";
import type { StaffRole } from "@narriflow/validators/admin/permissions";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import { type AdminActionRequest, type AdminActionStore, createAdminActions } from "./admin-action";
import type { AdminActions } from "./admin-action-runtime";
import { createAdminNotes } from "./notes";

const SECRET = "The customer said their card was stolen.";

function build() {
  const note = { staffUserId: "author", pinned: false, deletedAt: null as Date | null, body: "first" };
  const finished: unknown[] = [];
  const tx = {
    staffNote: {
      findUnique: async () => note,
      update: async ({ data }: { data: Partial<typeof note> }) => Object.assign(note, data),
    },
  };
  let rows = 0;
  const store: AdminActionStore<typeof tx> = {
    async start(row) {
      rows += 1;
      return {
        created: true,
        record: { ...row, id: `audit-${rows}`, status: "started", result: null, errorCode: null },
      };
    },
    claim: async () => false,
    async finish(_id, _claimedAt, finish) {
      finished.push(finish);
      return true;
    },
    transaction: (run) => run(tx),
  };
  const notes = createAdminNotes({ actions: createAdminActions(store) as unknown as AdminActions });
  return { note, finished, notes };
}

function request(userId: string, role: StaffRole): AdminActionRequest {
  return {
    staff: { userId, email: `${userId}@example.com`, role },
    action: "note.update",
    target: { type: "user", id: "user-1" },
    input: {},
    idempotencyKey: "key",
    requestId: "request",
  };
}

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return error instanceof ExpectedDomainFailureError ? error.code : (error as Error).message;
  }
};

describe("changing a note", () => {
  test("only its author or an Owner can edit or delete it", async () => {
    const { note, notes } = build();
    expect(await code(notes.update("n", { body: "mine now" }, request("someone", "admin")))).toBe("capability_denied");
    expect(await code(notes.remove("n", request("someone", "admin")))).toBe("capability_denied");
    expect(note.body).toBe("first");
    expect(note.deletedAt).toBeNull();

    expect(await code(notes.update("n", { pinned: true }, request("author", "support")))).toBe("resolved");
    expect(await code(notes.remove("n", request("boss", "owner")))).toBe("resolved");
    expect(note.deletedAt).not.toBeNull();
  });

  test("a deleted note cannot be edited", async () => {
    const { note, notes } = build();
    note.deletedAt = new Date();
    expect(await code(notes.update("n", { body: "again" }, request("author", "support")))).toBe("not_found");
  });

  test("the audit row says the text changed, never what it says", async () => {
    const { finished, notes } = build();
    await notes.update("n", { body: SECRET }, request("author", "support"));
    expect(JSON.stringify(finished)).not.toContain(SECRET);
    expect(finished).toMatchObject([{ status: "succeeded", changes: { noteId: "n", textChanged: true } }]);
  });
});
