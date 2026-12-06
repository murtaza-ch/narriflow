-- Warnings about paid access that ended are one notice per Workspace, shared
-- Project deadline and milestone. The Project mail ledger cascades on Project
-- delete and is keyed by Project, so it cannot hold them.
CREATE TABLE "RetentionNoticeLedger" (
 id UUID PRIMARY KEY,"workspaceId" UUID NOT NULL REFERENCES "Workspace"(id) ON DELETE CASCADE,
 deadline TIMESTAMP(3) NOT NULL,milestone TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',
 "deploymentEpoch" INTEGER NOT NULL DEFAULT 1,generation INTEGER NOT NULL DEFAULT 1,"claimToken" UUID,
 "operationDeadlineAt" TIMESTAMP(3) NOT NULL DEFAULT ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + INTERVAL '23 hours'),
 "deliveryInputEncrypted" TEXT,"deliveryInputHash" TEXT,"deliveryContextFingerprint" TEXT,
 "submissionStartedAt" TIMESTAMP(3),"leaseExpiresAt" TIMESTAMP(3),"attemptCount" INTEGER NOT NULL DEFAULT 0,
 "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"failureCode" TEXT,"providerMessageId" TEXT,"sentAt" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMP(3) NOT NULL,
 UNIQUE("workspaceId",deadline,milestone),
 CONSTRAINT "RetentionNotice_execution_shape" CHECK (
  "deploymentEpoch">0 AND generation>0 AND "attemptCount" BETWEEN 0 AND 3
  AND status IN ('pending','claimed','sent','failed','skipped')
  AND milestone IN ('start','days_7','days_1')
  AND "operationDeadlineAt"="createdAt"+INTERVAL '23 hours'
  AND (("claimToken" IS NULL)=("leaseExpiresAt" IS NULL))
  AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt"<="operationDeadlineAt")
  AND (("deliveryInputEncrypted" IS NULL)=("deliveryInputHash" IS NULL))
  AND (("deliveryInputEncrypted" IS NULL)=("deliveryContextFingerprint" IS NULL))
  AND ("deliveryInputEncrypted" IS NULL OR octet_length("deliveryInputEncrypted")<=131072)
  AND ("deliveryInputHash" IS NULL OR "deliveryInputHash"~'^[a-f0-9]{64}$')
  AND ("deliveryContextFingerprint" IS NULL OR "deliveryContextFingerprint"~'^[a-f0-9]{64}$')
  AND ("submissionStartedAt" IS NULL OR "deliveryInputHash" IS NOT NULL)
 )
);
CREATE INDEX "RetentionNoticeLedger_recovery_cursor" ON "RetentionNoticeLedger"("deploymentEpoch","createdAt",id) WHERE status IN ('pending','claimed');
CREATE FUNCTION protect_retention_notice_input() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF ROW(NEW.id,NEW."workspaceId",NEW.deadline,NEW.milestone,NEW."createdAt",NEW."operationDeadlineAt") IS DISTINCT FROM ROW(OLD.id,OLD."workspaceId",OLD.deadline,OLD.milestone,OLD."createdAt",OLD."operationDeadlineAt")
 OR NEW.generation<OLD.generation OR NEW."attemptCount"<OLD."attemptCount"
 OR OLD."deliveryInputEncrypted" IS NOT NULL AND ROW(NEW."deliveryInputEncrypted",NEW."deliveryInputHash",NEW."deliveryContextFingerprint") IS DISTINCT FROM ROW(OLD."deliveryInputEncrypted",OLD."deliveryInputHash",OLD."deliveryContextFingerprint")
 THEN RAISE EXCEPTION 'retention notice input is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "RetentionNoticeLedger_immutable_input" BEFORE UPDATE ON "RetentionNoticeLedger" FOR EACH ROW EXECUTE FUNCTION protect_retention_notice_input();
CREATE INDEX "RetentionNoticeLedger_terminal_cursor" ON "RetentionNoticeLedger"("createdAt",id) WHERE status IN ('sent','failed','skipped');
