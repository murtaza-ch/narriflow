# 26 - A re-export never narrows stored evidence on a tie

**Source:** Fable's layout-application review, item 2 (owner approved 2026-12-05).

**The problem:** `shouldPublishLayoutEvidence` (`packages/services/src/clip-layout-evidence-choice.ts` ~43) publishes when `incomingRank >= storedRank`. Here is how that loses footage:
1. Trim 10–50 down to 20–30 and export. Both results fully cover the 20–30 window, so they tie, and the stored range 6–54 is replaced by 16–34.
2. Undo the trim. The restored ends are now "added after layouts were chosen".

Scene bounds can also move after an export for no reason the user caused.

**What must hold:**
- Publish when the incoming evidence covers the window strictly better.
- On an equal rank, publish only if the incoming source-time range contains the stored range and the source identity is the same. Otherwise keep what is stored.
- Failure handling is unchanged.
- `chooseRenderLayoutEvidence` is unchanged (the capsule already prefers the clip's evidence when it fully covers the window).

**Tests:**
- [x] The trim/export/un-trim sequence above, as a pure table:
  - wider stored + narrower incoming at full coverage → keep
  - narrower stored + wider incoming → publish
  - equal ranges → keep (no churn)
  - another source → publish
  - strictly better coverage → publish
- [x] Existing choice tests still pass.

**Scope:** `packages/services/src/clip-layout-evidence-choice.ts` and its test. If the comment block in ADR 0027 describes the rule, update it.

**Blocked by:** none

**Status:** done

## Comments

**Built (2026-12-05).** `shouldPublishLayoutEvidence` now compares ranks: strictly higher incoming rank publishes, lower keeps. On an equal rank it publishes only when the incoming range contains the stored range and is strictly wider on at least one side; equal ranges keep (no churn). Stored evidence of another source ranks 0, so any measured incoming covering the window still publishes over it. Failure handling and `chooseRenderLayoutEvidence` are unchanged. Tests: the trim/export/un-trim table (wider stored vs narrower incoming keeps, narrower vs wider publishes, one-sided widening publishes, overlap without containment keeps, equal keeps, another source publishes, strictly better coverage publishes even over a wider stored range). The old "equal coverage refreshes" test now expects keep. ADR 0027's "Publish by coverage" amendment states the tie rule.

**Deviations.** "Contains" is read as strictly wider, because the ticket also requires equal ranges to keep. A same-range re-analysis therefore no longer refreshes stored evidence.
