"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Box, Flex, Menu, Portal, Text } from "@chakra-ui/react";
import { Check, ChevronDown, ExternalLink, Gem } from "lucide-react";
import { CAPTION_PICKER_FONT_NAMES, type CaptionFontName, type CaptionPreset } from "@narriflow/validators";
import { brandFontReference, brandFontStyle, useBrandFontLibrary, useFontLibraryRefresh } from "@/app/(app)/brand-kit/_components/brand-fonts";
import { PlanLimitNotice } from "@/app/(app)/_components/plan-limit-notice";
import { useUpgrade } from "@/app/(app)/_components/upgrade";
import { ADD_FONTS_HREF, customFontGroup, fontMenuName } from "@/lib/brand-uploads";
import { captionFontStyle } from "../caption-style-engine";
import type { CaptionFontChoice } from "./captions-panel-model";
import { menuItemProps } from "./caption-controls";

const BRAND_ITEM = "brand:";
const ADD_FONTS_ITEM = "add-fonts";

/**
 * A caption font dropdown (plan 5.5): when the row takes uploads, a "Custom fonts" group of the Asset Library's fonts first
 * ("No custom fonts yet" when there are none; without the upload entitlement only the font already in use), then the
 * built-in faces with the style's own face first (tagged "Default"), then "Add fonts", which opens the Asset library in a
 * new tab (or the upgrade prompt without the entitlement). Opening the menu reads the font library again. Every name is
 * drawn in its own face, but a face is only applied once its row scrolls into the open menu (`LazyFace`), so opening the
 * menu loads the dozen faces in view, never the whole catalogue.
 */
