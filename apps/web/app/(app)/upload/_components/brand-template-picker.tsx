"use client";

import { type ReactNode, useState } from "react";
import { Box, chakra, Flex, Grid, Popover, Portal, Stack, Text } from "@chakra-ui/react";
import Link from "next/link";
import { type BrandTemplateSummary, PLAN_CATALOG } from "@narriflow/validators";
import { Ban, Check, ChevronDown, Plus, Search } from "lucide-react";
import { StyleThumb } from "../../_shared/style-thumb";
import { BrandMark } from "../../brand-kit/_components/brand-kit-ui";
import { featureUpgradePrompt } from "@/lib/feature-upgrade-prompt";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import { useUpgrade } from "../../_components/upgrade";
import { PICKER_TRIGGER_PROPS, PickerLink, PickerRow, PickerThumb } from "./picker-tiles";

/** A Brand Profile as the upload screen offers it. */
export interface UploadBrandProfile {
  id: string;
  name: string;
  defaultTemplateId: string | null;
  templates: Array<{ id: string; name: string }>;
  identity: { primaryColor: string; secondaryColor: string; accentColor: string | null };
  /** The profile's signed logo link; null without one. */
  logoUrl?: string | null;
}

export interface BrandTemplatePickerProps {
  builtIns: BrandTemplateSummary[];
  mine: BrandTemplateSummary[];
  profiles: UploadBrandProfile[];
  /** The chosen Brand Profile, or null for no brand. */
  profileValue: string | null;
  /** The chosen look (caption style); null is the default look, which intake resolves at import. */
  value: string | null;
  /** A brand brings its own default look; no brand brings the default look (null). */
  onProfileChange: (profileId: string | null, templateId: string | null) => void;
  onChange: (templateId: string | null) => void;
  /** The look an import with no brand gets now, for previews only; it is never submitted. */
  noBrandTemplateId: string | null;
  /** Hides the look: the intake applies the brand's default look. */
  profileOnly?: boolean;
}

/** The brand's colors (user values, so literal by design). */
function BrandPalette({ profile }: { profile: UploadBrandProfile | null }) {
  if (!profile) return null;
  const { primaryColor, secondaryColor, accentColor } = profile.identity;
  return (
    <Flex flexShrink={0} gap="1" aria-hidden>
      {[primaryColor, secondaryColor, accentColor].filter((color): color is string => Boolean(color)).map((color, index) => (
        <Box key={`${color}-${index}`} w="2" h="4" borderRadius="3px" bg={color} />
      ))}
    </Flex>
  );
}

/**
 * The brand, chosen by its look: a tile that plays the current look beside the
 * brand's colors and opens one panel of brands and, below them, the looks that
 * brand offers. Plan gating and the way to make a brand stay in the panel.
 */
export function BrandTemplatePicker(props: BrandTemplatePickerProps) {
  const { builtIns, mine, profiles, profileValue, value, profileOnly = false } = props;
  const [open, setOpen] = useState(false);
  const profile = profiles.find((candidate) => candidate.id === profileValue) ?? null;
  const templates = [...mine, ...builtIns];
  const defaultLookId = profile ? profile.defaultTemplateId : props.noBrandTemplateId;
  const look = templates.find((template) => template.id === (profileOnly ? defaultLookId : (value ?? defaultLookId))) ?? null;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(details) => setOpen(details.open)}
      positioning={{ placement: "bottom-end", offset: { mainAxis: 6 }, fitViewport: true }}
      lazyMount
      unmountOnExit
    >
      <Popover.Trigger asChild>
        <chakra.button type="button" aria-label={`Brand: ${profile?.name ?? "No brand"}${look ? `, ${look.name} look` : ""}`} {...PICKER_TRIGGER_PROPS}>
          <PickerThumb preset={look?.captionPreset ?? null} seed={look?.id ?? "none"} empty={<Text fontSize="11px" fontWeight="600">Aa</Text>} />
          <Stack gap="0" flex="1" minW="0">
            <Text fontSize="13px" fontWeight="500" color="fg" truncate>
              {profile?.name ?? "No brand"}
            </Text>
            <Text fontSize="12px" color="fg.muted" truncate>
              {look ? `${look.name} look` : "Standard captions"}
            </Text>
          </Stack>
          <BrandPalette profile={profile} />
          <Box color="fg.muted" flexShrink={0}>
            <ChevronDown size={15} />
          </Box>
        </chakra.button>
      </Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          {/* Block, not the default flex column: a capped flex column shrinks its rows instead of scrolling. */}
          <Popover.Content display="block" w="min(520px, calc(100vw - 24px))" maxH="min(560px, var(--available-height, 70vh))" overflowY="auto" p="1.5">
            <BrandPanel {...props} onClose={() => setOpen(false)} />
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}

