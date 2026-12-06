"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "@tanstack/react-query";
import { Box, Flex, Menu, Portal, Stack, Text } from "@chakra-ui/react";
import { ChevronDown, Copy, Gem, X } from "lucide-react";
import { brandColorsFromCaption, CAPTION_PRESETS, type CaptionPresetId, type NamedCaptionPreset } from "@narriflow/validators";
import { isApiError } from "@narriflow/api-client";
import type { CreateBrandTemplateInput } from "@narriflow/api-client/brand";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { toaster } from "@narriflow/ui/components/toaster";
import { LookGallery } from "../../_shared/look-gallery";
import { useUpgrade, type UpgradePrompt } from "../../_components/upgrade";
import { kitIsLocked } from "@/lib/brand-uploads";
import { type BrandData, notifyBrandFailure, useBrandApi, useIntent } from "./brand-api";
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
  /** Over the plan's editable kit count: a look can't be added to it (the server refuses with `brand_kit_locked`). */
  locked?: boolean;
}

/**
 * A refused "Use in a brand". A kit that was deleted elsewhere is its own message; a kit that became locked since the
 * page loaded (another tab changed the default) says so in the lock's words; both read the kits again so the
 * destination list is current. Anything else is the generic failure.
 */
export function reportCatalogCreateFailure(error: unknown, invalidate: () => void) {
  if (isApiError(error) && error.code === "brand_profile_not_found") {
    toaster.create({ type: "error", title: "That brand is gone", description: "It was deleted in another tab. Choose another brand." });
    invalidate();
    return;
  }
  notifyBrandFailure(error, "Could not add the look", invalidate);
}

/** The brands a look can be added to: each with the looks it holds and whether the plan has locked it for editing. */
export function catalogBrandsOf(
  profiles: BrandData<"kit">["profiles"],
  looks: readonly { id: string; name: string }[],
  planHasKits: boolean,
): CatalogBrand[] {
  const lookNames = new Map(looks.map((look) => [look.id, look.name]));
  return profiles.map((profile) => ({
    id: profile.id,
    name: profile.name,
    colors: profile.identity,
    logoUrl: profile.logoUrl,
    defaultTemplateId: profile.defaultTemplateId,
    lookNames: profile.templates.flatMap((look) => lookNames.get(look.id) ?? []),
    locked: kitIsLocked(profile, planHasKits),
  }));
}

export interface CatalogLooksAccess {
  canManage: boolean;
  /** Duplicate: why one more style can't be saved; an upgrade when a plan lifts it, else `null` (the page explains). */
  createBlocked: { upgrade: UpgradePrompt | null } | null;
  /** Use in a brand: why a look can't be created into a brand (brands on the plan and room for one more style, together). */
  brandUseBlocked: { upgrade: UpgradePrompt | null } | null;
  /** The line a locked brand's menu entry is explained with (`kitLockedMessage`); shown once when any brand is locked. */
  lockedMessage?: string;
}

/** A create already sent and not yet confirmed: a retry sends this exact body under this key. */
export interface SentCatalogCreate {
  /** The brand's id, or `duplicate` for a style of no brand. */
  target: string;
  presetId: CaptionPresetId;
  body: CreateBrandTemplateInput;
  key: string;
}

/**
 * The create to send for a look and target: the one already sent for them, so
 * a retry after a lost response replays it even though the refreshed brand
 * now lists the name it made; otherwise a new one.
 */
export function catalogCreate(
  sent: readonly SentCatalogCreate[],
  target: string,
  presetId: CaptionPresetId,
  body: () => CreateBrandTemplateInput,
  key: (body: CreateBrandTemplateInput) => string,
): SentCatalogCreate {
  const retry = sent.find((attempt) => attempt.target === target && attempt.presetId === presetId);
  if (retry) return retry;
  const fresh = body();
  return { target, presetId, body: fresh, key: key(fresh) };
}

/**
 * Whether a failed create was definitely refused (a 4xx), so nothing was
 * accepted and nothing is left to replay. A lost connection or response
 * (status 0), a server failure or an unreadable reply may have committed it.
 */
export function wasRefused(error: unknown): boolean {
  return isApiError(error) && error.status >= 400 && error.status < 500;
}

type CatalogAction<Open> = Open | { upgrade: UpgradePrompt } | "blocked";

/**
 * What each action offers for the selected look. A retry of a create already
 * sent for it is always offered: the server replays it whatever the plan
 * shows now, so a quota that refreshed full can't strand it.
 */
