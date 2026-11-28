# The logo belongs to the Brand Profile; Projects keep the style snapshot's shape

**Status:** accepted, 2026-11-28, with Brand kit and Recipes v2 (ticket B1).

Before this change two logos existed. The one that rendered sat on each Brand Template (caption style), so a brand with three looks could carry three logos, and the Brand Profile's own logo fields (`primaryLogoAssetId`, `alternateLogoAssetId`) were read by nothing. People set a logo once per brand, and the brand studio previews one.

## Decision

- **One logo on the profile.** `visualIdentity.logo` is `{ storageKey, position, opacity, scalePct } | null`. Brand Templates have no logo columns, and the asset-id fields are gone. The profile has its own presign, signed for a pending key `pending-uploads/brand-logos/<workspaces/<id> | users/<id>>/<uuid>.<ext>`; create and PATCH verify the uploaded object (type, size, signature) and copy it to an attached key under the owner's logo prefix (`workspaces/<id>/brand-logos/` or `brand-logos/<userId>/`) before storing it. Replaced objects are kept, because frozen Projects, Upload Sessions and accepted renders may still point at them.
- **The frozen shape does not change.** `resolveForProject` builds one effective style snapshot that still carries the four logo fields, now filled from the profile. Render, the composition plan and the Studio's per-clip logo override read the snapshot as before. A profile with a logo and no look still yields a snapshot (null `templateId`); a Project with no profile has no logo.
- **One migration, no dual read.** It seeds each profile's logo from its default look's logo, else the first member look with one, rewrites the frozen `brandProfileSnapshot` of Projects and Upload Sessions, then drops the template columns.

Rejected: keeping a logo per look (the owner's model is one logo per brand), and changing the frozen snapshot's shape (it would touch render and the Studio for no behaviour change).

## Consequences

Changing a brand's logo reaches new Projects, and a Project whose brand is chosen again. REST, MCP, Zapier and Make needed no change. An R2 lifecycle rule expires `pending-uploads/` after 1 day, so presigned logos that are never attached are removed; attached keys are outside that prefix.
