"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "@tanstack/react-query";
import { Box, Flex, Menu, Portal, Stack, Text } from "@chakra-ui/react";
import { ChevronDown, Copy, Gem, X } from "lucide-react";
import { brandColorsFromCaption, CAPTION_PRESETS, type CaptionPresetId, type NamedCaptionPreset } from "@narriflow/validators";
import type { CreateBrandTemplateInput } from "@narriflow/api-client/brand";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { toaster } from "@narriflow/ui/components/toaster";
import { LookGallery } from "../../_shared/look-gallery";
import { useUpgrade, type UpgradePrompt } from "../../_components/upgrade";
import { failureMessage, useBrandApi, useIntent } from "./brand-api";
import { BrandMark, type BrandColors } from "./brand-kit-ui";
import { draftFromCatalog, nameForNewLook } from "./look-draft";

/** A brand a catalog look can be added to. */
export interface CatalogBrand {
  id: string;
  name: string;
  colors: BrandColors;
  logoUrl: string | null;
  /** Its stored default look; a first look becomes the default. */
  defaultTemplateId: string | null;
  lookNames: string[];
}

export interface CatalogLooksAccess {
  canManage: boolean;
  /** Why a new look can't be saved: an upgrade when a plan lifts it, else `null` (the page explains). */
  createBlocked: { upgrade: UpgradePrompt | null } | null;
  /** Why looks can't join a brand on this plan, with its upgrade. */
  brandUpgrade: UpgradePrompt | null;
}

/** "Use in a brand": the catalog look in that brand's colours, named apart from its looks. */
export function lookForBrand(named: NamedCaptionPreset, brand: CatalogBrand): CreateBrandTemplateInput {
  const { input } = draftFromCatalog(named, { primaryColor: brand.colors.primaryColor, secondaryColor: brand.colors.secondaryColor });
  return {
    ...input,
    name: nameForNewLook(input.name, brand.lookNames),
    profileId: brand.id,
    ...(brand.defaultTemplateId ? {} : { makeDefault: true }),
  };
}

/** Duplicate: the catalog look with its own colours as a caption style of no brand. */
export function styleFromCatalog(named: NamedCaptionPreset, takenNames: readonly string[]): CreateBrandTemplateInput {
  const { input } = draftFromCatalog(named, brandColorsFromCaption(named.preset));
  return { ...input, name: nameForNewLook(input.name, takenNames) };
}

/**
 * The built-in caption looks: the code catalog with categories and search.
 * Picking a look offers its two actions: add it to a brand (opening that
 * brand's studio on it) or duplicate it into a caption style of your own.
 */
export function CatalogLooks({ brands, myStyleNames, access }: { brands: CatalogBrand[]; myStyleNames: string[]; access: CatalogLooksAccess }) {
  const router = useRouter();
  const { openUpgrade } = useUpgrade();
  const { mutations, invalidate } = useBrandApi();
  const intent = useIntent<CreateBrandTemplateInput>();
  const [selectedId, setSelectedId] = useState<CaptionPresetId | null>(null);
  // The new look's page opens once it exists; the bar stays busy until then.
  const [opening, setOpening] = useState(false);
  const selected = selectedId ? CAPTION_PRESETS.find((named) => named.id === selectedId) ?? null : null;

  const create = useMutation({
    mutationFn: async (request: { body: CreateBrandTemplateInput; href: (id: string) => string }) => {
      const look = await mutations.createTemplate(request.body, intent.keyFor(request.body));
      return { look, href: request.href(look.id) };
    },
    onSuccess: ({ href }) => {
      intent.complete();
      setOpening(true);
      router.push(href);
      void invalidate();
    },
    onError: (error) => toaster.create({ type: "error", title: "Could not add the look", description: failureMessage(error) }),
  });
  const busy = create.isPending || opening;

  function guarded(run: () => void) {
    if (access.createBlocked?.upgrade) return openUpgrade(access.createBlocked.upgrade);
    run();
  }

  function addToBrand(brand: CatalogBrand) {
    if (!selected) return;
    guarded(() => create.mutate({ body: lookForBrand(selected, brand), href: (id) => `/brand-kit/${brand.id}?section=looks&template=${id}` }));
  }

  function duplicate() {
    if (!selected) return;
    guarded(() => create.mutate({ body: styleFromCatalog(selected, myStyleNames), href: (id) => `/brand-kit/styles/${id}` }));
  }

  // A plan without brands, or without room for another look, offers its upgrade instead of the brand list.
  const lockedBrandUse = access.brandUpgrade ?? access.createBlocked?.upgrade ?? null;
  const blockedWithoutUpgrade = access.createBlocked !== null && access.createBlocked.upgrade === null;
  const upgradeMark = (
    <Box as="span" color="upgrade.fg" display="inline-flex">
      <Gem size={12} aria-hidden />
    </Box>
  );

  return (
    <Stack gap="4">
      <LookGallery value={selectedId} onChange={(id) => setSelectedId((current) => (current === id ? null : id))} disabled={busy} />
      {selected && access.canManage ? (
        <Flex
          position="sticky"
          bottom="4"
          zIndex="docked"
          align="center"
          gap="2"
          wrap="wrap"
          p="2"
          ps="4"
          borderRadius="l3"
          bg="bg.subtle"
          animation="fade-up"
          role="region"
          aria-label={`${selected.name} actions`}
        >
          <Text fontSize="14px" fontWeight="500" flex="1" minW="0" truncate>
            {selected.name}
          </Text>
          {lockedBrandUse ? (
            <Button size="sm" onClick={() => openUpgrade(lockedBrandUse)} aria-haspopup="dialog">
              Use in a brand
              {upgradeMark}
            </Button>
          ) : (
            <Menu.Root positioning={{ placement: "top-end", gutter: 6 }}>
              <Menu.Trigger asChild>
                <Button size="sm" disabled={busy || blockedWithoutUpgrade || brands.length === 0} loading={busy && create.variables?.body.profileId !== undefined}>
                  Use in a brand
                  <ChevronDown size={14} aria-hidden />
                </Button>
              </Menu.Trigger>
              <Portal>
                <Menu.Positioner>
                  <Menu.Content minW="56">
                    {brands.map((brand) => (
                      <Menu.Item key={brand.id} value={brand.id} onClick={() => addToBrand(brand)}>
                        <BrandMark colors={brand.colors} logoUrl={brand.logoUrl} name={brand.name} size={20} />
                        <Text truncate>{brand.name}</Text>
                      </Menu.Item>
                    ))}
                  </Menu.Content>
                </Menu.Positioner>
              </Portal>
            </Menu.Root>
          )}
          <Button size="sm" variant="subtle" onClick={duplicate} disabled={busy || blockedWithoutUpgrade} loading={busy && create.variables?.body.profileId === undefined}>
            <Copy size={14} aria-hidden />
            Duplicate
            {access.createBlocked?.upgrade ? upgradeMark : null}
          </Button>
          <IconButton size="sm" variant="ghost" aria-label="Clear the selection" onClick={() => setSelectedId(null)} disabled={busy}>
            <X size={14} />
          </IconButton>
        </Flex>
      ) : null}
    </Stack>
  );
}
