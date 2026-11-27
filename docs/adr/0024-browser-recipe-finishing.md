# Imports started in Narriflow carry a Recipe's Finishing as explicit settings

**Status:** accepted, 2026-11-28, with Brand kit and Recipes v2 (ticket R5).

A Recipe's Finishing used to run only for Autopilot and for REST and MCP requests that named it with `recipeId`. An import started in the browser filled its form from the Recipe and submitted the form's settings, so Finishing never ran there, though the Recipe said it would.

## Decision

- **The browser sends Finishing, never `recipeId`.** File uploads (in the new Upload Session's `generationContext`), manual RSS imports and the Configure step of link and Drive imports send the Finishing settings the person sees, or none when they skip it. No recipe provenance is recorded: `ContentPack.recipe` stays the mark of a Recipe the server resolved for an integration or Autopilot.
- **One acceptance check.** `admitFirstPartyFinishing` runs once on new work: the plan's `campaign.operations`, and for queue delivery the actor's `publishing.manage` and active, publishable accounts that take a format that will be exported. A browser import may stop at review or propose to the queue. It never sends a Review Round, which belongs to an Autopilot rule's Standing Grant (ADR 0016), and never names a rule.
- **Link and Drive commit at Configure.** The draft keeps Finishing as a switch from source Commit on. It is committed with the Content Pack at the first finalize of Configure, and only by the Project's creator, so the ingest hand-off and Configure freeze it as the same person.

Rejected: letting the browser send `recipeId` (it would split the import form from what runs, and ADR 0013 keeps `recipeId` and inline settings exclusive), and committing Finishing at source Commit (before the person has seen the settings it runs with).

## Consequences

The Recipe and the import form show the same Finishing, and skipping it is a per-import choice. Credits, capacity and the rechecks when Finishing runs are unchanged. A browser request that asks for a Review Round is refused with `finishing_review_delivery_rule_only`.