export function catalogActions(
  access: CatalogLooksAccess,
  sent: readonly SentCatalogCreate[],
  presetId: CaptionPresetId,
): { brandUse: CatalogAction<"menu">; duplicate: CatalogAction<"ok"> } {
  const retrying = (duplicate: boolean) => sent.some((attempt) => attempt.presetId === presetId && (attempt.target === "duplicate") === duplicate);
  const action = <Open,>(blocked: { upgrade: UpgradePrompt | null } | null, open: Open, retry: boolean): CatalogAction<Open> =>
    retry || !blocked ? open : blocked.upgrade ? { upgrade: blocked.upgrade } : "blocked";
  return {
    brandUse: action(access.brandUseBlocked, "menu", retrying(false)),
    duplicate: action(access.createBlocked, "ok", retrying(true)),
  };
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
  /** Creates sent and not yet confirmed: each is kept until it succeeds or is refused, so its retry replays it. */
  const [sent, setSent] = useState<readonly SentCatalogCreate[]>([]);
  const forget = (attempt: SentCatalogCreate) => setSent((list) => list.filter((entry) => entry !== attempt));
  const selected = selectedId ? CAPTION_PRESETS.find((named) => named.id === selectedId) ?? null : null;

  const create = useMutation({
    mutationFn: async (request: { sent: SentCatalogCreate; href: (id: string) => string }) => {
      const look = await mutations.createTemplate(request.sent.body, request.sent.key);
      return { look, href: request.href(look.id) };
    },
    onSuccess: ({ href }, request) => {
      intent.complete();
      forget(request.sent);
      setOpening(true);
      router.push(href);
      void invalidate();
    },
    onError: (error, request) => {
      if (wasRefused(error)) forget(request.sent);
      reportCatalogCreateFailure(error, () => void invalidate());
    },
  });
  const busy = create.isPending || opening;
  const actions = selected ? catalogActions(access, sent, selected.id) : null;

  function send(target: string, body: () => CreateBrandTemplateInput, href: (id: string) => string) {
    if (!selected) return;
    const next = catalogCreate(sent, target, selected.id, body, (fresh) => intent.keyFor(fresh));
    setSent((list) => (list.includes(next) ? list : [...list, next]));
    create.mutate({ sent: next, href });
  }

  function addToBrand(brand: CatalogBrand) {
    if (!selected || brand.locked) return;
    send(brand.id, () => lookForBrand(selected, brand), (id) => `/brand-kit/${brand.id}?section=looks&template=${id}`);
  }

  function duplicate() {
    if (!selected || !actions) return;
    if (typeof actions.duplicate === "object") return openUpgrade(actions.duplicate.upgrade);
    send("duplicate", () => styleFromCatalog(selected, myStyleNames), (id) => `/brand-kit/styles/${id}`);
  }

  const upgradeMark = (
    <Box as="span" color="upgrade.fg" display="inline-flex">
      <Gem size={12} aria-hidden />
    </Box>
  );

  return (
    <Stack gap="4">
      <LookGallery value={selectedId} onChange={(id) => setSelectedId((current) => (current === id ? null : id))} disabled={busy} />
      {selected && actions && access.canManage ? (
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
          {typeof actions.brandUse === "object" ? (
            <Button size="sm" onClick={() => typeof actions.brandUse === "object" && openUpgrade(actions.brandUse.upgrade)} aria-haspopup="dialog">
              Use in a brand
              {upgradeMark}
            </Button>
          ) : (
            <Menu.Root positioning={{ placement: "top-end", gutter: 6 }}>
              <Menu.Trigger asChild>
                <Button size="sm" disabled={busy || actions.brandUse === "blocked" || brands.every((brand) => brand.locked)} loading={busy && create.variables?.sent.target !== "duplicate"}>
                  Use in a brand
                  <ChevronDown size={14} aria-hidden />
                </Button>
              </Menu.Trigger>
              <Portal>
                <Menu.Positioner>
                  <Menu.Content minW="56">
                    {brands.map((brand) => (
                      <Menu.Item key={brand.id} value={brand.id} disabled={brand.locked} onClick={() => addToBrand(brand)}>
                        <BrandMark colors={brand.colors} logoUrl={brand.logoUrl} name={brand.name} size={20} />
                        <Text truncate>{brand.name}</Text>
                        {brand.locked ? <Text ms="auto" fontSize="12px" color="fg.muted">Locked</Text> : null}
                      </Menu.Item>
                    ))}
                    {brands.some((brand) => brand.locked) && access.lockedMessage ? (
                      <Text px="3" py="2" fontSize="12px" color="fg.muted" maxW="64">
                        {access.lockedMessage}
                      </Text>
                    ) : null}
                  </Menu.Content>
                </Menu.Positioner>
              </Portal>
            </Menu.Root>
          )}
          <Button size="sm" variant="subtle" onClick={duplicate} disabled={busy || actions.duplicate === "blocked"} loading={busy && create.variables?.sent.target === "duplicate"}>
            <Copy size={14} aria-hidden />
            Duplicate
            {typeof actions.duplicate === "object" ? upgradeMark : null}
          </Button>
          <IconButton size="sm" variant="ghost" aria-label="Clear the selection" onClick={() => setSelectedId(null)} disabled={busy}>
            <X size={14} />
          </IconButton>
        </Flex>
      ) : null}
    </Stack>
  );
}
