import type { CreateBrandProfileInput } from "@narriflow/api-client/brand";
import { logoFileProblem, type LogoContentType } from "./logo-upload";
import { DEFAULT_LOGO_PLACEMENT } from "./profile-editor";

/** What the New brand dialog collects. */
export interface NewBrandDraft {
  name: string;
  colors: { primaryColor: string; secondaryColor: string; accentColor: string };
  /** An optional logo file; it uploads when the brand is created. */
  logo: File | null;
}

export const NEW_BRAND_COLORS: NewBrandDraft["colors"] = { primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: "#5B6CFF" };

export interface NewBrandDeps {
  presign: (input: { contentType: LogoContentType; sizeBytes: number }) => Promise<{ key: string; uploadUrl: string; contentType: string }>;
  put: (uploadUrl: string, contentType: string, file: File) => Promise<Response>;
  /** The receipt-backed create; the same body is the same intent. */
  create: (input: CreateBrandProfileInput) => Promise<{ id: string }>;
}

/**
 * Creates a brand from the dialog: the logo, when there is one, goes to
 * storage first under a presigned upload key, which the create attaches. The
 * server derives and de-duplicates the slug from the name. A retry of the same
 * file reuses its upload key, so the retried create carries the same body and
 * replays instead of making a second brand.
 */
export function createNewBrandSubmitter(deps: () => NewBrandDeps) {
  let uploaded: { file: File; key: string } | null = null;

  async function uploadLogo(file: File): Promise<string> {
    if (uploaded?.file === file) return uploaded.key;
    const problem = logoFileProblem(file);
    if (problem) throw new Error(problem);
    const { key, uploadUrl, contentType } = await deps().presign({ contentType: file.type as LogoContentType, sizeBytes: file.size });
    const put = await deps().put(uploadUrl, contentType, file);
    if (!put.ok) throw new Error(`The logo could not be uploaded (${put.status}).`);
    uploaded = { file, key };
    return key;
  }

  return async function submit(draft: NewBrandDraft): Promise<{ id: string }> {
    const storageKey = draft.logo ? await uploadLogo(draft.logo) : null;
    return deps().create({
      name: draft.name.trim(),
      identity: { ...draft.colors, logo: storageKey ? { ...DEFAULT_LOGO_PLACEMENT, storageKey } : null },
    });
  };
}

/**
 * How the New brand dialog may close: not at all while its create is in
 * flight (upload or POST), so the form and its idempotency key stay with the
 * write that may still commit and open the studio.
 */
export function newBrandDismissal(busy: boolean, onOpenChange: (open: boolean) => void) {
  return {
    closeOnEscape: !busy,
    closeOnInteractOutside: !busy,
    onOpenChange: (open: boolean) => {
      if (open || !busy) onOpenChange(open);
    },
  };
}

/**
 * Pressing Create brand: the dialog is locked (`lock`) before the create
 * starts, in the same event, so Escape or a backdrop click right after the
 * press can't close it while the write may commit. An empty name or a create
 * already in flight starts nothing.
 */
export function startNewBrand(draft: NewBrandDraft, busy: boolean, handlers: { lock: () => void; start: (draft: NewBrandDraft) => void }): boolean {
  if (!draft.name.trim() || busy) return false;
  handlers.lock();
  handlers.start(draft);
  return true;
}