/** The panel's contents: brands, then the looks the chosen brand offers. */
export function BrandPanel({
  builtIns,
  mine,
  profiles,
  profileValue,
  value,
  onProfileChange,
  onChange,
  noBrandTemplateId,
  profileOnly = false,
  onClose,
}: BrandTemplatePickerProps & { onClose: () => void }) {
  const { currentTier } = useUpgrade();
  // A plan without Brand Profiles explains the empty list instead of leaving it bare.
  const profileUpgrade = profiles.length === 0 ? featureUpgradePrompt(currentTier, "brand.profiles", "Upgrade to build your brand kit") : null;
  const activeProfile = profiles.find((profile) => profile.id === profileValue) ?? null;
  const profileTemplateIds = new Set(activeProfile?.templates.map((template) => template.id) ?? []);
  // A brand limits the looks to its own; without one, the built-ins are on offer too.
  const offeredMine = activeProfile ? mine.filter((template) => profileTemplateIds.has(template.id)) : mine;
  const offeredBuiltIns = activeProfile ? [] : builtIns;
  const templateById = (id: string | null) => [...mine, ...builtIns].find((template) => template.id === id) ?? null;
  const describe = (profile: UploadBrandProfile) => {
    const count = profile.templates.length;
    const fallback = templateById(profile.defaultTemplateId);
    return [`${count} ${count === 1 ? "look" : "looks"}`, fallback ? `Default ${fallback.name}` : null].filter(Boolean).join(" · ");
  };

  return (
    <Stack gap="3">
      <Stack gap="0.5" role="group" aria-label="Brands">
        <PickerRow
          label="No brand"
          selected={profileValue === null}
          onSelect={() => {
            onProfileChange(null, null);
            if (profileOnly) onClose();
          }}
          thumb={<PickerThumb preset={null} seed="none" empty={<Ban size={13} aria-hidden />} />}
          name="No brand"
          line="Any look, no brand defaults"
        />
        {profiles.map((profile) => (
          <PickerRow
            key={profile.id}
            label={profile.name}
            selected={profile.id === profileValue}
            onSelect={() => {
              onProfileChange(profile.id, profile.defaultTemplateId);
              if (profileOnly) onClose();
            }}
            thumb={
              // A brand's own logo when it has one (logo-only brands included), else its default look.
              profile.logoUrl ? (
                <BrandMark colors={profile.identity} logoUrl={profile.logoUrl} name={profile.name} size={30} />
              ) : (
                <PickerThumb preset={templateById(profile.defaultTemplateId)?.captionPreset ?? null} seed={profile.id} empty="Aa" />
              )
            }
            name={profile.name}
            line={describe(profile)}
            trailing={<BrandPalette profile={profile} />}
          />
        ))}
        {profileUpgrade?.tier ? (
          <Box px="1.5" pt="1">
            <PlanLimitNotice message={`Brand Profiles need the ${PLAN_CATALOG[profileUpgrade.tier].name} plan.`} upgrade={profileUpgrade} />
          </Box>
        ) : (
          <Flex asChild align="center" gap="2" h="9" px="2.5" borderRadius="l1" fontSize="12px" color="fg.muted" _hover={{ bg: "bg.softHover", color: "fg" }}>
            <Link href="/brand-kit?new=1">
              <Plus size={13} aria-hidden />
              New brand
            </Link>
          </Flex>
        )}
      </Stack>

      {!profileOnly ? (
        <LookGrid
          mine={offeredMine}
          builtIns={offeredBuiltIns}
          defaultLook={templateById(activeProfile ? activeProfile.defaultTemplateId : noBrandTemplateId)}
          value={value}
          onChange={(id) => {
            onChange(id);
            onClose();
          }}
        />
      ) : null}
      <PickerLink href="/brand-kit">Manage brands</PickerLink>
    </Stack>
  );
}

