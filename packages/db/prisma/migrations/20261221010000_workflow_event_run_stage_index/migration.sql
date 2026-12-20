-- CreateIndex
CREATE INDEX "WorkflowEvent_projectId_workflowRunId_stage_seq_idx" ON "WorkflowEvent"("projectId", "workflowRunId", "stage", "seq");
