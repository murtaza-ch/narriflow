-- A preparation keeps the exact input it was admitted with. Layout evidence
-- depends only on source, analysed range and engine, so a clip edit made while
-- the preparation runs must not strand its result; completion authority reads
-- this instead of rebuilding the input from the (now edited) live clip. It is
-- written on create only, which the immutable-input trigger (UPDATE only) permits.
-- Rows admitted before this column exist keep NULL and behave as before.
ALTER TABLE "ClipPreparation" ADD COLUMN "input" JSONB;
