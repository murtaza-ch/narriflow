-- Indexes for the admin dashboard's lists. Additive, so the Worker that is running keeps working.

-- CreateIndex
CREATE INDEX "IngestJob_updatedAt_id_idx" ON "IngestJob"("updatedAt", "id");

-- CreateIndex
CREATE INDEX "WorkflowRun_updatedAt_id_idx" ON "WorkflowRun"("updatedAt", "id");

-- CreateIndex
CREATE INDEX "RenderGroup_updatedAt_id_idx" ON "RenderGroup"("updatedAt", "id");

-- CreateIndex
CREATE INDEX "ClipExport_updatedAt_id_idx" ON "ClipExport"("updatedAt", "id");

-- CreateIndex
CREATE INDEX "SocialPost_updatedAt_id_idx" ON "SocialPost"("updatedAt", "id");

-- CreateIndex
CREATE INDEX "ProcessingUsageReservation_actorUserId_createdAt_id_idx" ON "ProcessingUsageReservation"("actorUserId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "WorkspaceBillingAccount_lastVerifiedAt_id_idx" ON "WorkspaceBillingAccount"("lastVerifiedAt", "id");

-- CreateIndex
CREATE INDEX "ProcessingUsageReservation_workspaceId_createdAt_id_idx" ON "ProcessingUsageReservation"("workspaceId", "createdAt", "id");

-- A person's activity newest first; it also serves every lookup by actor alone.
-- CreateIndex
CREATE INDEX "ProgramAnalyticsEvent_actorUserId_createdAt_id_idx" ON "ProgramAnalyticsEvent"("actorUserId", "createdAt", "id");

-- DropIndex
DROP INDEX "ProgramAnalyticsEvent_actorUserId_idx";

-- CreateIndex
CREATE INDEX "AdminAuditEvent_requestId_idx" ON "AdminAuditEvent"("requestId");
