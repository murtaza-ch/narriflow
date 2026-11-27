# Judging brief: rank the blog drafts

Three anonymous drafts (A, B, C) exist for each of four blog posts. You rank them, and you mark the best passages so the editor can merge them. You do not rewrite anything.

## Files

- Drafts: `/Users/murtaza/Documents/dev/narriflow/.scratch/blog/blind2/<slug>/draft-A.mdx` (and B, C), each with a `.sources.md` listing its claims and their sources.
- The brief the writers followed: `/Users/murtaza/Documents/dev/narriflow/.scratch/blog/writing-brief-2.md`. Read it first; it defines the target query, intent, length, techniques and voice rules for each post.
- Product truth for spot checks: `apps/web/content/docs/**.mdx`, `packages/validators/src/pricing.ts`, `apps/web/app/(home)/_components/landing-data.ts` in `/Users/murtaza/Documents/dev/narriflow`. Competitor facts: `.scratch/blog/research/competitor-facts.md`.

Slugs: `youtube-video-to-shorts`, `clip-starts-mid-sentence`, `dubbing-vs-subtitles`, `schedule-podcast-clips`. Also penalise any mention of internal architecture (vendors or models behind features, hosting, databases, internal names, how a feature is implemented, work in progress) as a serious fault, and judge the SHOT markers: are they the visuals a reader would actually need?

## Score each draft 1 to 10 on

1. **Answers the query.** Does the opening paragraph answer the target query in 60 words or fewer, in words a searcher would use?
2. **Useful.** Would the reader finish knowing something they can act on? For the guide: is the craft advice specific and correct? For the comparison: can a buyer decide from it, and is it fair to the competitors?
3. **Accurate.** Spot-check at least five claims per draft against their cited source (open the file or URL). Any claim that is false, unsourced or stretched beyond its source is a serious fault; list each one.
4. **Human.** Does it read like a knowledgeable person wrote it? Penalise the voice-rule violations in the brief: banned words, em dashes, "it's not X, it's Y", rhythmic triples, restating conclusions, filler openers, bullet lists where prose would read better, generic marketing tone.
5. **Search and AI-answer craft.** Title and description length and wording, question headings that sound natural, self-contained 40 to 55 word answers under them, the table or steps where they belong, internal links with descriptive anchors, dated prices with sources, useful alt text and captions, a single fitting call to action. Penalise keyword stuffing.

Total = the sum of the five (out of 50).

## For each post, report

- A table of the three drafts with the five scores and the total, then your ranking.
- The best title and the best description among the three (quote them), or a better combination of their words.
- The best opening paragraph (say which draft).
- For each `h2` section the best version would have, which draft's version is strongest, quoted by its heading.
- Every factual error or unsourced claim you found, with draft letter, the quote, and what the source actually says.
- The three worst voice problems across all drafts, quoted.

Then one closing line: which draft you would publish as the base for each post if you could pick only one.

Write your report as your final message. Write nothing to the repository. Run no builds, tests or git commands.