/** The looks on offer, each playing over footage; search only earns its place in a long list. */
function LookGrid({
  mine,
  builtIns,
  defaultLook,
  value,
  onChange,
}: {
  mine: BrandTemplateSummary[];
  builtIns: BrandTemplateSummary[];
  /** What the Default tile resolves to now; choosing it keeps following the default. */
  defaultLook: BrandTemplateSummary | null;
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const match = (template: BrandTemplateSummary) => !needle || template.name.toLowerCase().includes(needle);
  const sections = [
    { title: "Your looks", templates: mine.filter(match) },
    { title: "Built-in looks", templates: builtIns.filter(match) },
  ].filter((section) => section.templates.length > 0);

  return (
    <Stack gap="3" px="1.5" pb="1">
      {mine.length + builtIns.length > 8 ? (
        <Flex
          align="center"
          gap="2"
          h="9"
          px="3"
          borderRadius="l2"
          bg="bg.soft"
          borderWidth="1px"
          borderColor="transparent"
          color="fg.subtle"
          transition="background 120ms ease, color 120ms ease, border-color 120ms ease"
          _focusWithin={{ bg: "bg.softHover", color: "fg.muted", borderColor: "border.focus" }}
        >
          <Search size={14} aria-hidden />
          <chakra.input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search looks"
            aria-label="Search looks"
            flex="1"
            minW="0"
            h="full"
            bg="transparent"
            outline="none"
            fontSize="13px"
            color="fg"
            _placeholder={{ color: "fg.subtle" }}
          />
        </Flex>
      ) : null}
      {(needle ? sections : sections.length > 0 ? sections : [{ title: "Looks", templates: [] }]).map((section, index) => (
        <Box key={section.title}>
          <Text textStyle="eyebrow" color="fg.muted" mb="2">
            {section.title}
          </Text>
          <Grid templateColumns="repeat(auto-fill, minmax(84px, 1fr))" gap="3">
            {index === 0 && !needle ? (
              <LookTile name="Default" selected={value === null} onSelect={() => onChange(null)}>
                {defaultLook ? (
                  <StyleThumb preset={defaultLook.captionPreset} seed={`default-${defaultLook.id}`} boost={1.5} imageSizes="120px" />
                ) : (
                  <Flex aspectRatio={9 / 16} w="full" align="center" justify="center" bg="bg.muted" color="fg.muted" fontSize="18px" fontWeight="600">
                    Aa
                  </Flex>
                )}
              </LookTile>
            ) : null}
            {section.templates.map((template) => (
              <LookTile key={template.id} name={template.name} selected={template.id === value} onSelect={() => onChange(template.id)}>
                <StyleThumb preset={template.captionPreset} seed={template.id} boost={1.5} imageSizes="120px" />
              </LookTile>
            ))}
          </Grid>
        </Box>
      ))}
      {needle && sections.length === 0 ? (
        <Text fontSize="13px" color="fg.muted" textAlign="center" py="4">
          No looks match “{query.trim()}”.
        </Text>
      ) : null}
    </Stack>
  );
}

function LookTile({ name, selected, onSelect, children }: { name: string; selected: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <chakra.button
      type="button"
      aria-pressed={selected}
      aria-label={name}
      onClick={onSelect}
      display="flex"
      flexDirection="column"
      gap="1.5"
      textAlign="left"
      cursor="pointer"
      className="group"
    >
      <Box
        position="relative"
        w="full"
        borderRadius="l2"
        overflow="hidden"
        outline={selected ? "2px solid" : "none"}
        outlineColor="accent.solid"
        outlineOffset="2px"
        transition="transform 150ms ease"
        _groupHover={{ transform: "translateY(-2px)" }}
        _motionReduce={{ transition: "none", _groupHover: { transform: "none" } }}
      >
        {children}
        {selected ? (
          <Flex position="absolute" top="1.5" right="1.5" boxSize="5" align="center" justify="center" borderRadius="full" bg="accent.solid" color="accent.contrast">
            <Check size={12} strokeWidth={3} aria-hidden />
          </Flex>
        ) : null}
      </Box>
      <Text fontSize="12px" color={selected ? "accent.fg" : "fg.muted"} fontWeight={selected ? "500" : "400"} truncate w="full">
        {name}
      </Text>
    </chakra.button>
  );
}