export function CaptionFontMenu({
  label,
  value,
  templateFace,
  brand,
  onChange,
}: {
  label: string;
  value: { readonly face: CaptionFontName | null; readonly upload: CaptionPreset["fontAsset"] };
  templateFace: CaptionFontName | null;
  brand: boolean;
  onChange: (choice: CaptionFontChoice) => void;
}) {
  const library = useBrandFontLibrary();
  // Only a menu that lists custom fonts, on a plan that has a font library, reads it again.
  const refresh = useFontLibraryRefresh(brand && library.requirement === null);
  const { openUpgrade } = useUpgrade();
  const upload = value.upload;
  const group = brand ? customFontGroup(library.fonts, library.requirement === null, upload ? [upload.id] : []) : null;
  const uploads = group?.fonts ?? [];
  const selectedUpload = upload ? library.fonts.find((font) => font.id === upload.id && font.fingerprint === upload.fingerprint) : undefined;
  const current = upload ? (selectedUpload ? fontMenuName(selectedUpload.family) : "Saved font") : (value.face ?? "Font");
  const currentStyle = selectedUpload?.face ? brandFontStyle(selectedUpload) : value.face ? captionFontStyle(value.face) : undefined;
  const faces = templateFace ? CAPTION_PICKER_FONT_NAMES.filter((face) => face !== templateFace) : CAPTION_PICKER_FONT_NAMES;
  // One radio value across the groups: the chosen upload, else the chosen face ("" for an upload whose file is gone).
  const selected = upload ? (selectedUpload ? `${BRAND_ITEM}${selectedUpload.id}` : "") : (value.face ?? "");

  const select = (next: string) => {
    if (!next.startsWith(BRAND_ITEM)) return onChange({ kind: "face", face: next as CaptionFontName });
    const font = uploads.find((candidate) => candidate.id === next.slice(BRAND_ITEM.length));
    if (font) onChange({ kind: "upload", upload: brandFontReference(font) });
  };

  return (
    <Box>
      <Menu.Root
        positioning={{ placement: "bottom-start", sameWidth: true }}
        lazyMount
        unmountOnExit
        onOpenChange={({ open }) => {
          if (open) refresh();
        }}
      >
        <Menu.Trigger asChild>
          <Flex
            as="button"
            aria-label={`${label}: ${current}`}
            align="center"
            justify="space-between"
            gap="2"
            w="full"
            minW="0"
            h="40px"
            px="3"
            borderRadius="10px"
            bg="studio.subtle"
            color="studio.fg"
            fontSize="14px"
            cursor="pointer"
            transition="background 120ms ease"
            _hover={{ bg: "studio.surface" }}
            _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" }}
          >
            <Text as="span" truncate style={currentStyle}>
              {current}
            </Text>
            <Box flexShrink={0} color="studio.fgMuted">
              <ChevronDown size={14} aria-hidden />
            </Box>
          </Flex>
        </Menu.Trigger>
        <Portal>
          <Menu.Positioner>
            {/* Portaled — mode-invariant studio tokens only */}
            <Menu.Content p="1" minW="220px" maxH="min(420px, 60vh)" overflowY="auto" bg="studio.raised" borderWidth="0" borderRadius="12px" boxShadow="none" color="studio.fg">
              {group ? (
                <Menu.RadioItemGroup value={selected} onValueChange={({ value: next }) => select(next)}>
                  <GroupLabel>Custom fonts</GroupLabel>
                  {uploads.map((font) => (
                    <FontItem key={font.id} value={`${BRAND_ITEM}${font.id}`} label={`${fontMenuName(font.family)} ${font.style}`}>
                      <LazyFace style={brandFontStyle(font)}>{fontMenuName(font.family)}</LazyFace>
                    </FontItem>
                  ))}
                  {group.empty ? (
                    <Text px="2.5" py="1.5" fontSize="13px" color="studio.fgMuted">
                      No custom fonts yet
                    </Text>
                  ) : null}
                </Menu.RadioItemGroup>
              ) : null}
              <Menu.RadioItemGroup value={selected} onValueChange={({ value: next }) => select(next)}>
                {group ? <GroupLabel>Built-in fonts</GroupLabel> : null}
                {templateFace ? (
                  <FontItem value={templateFace} label={`${templateFace}, default font`} tag="Default">
                    <LazyFace style={captionFontStyle(templateFace)}>{templateFace}</LazyFace>
                  </FontItem>
                ) : null}
                {faces.map((face) => (
                  <FontItem key={face} value={face} label={face}>
                    <LazyFace style={captionFontStyle(face)}>{face}</LazyFace>
                  </FontItem>
                ))}
              </Menu.RadioItemGroup>
              {group ? (
                library.requirement === null ? (
                  <Menu.Item value={ADD_FONTS_ITEM} asChild {...menuItemProps}>
                    <a href={ADD_FONTS_HREF} target="_blank" rel="noopener noreferrer">
                      Add fonts
                      <Box ms="auto" color="studio.fgMuted">
                        <ExternalLink size={14} aria-hidden />
                      </Box>
                    </a>
                  </Menu.Item>
                ) : library.upgrade?.tier ? (
                  <Menu.Item value={ADD_FONTS_ITEM} aria-haspopup="dialog" onClick={() => library.upgrade && openUpgrade(library.upgrade)} {...menuItemProps}>
                    Add fonts
                    <Box ms="auto" color="upgrade.fg">
                      <Gem size={14} aria-hidden />
                    </Box>
                  </Menu.Item>
                ) : null
              ) : null}
            </Menu.Content>
          </Menu.Positioner>
        </Portal>
      </Menu.Root>
      {brand && library.requirement ? <PlanLimitNotice message={library.requirement} upgrade={library.upgrade} /> : null}
      {upload && !selectedUpload?.accessUrl ? (
        <Text fontSize="12px" color="studio.fgMuted" mt="6px">
          Font file unavailable. The built-in font is used in preview and export.
        </Text>
      ) : null}
    </Box>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <Menu.ItemGroupLabel px="2.5" pt="2" pb="1" fontSize="12px" fontWeight="500" color="studio.fgMuted">
      {children}
    </Menu.ItemGroupLabel>
  );
}

function FontItem({ value, label, tag, children }: { value: string; label: string; tag?: string; children: ReactNode }) {
  return (
    <Menu.RadioItem value={value} aria-label={label} {...menuItemProps}>
      {children}
      <Flex ms="auto" align="center" gap="2" flexShrink={0}>
        {tag ? (
          <Text as="span" fontSize="12px" color="studio.fgMuted">
            {tag}
          </Text>
        ) : null}
        <Box w="14px" color="studio.accentFg">
          <Menu.ItemIndicator>
            <Check size={14} />
          </Menu.ItemIndicator>
        </Box>
      </Flex>
    </Menu.RadioItem>
  );
}

/**
 * A font name drawn in its face once it has been on screen: the browser downloads a caption face only when text uses it, so
 * holding the face back until the row intersects keeps an opened menu to the faces in view.
 */
function LazyFace({ style, children }: { style: CSSProperties; children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (seen || !element) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setSeen(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen]);
  return (
    <Text as="span" ref={ref} fontSize="15px" lineHeight="1.2" truncate minW="0" style={seen ? style : undefined}>
      {children}
    </Text>
  );
}
