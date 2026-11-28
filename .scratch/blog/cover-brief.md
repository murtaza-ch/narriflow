# Cover images for the blog

Three 16:9 covers that look like one family and like Narriflow, in the manner of the covers OpusClip and Vizard use on their blogs.

## What the references do (study them before generating)

Reference sheets: `/Users/murtaza/Documents/dev/narriflow/.scratch/blog/covers/reference/opus-sheet.jpg` and `vizard-sheet.jpg`, with the individual covers beside them (`opus-0.jpg` to `opus-5.jpg`, `vizard-0.jpg` to `vizard-6.jpg`). Also open https://www.opus.pro/blog and https://vizard.ai/blog.

- **OpusClip:** a bright off-white canvas, a large tight black sans headline, one accent-coloured word or number, and floating product pieces: a row of vertical phone-shaped clip cards with captions burned in, a small chart panel, soft drop shadows. Lots of empty space. It reads at thumbnail size.
- **Vizard:** a near-black canvas in the brand purple, a white headline on the left, and glassy 3D product panels (timeline, waveform, editor windows) floating on the right with a soft glow.
- **Both:** a short headline inside the image, product-interface objects rather than stock photos, one brand colour used with discipline, the same layout system on every cover.

## The Narriflow system

Take the structure from the references, not their colours or marks.

- **Canvas:** warm paper `#ECEBE7`, flat. A faint dot grid in `#D3D2CD` is allowed. No gradient backgrounds, no purple, no neon glow, no glass blur.
- **Ink:** `#0B0B0C` for the headline and dark objects.
- **One accent:** ultramarine `#4A5AF0` for a single highlighted word, a playhead, a selected card edge or a button. Caption yellow `#FFE45C` only inside captions on the clip cards (a highlighted word), never as a background.
- **Headline:** inside the image, left or top-left, large, tight, sentence case, in a refined serif close to Newsreader (a modern text serif with optical sizing, not a slab, not a script). Six words at most. Exactly the words given below, spelled exactly.
- **Objects:** floating Narriflow-style product pieces drawn with care: vertical 9:16 clip cards with rounded corners and bold word-by-word captions burned in near the lower third, a wide 16:9 source frame being cut into vertical clips, a thin editing timeline with a waveform and a blue playhead, a small score chip with a number. Dark graphite `#131315` panels on the paper canvas, soft realistic contact shadows under floating cards. Slight depth and overlap; a calm, composed arrangement, not a collage.
- **People:** the clip cards may show a person talking to camera (a podcaster with a microphone, a founder at a desk, a coach). Natural, believable, well lit, varied people. No celebrities, no real persons, no logos on clothing. The stills in `apps/web/public/landing/` (for example `source-podcast-wide.webp`, `moment-podcast-1.webp`, `story-founder.webp`) show the look of the footage the homepage already uses; match that look and you may pass them as reference images.
- **Feel:** editorial, premium, quiet, modern. The kind of cover a design-led software company ships. It must read at 400 px wide.
- **Never:** competitor logos or product screenshots, the Narriflow name set as a fake logo mark, watermarks, lorem ipsum, garbled or misspelled text, extra words beyond the headline and short caption words on cards, 3D clay or cartoon style, robots, brains, sparkles, generic "AI" imagery, stock-photo handshakes.

## The three covers

| Slug | Headline in the image | Scene |
|---|---|---|
| `introducing-narriflow` | Introducing Narriflow | A wide 16:9 source frame of a two-person podcast on the left edge of the object group, sliced into three vertical clip cards fanning to the right, each with a different bold caption style, a thin timeline with a blue playhead beneath. The whole journey from long video to clips in one glance. |
| `word-by-word-captions` | Captions people can read | Three vertical clip cards side by side showing the same speaker and the same spoken line in three caption styles, one word highlighted in yellow on each, the middle card slightly forward. Caption words on the cards are short real English words (for example "make", "it", "pop"). |
| `opusclip-vs-vizard` | OpusClip vs Vizard vs Narriflow | Three equal vertical clip cards in a row like lanes in a race, same footage in each, the third card marked with a thin ultramarine edge, with a small plain comparison table of three rows of short bars or dots beneath. No logos; the names appear only in the headline. |

## Output

- 16:9. Deliver each as `cover.jpg` at exactly 1600x900, JPEG, under 500 KB (resize and compress with `sips` or `ffmpeg`).
- Two candidates per cover (`cover-a.jpg`, `cover-b.jpg`) that differ in composition, then your pick copied to `cover.jpg`.
- Save under `/Users/murtaza/Documents/dev/narriflow/.scratch/blog/covers/<slug>/`. Keep the full-size originals beside them as `cover-a.png` and `cover-b.png`.
- Look at every image you generate. Regenerate if the headline is misspelled or has extra words, if any text is garbled, if hands or faces are malformed, if a gradient or purple crept in, or if the three covers do not look like one family (same canvas, same headline type and position, same object style).
- Make one contact sheet, `/Users/murtaza/Documents/dev/narriflow/.scratch/blog/covers/sheet.jpg`, with all six candidates labelled.
