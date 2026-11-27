# 02 - Media components

**What to build:** A post can show captioned images, self-hosted clips (including 9:16 loops), YouTube videos and side-by-side comparisons, and they look right on paper at desktop and phone widths.

**Blocked by:** [01 - Blog system](01-blog-system.md)

**Status:** ready-for-agent

Spec: [../spec.md](../spec.md), section "MDX components for posts".

## Acceptance

- [ ] `Figure`, `Video`, `YouTube` and `Compare` exist in the blog component map with the props in the spec.
- [ ] A looping `Video` is muted, inline, plays only while in view, and does not autoplay under `prefers-reduced-motion`.
- [ ] `YouTube` loads no third-party script or iframe before the click, and works under the enforced CSP (extend `frame-src` and its test only if needed).
- [ ] A 9:16 clip renders in a phone-sized column in both `Video` and `Compare`.
- [ ] Nothing shifts layout while media loads.
- [ ] Reused docs components (callout, code block, table, steps, accordion) are legible on the paper background.
- [ ] The content test rejects a missing media file and a file over budget.
- [ ] `video` frontmatter emits a `VideoObject` inside `BlogPosting`.
