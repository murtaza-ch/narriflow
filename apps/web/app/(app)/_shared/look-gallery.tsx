"use client";

import { useMemo, useState } from "react";
import { Box, Flex, Grid, InputGroup, Stack, Text, chakra } from "@chakra-ui/react";
import { Check, Search } from "lucide-react";
import { CAPTION_PRESETS, type CaptionPresetId, type NamedCaptionPreset } from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { Input } from "@narriflow/ui/components/input";
import { preloadCaptionCardFaces } from "./caption-card-clip";
import { CardScrollRoot } from "./card-scroll-root";
import { hasRecordedCardClip } from "./caption-card-clips";
import { CaptionPresetCardMedia } from "./caption-preset-card-media";
import { ChoiceChip } from "./choice-chip";
import { filterLooks, lookCategoriesWithLooks, type LookCategory } from "./look-filter";

/**
 * The caption look catalog (`CAPTION_PRESETS`) as playing tiles, narrowed by category chips and a search field. A
 * catalog id in, a catalog id out; `filter` hides looks a caller cannot use. Tiles play only while on screen (the
 * Studio's recorded card clips, or the live sample for a look without one).
 */
export function LookGallery({
  value,
  onChange,
  disabled = false,
  filter,
  maxH,
  fill = false,
}: {
  value: string | null;
  onChange: (id: CaptionPresetId) => void;
  disabled?: boolean;
  filter?: (named: NamedCaptionPreset) => boolean;
  /** Scrolls the tiles inside this height (a panel or dialog); the page scrolls them otherwise. */
  maxH?: string;
  /** Fills a flex column's height (a dialog body): search and categories stay put and only the tiles scroll. */
  fill?: boolean;
}) {
  const [category, setCategory] = useState<LookCategory>("all");
  const [query, setQuery] = useState("");
  const categories = useMemo(() => lookCategoriesWithLooks(CAPTION_PRESETS, filter), [filter]);
  const looks = useMemo(() => filterLooks(CAPTION_PRESETS, { category, query, filter }), [category, query, filter]);
  // Tiles scrolling inside the gallery load their posters as they near its visible area, not all at once.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const scrolls = fill || Boolean(maxH);

  return (
    <Stack gap="3" minW="0" flex={fill ? "1" : undefined} minH={fill ? "0" : undefined}>
      <InputGroup color="fg.subtle" startElement={<Search size={15} />}>
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder="Search looks"
          aria-label="Search looks"
          size="sm"
          fontSize="13px"
        />
      </InputGroup>
      <Flex role="group" aria-label="Look category" gap="1.5" overflowX="auto" pb="0.5" css={{ scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" } }}>
        {categories.map((item) => (
          <ChoiceChip key={item} on={category === item} showMark={false} onToggle={() => setCategory(item)}>
            {item === "all" ? "All" : item}
          </ChoiceChip>
        ))}
      </Flex>
      {looks.length === 0 ? (
        <Stack align="flex-start" gap="2" py="6">
          <Text fontSize="13px" color="fg.muted">
            No looks match {query.trim() ? `“${query.trim()}”` : "this category"}.
          </Text>
          <Button size="xs" variant="subtle" onClick={() => { setQuery(""); setCategory("all"); }}>
            Show every look
          </Button>
        </Stack>
      ) : (
        <Box
          ref={scrolls ? setScroller : undefined}
          flex={fill ? "1" : undefined}
          minH={fill ? "0" : undefined}
          maxH={maxH}
          overflowY={scrolls ? "auto" : undefined}
          mx="-1"
          px="1"
          pt="1"
          pb="1"
        >
          <CardScrollRoot.Provider value={scrolls ? scroller : null}>
            <Grid templateColumns="repeat(auto-fill, minmax(112px, 1fr))" gap="3" rowGap="4">
              {looks.map((named) => (
                <LookTile key={named.id} named={named} selected={value === named.id} disabled={disabled} onSelect={onChange} />
              ))}
            </Grid>
          </CardScrollRoot.Provider>
        </Box>
      )}
    </Stack>
  );
}

function LookTile({ named, selected, disabled, onSelect }: { named: NamedCaptionPreset; selected: boolean; disabled: boolean; onSelect: (id: CaptionPresetId) => void }) {
  return (
    <chakra.button
      type="button"
      aria-label={named.name}
      aria-pressed={selected}
      disabled={disabled}
      onClick={() => onSelect(named.id as CaptionPresetId)}
      onPointerEnter={hasRecordedCardClip(named) ? () => preloadCaptionCardFaces(named.id) : undefined}
      textAlign="left"
      minW="0"
      cursor={disabled ? "default" : "pointer"}
      borderRadius="l2"
      className="group"
      _focusVisible={{ outline: "2px solid", outlineColor: "accent.solid", outlineOffset: "2px" }}
    >
      <Box
        position="relative"
        borderRadius="l2"
        overflow="hidden"
        bg="studio.subtle"
        outline="2px solid"
        outlineColor={selected ? "accent.solid" : "transparent"}
        outlineOffset="2px"
        transition="outline-color 150ms ease"
      >
        <CaptionPresetCardMedia namedPreset={named} imageSizes="140px" />
        {selected ? (
          <Flex position="absolute" top="1.5" right="1.5" boxSize="4.5" borderRadius="full" bg="accent.solid" color="accent.contrast" align="center" justify="center">
            <Check size={11} strokeWidth={3} />
          </Flex>
        ) : null}
      </Box>
      <Text mt="1.5" fontSize="12px" fontWeight="500" color={selected ? "fg" : "fg.muted"} _groupHover={{ color: "fg" }} truncate>
        {named.name}
      </Text>
    </chakra.button>
  );
}
