/** Names Windows refuses for any file, whatever its extension. */
const RESERVED = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
/** Short enough that the longest path in the package stays under Windows' 260 characters in an ordinary folder. */
const MAX_NAME_LENGTH = 80;
/** macOS and Linux count a name in bytes and stop at 255. */
const MAX_NAME_BYTES = 240;

/** A clip title as a folder name that macOS, Windows and Linux all accept. Any language is kept. */
export function packageFolderName(title: string): string {
  const cleaned = title
    .normalize("NFC")
    // Control characters, direction marks and zero-width characters: invisible in a name, and some break `pathurl` links.
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu, " ")
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ");
  let fitting = "";
  for (const character of [...cleaned].slice(0, MAX_NAME_LENGTH)) {
    if (Buffer.byteLength(fitting + character) > MAX_NAME_BYTES) break;
    fitting += character;
  }
  const trimmed = fitting.replace(/^[ .]+|[ .]+$/g, "");
  if (!trimmed) return "narriflow-clip";
  return RESERVED.test(trimmed) ? `Clip ${trimmed}` : trimmed;
}

/** Text for an XML element. Characters XML 1.0 cannot hold are dropped, not only escaped. */
export function escapeXml(value: string): string {
  return value
    // biome-ignore lint/suspicious/noControlCharactersInRegex: these are exactly the characters XML 1.0 forbids.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|\p{Surrogate}/gu, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
