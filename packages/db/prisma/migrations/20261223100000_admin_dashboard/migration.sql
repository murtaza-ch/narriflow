-- Admin dashboard: staff, the audit and idempotency table, account actions, notes, announcements and flags.
-- Everything here is additive, so the Worker that is running keeps working. Apply it before the code that uses it.
--
-- "suspended" is added to "WorkspaceStatus" but not used in this migration, which PostgreSQL requires.
-- pg_trgm lives in public and its operator class is qualified, as the vector extension is, so migrations
-- that run with another search_path resolve it too.
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

-- CreateEnum
CREATE TYPE "StaffRole" AS ENUM ('viewer', 'support', 'admin', 'owner');

-- CreateEnum
CREATE TYPE "AdminActionStatus" AS ENUM ('started', 'succeeded', 'refused', 'failed');

-- CreateEnum
CREATE TYPE "StaffSubjectType" AS ENUM ('user', 'workspace');

-- CreateEnum
CREATE TYPE "AnnouncementTone" AS ENUM ('info', 'warning', 'danger');

-- CreateEnum
CREATE TYPE "AnnouncementStatus" AS ENUM ('draft', 'published');

-- CreateEnum
CREATE TYPE "FeatureFlagState" AS ENUM ('off', 'on', 'targeted');

-- AlterEnum
ALTER TYPE "WorkspaceStatus" ADD VALUE 'suspended';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "suspendedAt" TIMESTAMP(3),
ADD COLUMN     "suspensionReason" TEXT;

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "suspendedAt" TIMESTAMP(3),
ADD COLUMN     "suspensionReason" TEXT;

