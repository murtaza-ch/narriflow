import { getPrismaClient } from "@narriflow/db/client";
import type {
  AdminNote,
  AdminNoteCreateCommand,
  AdminNoteUpdateCommand,
  AdminNotes,
  AdminNotesListQuery,
  AdminSubject,
  AdminSubjectType,
} from "@narriflow/validators/admin/notes";
import type { Prisma } from "@prisma/client";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import type { AdminActionRequest } from "./admin-action";
import type { AdminActions } from "./admin-action-runtime";
import { keysetPage } from "./keyset";
import { fullName } from "./workspaces";

const PINNED_LIMIT = 50;
const LABEL_LIMIT = 200;

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for the admin dashboard");
  return prisma;
}

function missing(message: string) {
  return new ExpectedDomainFailureError({ code: "not_found", kind: "missing", message });
}

async function requireSubject(tx: Prisma.TransactionClient, { targetType, targetId }: AdminSubject) {
  const query = { where: { id: targetId }, select: { id: true } };
  const found = targetType === "user" ? await tx.user.findUnique(query) : await tx.workspace.findUnique(query);
  if (!found) throw missing(targetType === "user" ? "This user was not found." : "This Workspace was not found.");
}

/** Pins on a record take turns. Take this before reading a pin state or the pin count. */
async function lockPins(tx: Prisma.TransactionClient, { targetId }: Pick<AdminSubject, "targetId">) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`staff-note-pin:${targetId}`}, 0)) IS NULL AS "locked"`;
}

/** Lists show every pinned note at once, so there can be no more than that. */
async function requirePinRoom(tx: Prisma.TransactionClient, { targetType, targetId }: AdminSubject) {
  const pinned = await tx.staffNote.count({ where: { targetType, targetId, pinned: true, deletedAt: null } });
  if (pinned < PINNED_LIMIT) return;
  throw new ExpectedDomainFailureError({
    code: "note_pin_limit",
    kind: "conflict",
    message: `Only ${PINNED_LIMIT} notes can be pinned here. Unpin one first.`,
  });
}

/** The note, if it is there and this staff member may change it: its author or an Owner. */
async function changeableNote(tx: Prisma.TransactionClient, noteId: string, staff: AdminActionRequest["staff"]) {
  const note = await tx.staffNote.findUnique({
    where: { id: noteId },
    select: { targetType: true, targetId: true, staffUserId: true, pinned: true, deletedAt: true },
  });
  if (!note || note.deletedAt) throw missing("This note was not found.");
  if (note.staffUserId !== staff.userId && staff.role !== "owner") {
    throw new ExpectedDomainFailureError({
      code: "capability_denied",
      kind: "forbidden",
      message: "Only the author or an Owner can change this note.",
    });
  }
  return note;
}

export interface AdminNotesOptions {
  actions: Pick<AdminActions, "database">;
  database?: typeof database;
}

/**
 * Staff notes and tags. A note's text lives only on the note: audit rows and
 * stored results say that it changed, never what it says.
 */
export function createAdminNotes(options: AdminNotesOptions) {
  const db = options.database ?? database;
  const { actions } = options;

  return {
    /** What a note is written on, for the audit row of a change to it. */
    async subject(noteId: string): Promise<AdminSubject | null> {
      return db().staffNote.findUnique({ where: { id: noteId }, select: { targetType: true, targetId: true } });
    },

    async list(subject: AdminSubject, query: AdminNotesListQuery): Promise<AdminNotes> {
      const live = { ...subject, deletedAt: null };
      const [pinned, page] = await Promise.all([
        db().staffNote.findMany({
          where: { ...live, pinned: true },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: PINNED_LIMIT,
        }),
        keysetPage({
          sort: query.sort,
          cursor: query.cursor,
          limit: query.limit,
          type: "date",
          rows: (clause) => {
            const { where, orderBy, take } = clause();
            return db().staffNote.findMany({ where: { AND: [{ ...live, pinned: false }, where] }, orderBy, take });
          },
          position: (row) => ({ value: row.createdAt, id: row.id }),
        }),
      ]);
      const authors = await db().user.findMany({
        where: { id: { in: [...new Set([...pinned, ...page.items].map((note) => note.staffUserId))] } },
        select: { id: true, primaryEmail: true, firstName: true, lastName: true },
      });
      const toNote = (note: (typeof pinned)[number]): AdminNote => {
        const author = authors.find((user) => user.id === note.staffUserId);
        return {
          id: note.id,
          body: note.body,
          pinned: note.pinned,
          createdAt: note.createdAt.toISOString(),
          updatedAt: note.updatedAt.toISOString(),
          author: {
            userId: note.staffUserId,
            email: author?.primaryEmail ?? null,
            name: author ? fullName(author) : null,
          },
        };
      };
      return { pinned: pinned.map(toNote), items: page.items.map(toNote), nextCursor: page.nextCursor };
    },

    create(subject: AdminSubject, command: Required<AdminNoteCreateCommand>, request: AdminActionRequest) {
      return actions.database(request, async (tx) => {
        await requireSubject(tx, subject);
        if (command.pinned) {
          await lockPins(tx, subject);
          await requirePinRoom(tx, subject);
        }
        const note = await tx.staffNote.create({
          data: { ...subject, body: command.body, pinned: command.pinned, staffUserId: request.staff.userId },
          select: { id: true },
        });
        return { result: { id: note.id }, changes: { noteId: note.id, pinned: command.pinned } };
      });
    },

    update(noteId: string, command: AdminNoteUpdateCommand, request: AdminActionRequest) {
      return actions.database(request, async (tx) => {
        if (command.pinned) {
          // A note never moves, so its record can be read ahead of the lock.
          const subject = await tx.staffNote.findUnique({ where: { id: noteId }, select: { targetId: true } });
          if (subject) await lockPins(tx, subject);
        }
        const note = await changeableNote(tx, noteId, request.staff);
        if (command.pinned && !note.pinned) await requirePinRoom(tx, note);
        await tx.staffNote.update({ where: { id: noteId }, data: command, select: { id: true } });
        return {
          result: { id: noteId },
          changes: {
            noteId,
            textChanged: command.body !== undefined,
            ...(command.pinned === undefined ? {} : { pinned: { before: note.pinned, after: command.pinned } }),
          },
        };
      });
    },

    remove(noteId: string, request: AdminActionRequest) {
      return actions.database(request, async (tx) => {
        await changeableNote(tx, noteId, request.staff);
        await tx.staffNote.update({ where: { id: noteId }, data: { deletedAt: new Date() }, select: { id: true } });
        return { result: { id: noteId }, changes: { noteId } };
      });
    },

    async tags(subject: AdminSubject) {
      const rows = await db().staffTag.findMany({
        where: subject,
        orderBy: { label: "asc" },
        select: { label: true },
      });
      return { items: rows.map((row) => row.label) };
    },

    /** Every label in use on users or on Workspaces, for filters. */
    async labels(targetType: AdminSubjectType) {
      const rows = await db().staffTag.findMany({
        where: { targetType },
        distinct: ["label"],
        orderBy: { label: "asc" },
        take: LABEL_LIMIT,
        select: { label: true },
      });
      return { items: rows.map((row) => row.label) };
    },

    addTag(subject: AdminSubject, label: string, request: AdminActionRequest) {
      return actions.database(request, async (tx) => {
        await requireSubject(tx, subject);
        await tx.staffTag.createMany({ data: [{ ...subject, label }], skipDuplicates: true });
        return { result: { label }, changes: { added: label } };
      });
    },

    removeTag(subject: AdminSubject, label: string, request: AdminActionRequest) {
      return actions.database(request, async (tx) => {
        await tx.staffTag.deleteMany({ where: { ...subject, label } });
        return { result: { label }, changes: { removed: label } };
      });
    },
  };
}

export type AdminStaffNotes = ReturnType<typeof createAdminNotes>;
