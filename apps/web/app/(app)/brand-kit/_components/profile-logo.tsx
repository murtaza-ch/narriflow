"use client";

import { useState, type DragEvent } from "react";
import { Box, Flex, Grid, Image, Stack, Text, chakra } from "@chakra-ui/react";
import { ImageOff, ImageUp, Upload as UploadIcon, X } from "lucide-react";
import { BRAND_LOGO_MAX_BYTES, brandLogoContentTypeSchema, type BrandLogo, type BrandVisualIdentity, type LogoPosition } from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { Slider } from "@narriflow/ui/components/slider";
import { Spinner } from "@narriflow/ui/components/spinner";
import { toaster } from "@narriflow/ui/components/toaster";
import { LOGO_GRID } from "@/lib/brand-preview-collisions";
import { failureMessage, useBrandApi } from "./brand-api";
import { Panel } from "./brand-kit-ui";
import { DEFAULT_LOGO_PLACEMENT, LockedEdit, useProfileEditor, type ProfileEditAccess } from "./profile-editor";

const ACCEPT = brandLogoContentTypeSchema.options.join(",");

const POSITION_LABEL: Record<LogoPosition, string> = {
  "top-left": "Top left",
  "top-center": "Top center",
  "top-right": "Top right",
  "mid-left": "Middle left",
  center: "Center",
  "mid-right": "Middle right",
  "bot-left": "Bottom left",
  "bot-center": "Bottom center",
  "bot-right": "Bottom right",
};

/** Applied to whatever identity is current when the write goes out, so a colour saved meanwhile is kept. */
function withLogo(change: (logo: BrandLogo) => BrandLogo | null) {
  return (identity: BrandVisualIdentity): BrandVisualIdentity => (identity.logo ? { ...identity, logo: change(identity.logo) } : identity);
}

/**
 * The brand's logo: the empty section is the drop target itself; with a logo,
 * its place on the 3x3 grid, size and opacity, each shown in the preview at
 * once (sliders save on release). Upload, replace and moving need the plan;
 * removing is cleanup any manager can do.
 */
