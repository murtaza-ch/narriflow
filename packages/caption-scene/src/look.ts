import type { CaptionFontName } from "@narriflow/validators";
import type { SceneInput } from "./input";
import type { Frames } from "./ease";
import { type CaptionScene, type Measure, type Piece, type Shadow, type TextPiece, type UploadedFace, uploadedFaceKey } from "./scene";

/**
 * The Scene Look (ADR 0026): what a user may change on top of a Scene Style's program, in two stages.
 *
 * Program stage (part of `sceneBuildKey`): the program measures and lays out in the user's faces (`faceMappedMeasure`, then
 * `remapPieceFaces` on its pieces), keeps the user's case (`sceneCase`), reads extra template colours (`sceneColour`) and may
 * branch on hidden elements (`sceneElements(…).hidden`) where an effect is intertwined with the word.
 *
 * Look stage (`applySceneLook`, its own key `sceneLookKey`): cheap paint over the built pieces, outline, shadow and hidden
 * elements. Untouched pieces come back as the same objects.
 */

// ─── Capabilities ────────────────────────────────────────────────────────────

/** A face group the user can swap: the template's faces that take the user's face (the first group is the text face). */
export interface SceneFaceGroup {
  readonly id: "text" | "hero";
  readonly label: string;
  readonly faces: readonly CaptionFontName[];
}

/** A colour a template draws beyond the four slots, with the value it draws by default. */
export interface SceneExtraColour {
  readonly id: string;
  readonly label: string;
  readonly default: string;
}

export type SceneLock = "faces" | "case" | "outline" | "shadow" | "words";

/** What the Customize panel offers for one Scene Style (caption-customize spec 3.3). */
export interface SceneCapabilities {
  /** Caption face groups the user can swap, in panel order. The first is the text face. */
  readonly faces: readonly SceneFaceGroup[];
  /** Hideable elements, panel order: the `element` tags the template's pieces carry. */
  readonly elements: readonly { readonly id: string; readonly label: string }[];
  /** Panel label for each colour slot the template draws, by hand (honest about what it colours). */
  readonly colours: Partial<Record<"primary" | "highlight" | "accent" | "shadow", string>>;
  /** Further template colours a user would expect to change (plates, tapes, bars, label ink). */
  readonly extraColours?: readonly SceneExtraColour[];
  /** Controls that break the design (each with a one-line reason where it is declared). */
  readonly locks?: readonly SceneLock[];
  /** Only where the sweep finds a break; default 1..5. */
  readonly words?: { readonly min: number; readonly max: number };
}

export const sceneLocked = (capabilities: SceneCapabilities, lock: SceneLock): boolean => capabilities.locks?.includes(lock) === true;

// ─── Program-stage helpers ───────────────────────────────────────────────────

/** The faces the user picked for a Scene Style (`sceneInputFromPreset`). */
export interface SceneFaces {
  /** The text face: a catalog face, an uploaded face, or both (the catalog face is then the upload's fallback). */
  readonly text?: { readonly face?: CaptionFontName; readonly upload?: UploadedFace };
  readonly hero?: CaptionFontName;
}

/** A template face and what it is drawn in instead. */
export type SceneFaceMap = ReadonlyMap<CaptionFontName, { readonly face: CaptionFontName; readonly upload?: UploadedFace }>;

/** Which template faces take which user face; null when nothing changes. */
export function sceneFaceMap(capabilities: SceneCapabilities, faces: SceneFaces | undefined): SceneFaceMap | null {
  if (!faces || sceneLocked(capabilities, "faces")) return null;
  const map = new Map<CaptionFontName, { face: CaptionFontName; upload?: UploadedFace }>();
  for (const group of capabilities.faces) {
    const chosen = group.id === "text" ? faces.text?.face : faces.hero;
    const upload = group.id === "text" ? faces.text?.upload : undefined;
    if (!chosen && !upload) continue;
    for (const face of group.faces) {
      // A face in two groups keeps its first group's choice.
      if (map.has(face)) continue;
      const mapped = chosen ?? face;
      if (mapped === face && !upload) continue;
      map.set(face, upload ? { face: mapped, upload } : { face: mapped });
    }
  }
  return map.size > 0 ? map : null;
}

