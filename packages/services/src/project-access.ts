import { Prisma } from "@prisma/client";

export function accessibleProjectWhere(now = new Date()) {
  return {
    purgeStartedAt: null,
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  } satisfies Prisma.ProjectWhereInput;
}

/** `accessibleProjectWhere` for a guest (share link, review link) who has no membership for admission to check:
 * the Workspace must also be open, so closure ends guest access at once, before its Project purges run. */
export function guestAccessibleProjectWhere(now = new Date()) {
  return { ...accessibleProjectWhere(now), workspace: { status: { not: "closed" as const } } } satisfies Prisma.ProjectWhereInput;
}

/** The same rule as `accessibleProjectWhere`, for raw SQL over a joined
 * "Project" row aliased `alias`. Keep the two together. */
export function accessibleProjectSql(alias: string, now: Date | Prisma.Sql = new Date()) {
  const project = Prisma.raw(`"${alias}"`);
  return Prisma.sql`${project}."purgeStartedAt" IS NULL AND (${project}."expiresAt" IS NULL OR ${project}."expiresAt" > ${now})`;
}
