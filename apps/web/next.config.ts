import path from "node:path";
import { createMDX } from "fumadocs-mdx/next";
import type { NextConfig } from "next";

// The browser calls the API origin directly (Bearer fetch, streams, review and
// share reads), so it must be allowed by connect-src. The build fails loudly
// without it rather than shipping pages that cannot reach their data.
function apiOrigin(): string {
  const value = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (!value) {
    if (process.env.NODE_ENV === "production") throw new Error("NEXT_PUBLIC_API_URL is required to build the web app");
    return "http://localhost:4000";
  }
  return new URL(value).origin;
}
const API_ORIGIN = apiOrigin();
const API_SOCKET_ORIGIN = API_ORIGIN.replace(/^http/, "ws");
const CSP_REPORT_URL = `${API_ORIGIN}/api/csp-report`;

// The public bucket of the curated Music/SFX library: previews play from it
// (media-src), the waveform is fetched from it (connect-src) and its covers
// are images (img-src). Unset leaves the directives untouched.
function audioLibraryOrigin(): string {
  const value = process.env.NEXT_PUBLIC_AUDIO_LIBRARY_ORIGIN?.trim();
  return value ? ` ${new URL(value).origin}` : "";
}
const AUDIO_LIBRARY = audioLibraryOrigin();

// A production Clerk publishable key encodes its frontend API host
// (`pk_live_` + base64("<host>$")); a satellite or custom domain is not covered
// by the *.clerk.com entries. Test keys and unset values add nothing.
function clerkFrontendOrigin(): string | undefined {
  const key = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim();
  if (!key?.startsWith("pk_live_")) return undefined;
  const host = Buffer.from(key.slice("pk_live_".length), "base64").toString("utf8").replace(/\$$/, "");
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ? `https://${host}` : undefined;
}
const CLERK_FRONTEND = clerkFrontendOrigin();
const clerkHost = CLERK_FRONTEND ? ` ${CLERK_FRONTEND}` : "";

