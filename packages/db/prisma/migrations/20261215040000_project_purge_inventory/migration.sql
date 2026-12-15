-- When a purge had listed every key its Project holds. The Project row may be deleted only after that.
ALTER TABLE "Project" ADD COLUMN "purgeInventoryCompletedAt" TIMESTAMP(3);
