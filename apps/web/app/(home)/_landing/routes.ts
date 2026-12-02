/**
 * The landing page's single route map (spec 6). No section hard-codes a
 * destination. Every path below was checked against `apps/web/app` and
 * `apps/web/content/docs` (2026-11-30). No invented query parameters: the
 * auth modal reads `auth` and `redirect_url`, the upload page reads `url`.
 */

export const ROUTES = {
  home: "/",
  /** The Features section's features (`hero/features-section.tsx` opens the matching one). */
  clips: "#clips",
  captions: "#captions",
  reframe: "#reframe",
  cleanup: "#cleanup",
  publish: "#publish",
  /** Sections of the page (PAGE-V4). */
  features: "#features",
  styles: "#styles",
  editor: "#editor",
  pricing: "#pricing",
  start: "#start",
  /** The full pricing page (plan comparison). */
  pricingPage: "/pricing",
  docs: "/docs",
  docsCaptionStyles: "/docs/caption-styles",
  docsAi: "/docs/ai/overview",
  docsApi: "/docs/api/introduction",
  docsCallbacks: "/docs/api/callbacks",
  docsRecipes: "/docs/recipes",
  blog: "/blog",
  privacy: "/privacy",
  terms: "/terms",
  /** Signed-in workspace. */
  workspace: "/home",
  upload: "/upload",
  signIn: "/?auth=sign-in",
} as const;

/** Sign-up in the auth modal; `destination` (e.g. `/upload?url=…`) is where it lands afterwards. */
export function signUpHref(destination?: string): string {
  return destination ? `/?auth=sign-up&redirect_url=${encodeURIComponent(destination)}` : "/?auth=sign-up";
}

/** `/upload`, or `/upload?url=…` for a pasted link. */
export function uploadHref(url?: string): string {
  const trimmed = url?.trim();
  return trimmed ? `${ROUTES.upload}?url=${encodeURIComponent(trimmed)}` : ROUTES.upload;
}

export type RouteLink = { label: string; href: string };

/** Centre links of the nav: four sections of the page, then two pages. */
export const NAV_LINKS: readonly RouteLink[] = [
  { label: "Features", href: ROUTES.features },
  { label: "Captions", href: ROUTES.styles },
  { label: "Studio", href: ROUTES.editor },
  { label: "Pricing", href: ROUTES.pricing },
  { label: "Docs", href: ROUTES.docs },
  { label: "Blog", href: ROUTES.blog },
];

/** A footer link column. The footer adds an Account column itself, from the sign-in aware links in `link-field.tsx`. */
export type FooterGroup = { title: string; links: readonly RouteLink[] };

/** Footer link columns (accordion rows under 1024 px). Legal links sit in the footer's bottom row instead. */
export const FOOTER_GROUPS: readonly FooterGroup[] = [
  {
    title: "Product",
    links: [
      { label: "Features", href: ROUTES.features },
      { label: "Caption styles", href: ROUTES.styles },
      { label: "Studio", href: ROUTES.editor },
      { label: "Pricing", href: ROUTES.pricing },
    ],
  },
  {
    title: "Resources",
    links: [
      { label: "Docs", href: ROUTES.docs },
      { label: "API", href: ROUTES.docsApi },
      { label: "AI assistants", href: ROUTES.docsAi },
      { label: "Blog", href: ROUTES.blog },
    ],
  },
];

/** The footer's bottom-row links. */
export const LEGAL_LINKS: readonly RouteLink[] = [
  { label: "Terms", href: ROUTES.terms },
  { label: "Privacy", href: ROUTES.privacy },
];
