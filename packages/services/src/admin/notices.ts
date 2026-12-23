/** What staff publish, as one Workspace sees it. Read by the customer app. */
import { getPrismaClient } from "@narriflow/db/client";
import { FEATURE_FLAG_KEYS, isFeatureEnabled, type PricingTier } from "@narriflow/validators";
import type { WorkspaceNotices } from "@narriflow/validators/api/notices";
import type { PrismaClient } from "@prisma/client";
import { announcementStateWhere } from "./announcements";

/** More banners than this at once is a mistake, not a feature. */
const BANNER_LIMIT = 3;

type NoticesDatabase = Pick<PrismaClient, "featureFlag" | "announcement">;

export async function readWorkspaceNotices(
  workspace: { id: string; tier: PricingTier },
  now: Date = new Date(),
  database: NoticesDatabase | null = getPrismaClient(),
): Promise<WorkspaceNotices> {
  if (!database) throw new Error("DATABASE_URL is required for notices");

  const settings = await database.featureFlag.findMany({ where: { key: { in: FEATURE_FLAG_KEYS } } });
  const flags = Object.fromEntries(
    FEATURE_FLAG_KEYS.map((key) => [key, isFeatureEnabled(key, settings.find((row) => row.key === key), workspace)]),
  );
  if (!flags["web.announcements"]) return { flags, announcements: [] };

  const announcements = await database.announcement.findMany({
    where: {
      AND: [
        announcementStateWhere("live", now),
        { OR: [{ audienceTiers: { isEmpty: true } }, { audienceTiers: { has: workspace.tier } }] },
      ],
    },
    orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
    take: BANNER_LIMIT,
    select: { id: true, title: true, body: true, tone: true, linkLabel: true, linkUrl: true, dismissible: true },
  });
  return { flags, announcements };
}

export const workspaceNotices = { read: readWorkspaceNotices };
