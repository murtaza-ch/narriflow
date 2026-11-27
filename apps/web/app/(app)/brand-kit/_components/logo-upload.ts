import { BRAND_LOGO_MAX_BYTES, brandLogoContentTypeSchema, type BrandLogo, type BrandVisualIdentity } from "@narriflow/validators";

export type LogoContentType = (typeof brandLogoContentTypeSchema.options)[number];

export interface LogoUploadDeps {
  presign: (input: { contentType: LogoContentType; sizeBytes: number }) => Promise<{ key: string; uploadUrl: string; contentType: string }>;
  put: (uploadUrl: string, contentType: string, file: File) => Promise<Response>;
  /** The file on screen while it uploads (`key` null), then with its key; null clears it. */
  showLocalLogo: (logo: { url: string; key: string | null } | null) => void;
  /** Queues the identity change and resolves whether the server kept it. */
  editIdentity: (change: (identity: BrandVisualIdentity) => BrandVisualIdentity) => Promise<boolean>;
  objectUrl: (file: File) => string;
  notify: (title: string, description?: string) => void;
}

/** Why a file can't be a logo (its type or size), or null when it can. */
export function logoFileProblem(file: Pick<File, "type" | "size">): string | null {
  if (!brandLogoContentTypeSchema.safeParse(file.type).success) return "Use a PNG, SVG, JPEG or WebP file";
  if (file.size > BRAND_LOGO_MAX_BYTES) return "Logos can be up to 2 MB";
  return null;
}

/**
 * Uploads a dropped or picked logo. The latest file wins: an earlier upload
 * still in flight when another starts is dropped at its next step, so a slow
 * first file can never replace a later one. `placement` carries over from the
 * logo being replaced.
 */
export function createLogoUploader(deps: () => LogoUploadDeps, placement: Omit<BrandLogo, "storageKey">) {
  let latest = 0;
  return async function upload(file: File): Promise<void> {
    const { notify } = deps();
    const problem = logoFileProblem(file);
    if (problem) return notify(problem);
    const type = file.type as LogoContentType;
    const run = ++latest;
    const current = () => run === latest;
    const url = deps().objectUrl(file);
    deps().showLocalLogo({ url, key: null });
    try {
      const { key, uploadUrl, contentType } = await deps().presign({ contentType: type, sizeBytes: file.size });
      if (!current()) return;
      const put = await deps().put(uploadUrl, contentType, file);
      if (!put.ok) throw new Error(`Upload failed (${put.status})`);
      if (!current()) return;
      deps().showLocalLogo({ url, key });
      const saved = await deps().editIdentity((identity) => ({ ...identity, logo: { ...placement, ...identity.logo, storageKey: key } }));
      if (!saved && current()) deps().showLocalLogo(null);
    } catch (error) {
      if (!current()) return;
      deps().showLocalLogo(null);
      notify("Logo upload failed", error instanceof Error && error.message ? error.message : "Please try again.");
    }
  };
}
