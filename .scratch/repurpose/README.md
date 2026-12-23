# Repurpose tab: tools and reviews

The prompts live in `packages/services/src/content-suite-prompts.ts`. These scripts run the app's own writer over the 13 test transcripts in `data/` (git-ignored, as are the drafts in `out/` and the blind-test sheets in `blind/`).

- `bun run prod.ts <name> <slug...>` writes sets to `out/<name>/` and prints cost and wait. Calls are cached by request, so an unchanged call is free. `TAG=x` forces fresh calls, `TYPES=show_notes` limits the formats, `MODEL_blog_post=gpt-6-luna/low` tries another model.
- `python3 leads.py <name>` shows which story each writer got. `python3 brief.py <name> <slug>` prints the editor's whole brief.
- `bun run cards.ts <name>` shows the name printed on each quote card and the speaker label behind it.
- `python3 chap.py <name> <slug>` puts each chapter title beside the words spoken there. `bun run pass.ts <slug> <from> <to>` prints passages.
- `python3 score.py` adds up the blind test in `reviews/blind-*.json`.

`reviews/` holds the prompt reviews, the blind test and the final reviews of 2026-12-24. The results are in `docs/ai-model-options.md`.