const reviewScriptSource = process.env.NODE_ENV === "development"
  ? "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.clerk.accounts.dev https://*.clerk.com"
  : "script-src 'self' 'unsafe-inline' https://*.clerk.accounts.dev https://*.clerk.com";

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(__dirname, "../.."),
  transpilePackages: [
    "@narriflow/api-client",
    "@narriflow/caption-emoji",
    "@narriflow/caption-fonts",
    "@narriflow/caption-scene",
    "@narriflow/motion-graphics",
    "@narriflow/ui",
    "@narriflow/validators",
  ],
  experimental: {
    optimizePackageImports: ["@chakra-ui/react"],
  },
  webpack(config) {
    // MDX replaces API-origin placeholders inside the loader. Webpack cannot
    // track that environment read, so restored builds must key it explicitly.
    if (config.cache && config.cache.type === "filesystem") {
      config.cache.version = `${config.cache.version ?? ""}|docs-api-origin=${API_ORIGIN}`;
    }
    return config;
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "i.ytimg.com" },
      { protocol: "https", hostname: "img.youtube.com" },
    ],
  },
  async redirects() {
    return [
      { source: "/settings", destination: "/settings/profile", permanent: true },
      { source: "/developers/api", destination: "/docs/api/introduction", permanent: true },
      // A brand is created in a dialog on the gallery.
      { source: "/brand-kit/new", destination: "/brand-kit", permanent: true },
    ];
  },
  // PostHog's API paths end in a slash, so the proxy must not redirect them.
  skipTrailingSlashRedirect: true,
  async rewrites() {
    return [
      // Same-origin analytics: the static routes must come before the catch-all.
      { source: "/ingest/static/:path*", destination: "https://us-assets.i.posthog.com/static/:path*" },
      { source: "/ingest/array/:path*", destination: "https://us-assets.i.posthog.com/array/:path*" },
      { source: "/ingest/:path*", destination: "https://us.i.posthog.com/:path*" },
      // Every docs page is also served as Markdown: at its URL plus ".md",
      // and at its own URL for agents that ask for text/markdown.
      { source: "/docs.md", destination: "/docs-markdown" },
      { source: "/docs/:path*.md", destination: "/docs-markdown/:path*" },
      {
        source: "/docs/:path*",
        has: [{ type: "header", key: "accept", value: ".*text/markdown.*" }],
        destination: "/docs-markdown/:path*",
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          // Minimal, non-breaking CSP: the enforceable clickjacking win.
          // TODO: enumerate Clerk/R2/analytics origins and add
          // script-src / connect-src / img-src / media-src directives.
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none';",
          },
          // Report-Only: the browser evaluates this stricter policy and reports
          // violations but never blocks anything, so it is safe to ship. Hosts
          // are derived from images.remotePatterns (i.ytimg.com, img.youtube.com)
          // and the app's real backends: Clerk (auth), Cloudflare R2 (media),
          // and the API progress socket. Violations are reported to the API
          // (docs/runbooks/csp-reports.md); promote to enforced once reviewed.
          { key: "Reporting-Endpoints", value: `csp-endpoint="${CSP_REPORT_URL}"` },
          {
            key: "Content-Security-Policy-Report-Only",
            value: [
              "default-src 'self'",
              "base-uri 'self'",
              "object-src 'none'",
              "frame-ancestors 'none'",
              `img-src 'self' data: blob: https://i.ytimg.com https://img.youtube.com https://*.r2.cloudflarestorage.com${AUDIO_LIBRARY}`,
              `media-src 'self' blob: https://*.r2.cloudflarestorage.com${AUDIO_LIBRARY}`,
              "font-src 'self' data:",
              "style-src 'self' 'unsafe-inline'",
              // Google Identity Services and Picker, and the Dropbox Chooser, for the upload page's cloud pickers.
              `script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.clerk.accounts.dev https://*.clerk.com${clerkHost} https://accounts.google.com https://apis.google.com https://www.dropbox.com https://www.youtube.com`,
              `connect-src 'self' ${API_ORIGIN} ${API_SOCKET_ORIGIN} https://*.clerk.accounts.dev https://*.clerk.com${clerkHost} https://*.r2.cloudflarestorage.com${AUDIO_LIBRARY} https://accounts.google.com`,
              `frame-src 'self' https://*.clerk.accounts.dev https://*.clerk.com${clerkHost} https://accounts.google.com https://docs.google.com https://content.googleapis.com https://www.dropbox.com https://www.youtube.com https://www.youtube-nocookie.com`,
              "worker-src 'self' blob:",
              `report-uri ${CSP_REPORT_URL}`,
              "report-to csp-endpoint",
            ].join("; ") + ";",
          },
        ],
      },
      {
        source: "/integrations/mcp/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/review/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store, max-age=0" },
          {
            key: "Content-Security-Policy",
            value: `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob: https://*.clerk.accounts.dev https://*.clerk.com; media-src 'self' blob: https://*.r2.cloudflarestorage.com; font-src 'self' data:; style-src 'self' 'unsafe-inline'; ${reviewScriptSource}; connect-src 'self' ${API_ORIGIN} ${API_SOCKET_ORIGIN} https://*.clerk.accounts.dev https://*.clerk.com; frame-src 'self' https://*.clerk.accounts.dev https://*.clerk.com; worker-src 'self' blob:;`,
          },
        ],
      },
      {
        // A docs URL serves HTML or Markdown depending on Accept (see rewrites).
        source: "/docs/:path*",
        headers: [{ key: "Vary", value: "Accept" }],
      },
      {
        source: "/api/review/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store, max-age=0" },
        ],
      },
    ];
  },
};

// fumadocs-mdx types its argument with whichever copy of `next` the install
// linked as its optional peer. Vercel's restored cache once linked an older
// patch release, whose NextConfig type doesn't match ours; it only uses the type.
export default createMDX()(nextConfig as never);
