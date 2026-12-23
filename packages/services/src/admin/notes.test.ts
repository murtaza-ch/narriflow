import { describe, expect, test } from "bun:test";
import type { StaffRole } from "@narriflow/validators/admin/permissions";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import { type AdminActionRequest, type AdminActionStore, createAdminActions } from "./admin-action";
import type { AdminActions } from "./admin-action-runtime";
import { createAdminNotes } from "./notes";

const SECRET = "The customer said their card was stolen.";

function build({ pinned = 0 } = {}) {
  const note = { staffUserId: "author", pinned: false, deletedAt: null as Date | null, body: "first" };
  const finished: unknown[] = [];
  const created: unknown[] = [];
  const reads: string[] = [];
  const tx = {
    $queryRaw: async () => {
      reads.push("lock");
      return [];
    },
    user: { findUnique: async () => ({ id: "user-1" }) },
    staffNote: {
      findUnique: async ({ select }: { select: { pinned?: boolean } }) => {
        if (select.pinned) reads.push("pin state");
        return note;
      },
      count: async () => pinned,
      create: async ({ data }: { data: unknown }) => {
        created.push(data);
        return { id: "new" };
      },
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
  return { note, finished, created, notes, reads };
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

describe("pinning", () => {
  const subject = { targetType: "user" as const, targetId: "user-1" };
  const staff = request("author", "support");

  test("stops at the 50 a list can show, for a new note and an old one", async () => {
    const { note, created, notes } = build({ pinned: 50 });
    expect(await code(notes.create(subject, { body: "one more", pinned: true }, staff))).toBe("note_pin_limit");
    expect(await code(notes.update("n", { pinned: true }, staff))).toBe("note_pin_limit");
    expect(created).toEqual([]);
    expect(note.pinned).toBe(false);
  });

  test("reads a note's pin state only once it holds the record's lock, even if already pinned", async () => {
    const { note, notes, reads } = build();
    note.pinned = true;
    await notes.update("n", { pinned: true }, staff);
    expect(reads).toEqual(["lock", "pin state"]);
  });

  test("leaves unpinned notes, edits of a pinned one and the 50th pin alone", async () => {
    const full = build({ pinned: 50 });
    expect(await code(full.notes.create(subject, { body: "plain", pinned: false }, staff))).toBe("resolved");
    full.note.pinned = true;
    expect(await code(full.notes.update("n", { body: "edited", pinned: true }, staff))).toBe("resolved");

    const room = build({ pinned: 49 });
    expect(await code(room.notes.update("n", { pinned: true }, staff))).toBe("resolved");
  });
});
