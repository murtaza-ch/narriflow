-- Time indexes for the platform metrics (packages/services/src/platform-metrics.ts).
-- Every metric reads one window through the index on its time column. Indexes only: no data changes.
-- Plain CREATE INDEX takes a write lock while it builds. Before launch these are applied in a
-- quiet window; after launch a new index migration uses CREATE INDEX CONCURRENTLY, one per file.

CREATE INDEX "User_createdAt_idx" ON "User"("createdAt");
CREATE INDEX "Project_createdAt_idx" ON "Project"("createdAt");
CREATE INDEX "Clip_createdAt_idx" ON "Clip"("createdAt");
CREATE INDEX "ClipRender_completedAt_idx" ON "ClipRender"("completedAt");
CREATE INDEX "ClipDub_status_updatedAt_idx" ON "ClipDub"("status", "updatedAt");
CREATE INDEX "ExecutionAttempt_finishedAt_idx" ON "ExecutionAttempt"("finishedAt");
CREATE INDEX "ExecutionDispatch_deadLetteredAt_idx" ON "ExecutionDispatch"("deadLetteredAt");
CREATE INDEX "WorkflowRun_status_updatedAt_idx" ON "WorkflowRun"("status", "updatedAt");
CREATE INDEX "WorkspaceBillingTransition_effectiveAt_idx" ON "WorkspaceBillingTransition"("effectiveAt");
CREATE INDEX "Transcript_completedAt_idx" ON "Transcript"("completedAt");
