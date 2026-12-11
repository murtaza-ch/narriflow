-- The clip selection editor pass takes the slot after the proposer windows
-- ("windowIndex" = "windowCount"). The constraint is the one from
-- 20261031010000_serverless_execution with one change: "windowIndex" <= "windowCount".
ALTER TABLE "ClipSelectionWindow" DROP CONSTRAINT "ClipSelectionWindow_bounds_check";
ALTER TABLE "ClipSelectionWindow" ADD CONSTRAINT "ClipSelectionWindow_bounds_check" CHECK (
  "generation" > 0 AND "workflowGeneration" > 0 AND "deploymentEpoch" > 0 AND "transcriptGeneration" > 0 AND "sourceRevision" > 0
  AND "windowCount" BETWEEN 1 AND 6 AND "windowIndex" >= 0 AND "windowIndex" <= "windowCount"
  AND "startSec" >= 0 AND "endSec" > "startSec" AND "endSec" < 'Infinity'::float8
  AND "inputHash" ~ '^[a-f0-9]{64}$' AND "selectionHash" ~ '^[a-f0-9]{64}$' AND "transcriptContentHash" ~ '^[a-f0-9]{64}$'
  AND "inputChecksumSha256" ~ '^[a-f0-9]{64}$' AND "inputByteLength" BETWEEN 1 AND 16777216 AND "estimatedTokens" > 0
  AND "inputStorageKey" LIKE ('projects/' || "projectId"::text || '/selection/%') AND "inputEtag" LIKE '"%"'
  AND (("sourceAudioId" IS NULL AND "sourceAudioBindingHash" IS NULL) OR ("sourceAudioId" IS NOT NULL AND "sourceAudioBindingHash" IS NOT NULL AND "sourceAudioBindingHash" ~ '^[a-f0-9]{64}$'))
  AND "maxAttempts" BETWEEN 1 AND 3 AND "attemptCount" BETWEEN 0 AND "maxAttempts"
  AND "operationDeadlineAt" >= "createdAt" AND ("retryAt" IS NULL OR "retryAt" <= "operationDeadlineAt")
  AND "status" IN ('queued','running','completed','failed','cancelled')
  AND ("status" <> 'queued' OR ("attemptToken" IS NULL AND "executorOwner" IS NULL AND "leaseExpiresAt" IS NULL))
  AND ("status" <> 'running' OR ("attemptToken" IS NOT NULL AND "executorOwner" IS NOT NULL AND "leaseExpiresAt" IS NOT NULL AND "leaseExpiresAt" <= "operationDeadlineAt"))
  AND ("status" <> 'completed' OR ("resultStorageKey" IS NOT NULL AND "resultStorageKey" LIKE 'execution/%' AND "resultEtag" IS NOT NULL AND "resultEtag" LIKE '"%"'
    AND "resultHash" IS NOT NULL AND "resultHash" ~ '^[a-f0-9]{64}$' AND "resultByteLength" IS NOT NULL AND "resultByteLength" BETWEEN 1 AND 1048576
    AND "tokensUsed" IS NOT NULL AND "tokensUsed" >= 0 AND "completedAt" IS NOT NULL))
);
