import type { Piece, TextPiece } from "./scene";

/**
 * When a spoken word counts as on screen: the floors the readability test checks (`readability-support.ts`) and the templates
 * that start a word from a readable pose tune to (they add their own margin over them). A word reads when some piece carrying it
 * (`carriesWord`) is more opaque than `READABLE_OPACITY`, at least `READABLE_SCALE` of its size on both axes, and blurred no more
 * than `READABLE_BLUR_EM` of its type size.
 */
export const READABLE_OPACITY = 0.5;
export const READABLE_SCALE = 0.5;
/** Blur (px) past this share of the type size smears the letters: a halo or a blur-in that far out does not read. */
export const READABLE_BLUR_EM = 0.08;
/** A piece fainter than this neither covers a word nor counts as one that is covered (`handoff.ts`, `occludedWords`). */
export const COVER_OPACITY = 0.3;

/**
 * A text piece that can carry a spoken word on screen: a word piece, or a visible copy of one (Match's font-flicker cuts and
 * Lyrics' feather draw the word while its base piece is faint). Shades and element-only decorations never carry it.
 */
export const carriesWord = (piece: Piece): piece is TextPiece => piece.kind === "text" && !piece.shade && (piece.element === undefined || piece.copy === true);
