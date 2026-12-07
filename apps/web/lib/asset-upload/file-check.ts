/**
 * What the browser can know about a file before any request: its kind, the
 * content type it will be stored with, and every refusal of plan 5.2 that
 * needs only the name, the type and the size. The server checks all of it
 * again at the offer.
 */
import {
  type AssetUploadContentType,
  type AssetUploadKind,
  classifyAssetUpload,
} from "@narriflow/validators";
import {
  emptyMessage,
  sectionAccepts,
  tooLargeMessage,
  type UploadMessage,
  type UploadSection,
  unsupportedMessage,
} from "./upload-messages";

export type FileCheck =
  | { ok: true; kind: AssetUploadKind; contentType: AssetUploadContentType }
  | ({ ok: false } & UploadMessage);

/** Name, type and size: never the bytes. */
export type CheckedFile = Pick<File, "name" | "size" | "type">;

/**
 * The extension decides first (browsers leave `file.type` empty or wrong for
 * fonts and some video); `file.type` decides only when the extension says
 * nothing. Then the section, the empty check and the type's cap.
 */
export function checkFile(file: CheckedFile, { section }: { section: UploadSection }): FileCheck {
  let classified = classifyAssetUpload({ filename: file.name, contentType: "" });
  if (!classified.ok && classified.reason === "other") {
    classified = classifyAssetUpload({ filename: file.name, contentType: file.type });
  }
  if (!classified.ok) return { ok: false, ...unsupportedMessage(classified.reason, section) };
  if (!sectionAccepts(section, classified.kind)) return { ok: false, ...unsupportedMessage("other", section) };
  if (file.size <= 0) return { ok: false, ...emptyMessage(file.name) };
  if (file.size > classified.maxBytes) return { ok: false, ...tooLargeMessage(file.name, classified.contentType) };
  return { ok: true, kind: classified.kind, contentType: classified.contentType };
}
