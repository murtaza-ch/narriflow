-- One row per render slot. A permit is free when it has no group, or its group is no longer
-- queued or running before its deadline, so nothing ever releases one.
CREATE TABLE "RenderPermit" (
  "slot" INTEGER NOT NULL,
  "groupId" UUID,
  CONSTRAINT "RenderPermit_pkey" PRIMARY KEY ("slot"),
  CONSTRAINT "RenderPermit_slot_check" CHECK ("slot" >= 1)
);
CREATE UNIQUE INDEX "RenderPermit_groupId_key" ON "RenderPermit" ("groupId");

-- Groups already admitted keep running and take the first permits.
INSERT INTO "RenderPermit" ("slot", "groupId")
SELECT row_number() OVER (ORDER BY g."operationDeadlineAt", g."id"), g."id"
FROM "RenderGroup" g
WHERE g."status" IN ('queued', 'running')
  AND g."operationDeadlineAt" > (clock_timestamp() AT TIME ZONE 'UTC');

-- The sweep adds or removes slots when RENDER_MAX_ADMITTED_GROUPS is not 20.
INSERT INTO "RenderPermit" ("slot") SELECT generate_series(1, 20) ON CONFLICT ("slot") DO NOTHING;

-- The head of every waiting run, read by each grant that finds a free permit.
CREATE INDEX "RenderGroup_capacity_waiters_idx"
  ON "RenderGroup" ("workflowRunId", "capacityWaitSince", "id")
  INCLUDE ("generation", "deploymentEpoch")
  WHERE "status" = 'queued' AND "operationDeadlineAt" IS NULL AND "capacityWaitSince" IS NOT NULL;
