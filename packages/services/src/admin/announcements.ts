import { getPrismaClient } from "@narriflow/db/client";
import {
  type AdminAnnouncementInput,
  type AdminAnnouncementRow,
  type AdminAnnouncementState,
  type AdminAnnouncementsListQuery,
  type AdminAnnouncementUpdate,
  announcementState,
} from "@narriflow/validators/admin/announcements";
import type { Announcement, Prisma } from "@prisma/client";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import type { AdminActionOutcome } from "./admin-action";
import { keysetPage } from "./keyset";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for the admin dashboard");
  return prisma;
}

/** The rows in one state at `now`; the query form of `announcementState`. */
export function announcementStateWhere(state: AdminAnnouncementState, now: Date): Prisma.AnnouncementWhereInput {
  const open: Prisma.AnnouncementWhereInput = { OR: [{ endsAt: null }, { endsAt: { gt: now } }] };
  const published: Prisma.AnnouncementWhereInput = { status: "published", archivedAt: null };
  switch (state) {
    case "draft":
      return { status: "draft", archivedAt: null };
    case "scheduled":
      return { AND: [published, open, { startsAt: { gt: now } }] };
    case "live":
      return { AND: [published, open, { OR: [{ startsAt: null }, { startsAt: { lte: now } }] }] };
    case "ended":
      return { OR: [{ archivedAt: { not: null } }, { status: "published", endsAt: { lte: now } }] };
  }
}

export function announcementFilters(query: AdminAnnouncementsListQuery, now: Date): Prisma.AnnouncementWhereInput[] {
  const { q, state, tone, tier } = query;
  return [
    ...(q
      ? [
          UUID.test(q)
            ? { id: q }
            : {
                OR: [
                  { title: { contains: q, mode: "insensitive" as const } },
                  { body: { contains: q, mode: "insensitive" as const } },
                ],
              },
        ]
      : []),
    ...(state ? [{ OR: state.map((value) => announcementStateWhere(value, now)) }] : []),
    ...(tone ? [{ tone: { in: tone } }] : []),
    ...(tier ? [{ OR: [{ audienceTiers: { isEmpty: true } }, { audienceTiers: { hasSome: tier } }] }] : []),
  ];
}

