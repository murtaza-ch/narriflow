# 03 - Writing guide and fact sheet

**What to build:** An agent told "write a blog post about X" can do it correctly from `docs/agents/blog.md` alone, and has a dated competitor fact sheet to draw on.

**Blocked by:** [02 - Media components](02-media-components.md)

**Status:** ready-for-agent

Spec: [../spec.md](../spec.md), section "Writing guide for agents".

## Acceptance

- [ ] `docs/agents/blog.md` covers: file location and naming, frontmatter with an example, every blog MDX component with a usage line, media rules and budgets, the editorial rules from the spec, and the checks to run. Short and imperative; load the `writing-for-agents` skill before writing it.
- [ ] The root `AGENTS.md` "Agent skills" section links to it in one line, and the `apps/web` layout paragraph mentions the blog in one sentence.
- [ ] `apps/web/content/blog/facts/competitors.md` holds the OpusClip and Vizard facts from [../research/competitor-facts.md](../research/competitor-facts.md), each row with its source URL and "read 2026-11-27". The content test and the collection ignore this folder (it is not a post).
