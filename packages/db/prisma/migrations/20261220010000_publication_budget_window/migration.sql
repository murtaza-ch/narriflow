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

-- Time an attempt waited on a spent budget; the retry elapsed cap leaves it out.
ALTER TABLE "SocialPublicationAttempt" ADD COLUMN "budgetWaitMs" INTEGER NOT NULL DEFAULT 0,
    ADD CONSTRAINT "SocialPublicationAttempt_budgetWaitMs_nonnegative" CHECK ("budgetWaitMs" >= 0);
