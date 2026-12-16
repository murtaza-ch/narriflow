-- Renders no longer add stock video on their own, so no render has credits to keep.
-- Dropping the column also drops clip_render_stock_credits_bounded.
ALTER TABLE "ClipRender" DROP COLUMN "brollCredits";
