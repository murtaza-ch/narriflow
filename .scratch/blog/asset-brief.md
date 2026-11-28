# In-post images and loops for the three blog posts

The owner looked at the live blog and said the images and videos inside the posts are not good enough. Replace them with new assets that look modern, professional and cool, in the same family as the three covers you already made.

## The visual system (same as the covers)

Study the three covers first: `apps/web/public/blog/<slug>/cover.jpg`, and the cover brief `.scratch/blog/cover-brief.md`.

- Canvas: warm paper `#ECEBE7`, flat. A faint dot grid in `#D3D2CD` is allowed.
- Ink `#0B0B0C` for type and dark objects; graphite `#131315` for panels, phone frames and clip cards.
- One accent: ultramarine `#4A5AF0` for a selection, a playhead, a highlight ring or one marked element. Caption yellow `#FFE45C` only for the active word inside a caption.
- Objects float on the paper with short, soft contact shadows; rounded corners; generous margins; one calm composition per image; nothing cluttered.
- People on clip cards: natural, well lit, believable, varied; podcast or talk settings like the covers. Fictional people only. No logos on clothing, no celebrities.
- Never: gradients, purple, glows, glass blur, competitor logos, the Narriflow name as a fake logo, watermarks, lorem ipsum, garbled text, robots, sparkles, generic "AI" imagery, cartoons, clay.

## How to make each kind of asset

- **Stills (photographic or illustrative scenes):** use your image generator. The only text allowed inside a generated image is the short label or caption text the shot names, spelled exactly. Regenerate anything with garbled or extra text, malformed faces or hands, or off-palette colour.
- **Anything with exact words or numbers (captions on a clip, chart values, labels):** do not let the image model draw the text. Generate the background plate (the person, the room, the phone, the paper scene) with the image model, then set the text yourself in code: an HTML page with CSS rendered by headless Chrome, or SVG. That keeps every letter and number exact and crisp. Caption type: a heavy geometric or grotesk sans (for example Inter Tight, Archivo or Geist at 800 to 900 weight, white with a soft dark outline or shadow), active word in `#FFE45C`. Label type on paper: Geist or Inter, ink colour; headline-style labels may use Newsreader.
- **Loops (short videos):** one generated background plate per loop (no text in it), then animate the captions in code: an HTML/CSS animation captured frame by frame with headless Chrome at 30 fps, or ffmpeg `drawtext` over the plate. Add a very slow push-in on the plate (about 3 percent over the loop) so it feels like footage. Loops last 3 to 5 seconds and loop seamlessly (the last frame leads back into the first).
- Headless Chrome: `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --user-data-dir=<temp dir> --no-first-run --hide-scrollbars --window-size=W,H --virtual-time-budget=5000 --screenshot=<out.png> <file url>`. Write your HTML, render scripts and frames in a temporary directory outside the repository.

## Output rules

- Stills inside a post: 16:9 at 1600x900, `.webp`, under 400 KB each.
- Portrait stills and loops: 4:5 at 1080x1350.
- Loops: H.264 `.mp4`, `yuv420p`, `-movflags +faststart`, no audio track, 30 fps, under 2 MB each, plus a poster `.webp` (1080x1350, under 200 KB) taken from a frame where the caption is fully readable.
- Write the finished files straight into `apps/web/public/blog/<slug>/` with the exact file names below. Do not delete or overwrite any existing file there; the editor removes the old ones.
- Make a contact sheet of every new asset, labelled with its file name: `.scratch/blog/asset-sheet.jpg` (for loops use the poster).
- Look at every asset at full size and at 340 px wide (the width the post shows portrait media at). It must read clearly at 340 px.

## The shots

Each shot says where it goes in the post, what the reader should learn from it, and exactly what is in it.

### Post 1: `introducing-narriflow` (what Narriflow does and costs)