-- CreateTable
CREATE TABLE "StaffMember" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "StaffRole" NOT NULL,
    "addedByUserId" UUID,
    "disabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdminAuditEvent" (
    "id" UUID NOT NULL,
    "staffUserId" UUID NOT NULL,
    "staffEmail" TEXT NOT NULL,
    "staffRole" "StaffRole" NOT NULL,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "workspaceId" UUID,
    "reason" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "status" "AdminActionStatus" NOT NULL DEFAULT 'started',
    "changes" JSONB,
    "result" JSONB,
    "errorCode" TEXT,
    "requestId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AdminAuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceCreditGrant" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "credits" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "auditEventId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedByAuditEventId" UUID,

    CONSTRAINT "WorkspaceCreditGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceLimitOverride" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "limitKey" TEXT NOT NULL,
    "value" BIGINT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "reason" TEXT NOT NULL,
    "auditEventId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceLimitOverride_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportSession" (
    "id" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "staffUserId" UUID NOT NULL,
    "targetUserId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "auditEventId" UUID NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffNote" (
    "id" UUID NOT NULL,
    "targetType" "StaffSubjectType" NOT NULL,
    "targetId" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "staffUserId" UUID NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffTag" (
    "id" UUID NOT NULL,
    "targetType" "StaffSubjectType" NOT NULL,
    "targetId" UUID NOT NULL,
    "label" VARCHAR(32) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StaffTag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Announcement" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "tone" "AnnouncementTone" NOT NULL DEFAULT 'info',
    "linkLabel" TEXT,
    "linkUrl" TEXT,
    "audienceTiers" "PricingTier"[] DEFAULT ARRAY[]::"PricingTier"[],
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "dismissible" BOOLEAN NOT NULL DEFAULT true,
    "status" "AnnouncementStatus" NOT NULL DEFAULT 'draft',
    "createdByUserId" UUID NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Announcement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeatureFlag" (
    "key" TEXT NOT NULL,
    "state" "FeatureFlagState" NOT NULL,
    "tiers" "PricingTier"[] DEFAULT ARRAY[]::"PricingTier"[],
    "workspaceIds" UUID[] DEFAULT ARRAY[]::UUID[],
    "percentage" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FeatureFlag_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "StaffMember_userId_key" ON "StaffMember"("userId");

-- CreateIndex
CREATE INDEX "StaffMember_createdAt_id_idx" ON "StaffMember"("createdAt", "id");

-- CreateIndex
CREATE INDEX "AdminAuditEvent_startedAt_id_idx" ON "AdminAuditEvent"("startedAt", "id");

-- CreateIndex
CREATE INDEX "AdminAuditEvent_targetType_targetId_startedAt_id_idx" ON "AdminAuditEvent"("targetType", "targetId", "startedAt", "id");

-- CreateIndex
CREATE INDEX "AdminAuditEvent_workspaceId_startedAt_id_idx" ON "AdminAuditEvent"("workspaceId", "startedAt", "id");

-- CreateIndex
CREATE INDEX "AdminAuditEvent_staffUserId_startedAt_id_idx" ON "AdminAuditEvent"("staffUserId", "startedAt", "id");

-- CreateIndex
CREATE INDEX "AdminAuditEvent_action_startedAt_id_idx" ON "AdminAuditEvent"("action", "startedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AdminAuditEvent_staffUserId_idempotencyKey_key" ON "AdminAuditEvent"("staffUserId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceCreditGrant_auditEventId_key" ON "WorkspaceCreditGrant"("auditEventId");

-- CreateIndex
CREATE INDEX "WorkspaceCreditGrant_workspaceId_periodStart_idx" ON "WorkspaceCreditGrant"("workspaceId", "periodStart");

-- CreateIndex
CREATE INDEX "WorkspaceCreditGrant_createdAt_id_idx" ON "WorkspaceCreditGrant"("createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceLimitOverride_auditEventId_key" ON "WorkspaceLimitOverride"("auditEventId");

-- CreateIndex
CREATE INDEX "WorkspaceLimitOverride_updatedAt_id_idx" ON "WorkspaceLimitOverride"("updatedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceLimitOverride_workspaceId_limitKey_key" ON "WorkspaceLimitOverride"("workspaceId", "limitKey");

-- CreateIndex
CREATE UNIQUE INDEX "SupportSession_tokenHash_key" ON "SupportSession"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "SupportSession_auditEventId_key" ON "SupportSession"("auditEventId");

-- CreateIndex
CREATE INDEX "SupportSession_workspaceId_createdAt_idx" ON "SupportSession"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "SupportSession_targetUserId_createdAt_idx" ON "SupportSession"("targetUserId", "createdAt");

-- CreateIndex
CREATE INDEX "SupportSession_staffUserId_createdAt_idx" ON "SupportSession"("staffUserId", "createdAt");

-- CreateIndex
CREATE INDEX "StaffNote_targetType_targetId_createdAt_id_idx" ON "StaffNote"("targetType", "targetId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "StaffTag_label_targetType_idx" ON "StaffTag"("label", "targetType");

-- CreateIndex
CREATE UNIQUE INDEX "StaffTag_targetType_targetId_label_key" ON "StaffTag"("targetType", "targetId", "label");

-- CreateIndex
CREATE INDEX "Announcement_updatedAt_id_idx" ON "Announcement"("updatedAt", "id");

-- CreateIndex
CREATE INDEX "Announcement_status_startsAt_endsAt_idx" ON "Announcement"("status", "startsAt", "endsAt");

-- CreateIndex
CREATE INDEX "User_lastSignInAt_id_idx" ON "User"("lastSignInAt", "id");

-- CreateIndex
CREATE INDEX "User_suspendedAt_idx" ON "User"("suspendedAt");

-- CreateIndex
CREATE INDEX "User_primaryEmail_idx" ON "User" USING GIN ("primaryEmail" public.gin_trgm_ops);

-- CreateIndex
CREATE INDEX "User_firstName_idx" ON "User" USING GIN ("firstName" public.gin_trgm_ops);

-- CreateIndex
CREATE INDEX "User_lastName_idx" ON "User" USING GIN ("lastName" public.gin_trgm_ops);

-- CreateIndex
CREATE INDEX "Workspace_createdAt_id_idx" ON "Workspace"("createdAt", "id");

-- CreateIndex
CREATE INDEX "Workspace_name_id_idx" ON "Workspace"("name", "id");

-- CreateIndex
CREATE INDEX "Workspace_name_search_idx" ON "Workspace" USING GIN ("name" public.gin_trgm_ops);

-- CreateIndex
CREATE INDEX "WorkspaceBillingAccount_currentPeriodEndAt_id_idx" ON "WorkspaceBillingAccount"("currentPeriodEndAt", "id");

-- CreateIndex
CREATE INDEX "WorkspaceBillingAccount_health_currentPeriodEndAt_idx" ON "WorkspaceBillingAccount"("health", "currentPeriodEndAt");

-- CreateIndex
CREATE INDEX "WorkspaceBillingAccount_providerStatus_firstPastDueAt_idx" ON "WorkspaceBillingAccount"("providerStatus", "firstPastDueAt");

-- AddForeignKey
ALTER TABLE "StaffMember" ADD CONSTRAINT "StaffMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceCreditGrant" ADD CONSTRAINT "WorkspaceCreditGrant_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceLimitOverride" ADD CONSTRAINT "WorkspaceLimitOverride_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportSession" ADD CONSTRAINT "SupportSession_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

