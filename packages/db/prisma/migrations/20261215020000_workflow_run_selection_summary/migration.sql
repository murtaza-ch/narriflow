-- What a detection run delivered, written in the transaction that writes its clips. Existing runs have none.
ALTER TABLE "WorkflowRun" ADD COLUMN "selectionSummary" JSONB;
