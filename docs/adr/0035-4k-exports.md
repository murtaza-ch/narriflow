# 4K is a Clip Export a person asks for, decided at admission and rendered one aspect at a time

**Status:** accepted, 2026-12-22. Builds on [ADR 0003](0003-clip-render-attempt.md) (render execution) and [ADR 0019](0019-serverless-execution.md) (Render Groups).

## Context

Pro and Business offer 4K exports. A 4K frame has four times the pixels of a 1080p one, so it costs far more to render. The owner chose 1080p for every social post. Upscaling a 1080p source to 4K makes a bigger file with no more detail.

## Decision

- **Only a Clip Export accepts `4k`.** `clipExportResolutionSchema` is used where an export is requested or read back. Automatic renders, batch renders, dubs, captioned video, Finishing and export bundles keep `clipRenderResolutionSchema` (720p and 1080p), so none of them can produce or pick a 4K file.
- **Admission decides once, in the open.** `resolveClipExportOutput` lowers a request the plan, the source or the clip length does not allow, and returns the granted resolution with one reason: `plan_limit`, `source_resolution` or `clip_length`. The source is 4K at 3840 px on its long side or 2160 px on its short side. `MAX_4K_CLIP_SECONDS` caps the length.
- **One 4K variant per Render Group.** A 4K group carries its aspect ratio in the group configuration and in its Render Input Identity. 720p and 1080p groups still share one encode run across aspects, and their identities did not change.
- **Posting stays at 1080p.** The publishing composer passes over a 4K export and uses or makes the 1080p one. Scheduling, queue proposals and MCP refuse a post that names a 4K file, and say how to fix it.

## Alternatives

- **Accept `4k` everywhere and lower it per surface.** Every caller would then need its own rule, and a missed one would render or post 4K without anyone asking.
- **Upscale smaller sources.** The file would claim detail it does not have.
- **Keep all aspects of a 4K export in one group.** One attempt would hold up to four 4K encodes against one deadline and one scratch disk, and one failure would redo them all.

## Consequences

- An export of three aspects at 4K takes three Render Permits instead of one.
- A clip whose only export is 4K renders again at 1080p before it can be posted.
