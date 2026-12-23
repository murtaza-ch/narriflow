# Last review: is this good enough to ship, and what is still wrong?

Narriflow turns one recording into six pieces a creator can publish: blog post, X thread, LinkedIn post, newsletter, show notes, quote cards. The owner's goal: "everything should have human taste and feel like it was written by a human", at low cost. A blind test has already chosen the models (GPT-6.1 Terra for the four written pieces; GPT-6 Luna for the editor, show notes and quotes), about $0.02 a set. Models, the editor-and-writers structure and the six formats are settled. Do not reopen them.

Read, in this order:
1. The drafts: `.scratch/repurpose/out/final/<video>.md`, 13 videos, as a reader would.
2. The transcripts for your assigned videos: `.scratch/repurpose/data/<video>.txt`, `[passage | time] speaker: words`. Machine-made: a label can hold two voices and names can be misheard. Quotes are printed with "um", doubled words and "you know" taken out on purpose.
3. The prompts, `packages/services/src/content-suite-prompts.ts`, and the checks in `content-suite-writer.ts` and `content-suite-recording.ts`, to find the cause of what you saw.

Do:
- Taste, all 13: which pieces would you publish as they are, which need a light edit, which would you refuse? Quote the words that decided it.
- Truth, your assigned videos: check every fact, name, number, quote, speaker and chapter time against the transcript. Report only errors you can prove, with the passage number. An error is `serious` when a reader would believe something false or click to the wrong place.
- Cause: for the few faults that repeat across videos, name the line in the prompt or code that allows it and give the smallest change that would fix it. The prompts are tested on real recordings; an added rule costs attention, so prefer changing or cutting a line to adding one. Say what should be cut.
- Verdict: ship, or not yet, and the one thing you would change first.

Do not call any model, start any subagent, run evals, or change any file except your review: `.scratch/repurpose/reviews/final-<you>.md`, under 900 words, with a table `video | format | as is / light edit / no | why` limited to the pieces that are not `as is`.

Final message: the file name and a five-line summary.