/** `measure` answering a template face in the face it is mapped to. Applied exactly once, inside the program's measure. */
export function faceMappedMeasure(measure: Measure, map: SceneFaceMap): Measure {
  return (text, face, sizePx, letterSpacingEm, upload) => {
    const mapped = map.get(face);
    if (!mapped) return upload ? measure(text, face, sizePx, letterSpacingEm, upload) : measure(text, face, sizePx, letterSpacingEm);
    return mapped.upload ? measure(text, mapped.face, sizePx, letterSpacingEm, mapped.upload) : measure(text, mapped.face, sizePx, letterSpacingEm);
  };
}

/** The program's pieces in the mapped faces: every text piece in a mapped template face, decorations in that face included. */
export function remapPieceFaces(pieces: readonly Piece[], map: SceneFaceMap): Piece[] {
  return pieces.map((piece) => {
    if (piece.kind !== "text") return piece;
    const mapped = map.get(piece.face);
    if (!mapped) return piece;
    const { upload: _upload, ...rest } = piece;
    return { ...rest, face: mapped.face, ...(mapped.upload ? { upload: mapped.upload } : {}) } satisfies TextPiece;
  });
}

/**
 * A template's own case for a word, unless the user chose one: the plan has then already applied the preset's case to every
 * word (`textTransform`), so the text is kept as it is. `upper` is the template's own rule (default `toUpperCase`, as the
 * templates always did). Probe strings (`"H"`) are never cased through this.
 */
export function sceneCase(input: Pick<SceneInput, "keepCase">, text: string, upper: (text: string) => string = (value) => value.toUpperCase()): string {
  return input.keepCase ? text : upper(text);
}

/** An extra template colour: the user's, else the template's own. */
export function sceneColour(input: Pick<SceneInput, "colours">, colour: SceneExtraColour): string {
  return input.colours.extra?.[colour.id] ?? colour.default;
}

/**
 * A template's hideable elements, declared once: the capability list, the tag a piece carries (`element("cursor")`) and the
 * program's question for an effect intertwined with the word (`hidden(input, "slices")`). Both take only declared ids, so a
 * misspelt tag does not compile.
 */
export function sceneElements<const Id extends string>(elements: readonly { readonly id: Id; readonly label: string }[]): {
  readonly elements: readonly { readonly id: Id; readonly label: string }[];
  readonly element: (id: Id) => Id;
  readonly hidden: (input: Pick<SceneInput, "hidden">, id: Id) => boolean;
} {
  return { elements, element: (id) => id, hidden: (input, id) => input.hidden?.includes(id) === true };
}

// ─── Look stage ──────────────────────────────────────────────────────────────

export type SceneShadowStyle = "soft" | "hard" | "glow";

/** The look stage's paint: absent fields leave the template's own. */
export interface SceneLookPaint {
  /** A user outline (canvas px, outside the contour), or `"none"` to strip the template's outlines. */
  readonly outline?: { readonly widthPx: number; readonly colour: string } | "none";
  /** A user word shadow, or `"none"` to remove the template's word shadows and its shadow pieces. */
  readonly shadow?: { readonly kind: SceneShadowStyle; readonly colour: string } | "none";
  /** Element ids to drop (unknown ids are ignored). */
  readonly hidden?: readonly string[];
}

/** The look a scene input carries (`SceneInput.look`): the paint without hidden elements, which are a program input (`SceneInput.hidden`). */
export type SceneLookInput = Pick<SceneLookPaint, "outline" | "shadow">;

/** The three shadow kinds, in em of the word's size. */
export const SCENE_SHADOW_EM: Readonly<Record<SceneShadowStyle, { readonly dx: number; readonly dy: number; readonly blur: number; readonly alpha: number }>> = {
  soft: { dx: 0, dy: 0.04, blur: 0.08, alpha: 0.55 },
  hard: { dx: 0.04, dy: 0.05, blur: 0, alpha: 0.9 },
  glow: { dx: 0, dy: 0, blur: 0.14, alpha: 0.85 },
};

