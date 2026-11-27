# 02 - Media components

**What to build:** A post can show captioned images, self-hosted clips (including 9:16 loops), YouTube videos and side-by-side comparisons, and they look right on paper at desktop and phone widths.

**Blocked by:** [01 - Blog system](01-blog-system.md)

**Status:** done

Spec: [../spec.md](../spec.md), section "MDX components for posts".

## Acceptance

- [x] `Figure`, `Video`, `YouTube` and `Compare` exist in the blog component map with the props in the spec.
- [x] A looping `Video` is muted, inline, plays only while in view, and does not autoplay under `prefers-reduced-motion`.
- [x] `YouTube` loads no third-party script or iframe before the click, and works under the enforced CSP (extend `frame-src` and its test only if needed).
- [x] A 9:16 clip renders in a phone-sized column in both `Video` and `Compare`.
- [x] Nothing shifts layout while media loads.
- [x] Reused docs components (callout, code block, table, steps, accordion) are legible on the paper background.
- [x] The content test rejects a missing media file and a file over budget.
- [x] `video` frontmatter emits a `VideoObject` inside `BlogPosting`.

## Comments

- 2026-11-28 (implementation): `Figure`, `Video`, `YouTube` and `Compare` in `app/(home)/blog/_components/media.tsx` (server) and `media-client.tsx` (the in-view loop and the YouTube facade). The `introducing-narriflow` draft fixture exercises Figure, a looping 4:5 Video, Compare, a table, Steps, a Note and an FAQ-style `h3` section, using real caption-card clips copied into `public/blog/introducing-narriflow/`.
- Verified: a looping clip renders `muted loop playsinline preload="none"` and plays through an IntersectionObserver; with Chrome's `--force-prefers-reduced-motion` the same clips render `controls` and never start. A temporary `<YouTube>` server-rendered a button and an `i.ytimg.com` thumbnail and no iframe. The enforced CSP already allows `i.ytimg.com` (img-src) and `www.youtube-nocookie.com` (frame-src), so `next.config.ts` and its test are unchanged.
- Paper fixes for reused docs pieces: `Steps` is wrapped in `.lx-steps` so blog.css drops the connecting thread, gives the markers the card fill and sets titles at body size; accordions take the warm card fill. Code blocks keep Shiki's light palette (ticket 01).
- Content test: media paths are now any root-relative media path (not only `/blog/...`), and media components must state `width` and `height`, clips their poster. Mutation check: a reference to a missing clip, a clip without a size and a 600 KB image each failed their test; all removed.
- Deviation: `Video` and `Compare` take required `width` and `height` (the file's pixels), which the spec does not list. Without them the frame cannot reserve its aspect ratio and the page shifts as media loads. `Compare` takes flat props (`a`, `aPoster`, `aAlt`, `aLabel`, the same for `b`, plus `caption`, `width`, `height`); both sides share one size.
