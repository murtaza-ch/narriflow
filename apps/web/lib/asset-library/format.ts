/**
 * How the Asset Library writes sizes, durations and file names (plan 5.1). Shared by the
 * `/asset-library` page and the Studio's library panel.
 */

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/**
 * A storage figure for the meter: whole MB under 1 GB ("0 MB", "512 MB"), one decimal in GB
 * ("1.0 GB", "12.4 GB"), and whole GB from 100 GB, where a decimal says nothing ("182 GB", "250 GB").
 * Units are binary, as the plan's caps are.
 */
export function formatStorage(bytes: number): string {
  const value = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (value < GIB) {
    // Never "1024 MB": a figure that rounds up to 1 GB is written in GB.
    const mb = Math.round(value / MIB);
    return mb >= 1024 ? "1.0 GB" : `${mb} MB`;
  }
  const gb = value / GIB;
  if (gb >= 100) return `${Math.round(gb)} GB`;
  const tenths = Math.round(gb * 10) / 10;
  return tenths >= 100 ? "100 GB" : `${tenths.toFixed(1)} GB`;
}

/** A plan limit: "100 GB", "250 GB", "512 MB". */
export function formatStorageLimit(bytes: number): string {
  return formatStorage(bytes).replace(/\.0 GB$/, " GB");
}

/** `m:ss`, or `h:mm:ss` from an hour: "0:42", "12:05", "1:02:03". Rounds to the nearest second. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const ss = String(secs).padStart(2, "0");
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${ss}`;
  return `${minutes}:${ss}`;
}

/** A file name's stem and its extension with the dot (".mp4"); no extension when there is no dot past the first character. */
export function splitFileName(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf(".");
  // ".env" is a name, not an extension; "clip." has none worth keeping.
  if (dot <= 0 || dot === name.length - 1) return { stem: name, extension: "" };
  const extension = name.slice(dot);
  // A long tail after the last dot is not an extension ("v1.final draft of the launch").
  if (extension.length > 10 || /\s/.test(extension)) return { stem: name, extension: "" };
  return { stem: name.slice(0, dot), extension };
}

/**
 * A name cut to at most `max` characters with the extension kept: "a-very-long-na….mp4".
 * Used where text cannot be truncated by CSS (dialog copy, toasts).
 */
export function truncateFileName(name: string, max = 48): string {
  const chars = Array.from(name);
  if (chars.length <= max) return name;
  const { stem, extension } = splitFileName(name);
  const ext = Array.from(extension);
  // Room for at least one stem character and the ellipsis; otherwise cut the whole name.
  if (ext.length + 2 > max) return `${chars.slice(0, Math.max(1, max - 1)).join("")}…`;
  const keep = max - ext.length - 1;
  return `${Array.from(stem).slice(0, keep).join("")}…${extension}`;
}
