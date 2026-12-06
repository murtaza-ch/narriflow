-- Account deletion closes a Workspace whose owner is deleted and that no admin could take over (retention policy T5a).
-- `closed` is terminal and is set only by the daily closure page, under the Workspace usage lock.
ALTER TYPE "WorkspaceStatus" ADD VALUE 'closed';

ALTER TABLE "Workspace" ADD COLUMN "closedAt" TIMESTAMP(3);

-- The daily page deletes a deleted person's program analytics events in every Workspace.
CREATE INDEX "ProgramAnalyticsEvent_actorUserId_idx" ON "ProgramAnalyticsEvent"("actorUserId");
