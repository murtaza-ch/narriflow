-- The hourly product event forwarder pages each ledger by its write time.
-- Upload handoff copies a Project's "createdAt" from its Upload Session's
-- opening, so Projects get a write time of their own. Existing rows take their
-- "createdAt", which no forwarder run will read again.
ALTER TABLE "Project" ADD COLUMN "insertedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "Project" SET "insertedAt" = "createdAt";
CREATE INDEX "Project_insertedAt_idx" ON "Project"("insertedAt");

-- One row holds the last ledger row sent to PostHog. It starts an hour before
-- this migration, so the first run covers the hour the fixed window would have,
-- and a failed or skipped first run cannot move that start.
CREATE TABLE "ProductEventCursor" (
    "id" TEXT NOT NULL,
    "forwardedAt" TIMESTAMP(3) NOT NULL,
    "forwardedId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductEventCursor_pkey" PRIMARY KEY ("id")
);

INSERT INTO "ProductEventCursor" ("id", "forwardedAt", "forwardedId", "updatedAt")
VALUES ('posthog', (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - INTERVAL '1 hour', '', CURRENT_TIMESTAMP AT TIME ZONE 'UTC');