/** The look's part of a build's identity, as a string; "" for no look. */
export function sceneLookKey(paint: SceneLookPaint | undefined): string {
  if (!paint) return "";
  const { outline, shadow, hidden } = paint;
  if (outline === undefined && shadow === undefined && (!hidden || hidden.length === 0)) return "";
  return JSON.stringify([
    outline === undefined ? null : outline === "none" ? "none" : [outline.widthPx, outline.colour.toUpperCase()],
    shadow === undefined ? null : shadow === "none" ? "none" : [shadow.kind, shadow.colour.toUpperCase()],
    hidden && hidden.length > 0 ? [...hidden].sort() : null,
  ]);
}

/** A piece's role: a word (its text is a spoken word), a copy of one, a hideable element, or a shadow drawn as a piece. */
export function pieceRole(piece: Piece): "word" | "copy" | "element" | "shade" | "shape" {
  if (piece.shade) return "shade";
  if (piece.element !== undefined) return "element";
  if (piece.copy) return "copy";
  return piece.kind === "text" ? "word" : "shape";
}

export const isWordPiece = (piece: Piece): piece is TextPiece => piece.kind === "text" && piece.element === undefined && !piece.copy && !piece.shade;

/** A piece the look dresses with a shade and an outline copy: a word, or a copy marked as its word's visible `ink`. */
export const isDressedPiece = (piece: Piece): piece is TextPiece => piece.kind === "text" && !piece.shade && ((piece.element === undefined && !piece.copy) || piece.ink === true);

/** A template outline: a stroke whose colour differs from the fill on a filled word or copy (glyph weight and hollow designs stay). */
function hasTemplateOutline(piece: TextPiece): boolean {
  return piece.stroke !== undefined && (piece.fillAlpha ?? 1) !== 0 && piece.stroke.colour.toUpperCase() !== piece.fill.toUpperCase();
}

/** The cue a piece belongs to: the `<scene>:<cue>` prefix of its id. */
const cueOf = (piece: Piece) => {
  const first = piece.id.indexOf(":");
  const second = piece.id.indexOf(":", first + 1);
  return second < 0 ? piece.id : piece.id.slice(0, second);
};

const groupOf = (piece: Piece) => `${cueOf(piece)}\0${piece.z}`;

/**
 * A shadow of a word drawn as its own piece (`shade`): the word's silhouette (its fill, and its outline band at `bandPx`) in the
 * shadow's colour, offset by moving the anchor off the pivot (so the pose still turns about the word's pivot), at the word's
 * opacity times the shadow's alpha, blurred by the word's own blur and the shadow's together. A piece, not a `shadows` entry:
 * the Studio paints in piece order and libass puts every `shadows` layer at the bottom of its z, so only a piece is painted in
 * the same place by both.
 */
function shadePiece(word: TextPiece, shadow: Shadow, id: string, bandPx: number): TextPiece {
  const { shadows: _shadows, stroke: _stroke, ink: _ink, track, ...rest } = word;
  const { colour: _colour, ...motion } = track;
  const origin = word.origin ?? { dx: 0, dy: 0 };
  const o: Frames = motion.o ? motion.o.map(([t, value, ease]) => (ease ? [t, value * shadow.alpha, ease] : [t, value * shadow.alpha])) : [[word.fromMs, shadow.alpha]];
  const blur: Frames | undefined = motion.blur
    ? motion.blur.map(([t, value, ease]) => (ease ? [t, Math.hypot(value, shadow.blur), ease] : [t, Math.hypot(value, shadow.blur)]))
    : shadow.blur > 0
      ? [[word.fromMs, shadow.blur]]
      : undefined;
  return {
    ...rest,
    id,
    shade: true,
    origin: { dx: origin.dx - shadow.dx, dy: origin.dy - shadow.dy },
    track: { ...motion, o, ...(blur ? { blur } : {}) },
    fill: shadow.colour,
    ...(bandPx > 0 ? { stroke: { widthPx: bandPx, colour: shadow.colour } } : {}),
  };
}

/**
 * The look over a built scene. Hidden elements are dropped. A set outline strips the template outlines of words and copies, and a
 * width adds one stroke-only copy of each word under the cue's word fills. A copy marked `ink` is dressed as a word. A set shadow drops the template's word shadows and its
 * shadow pieces and, for a kind, adds one shadow piece per filled word. Shadows and outline copies are pieces placed at the head of
 * their cue's layer (just before its first word): shadows, then outline copies, then the words, so every renderer paints them in
 * that order. With an outline drawn, the template's own word shadows become such pieces too (the outline copy sits between them
 * and the word).
 */
