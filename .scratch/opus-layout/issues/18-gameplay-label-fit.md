# 18 - Gameplay label fits the portrait picker

**What to build:** Astra live review 01 defect 2: at 1440×900, Brand kit → Layout → 9:16, the last tile truncates "Gameplay"; OpusClip fits the full name. Make every layout name fit in the brand-kit picker and the Studio Layout menu (shared art in `apps/web/app/_components/layout-art.tsx`, picker in `apps/web/app/(app)/brand-kit/[id]/studio-layout.tsx`). Follow `.claude` memory UI taste (no borders, soft fills).

**Blocked by:** none

**Status:** done

## Comments

- Cause: the 9:16 picker tile was 56px with 12px labels that truncated. Measured in Chrome (Geist Sans medium, 12px): ScreenShare 72.4px, Gameplay 56.4px. OpusClip itself truncates ScreenShare; we show every name in full.
- Fix (layout, not copy): 9:16 tile 56px → 68px, label 12px → 11px (ScreenShare 66.4px), and `truncate` replaced by `whiteSpace: nowrap` so a label can never be clipped. Seven tiles + gaps = 536px, wraps below that. Other ratios only offer Fill/Fit, unchanged.
- Studio Layout menu: layout names are full-width text rows (never truncated); its Fit crop thumbs share the label (Original 40px in a 44px tile).
- Verification: new `studio-layout.test.tsx` asserts every name's measured width fits its tile for all ratios and the label does not truncate; biome clean; web typecheck passes; layout-art/profile-screen/studio-layout tests 42 pass. Not verified live in the signed-in app (no owner session): widths come from Chrome measurement.
