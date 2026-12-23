-- The Repurpose tab costs monthly credits instead of a monthly count (ADR 0012, amended 2026-12-24).
-- Not compatible with the Worker that runs before the deploy: until the new one is live, its Repurpose tab and its
-- reuse or cleanup of a pending Business checkout fail. Apply it right before deploying, with nobody writing in
-- Repurpose: a set the old Worker has begun still saves its pieces afterwards, without a charge.
DROP TABLE "ContentGeneration";

CREATE TYPE "ContentCreditDebitState" AS ENUM ('reserved', 'settled', 'released');

-- No foreign keys: deleting a Project or Workspace never refunds a settled debit.
CREATE TABLE "ContentCreditDebit" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "periodStart" TIMESTAMP(3) NOT NULL,
  "debitSeconds" INTEGER NOT NULL,
  "state" "ContentCreditDebitState" NOT NULL DEFAULT 'reserved',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "settledAt" TIMESTAMP(3),
  "releasedAt" TIMESTAMP(3),
  CONSTRAINT "ContentCreditDebit_pkey" PRIMARY KEY ("id"),
  -- A set with five failed formats settles at zero.
  CONSTRAINT "ContentCreditDebit_debitSeconds_whole_credits" CHECK ("debitSeconds" >= 0 AND "debitSeconds" % 60 = 0),
  CONSTRAINT "ContentCreditDebit_state_times" CHECK (
    ("state" = 'settled') = ("settledAt" IS NOT NULL) AND ("state" = 'released') = ("releasedAt" IS NOT NULL)
  )
);
CREATE INDEX "ContentCreditDebit_workspaceId_periodStart_state_idx" ON "ContentCreditDebit"("workspaceId", "periodStart", "state");
CREATE INDEX "ContentCreditDebit_projectId_state_idx" ON "ContentCreditDebit"("projectId", "state");
CREATE INDEX "ContentCreditDebit_state_expiresAt_idx" ON "ContentCreditDebit"("state", "expiresAt");
