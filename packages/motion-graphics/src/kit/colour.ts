import { mixColour } from "@narriflow/caption-scene";

/**
 * Palette roles. A family's colour slots are its roles (panel, text, accent, …); everything else a
 * program paints (muted text, a neutral track, text on an accent plate) is derived here, deterministically,
 * so every slot still changes the output and no derived colour needs its own slot.
 */

export { mixColour };

const channels = (hex: string): [number, number, number] => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number];

/** WCAG relative luminance of `#RRGGBB`, 0..1. */
export function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two colours, 1..21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Text for `background`: white whenever it reaches 3:1 (the large and bold text level, which is how
 * graphics set short labels on plates), else whichever of near-black and white contrasts more.
 */
export function contrastText(background: string, dark = "#111111", light = "#FFFFFF"): string {
  const onLight = contrastRatio(background, light);
  if (onLight >= 3) return light;
  return contrastRatio(background, dark) >= onLight ? dark : light;
}

/** Small copy's contrast floor (WCAG AA); 3 is the floor for large copy. */
export const SMALL_TEXT_CONTRAST = 4.5;

/**
 * Secondary text: the text colour pulled `amount` of the way to the panel it sits on, but never past
 * `minContrast` against that panel. A blend that already passes is returned unchanged; one that does not
 * moves back towards the text colour (in 1% steps) until it passes, at most to the text colour itself.
 */
export function mutedText(text: string, panel: string, amount = 0.38, minContrast = SMALL_TEXT_CONTRAST): string {
  let muted = mixColour(text, panel, amount);
  for (let step = Math.floor(amount * 100) - 1; step >= 0 && contrastRatio(muted, panel) < minContrast; step -= 1) muted = mixColour(text, panel, step / 100);
  return muted;
}

/** A quiet track or divider on `panel`: the panel nudged towards the text colour. */
export const neutralTrack = (panel: string, text: string, amount = 0.12): string => mixColour(panel, text, amount);