**I1 `how-it-works.webp`** (still, 16:9). Goes right after the opening paragraph. The reader learns the whole product in one glance: long video in, scored captioned clips out, posted on a schedule.
Left third: a wide 16:9 graphite video frame of a two-person podcast (same look as the intro cover), with a thin timeline under it showing a waveform; three short stretches of the waveform are highlighted in ultramarine. Centre: those three stretches lift up and become three vertical 9:16 clip cards, slightly fanned, each with a bold word-by-word caption on it ("this", "changed", "everything" in white with one yellow word each; set in code) and a small round score chip in the top corner reading 92, 87 and 81 (set in code). Right third: a small graphite phone showing one of the clips with a simple calendar card beside it with three marked days. Thin ink arrows, hand-drawn feel but precise, connect left to centre to right. No other text.

**I2 `clip-review.webp`** (still, 16:9). Goes in "What makes a moment worth clipping?". The reader learns that every suggested clip comes with a score and sub-scores to decide what to watch first.
A clean, believable product-style panel on the paper canvas (an illustration, not a screenshot): a graphite card list of four suggested clips, each row with a small 9:16 thumbnail of a speaker, a title line, a duration ("0:42", "0:58", "0:37", "1:05"), a large score number (92, 87, 81, 74), and three thin horizontal sub-score bars labelled Hook, Story, Pacing. The top row is selected with an ultramarine ring. All text and numbers set in code over a plain generated or drawn panel. Calm, lots of air.

**I3 `captions-loop.mp4` + `captions-loop.webp`** (loop, 4:5). Replaces the Marker clip in step 3. The reader sees word-by-word captions working.
Plate: a woman at a podcast microphone in a warm, dark room, chest-up, looking slightly off camera, natural light, shallow depth of field. Caption in the lower third, two short lines: "you only need" / "one good answer". Words appear one by one in time with an imagined natural speech rhythm (about 0.3 s apart, a slightly longer pause before "one"), the active word turns `#FFE45C` and scales up 8 percent, then settles white. After the last word, hold 1 s, then the caption clears and the loop restarts.

**I4 `studio.webp`** (still, 16:9). Goes in step 3 ("Finish the version people will see"), above the loop. The reader learns what editing looks like: a vertical preview, a timeline, a choice of caption styles.
An illustrated editor layout on paper: centre a graphite 9:16 phone preview of a speaker with a bold caption; below it a thin timeline with clip, caption and music tracks as rounded bars and an ultramarine playhead; on the left a column of five small caption-style swatches (each a tiny dark tile showing one word in a different caption treatment: bold white, yellow highlight, tiled, outlined, italic serif), the second swatch selected with an ultramarine ring. Text in swatches set in code. No real UI chrome, no menus, no logos.

### Post 2: `word-by-word-captions` (how to make captions people can read)

**C1 `line-breaks.webp`** (still, 16:9). Goes in "How many words should a caption show at once?". The reader learns that one short phrase per screen reads better than a crammed sentence.
Two graphite 9:16 phones side by side on paper, same speaker plate in both (a man in a kitchen, chest-up, warm light). Left phone: the whole sentence "Leave the dough in the fridge until tomorrow morning" crammed into three small lines, hard to read. Right phone: only "in the fridge" in one large bold line with "fridge" in yellow. Small ink labels under the phones: "One crammed sentence" and "One phrase at a time". All text set in code.

**C2 `highlight.mp4` + `highlight.webp`** and **C2b `reveal.mp4` + `reveal.webp`** (two loops, 4:5, used side by side). Replace the Hollow/Cutout comparison in "Should one word pop up or should the whole line stay?". The reader sees the difference between moving a highlight through a visible line and revealing one word at a time.
Same plate for both: a man speaking to camera in a bright studio with a plant behind him. Line: "I said fifteen, not fifty". In `highlight`, the whole line is visible from the first frame in white and the yellow highlight moves word by word. In `reveal`, words appear one at a time and nothing shows before it is spoken; "fifty" lands last with a small pop. Same timing in both (about 0.35 s per word), hold 1 s at the end, loop.

