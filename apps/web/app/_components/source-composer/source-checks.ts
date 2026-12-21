import {
  detectLinkProvider,
  type LinkProviderId,
  MAX_UPLOAD_SIZE_BYTES,
  uploadMimeTypeForFile,
  youtubeMediaId,
} from "@narriflow/validators";

/** Why a pasted link can't be imported, and what the person can do instead. */
export type LinkProblem = { message: string; action?: { label: string; href: string } };

export type LinkCheck = { ok: true; url: string; provider: LinkProviderId } | { ok: false; problem: LinkProblem };

const FEED = /(?:\/rss\b|\/feed\b|\.rss\b|\.xml(?:[?#]|$)|feeds?\.|podcasts\.apple\.com|open\.spotify\.com\/(?:show|episode)|anchor\.fm\/s\/)/i;
const DRIVE = /(?:^|\.)drive\.google\.com$|(?:^|\.)docs\.google\.com$/i;

/** A link typed without its scheme ("youtube.com/watch?v=…") is read as https. */
function withScheme(input: string): string {
  return /^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : `https://${input}`;
}

/**
 * What the composer does with a pasted link: the URL and provider to import, or the one thing to tell the person.
 * Link intake reads YouTube and Dropbox; Drive files come through the Drive picker and podcast feeds through Autopilot.
 */
export function checkSourceLink(input: string): LinkCheck {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, problem: { message: "Paste a YouTube or Dropbox link." } };
  const url = withScheme(trimmed);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, problem: { message: "That isn't a link. Paste a YouTube or Dropbox link." } };
  }
  if (!parsed.hostname.includes(".")) {
    return { ok: false, problem: { message: "That isn't a link. Paste a YouTube or Dropbox link." } };
  }
  const provider = detectLinkProvider(url);
  if (provider === "youtube") {
    return youtubeMediaId(url)
      ? { ok: true, url, provider }
      : { ok: false, problem: { message: "Paste a link to one video, not a channel or playlist." } };
  }
  if (provider) return { ok: true, url, provider };
  if (DRIVE.test(parsed.hostname)) {
    return { ok: false, problem: { message: "Google Drive links can't be pasted. Upload the file, or pick it with Google Drive." } };
  }
  if (FEED.test(url)) {
    return {
      ok: false,
      problem: { message: "Podcast feeds are imported with Autopilot.", action: { label: "Open Autopilot", href: "/autopilot" } },
    };
  }
  return { ok: false, problem: { message: "Only YouTube and Dropbox links can be imported. For anything else, upload the file." } };
}

const GIB = 1024 ** 3;

/** Why a file can't be uploaded, or null when it can. */
export function checkSourceFile(file: { name: string; type: string; size: number }): string | null {
  if (!uploadMimeTypeForFile(file)) return "That file type isn't supported. Upload an MP4, MOV, WebM, MKV, MP3, WAV, M4A or AAC file.";
  if (file.size === 0) return "That file is empty. Choose another one.";
  if (file.size > MAX_UPLOAD_SIZE_BYTES) {
    return `That file is ${(file.size / GIB).toFixed(1)} GB. Files can be up to ${MAX_UPLOAD_SIZE_BYTES / GIB} GB.`;
  }
  return null;
}
