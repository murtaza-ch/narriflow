"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Box, Flex, Menu, Portal, Text } from "@chakra-ui/react";
import { Check, ChevronDown } from "lucide-react";
import { CAPTION_PICKER_FONT_NAMES, type CaptionFontName, type CaptionPreset } from "@narriflow/validators";
import { brandFontReference, brandFontStyle, useBrandFontLibrary } from "@/app/(app)/brand-kit/_components/brand-fonts";
import { PlanLimitNotice } from "@/app/(app)/_components/plan-limit-notice";
import { captionFontStyle } from "../caption-style-engine";
import { type CaptionFontChoice, captionFontUploads } from "./captions-panel-model";
import { menuItemProps } from "./caption-controls";

const BRAND_ITEM = "brand:";

/**
 * A caption font dropdown: the style's own face first (tagged "Default") when it has one, the brand's uploads when the row takes
 * them, then the picker faces. Every name is drawn in its own face, but a face is only applied once its row scrolls into the
 * open menu (`LazyFace`), so opening the menu loads the dozen faces in view, never the whole catalogue.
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
  const uploads = captionFontUploads(library, brand);
  const upload = value.upload;
  const selectedUpload = upload ? library.fonts.find((font) => font.id === upload.id && font.fingerprint === upload.fingerprint) : undefined;
  const current = upload ? (selectedUpload?.family ?? "Saved font") : (value.face ?? "Font");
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
      <Menu.Root positioning={{ placement: "bottom-start", sameWidth: true }} lazyMount unmountOnExit>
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
              {templateFace ? (
                <Menu.RadioItemGroup value={selected} onValueChange={({ value: next }) => select(next)}>
                  <FontItem value={templateFace} label={`${templateFace}, default font`} tag="Default">
                    <LazyFace style={captionFontStyle(templateFace)}>{templateFace}</LazyFace>
                  </FontItem>
                </Menu.RadioItemGroup>
              ) : null}
              {uploads.length > 0 ? (
                <Menu.RadioItemGroup value={selected} onValueChange={({ value: next }) => select(next)}>
                  <GroupLabel>Brand fonts</GroupLabel>
                  {uploads.map((font) => (
                    <FontItem key={font.id} value={`${BRAND_ITEM}${font.id}`} label={`${font.family} ${font.style}`}>
                      <LazyFace style={brandFontStyle(font)}>{font.family}</LazyFace>
                    </FontItem>
                  ))}
                </Menu.RadioItemGroup>
              ) : null}
              <Menu.RadioItemGroup value={selected} onValueChange={({ value: next }) => select(next)}>
                {uploads.length > 0 || templateFace ? <GroupLabel>Fonts</GroupLabel> : null}
                {faces.map((face) => (
                  <FontItem key={face} value={face} label={face}>
                    <LazyFace style={captionFontStyle(face)}>{face}</LazyFace>
                  </FontItem>
                ))}
              </Menu.RadioItemGroup>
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
