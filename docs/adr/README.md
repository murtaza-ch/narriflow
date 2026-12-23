# Architecture decisions

[GLOSSARY.md](../../GLOSSARY.md) defines the domain vocabulary. These records explain architectural decisions and their trade-offs. A glossary entry does not need an ADR merely because it names a domain concept.

Add an ADR when a decision is costly to reverse, would surprise a reader without its context, and chooses between meaningful alternatives. Otherwise, document the rule beside its owner or in [AGENTS.md](../../AGENTS.md). Update an existing decision when its constraints change.

## Decisions

- [0001: Workflow Runs own one fenced lifecycle](0001-workflow-run-lifecycle.md)
- [0002: Studio Editing Sessions own the client editing protocol](0002-studio-editing-session.md)
- [0003: Clip Render Attempts own render execution under Workflow Attempt fencing](0003-clip-render-attempt.md)
- [0004: Clip Composition Plan owns preview and render geometry policy](0004-clip-composition-plan.md)
- [0005: Upload Sessions own local-file intake before a Project exists](0005-upload-session-intake.md)
- [0006: Workspace Billing owns provider synchronization and access projection](0006-workspace-billing-synchronization.md)
- [0007: Social Publication Attempt owns provider delivery and uncertainty](0007-social-publication-attempt.md)
- [0008: Clip Editor Document Persistence owns canonical server mutation](0008-clip-editor-document-persistence.md)
- [0009: Authenticated Request Policy owns browser-session admission](0009-authenticated-request-policy.md)
- [0010: Media Cleanup owns deferred exact-key deletion](0010-media-cleanup.md)
- [0011: Worker Process Module owns subprocess and scratch lifetimes](0011-worker-process-module.md)
- [0012: Processing Usage owns minute admission and settlement](0012-processing-usage.md)
- [0013: Integrations share commands and receipts, with per-request callbacks](0013-integration-surfaces.md)
- [0014: Workspace Events are a pull feed written in the transaction that makes the change](0014-workspace-events.md)
- [0015: The Publishing Queue holds proposals as draft posts and takes slots under an account lock](0015-publishing-queue.md)
- [0016: Standing Grants let a person authorize one Autopilot rule's output to go out unattended, and count their caps under the delivery's own lock](0016-standing-grants.md)
- [0017: One standalone API serves every client; the web app only presents](0017-standalone-api.md)
- [0018: ElevenLabs Scribe transcribes every Project (v3; Urdu on v2); the language is pinned from the user's choice or a probe](0018-elevenlabs-scribe-transcription.md)
- [0019: Postgres owns execution; Workflows schedules it](0019-serverless-execution.md)
- [0020: Caption Blocks keep both renderers; shared geometry places every word](0020-caption-block-geometry.md)
- [0021: Scene Styles are programs; both renderers only measure and paint a shared Caption Scene](0021-caption-scenes.md)
- [0022: Caption Emojis are compiled vector art in one Emoji Layer, anchored by Word Key and tagged at selection preparation](0022-caption-emojis.md)
- [0023: The logo belongs to the Brand Profile; Projects keep the style snapshot's shape](0023-brand-profile-logo.md)
- [0024: Imports started in Narriflow carry a Recipe's Finishing as explicit settings](0024-browser-recipe-finishing.md)
- [0025: Motion Graphics are Caption Scene programs, stored as a template id with resolved-at-use content](0025-motion-graphics.md)
- [0026: A Scene Look is a program stage and a paint stage over every Scene Style, declared per template](0026-scene-look.md)
- [0027: Each scene's layout is a pure function of Layout Evidence, Layout Preferences and sparse scene edits](0027-scene-layouts.md)
- [0028: Project Retention gives every Project at most one deadline, set by one of two clocks](0028-project-retention.md)
- [0029: Brand kits over a plan's count lock for editing; the lock is computed, and uploads gate only new selections](0029-brand-kit-lock.md)
- [0030: The Asset Library is three tables behind one intake; storage is a sum with reservations bound to the validation job](0030-asset-library.md)
- [0031: Media Overlays share one geometry and one timing rule; animated images have one decoder; library deletes meet writers on one lock](0031-media-overlays.md)
- [0032: Picture effects are single-stream; Seams are keyed by source time; one effect tree serves preview and export](0032-picture-effects.md)
- [0033: One editor pass over the proposer pool picks, cuts and ranks the clips](0033-clip-selection-editor-pass.md)
- [0034: Database admission is per isolate: six Database Slots, bounded waits](0034-database-slots.md)
- [0035: 4K is a Clip Export a person asks for, decided at admission and rendered one aspect at a time](0035-4k-exports.md)
- [0036: The admin dashboard is a separate browser client of the same API, admitted by its own staff chain](0036-admin-dashboard.md)
