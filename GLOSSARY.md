# Narriflow Domain Language

Narriflow turns source media into publishable short-form content through distinct intake and post-ingest processing lifecycles. This glossary fixes the language used for those domain concepts.

## Product language

Navigation and page titles name destinations. Use a page eyebrow only for changing context such as a Workspace, revision, or timezone. Keep a description only when it adds a fact, instruction, or consequence that the title and page body do not already state. User-facing errors explain what happened and how to recover without naming internal modules. Toast titles omit terminal punctuation; toast descriptions use it.

## Request admission

**Authenticated Request Policy**:
The API's browser-session application module that resolves signed-in App User identity from a Clerk session Bearer token and, when the declared admission requires it, one selected Workspace Actor Scope. It enforces one explicitly declared capability, optionally admits an active Project and a common rate limit, sequences validation, and gives every adapter one typed request result and support identifier. Identity-only bootstrap flows never borrow authority or restrictions from an unrelated active Workspace.
_Avoid_: Auth middleware, current-user helper, generic Project middleware

**Web origin / API origin**:
The web app (Next.js, human-facing pages and links) and the standalone API (Hono, `/api/*`, `/api/v1/*`, `/mcp`, provider webhooks and the progress stream) are served from separate origins. Human links, notifications and review URLs use the web origin; provider callbacks, machine clients, REST `statusUrl` and the MCP resource use the API origin. The browser calls the API directly; neither origin is ever derived from a request's `Host`.
_Avoid_: App URL (ambiguous), backend URL

**Workspace Selection Hint**:
The Workspace a signed-in browser asks to act in, kept per user in local storage and sent as `X-Workspace-Id`. It selects among the person's current memberships and is never authority: a removed or foreign selection is refused (or, for bootstrap, falls back to the personal Workspace) rather than silently acted on.
_Avoid_: Active-workspace cookie, current workspace

**Actor Scope**:
The immutable request fact set whose actor user ID always names the signed-in person and whose Workspace ID, Workspace owner user ID, role, status, tier, and personal-Workspace state are separately named.
_Avoid_: Workspace user, effective user, owner-as-user

**Database Slot**:
One of the six connected database clients an API Worker isolate may hold at a time (ADR 0034). A scope takes a slot at its first query, not when it opens, and returns it after the client disconnects. A fetch waits up to 4 s and a Workflow step or wake message up to 8 s; a scope still waiting is refused as busy (503 `database_busy`, or a retried step or message). A scope nested in one that holds a slot borrows without waiting; a scope reopening after release and cron wait, then take a slot over the cap rather than be refused.
_Avoid_: Connection (Hyperdrive owns connections), pool slot

**Database Lane**:
Which of the two Hyperdrive pools, each with its own Postgres role, a database scope connects through: `web` for page, API, MCP, webhook and laptop requests, `exec` for signed executor commands, Workflow steps, wake messages, cron and executor wakes. It separates load, not rights (ADR 0019).
_Avoid_: Shard, replica, read/write split

## Staff administration

**Staff Member**:
A person who works for Narriflow and may use the admin dashboard, with one role: Owner, Admin, Support or Viewer. It is separate from any Workspace role: a Staff Member has no authority in the customer API.
_Avoid_: Admin (ambiguous with a Workspace Admin), superuser

**Admin origin**:
The staff dashboard's own origin (`ADMIN_ORIGIN`). Sessions issued to it work only on the API's staff routes, and customer sessions never do.
_Avoid_: Back office URL

**Support Session**:
A Staff Member's view-only look into one Workspace through the customer app, for 30 minutes. It never acts as a member: every customer route refuses it unless the route declares that it may be read this way.
_Avoid_: Impersonation, log in as (outside the button's label)

**Credit Grant**:
Credits staff add to one Workspace for the current month, above its plan's allowance.
_Avoid_: Bonus, top-up (a purchase)

**Limit Override**:
A higher value for one of a Workspace's plan limits, optionally until a date. It can only raise the plan's limit.
_Avoid_: Custom plan

**Suspension**:
Staff blocking a Workspace or a person until staff lift it. Nothing is deleted and Stripe keeps billing. It is separate from a restricted Workspace, which billing causes and payment lifts.
_Avoid_: Ban, deactivation, restricted

## Editing

**Studio Editing Session**:
One tab-local editing relationship with a clip, including its working document, history, durability, write ownership, preview eligibility, and playback position.
_Avoid_: Studio shell, editor state, editing tab

**Clip Editor Document**:
The complete revisioned edit state for one clip that can be saved to Narriflow and used to produce exports.
_Avoid_: Form state, Studio payload, edits blob

**Clip Editor Document Persistence**:
The server-side module that owns canonical post-creation Clip Editor Document storage, revision fencing, dependent database invalidation, and durable obsolete-media cleanup intent.
_Avoid_: Clip Service save helper, Studio cloud state, cleanup callback

**Clip Composition Plan**:
The immutable, versioned result of resolving one Clip Editor Document, source facts, bounded evidence, asset availability, capabilities, and up to four output targets into exact timed canvases, layers, crops, destinations, text fitting, and notices. It chooses each scene's Layout. Studio preview and FFmpeg translate this plan; they do not choose composition policy.
The plan does not carry render-time media facts that only one adapter can observe, such as source frame rate or a logo image's intrinsic size. Where placement depends on such a fact, the plan states a symbolic anchor both adapters late-bind, and says so at the field. A symbolic anchor is not a leak.
_Avoid_: FFmpeg filter graph, preview layout, auto-layout analysis

**Layout**:
How a scene's footage is arranged on the output canvas: Fill, Fit, Split, Three, Four, ScreenShare or Gameplay. 9:16 offers all seven; 16:9, 1:1 and 4:5 offer Fill and Fit. Fit shows the whole frame at a crop ratio (Original, 4:3, or 1:1 on 9:16) over the clip's background. Each scene's layout is the user's Layout Scene edit, else the one AI chooses from Layout Evidence and the ratio's Layout Preferences inside the Clip Composition Plan (ADR 0027). The choice is never stored unless the user made it.
_Avoid_: Framing mode, layout preset, reframe, Center (now Fill)

**Layout Scene**:
One scene of a clip's edited timeline with one Layout, as the Clip Composition Plan resolves it for one output ratio. The scenes come from Layout Evidence. A user edit (`studioEdits.layout.scenes`) pins a ratio and time range to a Layout, with optional per-Tile crops; it attaches to the scene whose midpoint it covers, so it survives re-preparation. Edits are sparse: a scene nobody pinned has no stored record. Changing a ratio's Layout Preferences clears that ratio's edits.
_Avoid_: Shot (a detector term), speaker layout override, segment

**Background Look**:
What a Layout Scene draws behind its tiles and how the tiles sit on it: a style (Blur, None, Color or Image), its amount or colour, Corner and Padding. The default is Blur 30 with no corner or padding. A look belongs to one scene of one ratio, attached by the scene's midpoint like a Layout Scene edit (`studioEdits.background.scenes`); a scene nobody changed has no record. The Studio's "Apply to all same layout" and "Reset all same layout" write or drop the records of every scene with the same Layout. The Image style uses the clip's one `imageUrl` (ADR 0027).
_Avoid_: Clip background, tile style

**Layout Preferences**:
For each output ratio, the Layouts AI may choose from (at least one) and the Fit crop ratio. A Brand Profile stores them (null reads as the defaults: 9:16 Fill, Fit, Split; other ratios Fill, Fit; crop Original), and a new clip copies them from the Project's frozen brand snapshot into `studioEdits.layout.preferences`. Later kit changes do not reach existing clips.
_Avoid_: Allowed layouts setting, layout mode, framing

**Tile**:
One rectangle of a Layout on the output canvas that shows one crop of the source: Fill and Fit have one, Split, ScreenShare and Gameplay two, Three three, Four four. The plan picks each Tile's subject left to right (Three puts the primary subject on top) and frames that face for the Tile's shape; with fewer subjects than Tiles the primary subject repeats. An AI-framed Tile follows its subject's track; a Tile with a user crop is static.
_Avoid_: Panel, cell, speaker frame

**Facecam**:
A camera inset fixed at one position over screen or game footage, recorded in Layout Evidence as a rect for the clip and a flag per scene. ScreenShare and Gameplay put it in their top Tile and, in a scene that shows it, slide the bottom Tile's crop sideways until it clears the rect. Over static footage the picture-in-picture probe finds the inset, confirmed by a face inside it; when the clip's pinned face sits in it, the rect is framed from that face. Over moving footage the Facecam is the pinned face: the clip's only persistent face (seen within one face size of one spot in at least 60% of samples, with no other person outside its rect in a quarter of them: a face at least 0.07 tall, counted when it is at most 0.2 tall or seen in a sample together with a face in the rect), no taller than 0.2 of the frame and within 0.25 of a side. A Facecam framed from the pinned face, over moving or static footage, is off where no face sits in its rect for at least 10 s, and at once where no face sits in its rect and a close-up (a face taller than 0.2) shows elsewhere, as when the stream cuts to a full-screen streamer; a scene is unflagged when half its samples are off. Picture in picture is not offered as a Layout.
_Avoid_: PiP layout, webcam overlay

**Layout Evidence**:
Facts about a clip's source footage that do not depend on any Layout or any edit (`Clip.layoutEvidence`): up to 128 contiguous scenes in source seconds over the analysed range (the preview proxy's padded window), each with whether it shows a group, whether the Facecam is on screen, up to four subjects with median face position and size, presence, share of the scene's speech, and a face-centre track, and its Dividers. The clip carries the Facecam rect and whether the content moves. Clip Preparation builds it for the source, range and engine only. The Clip Composition Plan projects it through the clip's cuts, so a trim, cut or Speech Cleanup cut never retires it; extending the clip past the range leaves a no-subject gap until the next render. A render publishes it when it covers the clip's window at least as well as the stored evidence, and an export renders with the clip's own evidence when that covers the window. A failure is a typed envelope (`analysis_unavailable`, `detection_unavailable`). While it is missing or failed, and on footage it never reached, the plan shows a centred scene with no subjects and a typed notice: Fill when the ratio's allowed layouts include it, otherwise Fit. Only a Fill or Fit scene edit applies there.
_Avoid_: Layout plan, detector payload, auto-layout analysis, framed crops

