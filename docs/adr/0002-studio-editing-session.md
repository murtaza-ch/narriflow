# Studio Editing Sessions own the client editing protocol

A clip has one tab-local Studio Editing Session whose deep module owns the working Clip Editor Document, history, Device Draft durability, Studio Write Ownership, cloud convergence, preview eligibility, and source-anchored playback behind a snapshot/intent/operation interface. React is a presentation adapter, while server-side Clip Editor Document persistence and export creation remain separate domains; this concentrates sequencing in one test seam without expanding this decision into collaborative editing or the later persistence architecture recommendation.

## Considered options

We rejected keeping the protocol in React effects because it leaves correctness in call-site ordering; a single Promise-returning command interface because immediate edits and asynchronous barriers have different contracts; shared multi-tab sessions and device-wins convergence because they require collaborative or operation-log semantics; and absorbing export creation or server persistence because those are separate architecture candidates.

## Consequences

The session accepts synchronous intents and typed asynchronous operations, resets history when a newer cloud document becomes its baseline, uses conservative whole-document conflict choices, and depends on browser and in-memory adapters for durability, coordination, time, media, and cloud access. Migration transfers one protocol at a time through a temporary React compatibility adapter so no behavior has two active owners.

Release-candidate browser checks for this protocol are in the [Studio Editing Session runbook](../runbooks/studio-editing-session.md).

### Amendment 2026-12-05: boundary commits, not timed autosave

Cloud convergence is now a commit at a boundary rather than a timer. The session saves the working document (one revision, one `PUT`) only when the Studio leaves (in-app leave or unmount; a page hide sends the keepalive write), when a Studio action whose server route reads the saved document runs (export, AI emojis, Create clip from selection, Duplicate, title ideas, image generation from a transcript range or cue), when a trim changes the clip window (the preview only adopts a proxy while its window equals the cloud's), and on an explicit Save (⌘S / Ctrl+S or the header button; the field being typed in is committed first). Undoing or redoing a window trim commits by the same rule as the trim. Ordinary edits, undo and redo, resume merges, conflict resolution, taking over and a recovered draft wait on the Device Draft and start no save. A commit a boundary asked for keeps its retry, backoff and online-resume behaviour until the cloud is current or the save is blocked.

One exception, by design: while the Device Draft is unavailable (IndexedDB blocked or full, or a draft write failed) the only copy of unsaved edits is in memory, so an edit owes a commit on a coarse timer, 5 s after the last edit and at most 30 s after the first unsaved edit. It goes through the same owed-commit path as a boundary (`wakeCloudCheckpoint`); with a Device Draft no timer exists. Server-read barriers share one 6 s limit, so an offline or failing save cannot hold Duplicate, title ideas, Create clip, image generation or emoji tagging forever. A read-only tab does not skip the barrier: if the writing tab's Device Draft holds a document the cloud lacks, export and the other server reads refuse with "Unsaved changes in another tab. Take over here or save there."

Cross-tab protection: the project page's Render, Export, Duplicate, title ideas and Generate dub, and a read-only Studio tab's barrier, check the Device Draft and the writing tab's lock or lease first (`studio-pending-elsewhere.ts`), and refuse while another tab holds unsaved edits or, with the draft store unreadable, may.

Why: the measured save trace (`.scratch/editor-save-trace/report.md`) showed the 1.5 s autosave minted a revision, invalidated renders and wrote the whole document on almost every pause, while nothing read those revisions between boundaries. Boundary commits keep the same recovery guarantees (Device Draft, keepalive, revision fencing) with far fewer revisions and writes.