function toRow(row: Announcement, now: Date): AdminAnnouncementRow {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    tone: row.tone,
    linkLabel: row.linkLabel,
    linkUrl: row.linkUrl,
    audienceTiers: row.audienceTiers,
    startsAt: row.startsAt?.toISOString() ?? null,
    endsAt: row.endsAt?.toISOString() ?? null,
    dismissible: row.dismissible,
    state: announcementState(row, now),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listAdminAnnouncements(query: AdminAnnouncementsListQuery, now: Date = new Date()) {
  const field = query.sort.slice(0, query.sort.indexOf(":")) as "updatedAt" | "createdAt" | "startsAt" | "endsAt";
  const filters = announcementFilters(query, now);
  const page = await keysetPage({
    sort: query.sort,
    cursor: query.cursor,
    limit: query.limit,
    type: "date",
    nullable: field === "startsAt" || field === "endsAt",
    rows: (clause) => {
      const { where, orderBy, take } = clause();
      return database().announcement.findMany({ where: { AND: [...filters, where] }, orderBy, take });
    },
    position: (row) => ({ value: row[field], id: row.id }),
  });
  return { nextCursor: page.nextCursor, items: page.items.map((row) => toRow(row, now)) };
}

export async function readAdminAnnouncement(id: string, now: Date = new Date()): Promise<AdminAnnouncementRow | null> {
  const row = await database().announcement.findUnique({ where: { id } });
  return row ? toRow(row, now) : null;
}

function conflict(message: string) {
  return new ExpectedDomainFailureError({ code: "announcement_conflict", kind: "conflict", message });
}

async function existing(tx: Prisma.TransactionClient, id: string): Promise<Announcement> {
  const row = await tx.announcement.findUnique({ where: { id } });
  if (row) return row;
  throw new ExpectedDomainFailureError({ code: "not_found", kind: "missing", message: "This announcement was not found." });
}

/**
 * Writes only if the row is still the one the staff member saw, so a publish
 * never puts out text its publisher did not review.
 */
async function writeUnchanged(
  tx: Prisma.TransactionClient,
  id: string,
  seenUpdatedAt: string,
  data: Prisma.AnnouncementUpdateManyMutationInput,
): Promise<void> {
  const { count } = await tx.announcement.updateMany({ where: { id, updatedAt: new Date(seenUpdatedAt) }, data });
  if (count !== 1) throw conflict("This announcement changed after you opened it. Close this, check it and try again.");
}

function dates(input: AdminAnnouncementInput) {
  return {
    ...input,
    startsAt: input.startsAt ? new Date(input.startsAt) : null,
    endsAt: input.endsAt ? new Date(input.endsAt) : null,
  };
}

/** What the audit log keeps of an announcement. The text stays on the row, which a publish freezes. */
function audited(row: Omit<ReturnType<typeof dates>, "body">) {
  return {
    title: row.title,
    tone: row.tone,
    linkUrl: row.linkUrl,
    audienceTiers: row.audienceTiers,
    startsAt: row.startsAt?.toISOString() ?? null,
    endsAt: row.endsAt?.toISOString() ?? null,
    dismissible: row.dismissible,
  };
}

export async function createAnnouncement(
  tx: Prisma.TransactionClient,
  input: AdminAnnouncementInput,
  staffUserId: string,
): Promise<AdminActionOutcome<{ id: string }>> {
  const data = dates(input);
  const { id } = await tx.announcement.create({
    data: { ...data, createdByUserId: staffUserId },
    select: { id: true },
  });
  return { result: { id }, targetId: id, changes: { after: audited(data) } };
}

export async function updateAnnouncement(
  tx: Prisma.TransactionClient,
  id: string,
  { updatedAt, ...input }: AdminAnnouncementUpdate,
): Promise<AdminActionOutcome<{ id: string }>> {
  const row = await existing(tx, id);
  if (row.status !== "draft" || row.archivedAt) {
    throw conflict("Only a draft can be edited. End it and publish a copy instead.");
  }
  const data = dates(input);
  await writeUnchanged(tx, id, updatedAt, data);
  return {
    result: { id },
    changes: { before: audited(row), after: audited(data), bodyChanged: row.body !== data.body },
  };
}

export async function publishAnnouncement(
  tx: Prisma.TransactionClient,
  id: string,
  seenUpdatedAt: string,
  now: Date = new Date(),
): Promise<AdminActionOutcome<{ id: string }>> {
  const row = await existing(tx, id);
  if (row.status !== "draft" || row.archivedAt) throw conflict("Only a draft can be published.");
  if (row.endsAt && row.endsAt <= now) throw conflict("The end time has passed. Change it, then publish.");
  await writeUnchanged(tx, id, seenUpdatedAt, { status: "published", publishedAt: now });
  return {
    result: { id },
    changes: { before: { state: "draft" }, after: { state: announcementState({ ...row, status: "published" }, now) } },
  };
}

export async function endAnnouncement(
  tx: Prisma.TransactionClient,
  id: string,
  seenUpdatedAt: string,
  now: Date = new Date(),
): Promise<AdminActionOutcome<{ id: string }>> {
  const row = await existing(tx, id);
  const state = announcementState(row, now);
  if (state !== "live" && state !== "scheduled") throw conflict("Only a live or scheduled announcement can be ended.");
  await writeUnchanged(tx, id, seenUpdatedAt, { archivedAt: now });
  return { result: { id }, changes: { before: { state }, after: { state: "ended" } } };
}

export const adminAnnouncements = {
  list: listAdminAnnouncements,
  read: readAdminAnnouncement,
  create: createAnnouncement,
  update: updateAnnouncement,
  publish: publishAnnouncement,
  end: endAnnouncement,
};
