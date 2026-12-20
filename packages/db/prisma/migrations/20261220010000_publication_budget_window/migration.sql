-- Per-platform publishing budgets: one counter row per platform and scope,
-- taken by a conditional upsert before a publication claim is leased.
CREATE TABLE "PublicationBudgetWindow" (
    "platform" "SocialPlatform" NOT NULL,
    "scopeKey" VARCHAR(64) NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "used" INTEGER NOT NULL,

    CONSTRAINT "PublicationBudgetWindow_pkey" PRIMARY KEY ("platform","scopeKey"),
    CONSTRAINT "PublicationBudgetWindow_used_positive" CHECK ("used" >= 1)
);
