-- A closed Workspace's erasure is finished (retention policy T5b): every key its rows and owner prefixes named is
-- confirmed deleted, those rows are gone, a fresh listing of every owner prefix is empty, and the subscription
-- will not renew. Set only by the daily closure inventory. An erasure is reported complete from this field.
ALTER TABLE "Workspace" ADD COLUMN "closureCompletedAt" TIMESTAMP(3);

-- Where a closed Workspace's owner-prefix listing stands. One maintenance step lists one page and moves this row
-- forward, so a step never walks more than one listing page; each daily run starts it from the first page again.
-- Driver state keyed by the Workspace ID, like a dispatch's subject, with no foreign key: a closed Workspace row stays.
CREATE TABLE "WorkspaceClosureListing" (
    "workspaceId" UUID NOT NULL,
    "runCutoff" TIMESTAMP(3) NOT NULL,
    "step" INTEGER NOT NULL,
    "checking" BOOLEAN NOT NULL,
    "prefixIndex" INTEGER NOT NULL,
    "continuationToken" TEXT,
    "clean" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkspaceClosureListing_pkey" PRIMARY KEY ("workspaceId")
);
