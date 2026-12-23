# Blind reading test: which drafts read as if a person wrote them, and which are true?

A video tool turns one recording into six pieces a creator can publish: a blog post, an X thread, a LinkedIn post, a newsletter email, show notes and quote cards. You are the human reader. Imagine you run the show or are the person in the video, and these came back from a writer you hired.

The drafts are in `.scratch/repurpose/blind/<video>.md`, nine videos. Under each format there are two or three versions, marked `<<< video / format / LETTER >>>`. Letters are shuffled separately for every format, so A in one place has nothing to do with A in another. The first four formats have three versions. Show notes and quote cards have two. Where the three-way comparison is for LinkedIn or the newsletter, one version may be a single piece written to serve both.

The transcripts are `.scratch/repurpose/data/<video>.txt`: `[passage | time] speaker: words`. They are machine-made, so a label can hold two voices and names can be misheard.

Rules of the test:
- Read only `blind/`, `data/*.txt` and this brief. Do not open anything else under `.scratch/repurpose` (`out/`, `reviews/`, prompts, scripts): it would tell you which version is which.
- Do not call any model or start any subagent. Read and judge yourself.
- Change no file except the two you are asked to write.

## Part 1: taste, all nine videos
For every video and format, read the versions as a reader would, then record:
- `rank`: letters from best to worst, by which you would rather publish under your own name. No ties.
- `human`: each letter, 1 to 5. 5 = I'd believe a good writer who was in the room wrote this. 3 = competent, but I'd suspect a machine. 1 = obviously a machine.
- `post`: each letter, one of `as_is`, `light_edit`, `no`.
- `why`: one sentence on what decided it, quoting a few words if that helps.
Judge the piece for its format and its language. Hindi, Urdu and Spanish pieces are judged as a native reader would. Length is not quality in either direction: ask whether the piece says what it needs to.

## Part 2: truth, your three videos
Your three videos are named in your task. For them, check every version of every format against the transcript: facts, names, numbers, who said or did what, order of events, times, quotations, and claims the show would seem to vouch for. Also flag anything a reader would be misled by because context was left out. For each error record the version, its words, the transcript passage number and words that prove it, and a severity: `serious` (someone is misquoted, a fact is wrong, a time points to the wrong place) or `minor`. Report only errors you can prove. If a version is clean, say so.

## What to write
1. `.scratch/repurpose/reviews/blind-<you>.json`, valid JSON:
```json
{ "taste": [ { "video": "en-altman-68m", "format": "blog_post", "rank": ["B","A","C"], "human": {"A":3,"B":4,"C":2}, "post": {"A":"light_edit","B":"as_is","C":"no"}, "why": "..." } ],
  "errors": [ { "video": "en-altman-68m", "format": "x_thread", "version": "A", "words": "...", "proof": "[162] ...", "severity": "serious" } ] }
```
`taste` must hold 54 entries (9 videos x 6 formats). Check that the file parses before you finish.
2. `.scratch/repurpose/reviews/blind-<you>.md`, under 700 words: which habits still give a machine away in the best versions (with quotes and video/format/letter), what the best pieces do that the others don't, and the three changes that would most improve the best versions.

Your final message: the file names and a three-line summary.