export function applySceneLook(scene: CaptionScene, paint: SceneLookPaint | undefined): CaptionScene {
  if (!paint || sceneLookKey(paint) === "") return scene;
  const hidden = new Set(paint.hidden ?? []);
  const { outline, shadow } = paint;
  const drawn = outline !== undefined && outline !== "none" && outline.widthPx > 0 ? outline : null;
  const kept: Piece[] = [];
  /** Shadow and outline pieces of each (cue, z) layer, in paint order. */
  const shades = new Map<string, Piece[]>();
  const copies = new Map<string, Piece[]>();
  const add = (into: Map<string, Piece[]>, group: string, piece: Piece) => {
    const list = into.get(group);
    if (list) list.push(piece);
    else into.set(group, [piece]);
  };
  let changed = false;
  for (const piece of scene.pieces) {
    if ((piece.element !== undefined && hidden.has(piece.element)) || (piece.shade && shadow !== undefined)) {
      changed = true;
      continue;
    }
    if (piece.kind !== "text") {
      kept.push(piece);
      continue;
    }
    const word = piece.element === undefined && !piece.copy && !piece.shade;
    const dressed = isDressedPiece(piece);
    let next: TextPiece = piece;
    if (outline !== undefined && (word || piece.copy) && hasTemplateOutline(piece)) {
      const { stroke: _stroke, ...rest } = next;
      next = rest;
    }
    if (dressed) {
      const group = groupOf(piece);
      const filled = (piece.fillAlpha ?? 1) !== 0;
      const band = (drawn?.widthPx ?? 0) + (next.stroke?.widthPx ?? 0);
      // A set shadow replaces a filled word's own (a hollow word keeps its own unless the shadow is "none"). With an outline drawn,
      // the shadows a word keeps become pieces under its outline copy.
      const replaced = shadow === "none" || (shadow !== undefined && filled);
      const own = !replaced && drawn ? next.shadows : undefined;
      if ((replaced || own) && next.shadows) {
        const { shadows: _shadows, ...rest } = next;
        next = rest;
      }
      if (shadow !== undefined && shadow !== "none" && filled) {
        const em = SCENE_SHADOW_EM[shadow.kind];
        const user: Shadow = { dx: em.dx * piece.sizePx, dy: em.dy * piece.sizePx, blur: em.blur * piece.sizePx, colour: shadow.colour, alpha: em.alpha };
        add(shades, group, shadePiece(next, user, `${piece.id}:look-shade`, band));
      }
      for (const [at, template] of (own ?? []).entries()) add(shades, group, shadePiece(next, template, `${piece.id}:look-shade${at}`, band));
      if (drawn) {
        const { shadows: _shadows, ink: _ink, track, ...rest } = next;
        const { colour: _colour, ...motion } = track;
        add(copies, group, { ...rest, id: `${piece.id}:look-outline`, track: motion, copy: true, fill: drawn.colour, fillAlpha: 0, stroke: { widthPx: drawn.widthPx + (next.stroke?.widthPx ?? 0), colour: drawn.colour } });
      }
    }
    if (next !== piece) changed = true;
    kept.push(next);
  }
  if (shades.size === 0 && copies.size === 0) return changed ? { ...scene, pieces: kept } : scene;
  const pieces: Piece[] = [];
  for (const piece of kept) {
    if (isDressedPiece(piece)) {
      const group = groupOf(piece);
      const before = [...(shades.get(group) ?? []), ...(copies.get(group) ?? [])];
      if (before.length > 0) {
        pieces.push(...before);
        shades.delete(group);
        copies.delete(group);
      }
    }
    pieces.push(piece);
  }
  return { ...scene, pieces };
}

/** The upload key of a face choice, for build keys. */
export const sceneFacesKey = (faces: SceneFaces | undefined): unknown =>
  faces ? [faces.text?.face ?? null, faces.text?.upload ? uploadedFaceKey(faces.text.upload) : null, faces.hero ?? null] : null;
