-- The hourly product event forwarder keeps one row: the last ledger row it sent
-- to PostHog. The first run after deploy finds no row and starts one hour back,
-- as the fixed window did, then pages forward from the row it writes.
CREATE TABLE "ProductEventCursor" (
    "id" TEXT NOT NULL,
    "forwardedAt" TIMESTAMP(3) NOT NULL,
    "forwardedId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductEventCursor_pkey" PRIMARY KEY ("id")
);
