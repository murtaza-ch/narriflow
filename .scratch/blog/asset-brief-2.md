# In-post images and loops for posts 4 to 7

Same job as `.scratch/blog/asset-brief.md`: read it first and follow its visual system, its "How to make each kind of asset" rules (image model for people and scenes only; every caption, label, number and UI text set in code), its output rules, and the lesson from the revision round: the subject fills about 90 percent of a 16:9 frame, labels are at least 30 px tall at 1600 wide, caption words on clip cards at least 40 px, and everything must read at 720 px wide (stills) or 340 px wide (portrait loops). Match the look of the posts' covers: `apps/web/public/blog/{youtube-video-to-shorts,clip-starts-mid-sentence,dubbing-vs-subtitles,schedule-podcast-clips}/cover.jpg`.

Read each post in `.scratch/blog/final2/<slug>.mdx` before making its shots, so each image shows the exact example the text uses. Write files into `apps/web/public/blog/<slug>/` with these names. Stills: 1600x900 `.webp` under 400 KB. Loop: 1080x1350 H.264 `.mp4` (yuv420p, faststart, no audio, 30 fps, 3 to 5 s, seamless) under 2 MB, plus a 1080x1350 `.webp` poster under 200 KB.

Illustrations of Narriflow screens are illustrations, not screenshots: draw a clean, simplified version that matches the labels the post uses (for example "Edit clip length", "Queue", "Proposed posts") and nothing else. No real UI chrome, no logos, no competitor or platform branding (draw generic app buttons, not YouTube's or TikTok's).

## `youtube-video-to-shorts`

1. **`moments.webp`** (still). Teaches: choose clips by the question each one answers. A wide graphite video frame of a mechanic at a bicycle workbench (stand, wheel, chain), a timeline under it with two spans marked in ultramarine; each span lifts into its own vertical 9:16 card. Card one: close-up of the chain with the caption "spot the stiff link"; card two: a hand wiping the chain with "wipe off the extra lube". Short labels under the cards: "Short 1", "Short 2".
2. **`crop.webp`** (still). Teaches: frame the thing the viewer is supposed to watch. Two tall phones from the same workbench shot. Left: the mechanic's face centred, chain out of frame, small label "Face centred". Right: the chain link and the hand turning the pedal filling the frame, label "Action in frame", thin ultramarine ring on the right phone.
3. **`stiff-link.mp4` + `stiff-link.webp`** (loop 4:5). Teaches: keep the instruction readable while leaving the subject visible. Plate: close-up of a mechanic's hand turning a bicycle pedal, the chain moving, a finger pointing at one link, workshop light. Caption placed in the upper third, clear of the hands: "watch this link" with "link" in yellow, words appearing in rhythm, hold, loop.

## `clip-starts-mid-sentence`

4. **`transcript-fix.webp`** (still, diagram). Teaches: check what the cut lost at both ends. A clean transcript card on paper with three lines of dialogue exactly as in the post: Host: "Which orders do you roast on Fridays?" / Guest: "Only the subscriptions. They ship Monday, so we give the beans the weekend to rest." / Host: "For café orders, we use a different schedule." Draw the original cut as a grey bracket from "Only the subscriptions" to "so", and the repaired cut as an ultramarine bracket from the host's question to "rest". Small labels: "Original cut", "Fixed cut".
5. **`edit-length.webp`** (still, illustration). Teaches: move the edge in the transcript and preview the repaired cut. A simplified graphite window titled "Edit clip length": left, a vertical video preview of a guest at a microphone; right, the transcript with the selection highlighted and the start handle dragged back to the host's question (ultramarine), a small readout "+4.0s" and a "Save" button. No other controls.

## `dubbing-vs-subtitles`

6. **`read-or-hear.webp`** (still). Teaches: subtitles change what viewers read, while a dub changes what they hear. Two tall phones with the same cook folding egg whites with a spatula over a bowl. Left: the subtitle "Incorpora las claras con movimientos envolventes" at the bottom (two lines), small label "Subtitles: original voice". Right: no subtitle, a small round speaker badge reading "ES", label "Dub: Spanish voice". 
7. **`timing.webp`** (still, diagram). Teaches: time translated text or audio to the action it explains. Two horizontal timelines stacked, each a row of four video frames (spatula entering the bowl, folding, lifting, a new shot of the oven). Under each, a bar for the translated line. Top: the bar sits under the folding frames, marked with an ultramarine check and label "Lands with the action". Bottom: the bar starts under the oven frame, label "Arrives after the shot changes".

## `schedule-podcast-clips`

8. **`week-plan.webp`** (still). Teaches: give each post a different job before assigning a slot. Left: a wide graphite frame of a bookstore owner being interviewed among shelves, with a waveform bar beneath and three marked moments. Right: a week calendar card (Mon to Fri) with three clip cards on Monday, Wednesday and Friday, each with its short title exactly: "Why we send books back", "The order that went wrong", "When to reorder", and a tiny destination tag under each: "Shorts", "Reels", "LinkedIn" (plain text tags, no logos).
9. **`slots.webp`** (still, diagram). Teaches: recurring slots belong to each account and skip occupied times. Two rows labelled "Account A" and "Account B", each a Mon to Fri strip with its own slot times (A: Mon 10:00, Wed 12:00, Fri 09:00; B: Tue 11:00, Thu 11:00). In Account A, Wednesday's slot is already filled by a grey post marked "Booked"; a new ultramarine clip card has an arrow skipping Wednesday and landing on Friday 09:00, label "Next free slot".

## Report

Final message: every file written with pixel size and file size, the prompt used for each generated plate, any change from this brief and why, and a contact sheet at `.scratch/blog/asset-sheet-2.jpg`.
