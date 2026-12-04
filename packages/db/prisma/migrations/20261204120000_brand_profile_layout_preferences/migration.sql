-- The brand kit's Layout section: which layouts AI may use per output ratio
-- and the Fit crop ratio (`layoutPreferencesSchema`). Null reads as the
-- defaults, so existing profiles need no backfill. Frozen profile snapshots
-- without `layout` parse as the defaults too.
ALTER TABLE "BrandProfile" ADD COLUMN "layoutPreferences" JSONB;
