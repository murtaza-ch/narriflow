import type { CaptionFontFace } from "@narriflow/validators";

/** A font file to load: its family names one font id and content fingerprint, so the same family is the same file. */
export interface FontFaceSource {
  family: string;
  url: string;
  face: CaptionFontFace;
}

/** A face this document loaded or is loading, shared by every screen that shows it. */
export interface HeldFace {
  readonly family: string;
  /** The link the file was (or is being) fetched from. */
  readonly url: string;
  /** Resolves once the face is in `document.fonts`; rejects when the file cannot be loaded. */
  readonly ready: Promise<void>;
  readonly loaded: () => boolean;
}

interface Entry extends HeldFace {
  face: FontFace;
  users: number;
}

const faces = new Map<string, Entry>();

/**
 * Holds the face for `source.family`, loading it once. A refetch that returns
 * the same font under a newly signed link finds it already held and downloads
 * nothing; only a font not held yet (or one that failed, whose link may have
 * expired) is fetched with the link given now. Release each hold; the face
 * leaves the document once nothing holds it.
 */
export function holdFontFace(source: FontFaceSource): HeldFace {
  const held = faces.get(source.family);
  if (held) {
    held.users += 1;
    return held;
  }
  const face = new FontFace(source.family, `url(${JSON.stringify(source.url)})`, {
    weight: String(source.face.weight),
    style: source.face.style,
    ascentOverride: `${source.face.ascent * 100}%`,
    descentOverride: `${source.face.descent * 100}%`,
    lineGapOverride: "0%",
  });
  let loaded = false;
  const entry: Entry = {
    family: source.family,
    url: source.url,
    face,
    users: 1,
    loaded: () => loaded,
    ready: face.load().then(
      () => {
        // Released while loading: nothing shows it any more.
        if (faces.get(source.family) !== entry) return;
        document.fonts.add(face);
        loaded = true;
      },
      (error: unknown) => {
        // A missing file (or an expired link): the next hold tries again with the link it has then.
        if (faces.get(source.family) === entry) faces.delete(source.family);
        throw error;
      },
    ),
  };
  faces.set(source.family, entry);
  return entry;
}

/**
 * Lets go of a hold. The face is removed a moment later if nothing held it
 * again meanwhile, so a screen that re-runs its effect (release, then hold the
 * same fonts) keeps the face it had.
 */
export function releaseFontFace(held: HeldFace): void {
  const entry = held as Entry;
  entry.users -= 1;
  if (entry.users > 0) return;
  setTimeout(() => {
    if (entry.users > 0 || faces.get(entry.family) !== entry) return;
    faces.delete(entry.family);
    if (entry.loaded()) document.fonts.delete(entry.face);
  }, 0);
}
