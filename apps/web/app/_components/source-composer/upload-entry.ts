import type { GenerationMode } from "@narriflow/validators";

/** Where the composer sends a chosen source: `/upload` with the link, a handed-off file or Drive pick, and the mode. */
export function uploadEntryHref({
  url,
  file = false,
  drive = false,
  mode,
}: { url?: string; file?: boolean; drive?: boolean; mode: GenerationMode }): string {
  const params = new URLSearchParams();
  if (url) params.set("url", url);
  if (file) params.set("file", "1");
  if (drive) params.set("drive", "1");
  if (mode === "caption_only") params.set("mode", "caption_only");
  const query = params.toString();
  return query ? `/upload?${query}` : "/upload";
}