**C3 `safe-zone.webp`** (still, 16:9). Goes in "Where should captions sit on a vertical video?". The reader learns where the app's buttons and text sit and where captions are safe.
On paper, one large graphite 9:16 phone, a speaker plate on it (a coach in a gym, chest-up). Over the video, a generic short-video app interface drawn as simple white glyphs: a right-hand column of four round icon buttons (heart, comment bubble, share arrow, bookmark), and a bottom strip with a round avatar, a username line and two description lines drawn as grey bars (no real platform branding). A soft translucent ultramarine band marks the safe caption area in the lower middle, above the description strip and left of the button column, with the caption "keep it right here" inside it. Beside the phone, two thin ink leader lines with small labels: "App buttons" and "Safe caption area". Text set in code.

**C4 `contrast.webp`** (still, 16:9). Replaces the Editorial clip in "How do you keep animated captions readable?". The reader learns to judge contrast on the worst frame and fix it with a backing.
Two graphite 9:16 phones side by side. Both show the same bright frame: a person in a white shirt in front of a sunny white wall. Left: a thin white caption "check the worst frame" that nearly disappears into the background. Right: the same caption in a heavier weight on a dark rounded backing box, clearly readable. Small ink labels under them: "White on white" and "With a backing". Text set in code.

**C5 `timing.webp`** (still, 16:9). Replaces the Lyrics clip in "How do I make the highlights land on time?". The reader learns that highlights follow the speaker's delivery, pauses included.
A clean diagram on paper: a long ink waveform across the width; above it four word blocks "It", "took", "all", "winter" positioned exactly over their bursts in the waveform, with a visible gap (marked "pause") between "took" and "all"; an ultramarine playhead line at the start of "winter", and that block filled yellow. A thin time ruler below with ticks at 0.0 s, 0.5 s, 1.0 s, 1.5 s, 2.0 s. Built in SVG/HTML so every word and number is exact.

**C6 `tiles.mp4` + `tiles.webp`** and **C6b `stack.mp4` + `stack.webp`** (two loops, 4:5, side by side). Replace the Cutout/Marker comparison in the last style section. The reader sees two treatments of the same phrase and how the small word "it" behaves in each.
Plate: two different speakers, one per loop (a woman in a lavender knit in a bright room; a woman at a microphone in a dark room). Phrase: "make it pop". In `tiles`, each word drops onto its own tilted rounded tile (black tiles with white type, "it" on a pink `#FF6FA8` tile) one at a time. In `stack`, "make it" appears small and white on one line, then "pop" lands large below in yellow with a short hand-drawn white underline that draws itself. Hold, loop.

### Post 3: `opusclip-vs-vizard` (comparison)

**V1 `footage-math.webp`** (still, 16:9). Goes in "How much footage does a paid plan cover?". The reader learns that equal monthly minutes can hide one recording that is too long for a plan.
A clean chart in SVG/HTML on paper: two horizontal bars of identical total length, each labelled "180 minutes". Top bar: four equal graphite segments labelled "45 min" each. Bottom bar: one long graphite segment labelled "3 hours". A vertical ultramarine dashed line crosses both bars at the 120-minute mark, labelled "2-hour limit per recording"; the part of the bottom bar beyond it is hatched. No product names. Exact numbers.

**V2 `test-setup.webp`** (still, 16:9). Goes at the top of "How to compare the cuts on your own footage". The reader learns the fair test: one episode, three tools, judged the same way.
Left: one wide graphite 16:9 frame of a two-person podcast. Three thin ink arrows lead right to three identical lanes, each a vertical 9:16 clip card of the same moment labelled only "Tool A", "Tool B", "Tool C" (no logos, no product names). Under the lanes, a small paper checklist card with three ink checkboxes: "Opens with context", "Captions match the audio", "Ends on the point". Labels set in code.

**V3 `short-words.mp4` + `short-words.webp`** (loop, 4:5). Replaces the Trace clip at the end of that section. The reader sees why short words need care.
Plate: a man at a microphone in a dark home studio, chest-up. Caption, two lines: "most rules are" / "just fear". Words appear in rhythm; "just" stays fully readable in white while "fear" lands large in yellow beneath it. Hold 1 s, loop.

## Report

Final message: the list of files written with pixel size and file size, the prompt you used for each generated plate, any shot you changed from this brief and why, and the contact sheet path.
