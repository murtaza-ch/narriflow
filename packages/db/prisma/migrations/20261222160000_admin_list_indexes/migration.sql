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
-- The subscriptions list's order, newest check first. The Prisma schema cannot say NULLS LAST.
CREATE INDEX "WorkspaceBillingAccount_lastVerifiedAt_id_idx" ON "WorkspaceBillingAccount"("lastVerifiedAt" DESC NULLS LAST, "id" DESC);

-- CreateIndex
CREATE INDEX "AdminAuditEvent_requestId_idx" ON "AdminAuditEvent"("requestId");
