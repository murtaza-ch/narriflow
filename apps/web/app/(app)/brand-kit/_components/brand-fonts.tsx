"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { CaptionFontFace, CaptionPreset } from "@narriflow/validators";
import type { UpgradePrompt } from "../../_components/upgrade";

export type FontReference = NonNullable<CaptionPreset["fontAsset"]>;
export interface BrandFontChoice {
  id: string;
  family: string;
  style: string;
  weight: number;
  fingerprint: string;
  accessUrl: string | null;
  face: CaptionFontFace | null;
  insertable?: boolean;
}

export function brandFontFamily(
  font: Pick<BrandFontChoice, "id" | "fingerprint">,
) {
  return `NarriflowFont_${font.id.replaceAll("-", "_")}_${font.fingerprint}`;
}
export function brandFontReference(font: BrandFontChoice): FontReference {
  return { kind: "brand_font", id: font.id, fingerprint: font.fingerprint };
}

const FontContext = createContext<{
  fonts: readonly BrandFontChoice[];
  loaded: ReadonlySet<string>;
  requirement: string | null;
  upgrade: UpgradePrompt | null;
}>({ fonts: [], loaded: new Set(), requirement: null, upgrade: null });

export function BrandFontsProvider({
  fonts,
  requirement = null,
  upgrade = null,
  children,
}: {
  fonts: readonly BrandFontChoice[];
  requirement?: string | null;
  upgrade?: UpgradePrompt | null;
  children: ReactNode;
}) {
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    const faces: FontFace[] = [];
    setLoaded(new Set());
    for (const font of fonts) {
      if (!font.accessUrl || !font.face) continue;
      const metrics = font.face;
      const family = brandFontFamily(font);
      const face = new FontFace(
        family,
        `url(${JSON.stringify(font.accessUrl)})`,
        {
          weight: String(metrics.weight),
          style: metrics.style,
          ascentOverride: `${metrics.ascent * 100}%`,
          descentOverride: `${metrics.descent * 100}%`,
          lineGapOverride: "0%",
        },
      );
      void face
        .load()
        .then(() => {
          if (cancelled) return;
          document.fonts.add(face);
          faces.push(face);
          setLoaded((prior) => new Set([...prior, family]));
        })
        .catch(() => {
          /* Missing font uses the document's built-in fallback. */
        });
    }
    return () => {
      cancelled = true;
      for (const face of faces) document.fonts.delete(face);
    };
  }, [fonts]);
  const value = useMemo(
    () => ({ fonts, loaded, requirement, upgrade }),
    [fonts, loaded, requirement, upgrade],
  );
  return <FontContext.Provider value={value}>{children}</FontContext.Provider>;
}

/** The provider's fonts and the plan's custom-font gate. */
export function useBrandFontLibrary() {
  const { fonts, requirement, upgrade } = useContext(FontContext);
  return { fonts, requirement, upgrade };
}

/** The provider's fonts whose files have loaded in this document (an upload draws only once it has). */
export function useLoadedBrandFonts(): readonly BrandFontChoice[] {
  const { fonts, loaded } = useContext(FontContext);
  return useMemo(() => fonts.filter((font) => font.face && loaded.has(brandFontFamily(font))), [fonts, loaded]);
}

export function useBrandFont(reference: FontReference | null | undefined) {
  const { fonts, loaded } = useContext(FontContext);
  return (
    fonts.find(
      (font) =>
        font.id === reference?.id &&
        font.fingerprint === reference.fingerprint &&
        loaded.has(brandFontFamily(font)),
    ) ?? null
  );
}

export function brandFontStyle(font: BrandFontChoice): CSSProperties {
  return {
    fontFamily: `"${brandFontFamily(font)}", sans-serif`,
    fontWeight: font.weight,
    fontStyle: font.face?.style ?? "normal",
    fontSynthesis: "none",
  };
}
