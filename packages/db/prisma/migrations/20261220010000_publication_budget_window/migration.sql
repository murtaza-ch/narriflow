-- Per-platform publishing budgets: one counter row per platform and scope,
-- taken by a conditional upsert before a publication claim is leased.
-- scopeKey is a SHA-256 of the provider account ID, or 'application'.
CREATE TABLE "PublicationBudgetWindow" (
    "platform" "SocialPlatform" NOT NULL,
    "scopeKey" VARCHAR(64) NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "used" INTEGER NOT NULL,

    CONSTRAINT "PublicationBudgetWindow_pkey" PRIMARY KEY ("platform","scopeKey"),
    CONSTRAINT "PublicationBudgetWindow_used_positive" CHECK ("used" >= 1)
);

-- One budget unit per attempt. budgetTakenAt marks the unit; budgetDeferredSince
-- is an unsettled wait; budgetWaitMs holds only settled, elapsed waits, which
-- the retry elapsed cap leaves out.
ALTER TABLE "SocialPublicationAttempt" ADD COLUMN "budgetWaitMs" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "budgetTakenAt" TIMESTAMPTZ(3),
    ADD COLUMN "budgetDeferredSince" TIMESTAMPTZ(3),
    ADD CONSTRAINT "SocialPublicationAttempt_budgetWaitMs_nonnegative" CHECK ("budgetWaitMs" >= 0),
    ADD CONSTRAINT "SocialPublicationAttempt_budget_wait_settled" CHECK ("budgetTakenAt" IS NULL OR "budgetDeferredSince" IS NULL);
