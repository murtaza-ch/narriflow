# Narriflow Studio save path (from code, 2026-12-05)

Files: apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/
- studio-editing-session.ts (session state machine, 3.3k lines)
- local-editor-draft.ts (Device Draft in IndexedDB, LOCAL_DRAFT_WRITE_DEBOUNCE_MS = 100, localStorage fallback)
- studio-editing-session-browser.ts (Web Locks + localStorage editor lease, heartbeat, cloud.save adapter)

Client:
- Every document edit -> unified undo history (in memory) -> Device Draft write (IndexedDB, 100 ms debounce) -> markCloudDirty().
- scheduleCloudAutosave(): delay = min(1500, max(0, 5000 - dirtyFor)). So a save fires 1.5 s after the last edit, and at most 5 s after the first unsaved edit during continuous editing. One request in flight at a time; edits during flight queue the next.
- Save = PUT /api/projects/:id/clips/:clipId/editor with { baseRevision, document } — the WHOLE EditorDocument every time (optimistic concurrency by editorRevision).
- Leaving the Studio waits up to 5 s for a cloud checkpoint (CLOSE_CHECKPOINT_TIMEOUT_MS); otherwise the Device Draft carries edits, and the next open runs draft recovery / merge (decideDraftRecovery, mergeEditorDocuments).
- Single-writer ownership per browser via Web Locks/localStorage lease with heartbeat; take-over flow.

Server per save (apps/api/src/domains/studio/routes.ts PUT .../editor; packages/services/src/clip-editor-document-persistence.ts):
1. getClipEditorDocument (read clip + includes)
2. analyzeSceneDocumentMutation + validateSceneReferences (may read visual assets)
3. mutateDocument -> transaction: clip.updateMany guarded on editorRevision (writes full studioEdits JSON + other document columns), clipRender.deleteMany (drops non-export renders), optional media cleanup obligations, clip.findUniqueOrThrow with includes
4. recordGeneratedInsertionsBestEffort
5. updatedClip (another read with includes) -> response returns revision + full document + clip
So ~5-7 DB round trips and a full JSONB row rewrite per save (Postgres MVCC: new tuple + TOAST + WAL for the whole JSON each time).
