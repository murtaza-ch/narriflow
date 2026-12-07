"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { CaptionFontFace, CaptionPreset } from "@narriflow/validators";
import type { UpgradePrompt } from "../../_components/upgrade";
import { holdFontFace, releaseFontFace } from "./brand-font-faces";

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
  refresh: (() => void) | null;
}>({ fonts: [], loaded: new Set(), requirement: null, upgrade: null, refresh: null });

/**
 * The provider's fonts after a fresh read of the font library: fonts the read lists are live and pickable (with their
 * new links), fonts it adds join, and fonts it no longer lists stay for drawing what already uses them but leave the
 * pickers (`insertable: false`). `base` is every font the provider knows: the ones it was given and every font an
 * earlier read brought, so a font learned after the page loaded keeps drawing once the library deletes it.
 */
export function mergeFontLibrary(base: readonly BrandFontChoice[], fresh: readonly BrandFontChoice[]): BrandFontChoice[] {
  const live = new Map(fresh.map((font) => [font.id, font]));
  const merged = base.map((font) => {
    const read = live.get(font.id);
    if (read) return { ...read, insertable: true };
    return font.insertable === false ? font : { ...font, insertable: false };
  });
  const known = new Set(base.map((font) => font.id));
  return [...merged, ...fresh.filter((font) => !known.has(font.id)).map((font) => ({ ...font, insertable: true }))];
}

/** Every font the reads so far brought, each as its latest read lists it, in the order they were first seen. */
function learnFonts(learned: readonly BrandFontChoice[], read: readonly BrandFontChoice[]): BrandFontChoice[] {
  const latest = new Map(read.map((font) => [font.id, font]));
  const known = new Set(learned.map((font) => font.id));
  return [...learned.map((font) => latest.get(font.id) ?? font), ...read.filter((font) => !known.has(font.id))];
}

/** The given fonts (authoritative for what they list) plus the fonts reads taught the provider that `given` lacks. */
function knownFonts(given: readonly BrandFontChoice[], learned: readonly BrandFontChoice[]): readonly BrandFontChoice[] {
  const ids = new Set(given.map((font) => font.id));
  const extra = learned.filter((font) => !ids.has(font.id));
  return extra.length === 0 ? given : [...given, ...extra];
}

export function BrandFontsProvider({
  fonts: given,
  requirement = null,
  upgrade = null,
  refresh: read,
  children,
}: {
  fonts: readonly BrandFontChoice[];
  requirement?: string | null;
  upgrade?: UpgradePrompt | null;
  /**
   * Reads the Workspace's font library again. Given, the font menus call it when they open and when the window
   * regains focus, so a font added on the Asset library page in another tab shows up without a reload.
   */
  refresh?: () => Promise<readonly BrandFontChoice[]>;
  children: ReactNode;
}) {
  // The latest read, and every font any read brought (a remount for another Workspace starts both over).
  const [reads, setReads] = useState<{ latest: readonly BrandFontChoice[]; learned: readonly BrandFontChoice[] } | null>(null);
  const fonts = useMemo(
    () => (reads ? mergeFontLibrary(knownFonts(given, reads.learned), reads.latest) : given),
    [given, reads],
  );
  const reader = useRef(read);
  reader.current = read;
  const inFlight = useRef(false);
  const hasRefresh = read !== undefined;
  const refresh = useMemo(
    () =>
      hasRefresh
        ? () => {
            const next = reader.current;
            if (!next || inFlight.current) return;
            inFlight.current = true;
            // A failed read keeps the list it had; the next open or focus tries again.
            void next()
              .then(
                (list) => setReads((prior) => ({ latest: list, learned: learnFonts(prior?.learned ?? [], list) })),
                () => undefined,
              )
              .finally(() => {
                inFlight.current = false;
              });
          }
        : null,
    [hasRefresh],
  );
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(new Set());
  // The fonts this screen can draw, by id and content: a refetch with new signed links (or a new array) is the same set.
  const sources = fonts.flatMap((font) =>
    font.accessUrl && font.face ? [{ family: brandFontFamily(font), url: font.accessUrl, face: font.face }] : [],
  );
  const families = sources.map((source) => source.family).join("|");
  // A file that failed to load is tried again only when a refetch brings it a new link (its grant may have expired).
  const [failed, setFailed] = useState<ReadonlyMap<string, string>>(new Map());
  const retryLinks = sources
    .flatMap((source) => (failed.has(source.family) && failed.get(source.family) !== source.url ? [source.url] : []))
    .join("|");
  const latest = useRef(sources);
  latest.current = sources;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `families` and `retryLinks` name what to load; links are read from `latest` when a face is first loaded.
  useEffect(() => {
    let cancelled = false;
    const held = latest.current.map(holdFontFace);
    // Faces another screen already loaded draw at once; a font that lost its link (a permission change) is dropped.
    setLoaded(new Set(held.filter((face) => face.loaded()).map((face) => face.family)));
    for (const face of held) {
      face.ready.then(
        () => {
          if (cancelled) return;
          setLoaded((prior) => (prior.has(face.family) ? prior : new Set([...prior, face.family])));
          setFailed((prior) => (prior.has(face.family) ? new Map([...prior].filter(([family]) => family !== face.family)) : prior));
        },
        () => {
          // Missing font uses the document's built-in fallback.
          if (!cancelled) setFailed((prior) => (prior.get(face.family) === face.url ? prior : new Map([...prior, [face.family, face.url]])));
        },
      );
    }
    return () => {
      cancelled = true;
      for (const face of held) releaseFontFace(face);
    };
  }, [families, retryLinks]);
  const value = useMemo(
    () => ({ fonts, loaded, requirement, upgrade, refresh }),
    [fonts, loaded, requirement, upgrade, refresh],
  );
  return <FontContext.Provider value={value}>{children}</FontContext.Provider>;
}

/** The provider's fonts and the plan's custom-font gate. */
export function useBrandFontLibrary() {
  const { fonts, requirement, upgrade } = useContext(FontContext);
  return { fonts, requirement, upgrade };
}

/**
 * For a font menu: reads the font library again whenever the window regains focus while the menu is mounted, and
 * answers the call to make when the menu opens. Without a `refresh` on the provider, or with `enabled` false (a menu
 * that never lists custom fonts), both do nothing.
 */
export function useFontLibraryRefresh(enabled = true): () => void {
  const { refresh } = useContext(FontContext);
  const active = enabled ? refresh : null;
  useEffect(() => {
    if (!active) return;
    window.addEventListener("focus", active);
    return () => window.removeEventListener("focus", active);
  }, [active]);
  return active ?? noRefresh;
}
const noRefresh = () => {};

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
