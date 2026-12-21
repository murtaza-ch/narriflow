# Landing page (`/`)

The page plan and its copy live in `.scratch/landing-v6/PAGE-V4.md`. This file maps the code.
`app/(home)/page.tsx` reads catalog facts on the server and hands every section plain props.

## Page order

| Section | Anchor | Code |
|---|---|---|
| Nav | | `nav.tsx` (links from `routes.ts`; marks the section being read) |
| Hero: centred headline in a slow ring of clips | `#hero` | `orbit/` |
| Facts strip | | `sections/facts.tsx` |
| Features: three columns (steps that scroll, a sticky frame with the typed bar, sticky copy); the cut into five clips once per visit | `#features` (`#clips`, `#captions`, `#reframe`, `#cleanup`, `#publish` scroll to one step) | `hero/features-section.tsx` (+ `stage.tsx`, `wall.tsx`, `features/`) |
| Caption styles: a tilted, full-bleed plane of 20 burned-in clips of every shape, rows drifting sideways | `#styles` | `sections/styles.tsx` (+ `styles-gallery.tsx`, `gallery-tiles.ts`) |
| How it works: three cards, each with its number, text and a small visual that plays once | | `sections/how.tsx` (+ `how-visuals.tsx`) |
| Studio: soft step tabs with a line saying what each step does, the working editor the script drives, four cards under it | `#editor` | `sections/editor.tsx` + `studio/` (cards' art in `sections/editor-art/`) |
| Also in the box | | `sections/more-grid.tsx` |
| Who it's for: four tabs over one frame, each with what that audience starts from and its finished clips | | `sections/use-cases.tsx` (+ `use-case-cards.tsx`) |
| Works with your tools | `#automation` | `sections/tools.tsx` (+ `tools-demos.tsx`, `tools-data.ts`) |
| Pricing | `#pricing` | `pricing.tsx` + `pricing-plans.tsx` |
| Questions | `#faq` | `faq.tsx` + `faq-list.tsx` |
| Footer: giant lockup with a pointer-lit gradient, the card (start with a link, link columns, legal) | | `footer.tsx` (+ `footer-wordmark.tsx`, `footer-links.tsx`, `footer-dots.tsx`, `footer-shapes.ts`) |
| Hidden ending: opens once on overscroll at the bottom (or Tab / End there): waveform collapse, coin, "Start for free", card ribbon | | `finale/` (`finale.tsx`, `ribbon.tsx`, `cards.ts`) |

## Shared files

```
tokens.css      colours, radii, motion, type and button classes, scoped to .lp
shell.tsx       page root: page pause state, the shared link-field URL, data-motion, the [data-reveal] observer
section-kit.*   Section, SectionHeader, Frame, FeatureText, ArrowLink: the look of every section below Features;
                `lk-frame--lit` is the card with a corner light and grain (`public/landing/v6/grain.png`)
rise.*          Rise (masked heading rise) and Lift (soft frame rise) for the lower sections
routes.ts       every destination on the page; NAV_LINKS, FOOTER_GROUPS, LEGAL_LINKS
link-field.tsx  LinkField, StartLink, SignInLink, UploadLink (sign-up routing as the app expects)
mesh-gradient.* MeshGradient (WebGL colour field) and Grain, used by the footer lockup and the ending
prepare.ts      server only (page.tsx): classicStyles, sampleCues, planTags, exportFacts, landingPlans
types.ts        the plain prop types those return
sample.ts       the sample episode and its three cuts
caption/        ProductCaptionLazy: the product's own caption painter, any preset
demo/           the demo kit (below)
```

Client components never import `@narriflow/validators`, `@narriflow/composition-plan` or `prepare.ts`
(type-only imports are fine).

## Rules every section follows

- Body copy 16 to 20 px; nothing under 14 px except timecodes and code. No borders: separate with tone and space.
- Demos sit in a `Frame`. Headings rise into a mask and frames lift softly as they enter (`rise.tsx`, or the
  section's own equivalent), on the Shell's one observer. Without JavaScript, when paused and under reduced
  motion everything is shown.
- Every clip is real moving footage (`public/landing/v6/*.mp4` with `.webp` posters; sources and licences in
  `.scratch/landing-v6/footage/README.md`). Captions on footage come from `ProductCaptionLazy`.
- Check at 1440×900, 1920×1200 and 390×844.

## Features section (`hero/`)

- Desktop (900 px and wider, with or without reduced motion, `data-mode="scroll"`): the header, then three columns
  divided by hairlines (27 / 46 / 27, shifting toward the centre below 1500 px). The left column's five step blocks
  are one screen tall each and scroll normally, with a 0.85-screen tail after the last so Publish stays pinned for a
  while. The centre (`.hs__pin`: frame and typed bar) and the right column (copy) are CSS `position: sticky` for the
  whole run, never a ScrollTrigger pin, so as the section arrives everything is already in place. Lenis (smooth
  scrolling for the whole page) is created here on desktop with motion.
- The scroll drives the scenes; no hand-off plays on a timer. The layout gives one number on every scroll (and once at
  mount), the scene position `x` (0 Find … 4 Publish): each step after the first adds 0 to 1 as its heading's top
  travels from 1.05 to 0.55 of the viewport's height (`STEP_FROM`, `STEP_TO`), so a change takes about half a screen
  of scroll and a scene rests for the other half. Everything in a hand-off is a function of `x`, the same in both
  directions, and it stops where the scroll stops: the five clips (`driveDeck` in `features/slot-pose.ts`), each
  scene's panels (the scene's own listener on the `at` signal, `fadeTo`), Find's text and the right column's copy
  (`stage` in `features-section.tsx`). The current step is `x` rounded. A nav link that jumps several steps scrolls
  through the scenes between.
- A resting scene's demo follows the scroll too (owner, 2026-12-02: "this should be on scroll not auto play"). Each
  scene gets a second number, its demo progress (`demo`, 0 to 1), which runs as the step's heading top travels from
  0.5 to 0.12 of the viewport's height (`DEMO_FROM`, `DEMO_TO`; the last step uses the section's tail), inside its
  rest. Everything the scripts do in blocks mode is a function of it on desktop, forwards and backwards: Find's clips
  slide from timeline order into score order; Caption's cursor picks three styles while the list scrolls; Reframe's
  cursor picks Stacked and the result changes to it; Clean up's rows apply and the timeline closes; Publish's posts
  travel to their days one by one, then the calendar widens. A scene the visitor has clicked in is theirs: its demo
  stops following the scroll. Only footage and caption playback, Clean up's playhead and the bar's typing (22 ms a
  character) run on a clock. Reduced motion or a paused page shows each demo finished.