**Divider**:
The vertical bar or gap that splits a composite source into side-by-side camera panels, as in a podcast recorded with each host on their own camera. Layout Evidence records each scene's Dividers left to right as `{x, w}`, the bar's centre and width as fractions of the source width; a scene that is not a composite has none. A Divider is a bar whose two straight edges hold at the same place over the scene's samples and lie between two of its subjects; a door frame or slide border with nobody on one side is not one.
_Avoid_: Seam (a cut on the edited timeline), split line, panel border

**Dynamic Style**:
An entry in `CAPTION_DYNAMIC_STYLES` that a caption preset selects with `dynamic`. It maps Caption Roles to type (font slot, size, case, spacing, colour) and lays each cue out as a Caption Block. A style is data; renderers measure and paint, and shared geometry places every word. Its decorations and hero gradient are elements the user can hide (`dynamicHidden`, read by the shared geometry); its tiles are not.
_Avoid_: Template, caption theme, animated preset

**Caption Role**:
The part a word plays in a Caption Block: `hero`, `body` or `minor`. The hero is the emphasised word, or 2-word unit, of a cue. Minor words are closed-class words (the, of, to, is, ka, ki, hai). Body is everything else. Roles come from a deterministic scorer or a user's override, never from per-word styling.
_Avoid_: Emphasis style, word weight, highlight

**Clip Emphasis Words**:
Up to 8 words or 2-word units (`Clip.emphasisWords`) clip selection's proposer marks for emphasis. They are stored as text, only if they occur in the clip's transcript, and set once when the clip is created. They add to a word's score in the Caption Role scorer; source captions use them, dub captions do not.
_Avoid_: Keywords, highlights, LLM emphasis

**Caption Block**:
A cue laid out as one to three rows of role-typed words (`block` on a caption layer): a lead row, the hero alone, and a tail row, or one row when the cue has no hero. Subtitles and the clip timeline read the cue's plain words, never the block.
_Avoid_: Caption line, multi-line caption, stack

**Scene Style**:
A caption look drawn by a program (`@narriflow/caption-scene`) that a caption preset selects with `scene`, listed in the "Motion" picker group. Unlike a Dynamic Style it is code: one program per template builds a Caption Scene for all the cues of a caption target at once, so it can move shapes between words, split letters, show the previous and next cue, and read the words (pauses, lists, numbers, speech rate, speakers). The template owns its motion; the preset sets size, position, the colours the template maps and its Scene Look.
_Avoid_: Motion template, animated caption, Dynamic Style

**Caption Scene**:
The output of a Scene Style program: pieces with keyframe tracks, in canvas px and clip ms. Both renderers only measure text and paint pieces, and `evaluatePiece` is the one function that says where a piece is at a time, so playback, scrubbing and export agree.
_Avoid_: Caption layer, caption animation

**Piece**:
One text run (a word, a letter, a label) or one vector shape of a Caption Scene, with a pivot, tracks for position, scale, turn, shear, opacity, blur and colour, an optional canvas-space clip, and paint layers (shadows, fill, outline). Its role is explicit: a word piece (untagged text that draws a spoken word), a copy of a word, a piece of a Scene Element, or a shadow drawn as a piece.
_Avoid_: Element (a Scene Element is a group of pieces), sprite, glyph

**Scene Look**:
What a user changes on top of a Scene Style without touching its program (ADR 0026): the text and hero faces, the case, an outline, a word shadow, hidden Scene Elements and extra template colours, stored as the preset's `sceneFontName`, `fontAsset`, `heroFontName`, `textTransform`, `sceneOutlineWidth`, `sceneShadow`, `sceneHidden` and `sceneColours`. Absent fields are the template's own. Faces, case and colours are read by the program (it re-fits around them); outline, shadow and hidden elements are painted over its pieces. A template offers only what its capabilities declare.
_Avoid_: Scene settings, template overrides, customisation

