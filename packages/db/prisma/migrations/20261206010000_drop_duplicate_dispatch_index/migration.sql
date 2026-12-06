-- "ExecutionDispatch_pending_epoch_due_idx" (20261031010000_serverless_execution) has the same columns and predicate;
-- the restore migration added this copy. One index serves the delivery cursor.
DROP INDEX IF EXISTS "ExecutionDispatch_pending_epoch_cursor_idx";
