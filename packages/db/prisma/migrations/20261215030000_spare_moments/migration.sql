-- Good moments a detection run found past its Clip Limit, kept as prepared Clip rows until a person adds one.
CREATE TABLE "SpareMoment" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "workflowRunId" UUID NOT NULL,
    "rank" INTEGER NOT NULL,
    "clip" JSONB NOT NULL,

    CONSTRAINT "SpareMoment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SpareMoment_projectId_workflowRunId_rank_key" ON "SpareMoment"("projectId", "workflowRunId", "rank");

ALTER TABLE "SpareMoment" ADD CONSTRAINT "SpareMoment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
