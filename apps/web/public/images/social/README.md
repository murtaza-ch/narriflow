# Social platform icons

SVG artwork sourced from [SVGL](https://github.com/pheralb/svgl/tree/main/static/library) on 2026-09-08. Platform trademarks belong to their respective owners. Preserve the supplied geometry and brand colors. Light/dark variants are provided by the asset collection.

- [facebook.svg](https://github.com/pheralb/svgl/blob/main/static/library/facebook-icon.svg)
- [youtube.svg](https://github.com/pheralb/svgl/blob/main/static/library/youtube.svg)
- [linkedin.svg](https://github.com/pheralb/svgl/blob/main/static/library/linkedin.svg)
- [instagram.svg](https://github.com/pheralb/svgl/blob/main/static/library/instagram-icon.svg)
- [x-light.svg](https://github.com/pheralb/svgl/blob/main/static/library/x.svg)
- [x-dark.svg](https://github.com/pheralb/svgl/blob/main/static/library/x_dark.svg)
- [tiktok-light.svg](https://github.com/pheralb/svgl/blob/main/static/library/tiktok-icon-light.svg)
- [tiktok-dark.svg](https://github.com/pheralb/svgl/blob/main/static/library/tiktok-icon-dark.svg)

Local changes (2026-12-02):

- youtube.svg: the play button's red is YouTube's current red, `#FF0033` (the 2024 refresh), instead of `red`.
- linkedin.svg: a white square under the mark, so the "in" letters are white on any background (the source cuts them out
  of the blue square, which showed the page through them).

`apps/web/lib/social-logos.ts` maps every platform to these files; use it (or `SocialPlatformMark` in the app) rather
than drawing a platform's mark by hand.
