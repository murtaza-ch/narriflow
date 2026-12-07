# Brand kits over a plan's count lock for editing; the lock is computed, and uploads gate only new selections

**Status:** accepted, 2026-12-06, with Brand kits parts a (server) and b (web).

Plans now set how many Brand Profiles an owner can edit (`planLimits(tier).brandProfiles`: 0, 1, 2, 10) and who may upload (`brand.customFonts`: Pro and Business), with a font cap (`brandFonts`: Pro 3, Business 20; amended 2026-12-07, was Pro 2 and Business unlimited). A downgrade used to leave every kit editable and block only creation. Following OpusClip, kits over the new count must stop being editable without anything being deleted.

## Decision

- **The lock is computed, never stored.** `readEditableKitIds` (`packages/services/src/brand-kit-eligibility.ts`) ranks an owner's live kits: the default first, then the latest `editedAt`, ties by id, and takes the plan's count. List, detail and create responses carry the result as `editable`. A plan change or a deleted kit needs no migration of lock flags, and re-upgrading unlocks by the same rule.
- **Only a checked edit moves recency.** `BrandProfile.editedAt` is written by the eligibility helper after a check passes, never by `updatedAt`, `revision`, cleanup or default clearing. A locked kit cannot edit itself into a slot.
- **Locking is an edit quota, not an application gate.** A locked kit can be applied to Projects, Recipes and Autopilot, made the default (this promotes it and is how a person chooses) and deleted. Free still applies no kit.
- **Uploads gate new selections only.** Admission and selection check `brand.customFonts`; resolving and rendering an existing reference never does, so clips and frozen Project snapshots keep rendering after a downgrade. The web hides uploaded logos, fonts and media from pickers for new selections and keeps ids already in use (`apps/web/lib/brand-uploads.ts`). Provenance is server-owned, so only `uploaded` media is hidden.
- **Uploaded audio follows the same gate** (amended 2026-12-07, [ADR 0030](0030-asset-library.md)). Audio uploads go through the Asset Library and need `brand.customFonts`, and so does a document change that newly selects a user-uploaded audio file or attaching one to a kit. Curated music and sound effects stay free on every plan. A kept reference keeps playing and rendering, and applying a kit is application, not selection, so generation may still seed a kit's live track after a downgrade.
- **Cache.** A kit's `editable` can change on any child write, a default switch or a delete, so the API client refetches the profile detail and the owner's list after those, and a look save no longer marks the detail current.

Rejected: a stored `locked` flag (stale on every plan change and delete), ordering by `updatedAt` (cleanup writes would promote locked kits), and deleting or hiding over-quota kits (data loss on a billing event).

## Consequences

`BrandProfile.editedAt` is server-only. Errors `brand_kit_locked` (402) and `brand_font_cap_reached` reach the web through the shared error-message map. After a downgrade, fonts above the new cap stay usable and deletable; only a new font is refused. Product copy for the lock, the upload gate and the font cap lives in `apps/web/content/docs/brand-kit.mdx`.