export function ProfileLogoPanel({ access, canClear }: { access: ProfileEditAccess; canClear: boolean }) {
  const { mutations } = useBrandApi();
  const { identity, logo, uploadingLogo, editIdentity, showLocalLogo } = useProfileEditor();
  const [dragging, setDragging] = useState(false);
  const canEdit = access.mode === "edit";
  const settings = identity.logo;

  async function upload(file: File) {
    const type = brandLogoContentTypeSchema.safeParse(file.type);
    if (!type.success) {
      toaster.create({ type: "error", title: "Use a PNG, SVG, JPEG or WebP file" });
      return;
    }
    if (file.size > BRAND_LOGO_MAX_BYTES) {
      toaster.create({ type: "error", title: "Logos can be up to 2 MB" });
      return;
    }
    const url = URL.createObjectURL(file);
    showLocalLogo({ url, key: null });
    try {
      const { key, uploadUrl, contentType } = await mutations.presignLogoUpload({ contentType: type.data, sizeBytes: file.size });
      const put = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": contentType }, body: file });
      if (!put.ok) throw new Error(`Upload failed (${put.status})`);
      showLocalLogo({ url, key });
      // Only the logo changes: placement carries over from the logo it replaces.
      const saved = await editIdentity((current) => ({ ...current, logo: { ...DEFAULT_LOGO_PLACEMENT, ...current.logo, storageKey: key } }));
      if (!saved) showLocalLogo(null);
    } catch (error) {
      showLocalLogo(null);
      toaster.create({ type: "error", title: "Logo upload failed", description: failureMessage(error) });
    }
  }

  function remove() {
    showLocalLogo(null);
    void editIdentity((current) => ({ ...current, logo: null }));
  }

  const dropProps = canEdit
    ? {
        onDragOver: (event: DragEvent) => {
          event.preventDefault();
          setDragging(true);
        },
        onDragLeave: () => setDragging(false),
        onDrop: (event: DragEvent) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files?.[0];
          if (file) void upload(file);
        },
      }
    : {};

  const picker = (
    <chakra.input
      type="file"
      accept={ACCEPT}
      disabled={uploadingLogo}
      srOnly
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.currentTarget.value = "";
        if (file) void upload(file);
      }}
    />
  );

  if (!logo && !settings) {
    return (
      <Panel title="Logo" action={<LockedEdit access={access} label="Upload" />}>
        {canEdit ? (
          <Flex
            as="label"
            direction="column"
            align="center"
            justify="center"
            gap="2"
            minH="36"
            px="6"
            borderRadius="l2"
            bg={dragging ? "accent.subtle" : "bg.soft"}
            color={dragging ? "accent.fg" : "fg.muted"}
            textAlign="center"
            cursor="pointer"
            transition="background 160ms ease, color 160ms ease"
            _hover={{ bg: dragging ? "accent.subtle" : "bg.muted", color: "fg" }}
            _focusWithin={{ outline: "2px solid", outlineColor: "border.focus", outlineOffset: "2px" }}
            {...dropProps}
          >
            {picker}
            <ImageUp size={22} />
            <Text fontSize="14px" fontWeight="500" color="fg">
              Drop your logo here, or choose a file
            </Text>
            <Text fontSize="12px">PNG or SVG with a transparent background · up to 2 MB</Text>
          </Flex>
        ) : (
          <Text fontSize="13px" color="fg.muted">
            No logo yet.
          </Text>
        )}
      </Panel>
    );
  }

  const placement = settings ?? { ...DEFAULT_LOGO_PLACEMENT, storageKey: "" };
  return (
    <Panel title="Logo" action={<LockedEdit access={access} label="Edit" />}>
      <Grid templateColumns={{ base: "1fr", sm: "auto minmax(0, 1fr)" }} gap={{ base: "5", sm: "6" }} alignItems="start">
        <Stack gap="2.5" align={{ base: "stretch", sm: "flex-start" }}>
          <Flex
            position="relative"
            w={{ base: "full", sm: "40" }}
            h="28"
            align="center"
            justify="center"
            borderRadius="l2"
            overflow="hidden"
            outline={dragging ? "2px solid" : undefined}
            outlineColor="accent.solid"
            style={{ background: identity.secondaryColor }}
            {...dropProps}
          >
            {logo ? <Image src={logo.url} alt="Brand logo" maxW="70%" maxH="70%" objectFit="contain" /> : <ImageOff size={20} color="var(--chakra-colors-fg-subtle)" aria-label="Logo file unavailable" />}
            {uploadingLogo ? (
              <Flex position="absolute" inset="0" align="center" justify="center" bg="studio.scrim">
                <Spinner size="sm" color="studio.fg" />
              </Flex>
            ) : null}
          </Flex>
          <Flex gap="1" wrap="wrap">
            {canEdit ? (
              <Button asChild size="sm" variant="subtle" disabled={uploadingLogo}>
                <Box as="label" cursor={uploadingLogo ? "not-allowed" : "pointer"}>
                  {picker}
                  <UploadIcon size={13} /> Replace
                </Box>
              </Button>
            ) : null}
            {canClear ? (
              <Button size="sm" variant="ghost" disabled={uploadingLogo} onClick={remove}>
                <X size={13} /> Remove
              </Button>
            ) : null}
          </Flex>
        </Stack>

        {canEdit && settings ? (
          <Stack gap="5" minW="0">
            <Stack gap="2">
              <Text fontSize="13px" fontWeight="500">
                Position
              </Text>
              <PositionGrid value={settings.position} onChange={(position) => void editIdentity(withLogo((current) => ({ ...current, position })))} />
            </Stack>
            <LogoSlider
              label="Size"
              min={5}
              max={40}
              value={placement.scalePct}
              onPreview={(scalePct) => void editIdentity(withLogo((current) => ({ ...current, scalePct })), { commit: false, key: "logo" })}
              onCommit={(scalePct) => void editIdentity(withLogo((current) => ({ ...current, scalePct })), { key: "logo" })}
            />
            <LogoSlider
              label="Opacity"
              min={10}
              max={100}
              value={placement.opacity}
              onPreview={(opacity) => void editIdentity(withLogo((current) => ({ ...current, opacity })), { commit: false, key: "logo" })}
              onCommit={(opacity) => void editIdentity(withLogo((current) => ({ ...current, opacity })), { key: "logo" })}
            />
          </Stack>
        ) : (
          <Text fontSize="13px" color="fg.muted">
            {POSITION_LABEL[placement.position]} · {placement.scalePct}% wide · {placement.opacity}% opacity
          </Text>
        )}
      </Grid>
    </Panel>
  );
}

function LogoSlider({ label, min, max, value, onPreview, onCommit }: { label: string; min: number; max: number; value: number; onPreview: (value: number) => void; onCommit: (value: number) => void }) {
  return (
    <Slider
      label={label}
      showValueText
      min={min}
      max={max}
      value={value}
      onValueChange={(next) => onPreview(next as number)}
      onValueChangeEnd={(next) => onCommit(next as number)}
    />
  );
}

/** The 3x3 grid as a small frame: one button per place, the current one in accent. */
function PositionGrid({ value, onChange }: { value: LogoPosition; onChange: (position: LogoPosition) => void }) {
  return (
    <Grid role="radiogroup" aria-label="Logo position" templateColumns="repeat(3, 1fr)" gap="1" p="1" w="28" aspectRatio={9 / 12} borderRadius="10px" bg="bg.soft">
      {LOGO_GRID.map((position) => {
        const selected = position === value;
        return (
          <chakra.button
            key={position}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={POSITION_LABEL[position]}
            display="flex"
            alignItems="center"
            justifyContent="center"
            borderRadius="6px"
            cursor="pointer"
            transition="background 120ms ease"
            _hover={{ bg: selected ? undefined : "bg.muted" }}
            _focusVisible={{ outline: "2px solid", outlineColor: "border.focus", outlineOffset: "1px" }}
            onClick={() => onChange(position)}
          >
            <Box boxSize={selected ? "3" : "1.5"} borderRadius="full" bg={selected ? "accent.solid" : "fg.subtle"} transition="all 150ms ease" />
          </chakra.button>
        );
      })}
    </Grid>
  );
}
