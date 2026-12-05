# Brief: should Narriflow Studio adopt OpusClip's save model?

Owner's concern: every Studio edit makes an API + database call. At millions of users this is a database cost, latency and scalability problem, and a UX problem. The owner wants to adopt the OpusClip approach.

Evidence (read both, they are the ground truth):
- .scratch/editor-save-trace/report.md — measured in Chrome today: OpusClip vs Narriflow request-by-request. Supporting JSON in the same folder.
- .scratch/editor-save-trace/narriflow-code.md — Narriflow's save path from code, client and server.

Key facts:
- OpusClip: edits live in memory + IndexedDB (localforage `editor-draft-<clipId>` = {editingScript, preference}). Zero save requests for edits, preset changes, deletes, undo/redo. Explicit "Save changes" = POST editor-history-records (~31 KB, baseline+diffs) + POST engine-clips/:id/save-and-render (~190 KB full doc, targets VIDEO_PREVIEW+VIDEO_FILE), then it leaves the editor. No revision/If-Match guard seen.
- Narriflow: IndexedDB device draft (100 ms debounce) + cloud autosave: full ~14 KB EditorDocument PUT with baseRevision 1.5 s after the last committed edit (forced at 5 s of continuous dirtiness). Undo/redo each save. Server per save: read clip, scene-reference validation, transaction (guarded clip.updateMany rewriting the JSON columns, clipRender.deleteMany, findUnique with includes), best-effort visual-asset record, another clip read for the response. Single-writer lease (Web Locks + localStorage heartbeat), draft recovery/merge, close checkpoint, keepalive on pagehide.

Code: apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/ (studio-editing-session.ts, local-editor-draft.ts, studio-editing-session-browser.ts, studio-cloud-http.ts, studio-editing-session-lifecycle-browser.ts), apps/api/src/domains/studio/routes.ts (PUT .../editor), packages/services/src/clip-editor-document-persistence.ts. Also check who reads the saved editor document server-side (exports, renders, publishing, MCP/REST timelines, review handoffs, dubs keyed by editorRevision) because a "save only on commit" model changes what they see.

Repository rules that matter: AGENTS.md (simplest model that makes correct behavior unsurprising; no compatibility layers — pre-production; Postgres owns domain state; Cloudflare Workers API; Neon Postgres; R2 storage). Do not edit any files.

What I need from you:
1. Check the evidence and my claims. Say plainly where the owner's premise is right and where it is overstated (e.g. it is not one DB write per keystroke). Quantify: requests and DB round trips per typical 10-minute editing session today, and under each option. Estimate rough Postgres/Worker cost at 1M monthly active editors with explicit assumptions — keep it honest, not dramatic.
2. Lay out 3–4 concrete options, from smallest to largest change, for example:
   A. keep autosave but make it cheap (longer idle debounce, save on blur/hidden/leave, slim the server path: fewer reads, no response re-read, skip deleteMany when nothing to delete, return only the revision);
   B. OpusClip model: local draft + explicit Save that commits once (and maybe renders), no cloud autosave;
   C. hybrid: local-first, explicit Save commits to Postgres, plus a cheap low-frequency cloud draft (e.g. on hidden/leave or every N minutes) to R2/KV instead of Postgres;
   or anything better you find.
   For each: what changes (files/modules), what gets deleted, UX effect (save button? leaving the editor? multi-device continuity? data-loss windows: IndexedDB eviction, private mode, crash, second tab), effect on exports/renders/MCP/REST consumers that read the saved document, risk, and rough size.
3. Recommend one, with the reason. Be skeptical of copying OpusClip blindly: note what OpusClip gets wrong or what we already do better. Keep it short and decision-ready (under ~900 words). Separate observed facts from inference.