- One clip carries the story. Within a change the order is always: the leaving scene's text and panels fade out first;
  the best clip travels from its place in the leaving scene to its place in the arriving one (`FLIGHT` in
  `motion.ts`; each composed scene names its place with `setPlace`) while, out of Find, the other four tuck under it
  and fade; the arriving panels fade in at their final place once the clip is clear of them, so it never crosses
  readable panels. Captions grows the clip into the preview; Reframe brings its result up under the clip once the
  clip stands on it and the clip then fades off it (`GIVE_WAY`; the result starts on the clip's own shot, see
  `Align` in `reframe.tsx`); Clean up brings it to the editor's clip box; Publish's cards fan out of it as it gives
  way (`TO_QUEUE`, `fan` in `publish.tsx`, its own post in front) and gather back into it when the scroll returns
  (the demo is back at its start by then; after a visitor's changes the clip travels to and from its own post in the
  calendar instead, `TO_POST`). The four show again only in Find's row and as Publish's queue.
- Per-frame cost: a scroll event reads the layout once (headings, the scenes' places, the row) and then writes inline
  styles on a handful of elements. Do not drive scenes from a custom property on the pin or the columns: it restyles
  the whole stage every frame (measured: about 7 ms a frame and dropped frames, against under 2 ms now).
- The Captions and Reframe layers and the Clean up and Publish scenes mount ahead of their step (when the page is
  idle) and stay mounted, hidden, so the clip always has a place to travel to and a change never waits for a render.
- The wall (`wall.tsx`) is laid out at its own size and scaled onto the Find the clips row (`CLIPS_ROW`) of the
  frame, measured from the layout, never from a scroll event; text under the clips sizes on `--hs-fw` (the frame's
  width). Scrolling down into the section plays the cut once per visit (`playIntro`); arriving any other way
  (anchor, restored scroll, a jump) shows the finished wall (`finishIntro`). `data-formed` on the pin marks the formed
  wall; the Find the clips board and cards wait for it.
- Reduced motion keeps the columns: steps change without movement, the bar shows its text complete, scenes jump to
  their end states, no Lenis.
- Under 900 px (`data-mode="tabs"`): no sticky columns and no wall; each step is a block (tag, heading, copy, then its
  own frame with the bar under it). The Find the clips block draws the five clips itself.

## Caption styles gallery (`sections/styles-gallery.tsx`)

- `gallery-tiles.ts` is the one source of truth for the 20 tiles (preset, aspect, cues, alt text, stock source, start, dissolve, crop focus) and states the footage licences (Pexels, Mixkit). `apps/media/scripts/landing-gallery-render.ts` renders them to `public/landing/v6/gallery/<id>.mp4` + `.webp`: the Scene Style's ASS from `sceneDemo`, burned by ffmpeg `ass` with the product's fonts, so the page runs no caption painter. It prints the size table and fails over budget (average clip 120 KB, any clip 220 KB, poster 18 KB, all clips 2.5 MB). Each clip loops without a visible seam: `start` and `dissolve` come from `landing-gallery-seams.ts` (`--write` stores them), which scans the source's usable window for the start whose footage one loop later (3.5 s) looks most like the footage at the start, then the footage is cut `dissolve` longer than the loop and its tail dissolved into its head (4 to 12 frames, or a plain cut when the match is near-perfect; a source with no good match in its window is replaced, `--screen` ranks every source). The encode is forced to 24 fps constant, so every clip is exactly 3.5 s and 84 frames (checked), and, the captions are laid out over two periods and the clip is cut one period long from a settled caption, so frame 0 is a caption at rest and the last frame flows into it; the poster is frame 0 of the encoded MP4 and the render fails if no caption is drawn there. Each cue must read as a whole thought alone, because a poster shows one. `captionY`, `captionX`, `captionScale` and `zoom` in the tile data keep captions off mouths and legible at phone size.
- Three main rows (7, 7, 6, shapes mixed) hold all 20 tiles; on desktop one filler row above and below repeats them (posters only, `aria-hidden`, gone under 700 px). Each row is `COPIES` stacked sets, each with its own transform computed from the row's one continuous offset (`place`), so a copy only jumps while wholly outside the row and the copies on screen keep their video elements and times. A row must stay narrower than `(COPIES - 1)` sets (true up to about 3800 px windows).
- Server-rendered: every tile is a `<figure>` with a lazy poster `<img>` (width and height set) and the style name as `<figcaption>`. Loading and playing are separate, with separate lifetimes: from mount (unless reduced motion) a video is created (src set, buffering, not playing) for a tile within 600 px of the viewport and removed only beyond 1200 px, whether or not the gallery is running; playback is switched on only while it runs, and then a video plays only while its tile is actually on screen (a third observer, no margin), so an offscreen tile never decodes (rows are clipped, so the 600 px margin only reaches vertically; a tile entering from the side loads as it appears, under the edge fade). Labels (the style name) show on the main rows' tiles on every device, a little quieter on pointer devices; the filler rows carry none. The stage shows 0.35 of a tile height of each filler row above and below. Without JavaScript the posters show in the tilted plane.
- Motion is one rAF writing `transform` on the row tracks: base drift per row, a boost from page scroll speed, mouse and pen drag with inertia (touch keeps native vertical scroll). It runs only while the section is in view, the tab is visible and the page is not paused; reduced motion leaves the posters still. The spotlight is one overlay that follows the pointer, never a filter on a tile.

## Motion and pause

- `usePageMotion()` is the page-wide pause state (the page has no control for it today). Shell sets `data-motion` on `.lp` to `on`, `paused` or
  `reduced`. Every infinite CSS animation carries `lp-loop`, which runs only while it is `on`.
- `[data-reveal]` (+ `style="--i: n"` for a 60 ms stagger) starts hidden only once motion is `on`.
- Link fields share one URL (`useLinkUrl()`); never prefill it with the sample link.

## Demo kit (`demo/`)

Import from `"../demo"`. Contracts are on each export; the main pieces:

- `useDemo({ script, reset, finalState, loop, loopDelay, active, amount, media })` runs a scripted sequence on a
  clock that pauses offscreen, on hidden tabs, while focus is inside, while `active` is false and while the page
  is paused. Every `await ctx.wait()` rejects silently on takeover (first pointer-down in the root), replay or
  unmount. Under reduced motion it never plays: make the initial React state the finished state.
- `MediaWell`, `LiveCaption` (Classic presets only), `DemoCursor`, `PlanTag` (links to
  `#pricing`, nothing for free features), `ScoreChip`, `Timecode`, `formatTimecode`, `Waveform`, `useDemoTime`,
  `useInView`, `useReducedMotion`, `useIsTouch`, `useDecoderSlot`.

## Captures and logs

Dev server `http://localhost:3000/` (already running; never start or restart one). Capture with a real headless
Chrome over its remote-debugging port, waiting in real time (`--virtual-time-budget` starves animation frames);
`Emulation.setDeviceMetricsOverride` for 390×844. Save to `.scratch/landing-v6/shots/`. Runtime errors:
`apps/web/.next/dev/logs/next-development.log` (Clerk dev-key warnings are expected).

## Footer and ending (`footer.tsx`, `finale/`)

- After melius.com's end of page; every size, timing and formula is in
  `.scratch/landing-v6/research/melius-footer-spec.md`. Card sizes use `--u` (footer.css), the reference's fluid root
  size: 16 px, and clamp(16px, 1vw, 20px) from 1024 px.
- `footer-shapes.ts` holds generated outlines: the lockup (three-bar mark + "Narriflow" in Geist SemiBold) and the
  17-bar waveform. Regenerate rather than hand-edit if the mark or word changes.
- The ending section is `height: 0; overflow: clip` until opened. Opening sets `data-scroll-lock` on `body` (which
  stops Lenis), glides the window with GSAP, then runs one GSAP timeline. It never replays until reload. Reduced
  motion or a paused page opens it already formed; pausing mid-way finishes it at once.
- Gradient colours (`BRAND_GRADIENT`, footer-wordmark.tsx): pink base, then amber, blue and deep navy layers.
- The coin is `public/landing/v6/finale/coin.webp`; ribbon cards are `public/caption-cards/<id>.webp` (`finale/cards.ts`).
