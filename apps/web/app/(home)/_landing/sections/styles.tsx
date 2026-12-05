import { CAPTION_PRESETS } from "@narriflow/validators";
import { Lift, Rise } from "../rise";
import { Section, SectionHeader } from "../section-kit";
import { GALLERY_SIZES, GALLERY_TILES } from "./gallery-tiles";
import { type GalleryTileView, StylesGallery } from "./styles-gallery";
import "./styles.css";

const GALLERY_DIR = "/landing/v6/gallery";
const MAIN_ROWS = 3;

/**
 * The tiles dealt into three main rows (7, 7 and 6, every row mixing the shapes), each row turned a different way so
 * the same people never line up in a column, plus the two filler rows for desktop: the other rows' tiles again, reversed.
 */
function galleryRows(): { rows: GalleryTileView[][]; edges: [GalleryTileView[], GalleryTileView[]] } {
  const named = new Map<string, string>(CAPTION_PRESETS.map((preset) => [preset.id, preset.name]));
  const views = GALLERY_TILES.map((tile): GalleryTileView => {
    const name = named.get(tile.preset);
    if (!name) throw new Error(`gallery tile ${tile.id}: unknown preset ${tile.preset}`);
    const size = GALLERY_SIZES[tile.aspect];
    return {
      id: tile.id,
      name,
      width: size.width,
      height: size.height,
      alt: `${tile.alt}, captioned in the ${name} style`,
      video: `${GALLERY_DIR}/${tile.id}.mp4`,
      poster: `${GALLERY_DIR}/${tile.id}.webp`,
    };
  });
  const rows = Array.from({ length: MAIN_ROWS }, (_, row) => {
    const own = views.filter((_, index) => index % MAIN_ROWS === row);
    const turn = (row * 3) % own.length;
    return [...own.slice(turn), ...own.slice(0, turn)];
  });
  return { rows, edges: [[...rows[2]!].reverse(), [...rows[0]!].reverse()] };
}

/**
 * Caption styles (`#styles`): a tilted plane of real clips of every shape, each with a different style
 * burned in by the export's own writer (`apps/media/scripts/landing-gallery-render.ts`).
 */
export function Styles({ presetCount }: { presetCount: number }) {
  return (
    <Section id="styles" className="lx-styles">
      <SectionHeader
        eyebrow="Captions"
        title={<Rise>{presetCount} caption styles. Any shape of video.</Rise>}
        sub="Vertical, square or wide. Every style exports exactly as you see it."
      />
      <Lift step={1} className="lx-styles__stage">
        <StylesGallery {...galleryRows()} />
      </Lift>
    </Section>
  );
}
