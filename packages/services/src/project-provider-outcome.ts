import type { Prisma } from "@prisma/client";

/** Provider work whose outcome is unknown or half recorded. The retention purge
 * cannot delete such a Project's objects, and a user's delete must not accept
 * what the purge would then refuse forever, so both ask here. A dub is not asked
 * about: while its run is live the run holds the Project, and a dub whose
 * provider answer was lost has failed and wrote nothing. */
export async function hasUnresolvedProviderOutcome(tx: Prisma.TransactionClient, projectId: string): Promise<boolean> {
  const generated = await tx.generatedMediaJob.findFirst({
    where: { projectId, OR: [{ outcomeUnknown: true }, { usageStatus: "reserved", chargedAttempts: { gt: 0 } }] },
    select: { id: true },
  });
  return generated !== null;
}
