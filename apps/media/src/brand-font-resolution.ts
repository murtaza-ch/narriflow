import { brandFontRenderer } from "./brand-font-parser";
import { createHash } from "node:crypto";
import { readFile, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CAPTION_FALLBACK_FONTS, CAPTION_FONTS_DIRECTORY } from "@narriflow/caption-fonts";
import { vendoredFaceNamed } from "@narriflow/caption-scene";
import { rethrowWorkflowAttemptLost } from "@narriflow/services/workflow-attempt-contract";
import {
  CAPTION_FONT_FACES,
} from "@narriflow/validators";
import type { RenderFactCache } from "./render-fact-cache";

export type RenderBrandFont = ReturnType<typeof brandFontRenderer> & { path: string };
export type RenderBrandFonts = ReadonlyMap<string, RenderBrandFont>;
import { brandFontKey, type FontReference } from "@narriflow/services/brand-font-contract";
export { brandFontKey, documentFontReferences, type FontReference } from "@narriflow/services/brand-font-contract";

/** Missing or changed uploads use the saved built-in fallback, including after deletion. */
export async function resolveRenderBrandFonts(input: {
  references: readonly FontReference[];
  fonts: readonly {
    id: string;
    fingerprint: string;
    storageKey: string;
    format: string;
  }[];
  directory: string;
  signal?: AbortSignal;
  download: (key: string, path: string) => Promise<void>;
  /** Font bytes already verified against their SHA-256 fingerprint. */
  cache?: Pick<RenderFactCache, "font" | "rememberFont">;
}) {
  const fonts = new Map<string, RenderBrandFont>();
  for (const reference of input.references) {
    input.signal?.throwIfAborted();
    const font = input.fonts.find(
      (candidate) =>
        candidate.id === reference.id &&
        candidate.fingerprint === reference.fingerprint,
    );
    if (!font) continue;
    const path = join(
      input.directory,
      `brand-font-${font.id}.${font.format.toLowerCase()}`,
    );
    try {
      // A fingerprint is the SHA-256 of the bytes, so cached bytes are exactly
      // what a download would return; only the local file must be rewritten.
      const cached = input.cache?.font(reference.fingerprint);
      if (cached) await writeFile(path, cached);
      else await input.download(font.storageKey, path);
      const bytes = cached ?? (await readFile(path));
      if (
        !cached &&
        createHash("sha256").update(bytes).digest("hex") !==
          reference.fingerprint
      )
        continue;
      if (!cached) input.cache?.rememberFont(reference.fingerprint, bytes);
      fonts.set(brandFontKey(reference), { ...brandFontRenderer(bytes), path });
    } catch (error) {
      rethrowWorkflowAttemptLost(error);
      input.signal?.throwIfAborted();
      console.warn(
        JSON.stringify({
          level: "warn",
          message: "Custom font unavailable; using built-in font",
          fontId: reference.id,
        }),
      );
    }
  }
  return fonts;
}

/**
 * libass accepts one font directory. Keep uploaded and vendored faces together per render. A Scene Style
 * (`scene`) draws an upload named like a vendored caption face as that face (the Text Layer rule,
 * `vendoredFaceNamed`, applied by `sceneInputFromPreset` in the Studio and here), so such an upload is not
 * drawn and the vendored directory is used as it is.
 */
export async function prepareCaptionFontsDirectory(
  directory: string,
  fonts: RenderBrandFonts,
  reference: FontReference | null | undefined,
  scene = false,
) {
  const font = reference ? fonts.get(brandFontKey(reference)) : null;
  if (!font || (scene && vendoredFaceNamed(font.face.assName))) return CAPTION_FONTS_DIRECTORY;
  const target = join(
    directory,
    `caption-fonts-${reference!.id}-${reference!.fingerprint}`,
  );
  await mkdir(target, { recursive: true });
  const link = async (source: string, destination: string) => {
    try {
      await symlink(source, destination);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  };
  // Only the caption's chosen upload belongs in libass's font set. Text
  // layers use fontfile directly. Exclude a vendored face with the same name
  // so uploading another version of a built-in font cannot select the wrong bytes.
  for (const face of CAPTION_FONT_FACES) {
    if (face.assName === font.face.assName) continue;
    await link(
      join(CAPTION_FONTS_DIRECTORY, face.file),
      join(target, face.file),
    );
  }
  // The pinned glyph fallback faces travel with every directory libass is given.
  for (const fallback of CAPTION_FALLBACK_FONTS) {
    await link(join(CAPTION_FONTS_DIRECTORY, fallback.file), join(target, fallback.file));
  }
  await link(font.path, join(target, `uploaded.${font.path.split(".").pop()}`));
  return target;
}

/**
 * The fonts directory of a Text Layer script: every vendored caption and fallback face, plus the
 * uploads the script draws (`TextLayerTrack.uploads`, collision winners only, so no two files share
 * an internal name and none shares a vendored face's: `textLayerFaces` draws such an upload as the
 * vendored face). No uploads: the vendored directory itself.
 */
export async function prepareTextFontsDirectory(
  directory: string,
  fonts: RenderBrandFonts,
  uploads: readonly { id: string; fingerprint: string }[],
) {
  const drawn = uploads.flatMap((upload) => {
    const font = fonts.get(brandFontKey(upload));
    return font ? [{ upload, font }] : [];
  });
  if (drawn.length === 0) return CAPTION_FONTS_DIRECTORY;
  const target = join(directory, `text-fonts-${createHash("sha256").update(drawn.map(({ upload }) => brandFontKey(upload)).join("|")).digest("hex").slice(0, 16)}`);
  await mkdir(target, { recursive: true });
  const link = async (source: string, destination: string) => {
    try {
      await symlink(source, destination);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  };
  for (const face of CAPTION_FONT_FACES) await link(join(CAPTION_FONTS_DIRECTORY, face.file), join(target, face.file));
  for (const fallback of CAPTION_FALLBACK_FONTS) await link(join(CAPTION_FONTS_DIRECTORY, fallback.file), join(target, fallback.file));
  for (const { upload, font } of drawn) await link(font.path, join(target, `uploaded-${upload.id}-${upload.fingerprint}.${font.path.split(".").pop()}`));
  return target;
}
