-- Speech Cleanup Analysis: one row is the credit hold, the receipt and the
-- cached result of one AI speech cleanup subject. Its debits count toward the
-- Workspace's monthly credits beside ProcessingUsageReservation (settled rows,
-- and reserved rows until "expiresAt"). No foreign keys: deleting a clip,
-- Project or Workspace never refunds a settled debit.
CREATE TYPE "SpeechCleanupAnalysisState" AS ENUM ('reserved', 'settled', 'released');

CREATE TABLE "SpeechCleanupAnalysis" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "projectId" UUID,
  "clipId" UUID,
  "actorUserId" UUID,
  "subjectHash" CHAR(64) NOT NULL,
  "periodStart" TIMESTAMP(3) NOT NULL,
  "debitSeconds" INTEGER NOT NULL,
  "state" "SpeechCleanupAnalysisState" NOT NULL DEFAULT 'reserved',
  "attemptToken" UUID NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "resultJson" JSONB,
  "reason" TEXT,
  "modelVersion" TEXT,
  "contractVersion" INTEGER NOT NULL,
  "settledAt" TIMESTAMP(3),
  "releasedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SpeechCleanupAnalysis_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SpeechCleanupAnalysis_debitSeconds_whole_credits"
    CHECK ("debitSeconds" >= 0 AND "debitSeconds" % 60 = 0),
  CONSTRAINT "SpeechCleanupAnalysis_subjectHash_hex" CHECK ("subjectHash" ~ '^[0-9a-f]{64}$'),
  -- A settled row always carries its result; only a settled row does.
  CONSTRAINT "SpeechCleanupAnalysis_result_settled"
    CHECK (("state" = 'settled') = ("resultJson" IS NOT NULL))
);

CREATE UNIQUE INDEX "SpeechCleanupAnalysis_subjectHash_key" ON "SpeechCleanupAnalysis"("subjectHash");
CREATE INDEX "SpeechCleanupAnalysis_workspaceId_periodStart_state_idx" ON "SpeechCleanupAnalysis"("workspaceId", "periodStart", "state");
CREATE INDEX "SpeechCleanupAnalysis_state_expiresAt_idx" ON "SpeechCleanupAnalysis"("state", "expiresAt");
CREATE INDEX "SpeechCleanupAnalysis_clipId_idx" ON "SpeechCleanupAnalysis"("clipId");