**Scene Element**:
A decoration or effect of one Scene Style that a user can hide (Signal's cursor, Bulletin's plates, Trail's colour stack), declared in the template's capabilities and tagged on each piece that draws it (`element`). Hiding one never hides a spoken word.
_Avoid_: Layer, decoration, effect toggle

**Text Layer**:
Text the user places over a clip for a stretch of its edited timeline (`studioEdits.textLayers`): words, position, wrap width and a style (font, size, bold, italic, underline, case, alignment, line spacing, colour, stroke, shadow, background box). Drawn as a static Caption Scene built by `layoutTextLayer`, so the Studio and the export draw the same lines and boxes. A layer is a Title or Body text.
_Avoid_: Overlay, text overlay, headline, drawtext

**Motion Graphic**:
An animated, editable overlay placed on a stretch of a clip's edited timeline (`studioEdits.motionGraphics`): a Motion Graphic Template plus its timing, centre, uniform scale, content fields, uploaded images, fonts, colours and whether captions hide while it is on screen. Drawn as a Caption Scene built by its family's program, so playback, scrubbing and export show the same animation. A paid-plan feature (`editor.motionGraphics`).
_Avoid_: Sticker, widget, animated overlay, graphic element

**Motion Graphic Template**:
One row of the Graphics library (`big-number-classic`): a family drawn as one of its variants, with a name, category, keywords and its own defaults. Its id is an opaque, append-only slug. Variants differ in layout or motion, never only in colour.
_Avoid_: Preset, graphic style, theme

**Motion Graphic Family**:
One parametric program (`metric-card`, `comment-card`) and the data its templates share: content fields, title and body font slots, colour slots and a default duration. The data lives in `@narriflow/validators`, the program in `@narriflow/motion-graphics`.
_Avoid_: Graphic type, template group

**Media Overlay**:
An Asset Library image, animated image or video floating over a stretch of a clip's edited timeline (`studioEdits.mediaOverlays`), placed by centre, scale, rotation and crop. Its geometry is computed once in the Clip Composition Plan (`mediaOverlayGeometry`), so the Studio and the export draw the same box. One timing rule covers every kind: at overlay time `u` after `startSec` the media time is `sourceStartSec + u`; a still ignores it, an animated image shows the frame at that time modulo its loop. Overlay video is silent. Overlays may overlap; they draw above B-roll and inserted scenes and below Text Layers (ADR 0031).
_Avoid_: Sticker, picture-in-picture, B-roll, Visual B-roll (that is a full-frame cutaway)

**Animated image**:
An animated GIF in the Asset Library: an image with a loop duration, drawn in step with the playhead in Media Overlays and image Scene Blocks by one decoder shared by validation, preview and export (`@narriflow/composition-plan/animated-image`). FFmpeg never reads the GIF; the export gets a frame sequence built from the same schedule the preview reads.
_Avoid_: Video, sticker

**Seam**:
A point on a clip's edited timeline where the picture changes by a cut: a Layout Scene boundary or an edit cut (a transcript deletion, a Speech Cleanup cut, a manual cut). A layout boundary and an edit cut within 50 ms of each other are one Seam. A Seam can carry a Transition when each side lasts at least 1 s and no Scene Block or B-roll sits on it.
_Avoid_: Cut point, edit point, join, scene change

**Seam Key**:
The identity of a Seam: the integer source time in milliseconds of the first kept frame after it (`sourceMs`). Because it is source time, trimming or cutting elsewhere does not move it. A stored Transition belongs to the live Seam within 50 ms of its key; a record with no such Seam is dormant, ignored, and returns if the Seam does.
_Avoid_: Seam ID, seam timestamp, edited time

**Transition**:
A picture effect that covers one Seam, chosen from a fixed catalog (Flash black, Flash white, four Slides, Push in, Stretch, Wink, Blur, Light), with a duration of 0.2 to 5 s that never exceeds half the shorter side of the Seam (`studioEdits.transitions.seams`). A `none` record opts a Seam out of Auto transitions. Every Transition shows one side of the cut at a time; none mixes two shots.
_Avoid_: Crossfade, xfade, wipe, clip-wide transition, Motion

**Auto transitions**:
A clip setting that gives the chosen Transition style, at 0.5 s, to every Seam without a record where both sides last at least 1 s and either side at least 5 s. The Clip Composition Plan computes it; no record is stored for an auto-filled Seam.
_Avoid_: Default transition, transition on all cuts

**Animation Block**:
A picture animation over a stretch of the edited timeline (`studioEdits.animations.blocks`): Cross fade, Cross zoom, Zoom in, Zoom out, Fade in, Fade out, or one of the two Auto zoom styles, Punch in and Slow push. Blocks do not overlap, last at least 0.2 s and may span Seams. A Scene Block inserted inside a block splits it around the inserted scene.
_Avoid_: Media Motion, zoom and pan, keyframe animation, Scene Block entrance or exit motion

**Auto zoom**:
A clip setting that places Punch in or Slow push Animation Blocks on the hook, emphasis words, figures and pauses of the transcript. The rule is deterministic and runs in the Studio; its blocks are stored marked as automatic, so changing the style retypes them and turning it off removes them.
_Avoid_: Auto reframe (that is Layout), AI zoom

**Title**:
The Text Layer with `role: "title"` (the first one, where code needs one): the clip's own on-video title, seeded from the AI title on new clips in the brand template's title style. It is its own text (editing it does not rename the clip) and it stays pinned to the clip's edited time when the clip is trimmed or cut.
_Avoid_: Headline (a Dynamic caption style), clip name, hook

**Body text**:
A Text Layer with `role: "body"`: any other text on the clip. It follows its footage when the clip is trimmed or cut.
_Avoid_: Subtitle, caption, overlay

**Word Key**:
A word's source start time in whole milliseconds, as a string. It names a word for emphasis overrides and seeds its cue's look, and it survives cuts, trims and text corrections. A trim that clamps an edge word's start changes that one word's key.
_Avoid_: Word ID, word index

**Caption Emoji**:
An emoji placed next to a caption cue, drawn from Narriflow's own vector art (`@narriflow/caption-emoji`) in the template's colours. A clip stores them as Emoji Refs by Word Key (`studioEdits.captionEmojis`), set by AI at import or in the Studio, or by hand. They draw on every preset kind when the preset's `emojis` is on, and never reach subtitle files. An emoji typed into caption text is not one: it is text, drawn in the single-colour fallback face.
_Avoid_: Emoji caption, keyword emoji, sticker

**Emoji Ref**:
`{ id, tone?, word? }`: a catalog design's id (a single design or a phrase badge), the tone a person picked for a design with skin (0 the default yellow, 1 to 5), and the word it was placed on. Without `tone` it is drawn in the preset's Skin tone (`emojiTone`), which is how the AI's emojis get theirs. Unicode only connects it to the AI's answers, picker search and the accessible label (`emojiRefForGlyph`; a badge by its two emojis).
_Avoid_: Emoji character, glyph, code point

**Emoji Layer**:
The pieces that draw one caption target's Caption Emojis, built by `buildCaptionEmojiPieces` from cue boxes, outside any scene build and above the captions. Each caption path (classic line, Caption Block, Caption Scene) supplies only cue boxes, and both renderers paint the pieces as they paint scene pieces. An emoji edit rebuilds this layer and never a template's scene.
_Avoid_: Emoji overlay, emoji scene

**Emoji Slot**:
Where an emoji sits against its cue's box: above, below, or level with the last row at its reading end (`beside-end`). A Scene Style may declare a default (`emojiSlot`; Lyrics `beside-end`, Dialogue `below`); every other cue uses above. Auto moves it below a caption in the top 30% or when above would reach the face zone. A slot that is blocked or leaves the safe area tries the other side, then a smaller size, then drops that emoji.
_Avoid_: Emoji position (that is the preset field), anchor

**Emoji Palette**:
The three colours `{ a, b, c }` (body, rim, detail) that a design's role layers take; ink and skin keep their own colours. `captionEmojiPalette` derives it from the template's colours with separation guards; `preset.emojiPalette` overrides it.
_Avoid_: Emoji theme, emoji colours

**Scene Block**:
A bounded visual insertion that occupies edited time in one Clip Editor Document and may contain video, an image (still or animated), a color card, or a text card. The clip's own speech stops while one plays, so no caption draws over it: the plan splits caption cues at it, and a Caption Scene's pieces are cut at it (`insertedSceneRanges`). A clip's Scene Blocks total at most 120 s, so its edited length is at most the clip plus two minutes; the rule is the same for the Scenes panel, brand kit scenes and "Add to main track", which appends an Asset Library file as a Scene Block at the clip end (a tile dropped on the main track does the same).
_Avoid_: Timeline clip, composition scene, intro file

**Music Block**:
One stretch of a music track on a Clip's single music lane (`studioEdits.music.blocks`): an edited-time start, an end or "to the clip end", an in-point inside the track (which loops when the block outlasts it), a volume and fades. Blocks never overlap. Splitting one makes two independent blocks. Ducking applies to the whole lane.
_Avoid_: Music bed, audio clip, track segment

**Censor Segment**:
A timed Clip Editor Document instruction that masks caption text, replaces source audio with a beep, or silences source audio without changing the transcript.
_Avoid_: Transcript correction, muted word, profanity flag

**Censored Words**:
The list Auto-censor scans for: one per Workspace (the built-in defaults until edited, then exactly the stored list), plus a Project's own words and the Brand Profile's blocked terms. A trailing `*` matches whole words that start with the stem. Auto-censoring a match writes a caption Censor Segment and, with a sound, an audio Censor Segment on the same word span.
_Avoid_: Profanity filter, blocklist

**Device Draft**:
The latest Clip Editor Document durably retained in the current browser but not necessarily confirmed by Narriflow. An edit stays there until a boundary commit (leaving, exporting or another action that reads the saved document, a window-changing trim, or an explicit Save) gives the cloud one revision; the Studio does not autosave on a timer.
_Avoid_: Cache, local copy, backup

**Studio Write Ownership**:
The exclusive right of one Studio Editing Session in a browser profile to change and synchronize a clip. Cloud revision checks remain the final protection when exclusivity is degraded.
_Avoid_: Workflow Attempt, worker lease, tab lock

## Processing

**Execution Dispatch**:
A durable obligation to deliver one accepted domain transition to a named scheduler or transport destination, identified independently of the domain attempt it concerns. Repeated delivery never authorizes another domain attempt.
_Avoid_: Workflow Event, Workspace Event, job payload

**Execution Attempt**:
The exclusive execution-owner record for one already admitted domain attempt, binding its immutable inputs, current generation and deployment epoch to one live owner. Acquiring it is distinct from starting chargeable work.
_Avoid_: Workflow Attempt, Clip Render Attempt, transport retry

**Deployment Epoch**:
The authority generation shared by one database and its execution environment. Advancing it after restore revokes every earlier external execution and development-device authority.
_Avoid_: Deployment version, application revision

**Quiesced Execution Snapshot**:
A captured database whose execution epoch was fenced before capture, with all consumers stopped or deferred and issued storage mutations drained. Its operator proof binds snapshot bytes, migration checksums, the closed fence and verified stop/drain evidence. It cannot stand in for an older snapshot followed by unknown execution history.
_Avoid_: PITR safety flag, epoch-only restore, backup permission

**Source Audio**:
Immutable whole-source audio evidence bound to a Project's source revision, upstream media identity and selected audio track, with verified object identity and exact measured duration. It can become ready before the original video without making that video ready.
_Avoid_: Audio excerpt, transcription fallback, provider duration

**Pause Range**:
An interval of a Source Audio where nobody speaks and nothing loud plays: a Silero VAD non-speech run of at least 0.2 s, minus loud non-speech such as a music bed or an untagged laugh, on the same clock as its transcript's words. Measured once when the Source Audio is published and stored whole-centisecond encoded; absent when the measurement failed or the source has too many, which turns pause removal off for that source. A transcript gap is a pause only where Pause Ranges confirm it.
_Avoid_: Quiet Range, silence (a transcript gap is not the same thing), VAD output

**Speech Cleanup**:
Removing pauses, filler words and bad takes from a clip. Its mode is AI cleanup (a Speech Cleanup Analysis of the clip window, by level, with an optional bad-take toggle), Rule-based (fixed per-language lists and patterns by category: hesitations, stutters and opt-in English phrases) or off. Pauses have their own level (Light, Balanced, Tight) or, Rule-based, a minimum gap. A pause is a transcript gap cut only inside Pause Ranges and kept clear of tagged audio events (laughter, applause, music) with padding, so music and laughter between words stay. One proposal serves generation and the Studio: generation applies its default selection to each new clip as ordinary cuts in the editor document, and the Studio reviews the items before one undoable Apply. Every cut keeps each word not chosen for removal.
_Avoid_: Clip Cleanup, Remove silences, auto-edit, jump cut


**Upload Session**:
A workspace-owned, durable intake record that binds one immutable browser upload intent to its declared source, frozen brand and generation settings, server-chosen transfer plan, private storage identity, exact-object verification, and exactly-once handoff to a Project and Upload Finalize Ingest Job.
_Avoid_: Upload job, multipart upload, empty Project, browser upload ID

**Workflow Run**:
A persistent execution record for one idempotent post-ingest processing stage of a project, such as transcription, moment detection, clip rendering, or dubbing.
_Avoid_: Job, task, ingest job

**Workflow Attempt**:
One exclusive, time-bounded claim to execute a Workflow Run, identified by an immutable attempt ID. Only the current Workflow Attempt may update or settle its Workflow Run.
_Avoid_: Retry, worker, lease

**Clip Render Attempt**:
One execution of a Render Group through resolution, encoding, delivery, and settlement, preserving the same frozen output configuration across retries.
_Avoid_: Render job, FFmpeg run, child attempt

**Clip Render Variant**:
One requested rendered artifact for a clip, aspect ratio, and frozen output configuration. Its outcome is tracked independently within its Render Group.
_Avoid_: Output file, encode task, child job

**Render Work Set**:
The fixed membership of Clip Render Variants assigned to one clip-rendering Workflow Run. Variants created after membership is fixed belong to a later Workflow Run.
_Avoid_: Pending renders, render queue, Render Group

**Render Group**:
One partition of a Render Work Set containing one clip and one frozen export configuration, including its requested aspect variants. A 4K group holds exactly one variant (ADR 0035). Groups can execute and retry independently while belonging to the same Workflow Run.
_Avoid_: Render Work Set, per-clip Workflow Run, render queue

**Clip Candidate**:
One moment clip selection's proposer marks in a stretch of the Transcript, with a rough span and the proposer's scores. It is raw material and never a Clip: the Editor Pass decides whether it ships, where it starts and ends, and what it is called.
_Avoid_: Draft clip, suggestion, Proposal (a draft social post)

**Editor Pass**:
One finishing call per proposer window and Selection Pass. It reads that proposer's Clip Candidates with the transcript around them and picks, re-cuts, scores, ranks and titles the clips worth posting. A pick that breaks a rule is dropped alone. A failed call loses only its own clips; if every call fails, the generation fails. Candidates never become Clips without it. A caption-only generation has none (ADR 0033).
_Avoid_: Reranker, ranking step, review, second window

**Selection Pass**:
One independent proposer-plus-editor sample of the whole source. A generation runs two to five, by its Clip Limit, its Clip Length Ranges and the length of the processed range, and merges them into one ranked list, deduplicated across passes (ADR 0033).
_Avoid_: Round, replicate

**Clip Limit**:
The most Clips a generation delivers, from 1 to 100, or Auto for every good one found. A generation never pads to reach it, so it can deliver fewer. Screens call it "Number of clips" and write a limit as "Up to 10".
_Avoid_: Clip count, target count, requested clips

**Clip Length Range**:
One of the fixed length bands a user can choose for a generation: under 30 seconds, 30 to 59, 60 to 89, 90 seconds to 3 minutes, 3 to 5 minutes, 5 to 10 minutes, or 10 to 15 minutes. Several can be chosen together, and every delivered Clip then fits one of them as selected, before Speech Cleanup and edits. Each chosen range the video has room for gets at least one Clip when a valid cut exists and the Clip Limit has a place for it, even one below the usual quality bar. Auto means no choice: the moment decides its own length.
_Avoid_: Length preset, target duration, preferred duration

**Spare Moment**:
A good finished selection that a generation ranked past its Clip Limit. It is kept with the Project and not rendered until someone adds it, which turns it into a Clip at no credit cost. The next generation that installs clips replaces the whole set. Screens call them "More moments".
_Avoid_: Extra clip, hidden clip, draft clip, Clip Candidate

**Selection Audit**:
The record of one completed Editor Pass: the Clip Candidates it saw, its verdict on each, the accepted picks, the first 100 rejected picks with reasons and the total rejection count, the delivered count, and the prompt version and models. It is kept with the editor's result for the life of the Project. No product surface shows it.
_Avoid_: Selection log, ranking trace

**Clip Preparation**:
One bounded execution that creates a preview, optional waveform and source layout observations for a Clip over one padded source window. It is bound to the committed source, its probe, the speech in the window and the engine (and, for an audio-only source, the baked highlight colour), not to an editor revision or document. A Render Group adopts any preparation whose window strictly contains the group's effective window under an unchanged live key, and shares its committed artifacts and typed unavailable outcomes while their parent remains unleased. An edit that stays inside the window keeps the preparation and the Clip's preview proxy; one that leaves it retires the proxy and a new window is prepared. B-roll availability gates application of source observations during rendering.
_Avoid_: Preview poller, per-aspect analysis, render ownership

**Frozen Rendering State**:
The canonical project, clip, entitlement, and output state a Clip Render Attempt uses for all decisions in one execution. Expiring access locations may be refreshed without changing that state.
_Avoid_: Render manifest, live project state, FFmpeg options

**Partial Workflow Outcome**:
A terminal Workflow Run outcome in which an aggregate stage produced at least one successful child artifact and at least one failed child artifact.
_Avoid_: Completed with errors, partial failure

**Waiting Workflow Run**:
A Workflow Run whose current attempt has submitted work to an external provider and released its worker while awaiting a correlated result.
_Avoid_: Running lease, stalled run

**Workflow Failure**:
A stable reason that a Workflow Attempt could not produce its intended outcome, including whether another attempt may succeed without user intervention.
_Avoid_: Exception string, error-code registry

**Ingest Job**:
A persistent execution record for bringing source media into a project before post-ingest processing begins. Its lifecycle module owns claims, progress, settlement, automatic retries, manual retry admission and the generation handoff. Job, Project and Workflow Event changes commit together. Automatic retries reuse a job with bounded attempts and backoff; a manual retry creates one new job under a separate project budget. A Google Drive Picker job also holds a sealed source credential, the picker's short-lived access token for that one file. Every terminal transition clears it, so such a job is never retried manually: the person chooses the file again.
_Avoid_: Workflow run, upload task

**Ingest Claim**:
One exclusive, time-bounded and heartbeat-renewed right to execute an Ingest Job, identified by an immutable claim ID. Only the current unexpired Ingest Claim may report progress or settle its job. Claim loss is a control signal. Graceful worker shutdown releases a claim without consuming the automatic retry budget.
_Avoid_: Workflow Attempt, worker ID, ingest status

**Ingest Generation Handoff**:
The durable obligation left by a completed Ingest Job to admit post-ingest generation using the committed Content Pack. Admission, transcript setup and handoff acknowledgment commit together, and the acknowledgment records the exact speech-to-text run the intake handed off to. Draft setup waits; transient admission failures defer; permanent admission failures settle the Ingest Job and Project with an actionable reason and durable notification intent.
_Avoid_: Generation callback, best-effort trigger, ready with no clips

**Credit**:
The unit of a Workspace's monthly Processing Usage allowance. An import costs one per started minute of source video, counted per video, so a 1-second video uses 1 credit and a 61-second video uses 2. An AI speech cleanup costs one, and a dub five, per started minute of the clip. A Repurpose set costs five and one written format one, at any length. The whole source is charged whatever window is processed. Each plan includes a number of credits per UTC calendar month; they renew at 00:00 UTC on the first and don't roll over. Retrying or regenerating the same Project is free; a new import is charged.
_Avoid_: Processing minutes, minute quota, token, generation credit

**Processing Usage Reservation**:
One Workspace-owned claim on a UTC month's credits for one intake, keyed by its Project ID. It stores whole credits as seconds (multiples of 60). It is reserved at admission (one credit when the length is unknown), set to the measured source's cost while an import waits for its settings, settled from the probed duration before speech-to-text, and released if processing never starts. Settled usage is final for its month and survives Project deletion, retention purge, and member removal; only an audited operator refund changes it.
_Avoid_: Quota row, usage counter, minutes balance, credit balance

**Dub Credit Debit**:
The credits of one dub that makes a new voice: 5 per started minute of the clip's edited length, from the same monthly allowance as Processing Usage Reservations. It is held when the dub is accepted, charged when the voice is ready and released when the dub fails, a lost provider answer included. A dub of the same clip that says the same words at the same times in the same language and voice plays the first dub's voice and has no debit. Deleting a dub returns no credits.
_Avoid_: Dub allowance, dub quota

**Content Credit Debit**:
The credits of one Repurpose request, from the same monthly allowance as Processing Usage Reservations: 5 for a set of six written formats and 1 for a single format, less 1 for each format that fails (`contentCredits`). It is held while the models write, for at most four minutes, and charged in the transaction that saves the pieces. A request that writes nothing, runs too long or finds its Workspace suspended or its Project gone releases it. While a hold is live, no other request can write for the same Project.
_Avoid_: Content generation, generation allowance, repurposing quota

**Speech Cleanup Analysis**:
One AI speech cleanup of one subject: a transcript's content inside one clip window under one contract version. One row is the credit hold, the receipt and the cached result. It costs one Credit per started minute of the window, from the same monthly allowance as Processing Usage Reservations but never Processing Capacity. A repeat of a settled subject replays its result free, even at zero balance; changing the level or the bad-take toggle never re-runs it. Every completed analysis keeps its debit, even when it finds nothing to remove and whatever levels asked for it; a fallback (provider failure, timeout, late, invalid or over-limit answer, clip changed) releases its hold and costs nothing, and input the model is never asked about (an empty window, too long) takes no hold. At generation a clip charges when it gets its AI row, even with zero AI cuts, and never when it falls back to Rule-based cuts. A Studio hold counts for about a minute, a generation hold until 10 s after the parent command's timeout: settle and release compare its attempt token, an expired hold stops counting at once and the hourly sweep releases it. A row settled at generation points to the clip it settled with. Settled rows survive clip and Project deletion.
_Avoid_: AI cleanup job, cleanup credit row, filler tagging

**Render Capacity**:
The limit on Render Groups holding a Render Permit at once, set by `RENDER_MAX_ADMITTED_GROUPS`. A group without a permit waits unowned and uncharged, with no deadline, so overload delays renders instead of failing them. Waiters are ranked by fair queuing with each plan's render queue weight (ADR 0019).

**Render Permit**:
One numbered place in Render Capacity, held by at most one Render Group. It is bound in the transaction that sets the group's deadline and is never released: it is free again once its group is settled, deleted or past that deadline.
_Avoid_: Capacity lock, render token, released slot

**Processing Capacity**:
The number of a Workspace's videos in flight, derived under the Workspace usage lock from unsettled reservations plus Projects with an active Workflow Run or accepted export renders. Only intake admission is refused when it reaches the tier limit.
_Avoid_: Concurrency counter

**Operation Status**:
The transport-neutral, lineage-derived state of one accepted mutation: an intake, a generation, or an export. It reports `working`, `completed`, `partial`, `failed`, or `cancelled`, with progress, per-clip or per-format outcomes, the Project, Clip, and export IDs produced, notices about how the work was done (such as `framing_degraded`), and a typed failure code. An intake follows its Upload Session or Ingest Job into the stored generation run it handed off to; it never infers work from the Project's latest run. MCP tools, Tasks, the REST API, and Completion Callbacks read it; it carries no media URLs.
_Avoid_: Task state, project status, job status

**Captioned Video**:
A finished short, such as an AI-generated one, that Narriflow captions, frames, and exports without detecting clips. It is a caption-only generation whose settings (framing Fit or Fill, caption source, export formats) are frozen in the Content Pack at acceptance. The Project gets one Whole-source Clip, and the generation's Operation Status ends with that clip's export. The export is admitted in the transaction that completes detection, so it exists exactly when the run is completed. The generation names that export and reports the first final outcome the export reached: retrying a failed export updates the export's own operation, but the generation stays as it was first announced, and deleting the export afterwards does not change it.
_Avoid_: Finish job, caption-only upload

**Whole-source Clip**:
The one clip of a caption-only generation: its processing window, or the entire source. `Clip.wholeSource` gives it the 1 to 180 second duration bounds in `clipDurationBounds`, where a detected clip stays at 10 to 180 seconds. The bounds apply wherever a clip window is checked: persistence encode and decode, the boundaries request, the ingest handoff, detection, and the Studio's trim handles.
_Avoid_: Full-length clip, source clip

**Operation Receipt**:
The durable acceptance record of one idempotent mutation. It is keyed by Workspace, acting user, canonical command, and the client's idempotency key, and it stores the input fingerprint and the accepted result. Rotating an API key or switching between MCP and REST replays the same receipt. Upload Sessions keep their own key instead; integrations derive it per user from the caller's key.
_Avoid_: MCP operation, request log

**Completion Callback**:
A signed, at-least-once notification delivered to a caller-supplied URL when one accepted operation reaches a terminal Operation Status. It carries IDs only, follows the Standard Webhooks format, and is signed with the Workspace's callback signing secret. Each acceptance registers at most one.
_Avoid_: Webhook, event stream

**Transcript Passage**:
A 30 to 60 second span of a finished Transcript, cut on utterance boundaries, with its embedding and full-text form. Transcript completion makes Passage indexing due; indexing replaces only Passages whose content hash changed; a failed embedding backs that Transcript off and never touches generation. Library search ranks Passages by meaning and by exact words after limiting them to the actor's Workspace and viewable Projects, in the same query.
_Avoid_: Chunk, snippet, search index entry

**Workspace Event**:
An append-only, versioned record in a Workspace's event feed that reports one transition that finished: an Autopilot import, an Operation Status reaching a final state, a Finishing ending, a Social Post being proposed to a Publishing Queue, a Social Post reaching an outcome, or a Standing Grant pausing or expiring. It carries IDs only, is written in the transaction that makes the transition, and is deduplicated by that transition. Its `seq` comes from a per-Workspace counter row bumped by the writing transaction, so pollers that read in `seq` order never see a gap fill in behind their cursor. Events expire after 30 days and survive Project deletion. Delivery is at least once.
_Avoid_: Workflow Event, webhook, product analytics event

**Webhook Subscription**:
A Workspace's HTTPS endpoint that receives chosen types of Workspace Event as signed, at-least-once POSTs in `seq` order. It keeps its own cursor, `lastDeliveredSeq`, which moves only after the endpoint answers 2xx, and it signs with the Workspace's callback signing secret like a Completion Callback. It is disabled with a reason after 20 consecutive failures, a 410, or when its cursor falls behind the 30-day retention; re-enabling resumes from the cursor.
_Avoid_: Callback, REST Hook, event stream

**Recipe**:
A named, revisioned set of Workspace settings: a Brand Profile (or none), the source language, the Content Pack settings, and optional Finishing. Autopilot rules require one and carry none of those settings themselves; REST and MCP intake and generation may name one with `recipeId` instead of sending the settings inline, never both. The Recipe is read when a request is accepted, after any replay lookup, and the accepted result records its ID and revision, so editing a Recipe changes the next import and never work already accepted, and an honest retry after an edit replays instead of conflicting. Browser intake fills its setup form from a Recipe and submits the form's explicit settings, including the Recipe's Finishing unless the person skips it for that import; the browser never sends `recipeId`, and `ContentPack.recipe` records only a Recipe that the server resolved for an integration or Autopilot request. A Workspace may mark one live Recipe as its default, which only the browser upload form starts from; deleting that Recipe clears the default. Starters (`RECIPE_STARTERS`) are code-catalog inputs that open the editor unsaved; they become Recipes only when saved. Edits bump `revision` with optimistic concurrency; a Recipe an Autopilot rule uses cannot be deleted. Writes stay in the browser; REST and MCP only read Recipes.
_Avoid_: Preset, template, profile (a Brand Profile is only the branding part)

**Finishing**:
What happens after one generation completes, asked for by a Recipe (so by an Autopilot rule that uses it), inline on a REST or MCP request, or by an import started in the browser (file upload, manual RSS, or a link or Drive import's Configure step): export the generation's best clips, write assisted copy for chosen platforms, then leave the Project ready to review, propose each picked clip to chosen accounts' Publishing Queues, or (for an Autopilot rule with a Standing Grant) send the finished exports to the grant's reviewers as a Review Round. The settings are one schema, frozen with the generation when it is admitted as one Generation Finishing row keyed by the generation's speech-to-text run. The generation's settlement makes the row due in its own transaction; its execution owner claims the due row with a lease, checks the plan (Pro and above) and that the acting user still has access, and ends the row `ready`, `partial` or `skipped` with a reason. Exports and copy use keys derived from the row, so a re-claim never repeats them. A browser import's Finishing is accepted once, on new work, by one service check: the plan's `campaign.operations`, and for queue delivery the actor's `publishing.manage` with active, publishable accounts whose platforms take a format that will be exported (the Content Pack's default when none is listed); it may stop at review or propose to the queue, never send a Review Round, and never names an Autopilot rule. On a link or Drive import the draft keeps it as a switch, on or off with its settings, from Commit on; draft saves name the draft version they were made against, so an older save never undoes a newer one. It is committed with the Content Pack and language at the first finalize of Configure, only by the Project's creator; anyone else finalizing gets the import without it. Every finalize answers with the committed settings and what they do with Finishing (applied, dropped because someone else committed, skipped, or none), and a later finalizer adopts the first commit even when its own Finishing would now be refused. The ingest hand-off and Configure freeze it as the same person whichever starts the generation, and Configure repairs a missing freeze on a generation that already exists. A caption-only import's Finishing exports its one clip whatever the minimum score.
_Avoid_: Auto-export, post-processing, publishing (Finishing proposes posts and never posts)

**Media Cleanup**:
The durable execution module that owns exact-key removal of unreferenced private media after an approved producer commits its database state. It owns idempotent obligation admission, provisional copy-compensation holds, fenced claims, renewal, storage outcome classification, bounded retry, settlement, and identifier-safe diagnostics. Clip Editor Document Persistence, detected Clip replacement, and Clip duplication still own the decision and transaction that create or adopt cleanup intent.
_Avoid_: Editor Media Cleanup, best-effort delete, cleanup callback

**Project Retention**:
How long a Project is kept, as one optional deadline (`Project.expiresAt`) set by one of two clocks. A Free Project expires 72 hours after creation. A Project made on a paid plan has no deadline until paid access ends, and then every Project without one expires 28 days after the provider's effective end time. A running deadline never restarts. Becoming paid before a deadline clears it, judged by when the customer paid and only while the Project's purge has not started. At the deadline the Project leaves every read at once; deleting its files follows as a Project Purge. Brand kits, fonts, audio and social accounts are never retired by a plan change.
_Avoid_: Grace period (the 28 days are not a grace of the plan; the 7-day past-due grace is a separate billing window), auto-delete, Project expiry date

**Project Purge**:
The execution that deletes an expired or user-deleted Project: its files through Media Cleanup obligations, then its rows, then a content-free deletion receipt kept 90 days. It becomes eligible one hour after the deadline and the daily planner starts it (or at once for a person's own delete), and normally ends within a day. A social post or generated-media job still waiting on its provider can hold it for at most 14 days after it started (a person's own delete still refuses while one is unresolved), and the daily planner logs `project_purge_overdue` for any purge older than 7 days; storage that does not confirm a delete is retried without limit, never recorded as deleted.
_Avoid_: Expiry (expiry only hides the Project), cleanup (that is Media Cleanup's per-object work)

**Workspace Closure**:
The end state of a Workspace whose owner User is deleted (`Workspace.status = closed`, `closedAt`). It has one trigger: the daily `workspace_closure` maintenance page selects Workspaces with a deleted owner (one per page), because ownership has already moved wherever an admin could take it. There is no operator close command, so a restore replays it. Under the Workspace usage lock the page sets `closed` (no role holds any capability, and billing never overwrites it), removes the memberships and API keys, scrubs the name, and sets the subscription to cancel at period end. In the same run it sends open Upload Sessions to the reconciler (`compensating` with failure code `workspace_closed`, cleanup after the longest upload grant, no change to the execution input), cancels unfinished validation jobs, expires and cancels every outbound delivery (each delivery body is then deleted two minutes after its expiry, because a `seal` may still be writing it), and destroys social tokens. The next daily phase, `closed_workspace_purges`, starts a Project Purge on every Project, a bounded page per transaction, continuing in the same sweep until all have started. Credential writes (social connect and Zoom connect) recheck under a lock that the Workspace is open and the member is active. An upload hand-off that meets a closed Workspace creates no Project and settles the session as `workspace_closed`. Each daily `deleted_user_zoom` and `deleted_user_analytics` page also removes a deleted person's Zoom connections (after the commit it asks Zoom to revoke the access token, best effort) and program analytics events in Workspaces that live on. Closure sets `closed` under the usage lock and the Workspace row `FOR UPDATE`, and every writer that must not land in a closed Workspace checks `status` under one of them; there is no global lock order, and a deadlock that includes closure rolls it back to retry. A claim a reconciler holds on an upload session closure moves is cleared, so its holder's next write is refused.
Completion: once the Workspace has no Projects and `closedAt` is at least two hours old (presigned uploads live one hour), the daily `closure_inventory` phase runs the closure inventory: it deletes the Workspace's keyless rows (rules, grants, recipes, Brand Profiles, custom templates by `workspaceId` only, webhooks, callbacks, signing secrets, invites, API keys and the rest), and for every row that names a key (upload sessions, fonts and visual assets of the brand owner, uploaded audio, validation jobs, RSS probes, deliveries, the avatar) makes sure each key has a Media Cleanup obligation, waking an open one by exact key, and deletes the row only once every key it names is confirmed deleted. It then lists the owner's prefixes and admits an exact-key obligation for each object found. `closureCompletedAt` is set only when no inventory row is left, a fresh listing of every prefix is empty, and the subscription will not renew. An erasure is complete when every Workspace the person owned has `closureCompletedAt`. Until then the ordinary 30-day retirement pages skip the validation, probe, delivery and upload rows of a Workspace with a deleted owner, so a failing delete keeps its row.
_Avoid_: Workspace deletion (the row stays), account deletion (the Clerk user is deleted first and starts this)

## Brand and delivery

**Workspace Billing Account**:
The durable provider identity, verified subscription snapshot, reconciliation health, retry ownership, and repair state for one Workspace. The Workspace remains the access projection; Stripe deliveries only wake current-state reconciliation.
_Avoid_: Stripe customer, billing event, subscription row

**Social Post**:
The workspace-owned product projection of one frozen publication intent, including its scheduled slot, current publication state, final link, and user-safe failure or attention outcome.
_Avoid_: Publish job, provider upload, retry row

**Publication Intent**:
The confirmed account-specific content and delivery request for one Social Post. Retrying that request preserves the same Social Post; a corrected or additional submission is a new Publication Intent.
_Avoid_: Publishing Draft, provider operation

**Frozen Publication State**:
The immutable editor revision, exact Clip Export and variant, social account, platform, caption, settings, capability version, and schedule that every attempt for one Social Post must use.
_Avoid_: Current clip, latest render, execution payload

**Posting Schedule**:
A Social Account's weekly slots, each a weekday and a local time in the Workspace time zone. A slot keeps its local time across daylight saving changes: 09:00 stays 09:00. An account without slots has no queue to accept into.
_Avoid_: Posting window (a range a bulk batch is spread across), Calendar

**Proposal**:
A Social Post in the `draft` status that names a clip, a finished Clip Export variant, a Social Account and a draft caption, and records whether a person, an integration or Finishing proposed it. It has no scheduled time, takes no slot and is never claimed for publication. A person rejects it, which cancels it, or accepts it, which converts the same Social Post in place into a scheduled one in the account's next free slot and records who accepted it. Its ID never changes.
_Avoid_: Publishing Draft (browser-local), Publication Intent (a Proposal has not been confirmed), approval

**Publishing Queue**:
A Social Account's Posting Schedule together with the Proposals waiting for it. Accepting takes the next free slot: the first slot after now that no other active Social Post for that account occupies at exactly that time, chosen under a row lock on the Social Account in the transaction that writes the post. Only a person in Narriflow accepts, or a Standing Grant a person gave; REST, MCP and Finishing can only propose.
_Avoid_: Scheduler, autopublish

**Standing Grant**:
A Workspace Owner's or Admin's standing authority for one Autopilot rule's output to go out without a click: its Proposals accepted into one Social Account's Publishing Queue (`publish`), or its finished exports sent as a Review Round to named reviewers (`review_send`). It has a daily and a weekly cap counted over the last 24 hours and 7 days, an expiry at most 90 days ahead, a status (`active`, `paused`, `expired`, `revoked`) and a revision that rises on each renewal. What goes out under it records the grant and revision as its evidence. It never weakens a Brand Profile's approval rule, never covers a TikTok account, and pauses itself when a post it accepted fails or needs attention. Only Owners and Admins create, renew, pause or revoke one.
_Avoid_: Auto-approve, autopilot permission, override (an override is a person's audited decision on one export)

**Social Publication Attempt**:
One durable, idempotent attempt to deliver a Social Post, with ordered checkpoints, bounded provider calls, retry lineage, and a terminal accepted, failed, or unknown outcome.
_Avoid_: Social Post, worker run, blind retry

**Publication Claim**:
One exclusive, time-bounded and heartbeat-renewed ownership lease for a Social Publication Attempt. Its immutable claim ID fences every checkpoint and settlement; before submission it also owns the social-account concurrency slot.
_Avoid_: Publishing status, worker ID, account lock

**Publishing Budget**:
How many publications one platform lets Narriflow start in a fixed window, for the whole app or for each provider account (Page, channel or user, however many Workspaces connected it). A fresh start takes one unit before its Publication Claim is leased; a spent budget returns the post to Scheduled until the next window rather than failing it.
_Avoid_: Rate limit (the provider's own refusal), quota (the provider's allocation), provider call budget (the per-attempt call ceiling)

**Provider Receipt**:
The unique durable evidence that a provider or webhook receiver accepted one Social Publication Attempt. Receipt creation, Social Post settlement, and analytics intent creation commit atomically.
_Avoid_: HTTP 2xx, external URL, provider response

**Tracked Video**:
One directly published video whose public counts Narriflow reads back from its platform, identified by a post ID the platform itself verified (never a webhook receiver's own claim), and only while it is public. It belongs to the Workspace, not the Project, so deleting a Project or purging it by retention detaches the Social Post but keeps the captures and Clip Facts. A TikTok inbox delivery becomes a Tracked Video only once a public post is verified.
_Avoid_: Metric row, analytics post, synced post

**Performance Capture**:
One scheduled read of a Tracked Video's views, likes, comments, shares, saves, and watch time, at about 1 hour, 24 hours, 3 days, 7 days, and 28 days after publication, then no more. A worker claims it under a fenced lease and settles it once as captured or skipped. A revoked or expired grant, a removed account, or a deleted video skips it with a reason and never fails the Social Post. A count the platform does not report stays empty rather than zero, and each capture keeps the API version that produced it.
_Avoid_: Metric snapshot, sync run, analytics event

**Clip Facts**:
The virality score, category, hook strength, duration, aspect ratio, platform, and posted hour in the Workspace time zone, frozen once, in the pass that first tracks a video (within a minute of publication), and never rewritten. "What worked" groups by them after the Project is gone.
_Avoid_: Live clip scores, clip metadata

**Performance Guidance**:
What tends to work for one Workspace's audience, computed about nightly from the clips it posted from Narriflow to TikTok and YouTube Shorts in the last 180 days (Tracked Videos' Clip Facts and 7-day counts). Each video's views are divided by its own platform's median first, so platforms are never pooled, and a clip posted to several platforms counts once toward every threshold. For each category and length band it keeps a lift (the median of those ratios, pulled toward 1 as n / (n + 20) for n clips) and a sample size; only groups of at least 10 clips count, once the Workspace has at least 30. Hook strength is not a grouping, because it is already part of the score being nudged. Moment detection gets one prompt line naming the two strongest groups and the weakest; Finishing multiplies each clip's score by a factor from 0.8 to 1.25 (the mean lift of the groups the clip falls in), lets a clip overtake another only when their plain scores are within 15 points, and records the factor on the pick. It never changes the scoring scale. The Workspace setting "Use my performance data to pick clips" is null for the default (on once the data qualifies), or an explicit yes or no.
_Avoid_: Model tuning, learning, personalization

**Publication Manual Decision**:
An audited editor or operator choice to recheck the existing provider operation, confirm publication with labeled evidence, or authorize a linked new attempt despite duplicate risk. It records the actor and bounded reason without rewriting the uncertain attempt.
_Avoid_: Retry flag, status edit, fabricated Provider Receipt

**Brand Profile**:
A workspace or personal collection of reusable identity, media, writing guidance, and style presets for one brand; the UI calls it a brand, and a Recipe decides what runs while the Brand Profile decides how it looks. Its identity holds the brand's one logo (an immutable storage key with position, opacity and size). A new Project freezes the profile (identity, logo, voice, approval rule, audio) and its default Brand Template, with the logo, into its two snapshots; later profile edits reach only new Projects, or a Project whose brand is chosen again. New clips are seeded from the frozen snapshots: the default look, its title on AI clips, the first music track as one full-length bed, and the Layout Preferences. The default intro and outro Scene Templates are the exception: selection preparation reads them from the live profile, only on a plan with `brand.defaultScenes`, and freezes them into the selection seed for new AI clips (not caption-only or library-search clips); one that cannot fit or whose media is gone is skipped. A Brand Template is a style preset inside this broader identity (a "look" in the brand studio) and carries no logo. A plan lets an owner edit only `brandProfiles` kits; a kit past that count is locked for editing, never deleted. The lock is computed on every read, never stored (`editable` on the first-party responses): the live default kit is always editable, and the remaining places go to the kits with the latest `editedAt`, ties by id. `editedAt` is written only by an edit that passed the eligibility check, so no other write can promote a locked kit. A locked kit can still be applied, made the default (which promotes it) or deleted. The upload entitlement `brand.customFonts` gates new uploaded logos, fonts, media and audio (attaching uploaded audio to a kit included; curated audio stays free); references that already exist keep resolving and rendering (ADR 0029).
_Avoid_: Brand Template, client folder, workspace brand

**Visual Asset**:
A workspace or personal image, animated image or video that may be uploaded, generated or extracted from a frame, reused in Brand Profiles, and inserted into Clip Editor Documents. Validation writes its thumbnail and, for an SVG or a still GIF, the PNG that is stored instead of the original. A row keeps its storage and thumbnail keys for life. Deleting one is refused while a clip's current document, a Scene Template or an unfinished export uses it; otherwise it is soft-deleted at once and its file goes 24 hours later. A deleted Visual Asset is never revived: uploading the same bytes again makes a new row.
_Avoid_: B-roll URL, upload file, generated output

**Asset Library**:
A Workspace's uploaded fonts and media (images, animated images, videos and audio), listed together on `/asset-library` and in the Studio's "My library" panel. It is shared by everyone in the Workspace and gated by the upload entitlement (`brand.customFonts`, Pro and Business). Behind it stay three tables: Visual Asset, Brand Font and user Audio Asset (ADR 0030). New code names it `asset-library`, never "library" alone, which already means Workspace search and folders.
_Avoid_: Library (alone), media library, uploads, brand assets

**Asset Upload**:
The one intake for every Asset Library file (`AssetUpload`): an offer that reserves the file's bytes under the Workspace storage lock and returns a presigned PUT, then `complete`, which binds the reservation to one validation job. The validation job publishes the library row. A file already in the library resolves to that file without an upload.
_Avoid_: Upload Session (that is a Project's source intake), presign, finalize

**Library Storage**:
The bytes a Workspace's Asset Library holds: live uploaded Visual Assets, live Brand Fonts and live user audio, plus open Asset Upload reservations, read by one statement under one lock and checked against `planLimits(tier).libraryStorageBytes` (Pro 100 GB, Business 250 GB). Project files, generated and extracted images, logos, thumbnails, curated audio and deleted files do not count.
_Avoid_: Quota (alone), disk usage, project storage

**Scene Template**:
A reusable Brand Profile definition that creates a Scene Block, usually an intro, outro, or branded card.
_Avoid_: Brand Template, saved clip, preset video

**Brand Font**:
A licensed, uploaded font style in the Asset Library of a personal or shared Workspace, reusable in Brand Profiles, caption styles, and clip text. Uploading a font from a brand kit slot adds it to the library. Plans cap live fonts (`planLimits(tier).brandFonts`: Pro 3, Business 20); fonts over the cap after a downgrade stay usable and deletable, and only a new one is refused. A font a brand kit uses can be deleted by choosing a replacement; one a Scene Template or Brand Template uses cannot until that template changes. Existing clips keep their chosen style.
_Avoid_: System font, caption preset, font family

**Campaign Operation**:
One idempotent request to apply a selection-scoped action to project clips, with an outcome recorded for each selected item.
_Avoid_: Workflow Run, bulk job, campaign

**Review Round**:
An immutable client submission containing selected Clip Export revisions, guest access policy, comments, and approval decisions.
_Avoid_: Share link, project snapshot, approval request

**Download Grant**:
One short-lived private URL issued on explicit request for one finished export file, together with subtitle text derived from the export's frozen snapshot. Each request issues fresh grants; listings and status results never contain them, and audit logs record the grant without its URL.
_Avoid_: Download link (that names the signed-in export page), share link

**Editor Package**:
One finished format of a Clip Export as layers for Premiere Pro, in one ZIP: the finished picture, each title, graphic, caption, logo and fade as its own transparent piece, separate voice, music and sound-effect tracks, the original shots switched off at the bottom with up to 30 seconds spare on each side, the captions as SRT, and a short guide. It is made on request from the export's frozen snapshot, never from the clip's current edit, always at 1080p, and costs no credits. A format has one live package at a time. It can be downloaded for 24 hours after it is ready through Download Grants that never outlive it; after that it reads as absent and can be made again. A clip over 10 minutes and an audio-only source have no Editor Package.
_Avoid_: Editor timeline, project file, export bundle (a ZIP of finished videos)

**Generated Media Job**:
One metered provider request that may produce a Visual Asset after moderation and usage settlement.
_Avoid_: Workflow Run, image task, generation credit

**Publishing Draft**:
An unfinished browser-local publishing composition scoped to one signed-in actor, Workspace, Project, Clip, and destination account. It preserves editable copy, settings, cover identity, and scheduling choices; it is separate from Studio’s Device Draft and from a durable submitted Social Post.
_Avoid_: Device Draft, Social Post, provider inbox draft

**Publishing Composition Session**:
The actor's ongoing publishing work within one Workspace and Project, including Publishing Drafts, unresolved submissions, and accepted destinations. An unresolved submission retains its identity until its outcome is known.
_Avoid_: Studio Editing Session, Social Publication Attempt

**TikTok Inbox Delivery**:
Delivery of a frozen clip video to a connected creator’s TikTok inbox, where the creator completes publication. Delivery settles the Social Publication Attempt as Sent to TikTok without a published event. Later verified evidence may report zero, one, or multiple public posts from that upload.
_Avoid_: Published, automatic publication, failed delivery while awaiting the creator


**Restore Metadata Barrier**:
The committed `rs2` boundary after execution authority and immutable object bindings
have been rebound, before product redispatch. It seals new deferred cleanup plans
and gives their final recovery page an actual insertion-time horizon. An operator
inspects this boundary before changing the Worker from fenced to closed; database
intake remains closed.
_Avoid_: Restore complete, new execution permission, automatic reopen
