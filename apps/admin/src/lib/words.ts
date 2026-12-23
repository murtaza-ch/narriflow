const NAMES: Readonly<Record<string, string>> = {
  api: "API",
  id: "ID",
  mcp: "MCP",
  rss: "RSS",
  url: "URL",
  r2: "R2",
  youtube: "YouTube",
  tiktok: "TikTok",
  linkedin: "LinkedIn",
  modal: "Modal",
  ffmpeg: "FFmpeg",
};

/** A code as words: `link_unavailable` reads "Link unavailable", `invoice.paid` "Invoice paid". */
export function words(code: string): string {
  return code
    .toLowerCase()
    .split(/[_\s.-]+/)
    .filter(Boolean)
    .map((part, index) => NAMES[part] ?? (index === 0 ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(" ");
}
