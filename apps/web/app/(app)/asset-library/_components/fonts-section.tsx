"use client";

import { Flex, Stack, Text } from "@chakra-ui/react";
import { ASSET_LIBRARY_FONT_MAX_BYTES } from "@narriflow/validators";
import type { UploadItem } from "@/lib/asset-upload/upload-engine";
import { formatBytes } from "@/lib/asset-upload/upload-messages";
import { DropSection } from "./drop-section";
import { FontTile, useFontPreview } from "./font-tile";
import type { FontRow } from "./library-api";
import { Cell, InFlightTile, LibraryGrid, ListFailure, SkeletonTiles, type UploadHelp, UploadTile } from "./library-grid";
import { EMPTY_COPY, EmptyHero } from "./library-heroes";
import { TileMenu } from "./tile-menu";

export const FONT_ACCEPT = ".ttf,.otf,.woff2,font/ttf,font/otf,font/woff2";
export const FONT_HELP = "TTF, OTF or WOFF2, up to 20 MB.";
const FONT_HELP_DETAILS: UploadHelp = {
  rows: [{ kind: "font", formats: ["TTF", "OTF", "WOFF2"] }],
  limits: [{ before: "Up to", value: formatBytes(ASSET_LIBRARY_FONT_MAX_BYTES), after: "each" }],
};

function LibraryFontTile({
  font,
  highlighted,
  canDelete,
  fontAccess,
  onDownload,
  onDelete,
}: {
  font: FontRow;
  highlighted: boolean;
  canDelete: boolean;
  fontAccess: (id: string) => Promise<{ url: string }>;
  onDownload: (font: FontRow) => void;
  onDelete: (font: FontRow) => void;
}) {
  const state = useFontPreview(font, fontAccess);
  const name = `${font.family} ${font.style}`;
  return (
    <FontTile
      font={font}
      state={state}
      highlighted={highlighted}
      menu={<TileMenu id={font.id} name={name} canDelete={canDelete} onDownload={() => onDownload(font)} onDelete={() => onDelete(font)} />}
    />
  );
}

export function FontsSection({
  fonts,
  status,
  count,
  inFlight,
  highlighted,
  canUpload,
  canDelete,
  fontAccess,
  onFiles,
  onRetry,
  onDownload,
  onDelete,
}: {
  fonts: readonly FontRow[];
  status: "pending" | "error" | "success";
  /** `used/limit` from the summary; null when the summary has not answered. */
  count: { used: number; limit: number | null } | null;
  inFlight: readonly UploadItem[];
  highlighted: ReadonlySet<string>;
  canUpload: boolean;
  canDelete: boolean;
  fontAccess: (id: string) => Promise<{ url: string }>;
  onFiles: (files: File[]) => void;
  onRetry: () => void;
  onDownload: (font: FontRow) => void;
  onDelete: (font: FontRow) => void;
}) {
  const empty = status === "success" && fonts.length === 0 && inFlight.length === 0;
  return (
    <DropSection label="Fonts" tint={canUpload} onFiles={onFiles}>
      <Stack gap="4">
        <Flex align="baseline" gap="2">
          <Text as="h2" fontSize="17px" fontWeight="550" letterSpacing="-0.01em" color="fg">
            Fonts
          </Text>
          {count ? (
            <Text fontSize="13px" color="fg.muted" fontVariantNumeric="tabular-nums" aria-label={count.limit === null ? `${count.used} fonts` : `${count.used} of ${count.limit} fonts`}>
              {count.limit === null ? count.used : `${count.used}/${count.limit}`}
            </Text>
          ) : null}
        </Flex>
        {empty ? <EmptyHero copy={EMPTY_COPY.fonts} /> : null}
        <LibraryGrid aria-label="Fonts">
          {canUpload ? (
            <Cell>
              <UploadTile label="Upload font" help={FONT_HELP} details={FONT_HELP_DETAILS} accept={FONT_ACCEPT} onFiles={onFiles} />
            </Cell>
          ) : null}
          {inFlight.map((item) => (
            <Cell key={item.id}>
              <InFlightTile item={item} />
            </Cell>
          ))}
          {fonts.map((font) => (
            <Cell key={font.id}>
              <LibraryFontTile
                font={font}
                highlighted={highlighted.has(font.id)}
                canDelete={canDelete}
                fontAccess={fontAccess}
                onDownload={onDownload}
                onDelete={onDelete}
              />
            </Cell>
          ))}
          {status === "pending" ? <SkeletonTiles /> : null}
        </LibraryGrid>
        {status === "error" ? <ListFailure onRetry={onRetry} /> : null}
      </Stack>
    </DropSection>
  );
}
