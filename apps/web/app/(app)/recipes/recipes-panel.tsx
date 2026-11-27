"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { isApiError, type Intent } from "@narriflow/api-client/core";
import type { RecipesActions } from "@narriflow/api-client/recipes";
import { useMutation } from "@tanstack/react-query";
import { Box, chakra, Flex, Grid, Stack, Text } from "@chakra-ui/react";
import {
  AlertTriangle,
  ArrowUpRight,
  AudioLines,
  Bot,
  ChevronRight,
  Copy,
  MoreHorizontal,
  Palette,
  Pencil,
  Plus,
  Scissors,
  Send,
  Sparkles,
  Star,
  StarOff,
  Trash2,
} from "lucide-react";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { CloseButton, Dialog, Portal } from "@narriflow/ui/components/dialog";
import { useConfirm } from "@narriflow/ui/components/confirm-dialog";
import { Input } from "@narriflow/ui/components/input";
import { ActionMenu, type ActionMenuItem } from "@narriflow/ui/components/menu";
import { PageHeader } from "@narriflow/ui/components/page-header";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { Select } from "@narriflow/ui/components/select";
import { Slider } from "@narriflow/ui/components/slider";
import { Switch } from "@narriflow/ui/components/switch";
import { toaster } from "@narriflow/ui/components/toaster";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
import {
  type CaptionPreset,
  clipAspectRatioOptions,
  type ClipLengthPreset,
  type ContentPack,
  RECIPE_STARTERS,
  recipeInputSchema,
  type RecipeSnapshot,
  type RecipeStarter,
  recipeWarningSchema,
  type SocialPlatform,
} from "@narriflow/validators";
import { intentFor } from "@/lib/clip-media";
import { docsUrl } from "@/lib/docs-url";
import { SOCIAL_PLATFORM_LABELS } from "@/lib/social-post-status";
import { FeatureHero } from "../_components/feature-hero";
import { RecipeVisual } from "../_components/upgrade-visuals";
import { LANGUAGE_OPTIONS } from "../_shared/languages";
import { InlineLabel, SettingsSection, SliderField, ToggleCard } from "../_shared/settings-fields";
import { StyleThumb } from "../_shared/style-thumb";
import { clipLengthItems, RatioIcon } from "../upload/_components/format-settings";
import { LanguageSelect } from "../upload/_components/language-select";
import { BrandProfileSelect, type RecipeBrandProfile } from "./brand-profile-select";
import { FinishingFields } from "./finishing-fields";
import { describeRecipeWarnings, draftFromRecipe, emptyRecipeDraft, recipeChanges, recipeFromDraft, type ParsedRecipeInput, type RecipeDraft } from "./recipe-form";
import { recipeLookLabel, recipeLookPreset, recipePipeline, type RecipeStep, type RecipeStepKey } from "./recipe-pipeline";
import { BrandMark, type BrandColors } from "../brand-kit/_components/brand-kit-ui";

/** A failed Recipe command's sentence: the server's own text, or the network wording when nothing answered. */
function recipeFailureMessage(error: unknown): string {
  if (isApiError(error)) return error.code === "network_error" ? "Network error — please try again." : error.message;
  return error instanceof Error && error.message ? error.message : "Request failed";
}

/** What the panel needs to change Recipes: the commands, one idempotency intent per create or duplicate, and the cache refresh. */
export interface RecipesPanelApi {
  actions: RecipesActions;
  createIntent<TInput>(): Intent<TInput>;
  /** Refreshes what a created, changed, duplicated or deleted Recipe, or a new default, touches. */
  changed(): Promise<void>;
}

const languageName = (code: string | null) => (code ? (LANGUAGE_OPTIONS.find((option) => option.code === code)?.label.split(" · ")[0] ?? code) : null);

const platformLabel = (platform: SocialPlatform) => SOCIAL_PLATFORM_LABELS[platform];

const ratioItems = clipAspectRatioOptions.map((option) => ({
  value: option.value,
  label: (
    <Flex align="center" gap="1.5">
      <RatioIcon ratio={option.value} />
      {option.value}
    </Flex>
  ),
}));

/** The starters with their inputs parsed once, so cards read the same defaults a created Recipe gets. */
const STARTERS = RECIPE_STARTERS.map((starter) => ({ starter, parsed: recipeInputSchema.parse(starter.input) }));
type StarterView = (typeof STARTERS)[number];

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <Box>
      <chakra.label htmlFor={htmlFor} display="block" fontSize="13px" fontWeight="500" color="fg" mb="1.5">
        {label}
      </chakra.label>
      {children}
    </Box>
  );
}

/** How a Brand Profile looks, for drawing a Recipe's clips in it. */
export interface RecipeBrandLook {
  colors: BrandColors;
  logoUrl: string | null;
  /** The brand's default look (caption style), or null when it has none. */
  preset: CaptionPreset | null;
}

type CardAction = "duplicate" | "delete" | "default";

/** What the Recipe form opens on: a blank Recipe, a saved one, or a starter. */
type DialogTarget = RecipeSnapshot | "new" | { starter: StarterView } | null;

export function RecipesPanel({
  recipes,
  defaultRecipeId,
  brandProfiles,
  brandLooks = {},
  defaultLook = null,
  canEdit,
  finishingAvailable,
  queueAccounts,
  api,
}: {
  recipes: RecipeSnapshot[];
  /** The Recipe the upload form starts from, or null. */
  defaultRecipeId: string | null;
  brandProfiles: RecipeBrandProfile[];
  brandLooks?: Record<string, RecipeBrandLook>;
  /** The Workspace default look, which clips with no brand get. */
  defaultLook?: CaptionPreset | null;
  /** Members who can edit content can save Recipes; others read them. */
  canEdit: boolean;
  /** Finishing needs the Pro plan; a Recipe below it still imports and generates clips. */
  finishingAvailable: boolean;
  queueAccounts: Array<{ id: string; platform: SocialPlatform; displayName: string }>;
  api: RecipesPanelApi;
}) {
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [editing, setEditing] = useState<DialogTarget>(null);
  const [pending, setPending] = useState<Record<string, CardAction | undefined>>({});
  const defaultBrand = brandProfiles.find((profile) => profile.isDefault) ?? null;
  // The default Recipe first, then the rest in the order the API lists them.
  const ordered = [...recipes].sort((a, b) => Number(b.id === defaultRecipeId) - Number(a.id === defaultRecipeId));

  // One idempotency key per duplicate click, kept through a failed or lost attempt so a retry
  // replays the first copy instead of saving a second.
  const duplicateIntents = useRef(new Map<string, Intent<string>>());
  const duplicate = useMutation({
    mutationFn: (recipe: RecipeSnapshot) => {
      const intent = intentFor(duplicateIntents.current, recipe.id, api);
      return api.actions.duplicate(recipe.id, intent.keyFor(recipe.id));
    },
    onSuccess: async (_copy, recipe) => {
      duplicateIntents.current.delete(recipe.id);
      await api.changed();
    },
  });
  const deleteRecipe = useMutation({
    mutationFn: (recipe: RecipeSnapshot) => api.actions.remove(recipe.id),
    onSuccess: () => api.changed(),
  });
  const setDefault = useMutation({
    mutationFn: (recipe: RecipeSnapshot) => api.actions.setDefault(recipe.id === defaultRecipeId ? null : recipe.id),
    onSuccess: () => api.changed(),
  });

  async function act(recipe: RecipeSnapshot, action: CardAction) {
    const clearing = action === "default" && recipe.id === defaultRecipeId;
    const copy = {
      duplicate: { done: "Recipe duplicated", failed: "Could not duplicate Recipe" },
      delete: { done: "Recipe deleted", failed: "Could not delete Recipe" },
      default: clearing
        ? { done: "Default Recipe cleared", failed: "Could not clear the default Recipe" }
        : { done: "Default Recipe set", failed: "Could not make this the default Recipe" },
    }[action];
    setPending((current) => ({ ...current, [recipe.id]: action }));
    try {
      await { duplicate, delete: deleteRecipe, default: setDefault }[action].mutateAsync(recipe);
      toaster.create({ type: "success", title: copy.done, description: recipe.name });
    } catch (error) {
      toaster.create({ type: "error", title: copy.failed, description: recipeFailureMessage(error) });
    } finally {
      setPending((current) => ({ ...current, [recipe.id]: undefined }));
    }
  }

  async function remove(recipe: RecipeSnapshot) {
    const confirmed = await confirm({
      title: `Delete "${recipe.name}"?`,
      description: "Work already imported keeps the settings it used. Assistants and API calls that name this Recipe will stop working.",
      confirmLabel: "Delete Recipe",
      destructive: true,
    });
    if (confirmed) await act(recipe, "delete");
  }

  const starters = (
    <StarterGallery
      starters={STARTERS}
      lookLabel={recipeLookLabel("brand_default", defaultBrand?.name ?? null)}
      colors={defaultBrand ? (brandLooks[defaultBrand.id]?.colors ?? null) : null}
      finishingAvailable={finishingAvailable}
      onUse={canEdit ? (starter) => setEditing({ starter }) : undefined}
    />
  );

  return (
    <Stack gap="10">
      <Box animation="fade-up" animationFillMode="backwards">
        <PageHeader
          title="Recipes"
          actions={
            canEdit ? (
              <Button onClick={() => setEditing("new")}>
                <Plus size={15} strokeWidth={2} aria-hidden />
                New Recipe
              </Button>
            ) : undefined
          }
        />
      </Box>

      <Box as="section" aria-label="Your Recipes" animation="fade-up" animationDelay="80ms" animationFillMode="backwards">
        {recipes.length === 0 ? (
          <FeatureHero
            title="Reuse your settings on every new video"
            points={[
              "Brand, language, clip and finishing settings in one place.",
              "Autopilot rules and assistants pick it by name; edits apply to new work only.",
            ]}
            visual={<RecipeVisual />}
            action={
              <Flex align="center" gap="2" wrap="wrap">
                {canEdit ? (
                  <Button size="sm" onClick={() => setEditing("new")}>
                    <Plus size={15} strokeWidth={2} aria-hidden />
                    Create your first Recipe
                  </Button>
                ) : null}
                <Button asChild size="sm" variant="ghost">
                  <a href={docsUrl("recipes")} target="_blank" rel="noreferrer">
                    How Recipes work
                    <ArrowUpRight size={14} aria-hidden />
                  </a>
                </Button>
              </Flex>
            }
          />
        ) : (
          <Grid templateColumns={{ base: "1fr", md: "repeat(2, minmax(0, 1fr))", xl: "repeat(3, minmax(0, 1fr))" }} gap="4">
            {ordered.map((recipe) => {
              const brand = recipe.brandProfileId ? brandProfiles.find((profile) => profile.id === recipe.brandProfileId) : null;
              const look = recipe.brandProfileId ? (brandLooks[recipe.brandProfileId] ?? null) : null;
              const isDefault = recipe.id === defaultRecipeId;
              return (
                <RecipeCard
                  key={recipe.id}
                  recipe={recipe}
                  brand={recipe.brandProfileId ? (brand ? { name: brand.name, look } : "unavailable") : null}
                  // "No brand" clips get the Workspace default look; an unavailable brand reads the same way.
                  preset={recipeLookPreset(recipe.contentPack.captionPreset, recipe.brandProfileId ? (look?.preset ?? null) : defaultLook)}
                  isDefault={isDefault}
                  finishingAvailable={finishingAvailable}
                  actions={
                    canEdit
                      ? recipeCardActions(recipe, {
                          isDefault,
                          busy: pending[recipe.id],
                          onEdit: () => setEditing(recipe),
                          onDuplicate: () => void act(recipe, "duplicate"),
                          onToggleDefault: () => void act(recipe, "default"),
                          onDelete: () => void remove(recipe),
                        })
                      : null
                  }
                  onEdit={canEdit ? () => setEditing(recipe) : undefined}
                />
              );
            })}
          </Grid>
        )}
      </Box>

      <Box animation="fade-up" animationDelay="140ms" animationFillMode="backwards">
        {starters}
      </Box>

      <RecipeDialog
        key={editing === null ? "closed" : editing === "new" ? "new" : "starter" in editing ? `starter:${editing.starter.starter.id}` : editing.id}
        target={editing}
        brandProfiles={brandProfiles}
        defaultBrandProfileId={defaultBrand?.id ?? null}
        finishingAvailable={finishingAvailable}
        queueAccounts={queueAccounts}
        api={api}
        onClose={() => setEditing(null)}
        onSaved={() => setEditing(null)}
      />
      {confirmDialog}
    </Stack>
  );
}

/** The card menu: Edit, Duplicate, Make default or Clear default, and Delete, which is off while an Autopilot rule uses the Recipe. */
export function recipeCardActions(
  recipe: Pick<RecipeSnapshot, "name" | "ruleCount">,
  options: {
    isDefault: boolean;
    busy: CardAction | undefined;
    onEdit: () => void;
    onDuplicate: () => void;
    onToggleDefault: () => void;
    onDelete: () => void;
  },
): ActionMenuItem[] {
  const { busy } = options;
  const blocked = (action: CardAction) => busy !== undefined && busy !== action;
  return [
    { value: "edit", label: "Edit", icon: <Pencil size={14} />, onSelect: options.onEdit, disabled: busy !== undefined },
    { value: "duplicate", label: "Duplicate", icon: <Copy size={14} />, onSelect: options.onDuplicate, busy: busy === "duplicate", disabled: blocked("duplicate") },
    {
      value: "default",
      label: options.isDefault ? "Clear default" : "Make default",
      icon: options.isDefault ? <StarOff size={14} /> : <Star size={14} />,
      onSelect: options.onToggleDefault,
      busy: busy === "default",
      disabled: blocked("default"),
    },
    {
      value: "delete",
      label: recipe.ruleCount > 0 ? "Delete (used by Autopilot)" : "Delete",
      icon: <Trash2 size={14} />,
      onSelect: options.onDelete,
      destructive: true,
      busy: busy === "delete",
      disabled: recipe.ruleCount > 0 || blocked("delete"),
    },
  ];
}

/** Each format's frame inside a card cover, sized so every shape reads at a glance. */
const COVER_FRAMES: Record<ContentPack["defaultAspectRatio"], { width: string; ratio: string; boost: number }> = {
  "9:16": { width: "118px", ratio: "9 / 16", boost: 1.6 },
  "4:5": { width: "150px", ratio: "4 / 5", boost: 1.4 },
  "1:1": { width: "172px", ratio: "1 / 1", boost: 1.3 },
  "16:9": { width: "min(300px, 86%)", ratio: "16 / 9", boost: 1 },
};

function RecipeCard({
  recipe,
  brand,
  preset,
  isDefault,
  finishingAvailable,
  actions,
  onEdit,
}: {
  recipe: RecipeSnapshot;
  /** The Recipe's brand, "unavailable" when it names one that is gone, or null for none. */
  brand: { name: string; look: RecipeBrandLook | null } | "unavailable" | null;
  preset: CaptionPreset;
  isDefault: boolean;
  finishingAvailable: boolean;
  actions: ActionMenuItem[] | null;
  onEdit?: () => void;
}) {
  const { contentPack } = recipe;
  const brandName = brand === null ? null : brand === "unavailable" ? "Unavailable brand" : brand.name;
  const steps = recipePipeline(recipe, {
    look: recipeLookLabel(contentPack.captionPreset, brand && brand !== "unavailable" ? brand.name : null),
    finishingAvailable,
    platformLabel,
  });
  const frame = COVER_FRAMES[contentPack.defaultAspectRatio];
  const colors = brand && brand !== "unavailable" ? (brand.look?.colors ?? null) : null;
  const language = languageName(recipe.languageCode);

  const cover = (
    <Flex
      position="relative"
      h="236px"
      align="center"
      justify="center"
      overflow="hidden"
      bg="bg.soft"
      // The brand's colors as a soft wash behind the clip.
      style={colors ? { backgroundImage: `radial-gradient(120% 90% at 50% 110%, ${colors.primaryColor}2e, transparent 70%)` } : undefined}
    >
      <Box
        w={frame.width}
        borderRadius="12px"
        overflow="hidden"
        transition="transform 180ms ease"
        _groupHover={{ transform: "translateY(-3px)" }}
        _motionReduce={{ transition: "none", _groupHover: { transform: "none" } }}
      >
        <StyleThumb preset={preset} seed={recipe.id} aspectRatio={frame.ratio} boost={frame.boost} imageSizes="300px" />
      </Box>
    </Flex>
  );

  return (
    <Stack as="article" aria-label={recipe.name} gap="0" bg="bg.subtle" borderRadius="l3" overflow="hidden" minW="0" className="group">
      {onEdit ? (
        <chakra.button type="button" onClick={onEdit} aria-label={`Edit Recipe ${recipe.name}`} display="block" w="full" cursor="pointer" _focusVisible={{ outline: "2px solid", outlineColor: "accent.focusRing", outlineOffset: "-2px" }}>
          {cover}
        </chakra.button>
      ) : (
        cover
      )}

      <Stack gap="3.5" p="4" flex="1" minW="0">
        <Flex align="center" gap="2" minW="0">
          <Stack gap="1" minW="0" flex="1">
            <Flex align="center" gap="2" minW="0">
              <Text as="h3" fontSize="15px" fontWeight="500" color="fg" truncate>
                {recipe.name}
              </Text>
              {isDefault ? (
                <Flex as="span" align="center" gap="1" h="5" px="1.5" borderRadius="full" bg="accent.subtle" color="accent.fg" fontSize="11.5px" fontWeight="500" flexShrink={0}>
                  <Star size={11} fill="currentColor" aria-hidden />
                  Default
                </Flex>
              ) : null}
            </Flex>
            <Flex align="center" gap="1.5" minW="0" fontSize="13px" color="fg.muted">
              {brand && brand !== "unavailable" && brand.look ? <BrandMark colors={brand.look.colors} logoUrl={brand.look.logoUrl} name={brand.name} size={16} /> : null}
              <Text truncate>{[brandName ?? "No brand", language].filter(Boolean).join(" · ")}</Text>
            </Flex>
          </Stack>
          {actions ? (
            <ActionMenu
              ariaLabel={`Recipe ${recipe.name}`}
              items={actions}
              trigger={
                <IconButton size="xs" variant="ghost" aria-label={`Actions for ${recipe.name}`} flexShrink={0} me="-1">
                  <MoreHorizontal size={16} strokeWidth={1.75} />
                </IconButton>
              }
            />
          ) : null}
        </Flex>

        <PipelineChips steps={steps} />

        {recipe.finishing && !finishingAvailable ? (
          <Flex gap="2.5" align="flex-start" px="3" py="2.5" borderRadius="l2" bg="upgrade.subtle">
            <Box mt="0.5" color="upgrade.fg" flexShrink={0}>
              <Sparkles size={13} />
            </Box>
            <Text fontSize="12.5px" color="upgrade.fg" lineHeight="1.45">
              Finishing is off: it needs the Pro plan. New videos still import and generate clips.
            </Text>
          </Flex>
        ) : null}

        <Flex align="center" gap="2" mt="auto" fontSize="12px" color="fg.subtle">
          <Bot size={13} aria-hidden />
          <Text>
            {recipe.ruleCount === 0 ? (
              "Not used by an Autopilot rule"
            ) : (
              <>
                <chakra.span asChild color="accent.fg" fontWeight="500" textDecoration="underline" textDecorationColor="transparent" textUnderlineOffset="3px" _hover={{ textDecorationColor: "currentColor" }}>
                  <Link href="/autopilot">{`Used by ${recipe.ruleCount} Autopilot rule${recipe.ruleCount === 1 ? "" : "s"}`}</Link>
                </chakra.span>
                {/* Says why Delete is off, where touch users can read it. */}
                {actions ? ` · move ${recipe.ruleCount === 1 ? "it" : "them"} to another Recipe to delete this one` : ""}
              </>
            )}
          </Text>
        </Flex>
      </Stack>
    </Stack>
  );
}

const STEP_ICONS: Record<RecipeStepKey, ReactNode> = {
  find: <Scissors size={12} />,
  clean: <AudioLines size={12} />,
  look: <Palette size={12} />,
  finish: <Sparkles size={12} />,
  deliver: <Send size={12} />,
};

/** A Recipe's steps in order, as soft chips on one wrapping line. */
function PipelineChips({ steps }: { steps: RecipeStep[] }) {
  return (
    <Flex as="ol" aria-label="What this Recipe does" align="center" gap="1" wrap="wrap" listStyleType="none" minW="0">
      {steps.map((step, index) => (
        <Flex as="li" key={step.key} align="center" gap="1" minW="0" maxW="full">
          {index > 0 ? (
            <Box color="fg.subtle" display="inline-flex" aria-hidden>
              <ChevronRight size={12} />
            </Box>
          ) : null}
          <Flex
            align="center"
            gap="1.5"
            h="7"
            px="2.5"
            minW="0"
            borderRadius="8px"
            bg={step.locked ? "upgrade.subtle" : "bg.soft"}
            color={step.locked ? "upgrade.fg" : "fg"}
            fontSize="12.5px"
            fontWeight="500"
            title={step.detail}
          >
            <Flex color={step.locked ? "upgrade.fg" : "fg.muted"} align="center" flexShrink={0}>
              {STEP_ICONS[step.key]}
            </Flex>
            <Text as="span" truncate>
              {step.label}
            </Text>
          </Flex>
        </Flex>
      ))}
    </Flex>
  );
}

/** The built-in starters: an illustration of what each does, its steps, and Use. */
function StarterGallery({
  starters,
  lookLabel,
  colors,
  finishingAvailable,
  onUse,
}: {
  starters: StarterView[];
  /** A starter has no brand, so its Recipe gets the Workspace default brand's look. */
  lookLabel: string;
  colors: BrandColors | null;
  finishingAvailable: boolean;
  /** Absent for viewers. */
  onUse?: (starter: StarterView) => void;
}) {
  return (
    <Stack as="section" aria-labelledby="recipe-starters" gap="4">
      <Text as="h2" id="recipe-starters" fontSize="15px" fontWeight="500" color="fg">
        Start from a starter
      </Text>
      <Grid templateColumns="repeat(auto-fill, minmax(min(100%, 236px), 1fr))" gap="4">
        {starters.map((view) => {
          const { starter, parsed } = view;
          const steps = recipePipeline(
            { contentPack: parsed.contentPack, finishing: parsed.finishing ?? null },
            { look: lookLabel, finishingAvailable, platformLabel },
          );
          return (
            <Stack key={starter.id} as="article" aria-label={starter.name} gap="0" bg="bg.subtle" borderRadius="l3" overflow="hidden" minW="0" className="group">
              <StarterArt starter={starter} pack={parsed.contentPack} finishing={Boolean(parsed.finishing)} colors={colors} />
              <Stack gap="3" p="4" flex="1" minW="0">
                <Stack gap="1">
                  <Text as="h3" fontSize="14.5px" fontWeight="500" color="fg">
                    {starter.name}
                  </Text>
                  <Text fontSize="13px" color="fg.muted" lineHeight="1.45">
                    {starter.tagline}
                  </Text>
                </Stack>
                <PipelineChips steps={steps} />
                {onUse ? (
                  <Box mt="auto" pt="1">
                    <Button size="sm" variant="subtle" onClick={() => onUse(view)} aria-label={`Use ${starter.name}`}>
                      Use
                    </Button>
                  </Box>
                ) : null}
              </Stack>
            </Stack>
          );
        })}
      </Grid>
    </Stack>
  );
}

const ART_FRAMES: Record<ContentPack["defaultAspectRatio"], { w: number; h: number }> = {
  "9:16": { w: 44, h: 78 },
  "4:5": { w: 56, h: 70 },
  "1:1": { w: 64, h: 64 },
  "16:9": { w: 92, h: 52 },
};

/**
 * A starter drawn as its pipeline: a long source on the left becomes clips in
 * the starter's format on the right (one captioned frame for Captions only),
 * in the Workspace default brand's colors. A scissors mark means clean-up, a
 * spark means finishing. The fan opens a little on hover.
 */
function StarterArt({ starter, pack, finishing, colors }: { starter: RecipeStarter; pack: ContentPack; finishing: boolean; colors: BrandColors | null }) {
  const ground = colors?.secondaryColor ?? "var(--chakra-colors-studio-raised)";
  const caption = colors?.primaryColor ?? "#FFFFFF";
  const highlight = colors?.accentColor ?? "var(--chakra-colors-accent-solid)";
  const frame = ART_FRAMES[pack.defaultAspectRatio];
  const captionOnly = pack.mode === "caption_only";
  const cleans = pack.removeSilences || pack.removeFillerWords;
  const fan = captionOnly ? [0] : [-1, 0, 1];
  // Silence and filler cuts show as gaps in the source's waveform.
  const bars = [5, 9, 14, 8, 11, 16, 7, 12, 9, 15, 6, 10, 13, 7];

  return (
    <Flex position="relative" h="136px" align="center" justify="center" gap="4" px="5" bg="bg.soft" overflow="hidden" aria-hidden data-starter={starter.id}>
      {captionOnly ? null : (
        <>
          <Flex position="relative" align="center" gap="2px" h="44px" px="2.5" borderRadius="10px" bg="bg.subtle" flexShrink={0}>
            {bars.map((height, index) => (
              <Box key={index} w="3px" borderRadius="full" bg="fg.subtle" opacity={cleans && index % 5 === 3 ? 0.18 : 0.75} style={{ height }} />
            ))}
            {cleans ? (
              <Flex position="absolute" top="-2.5" right="-2" boxSize="5" align="center" justify="center" borderRadius="full" bg="bg.panel" color="fg.muted">
                <Scissors size={11} />
              </Flex>
            ) : null}
          </Flex>
          <Box color="fg.subtle" flexShrink={0}>
            <ChevronRight size={14} />
          </Box>
        </>
      )}
      <Box position="relative" flexShrink={0} style={{ width: frame.w + (fan.length - 1) * 18, height: frame.h + 8 }}>
        {fan.map((slot) => (
          <Flex
            key={slot}
            position="absolute"
            top="4px"
            direction="column"
            justify="flex-end"
            align="center"
            gap="3px"
            pb="20%"
            borderRadius="7px"
            boxShadow="0 0 0 2px var(--chakra-colors-bg-soft)"
            transition="transform 200ms ease"
            transform={`translateX(${slot * 18}px) rotate(${slot * 6}deg)`}
            _groupHover={{ transform: `translateX(${slot * 24}px) rotate(${slot * 9}deg)` }}
            _motionReduce={{ transition: "none", _groupHover: { transform: `translateX(${slot * 18}px) rotate(${slot * 6}deg)` } }}
            style={{ left: (fan.length - 1) * 9, width: frame.w, height: frame.h, background: ground, zIndex: slot === 0 ? 2 : 1 }}
          >
            <Flex gap="3px">
              <Box h="4px" w="11px" borderRadius="full" style={{ background: caption }} />
              <Box h="4px" w="9px" borderRadius="full" style={{ background: highlight }} />
            </Flex>
            <Box h="4px" w="16px" borderRadius="full" opacity={0.7} style={{ background: caption }} />
          </Flex>
        ))}
        {finishing ? (
          <Flex position="absolute" top="-1" right="-3" zIndex={3} boxSize="6" align="center" justify="center" borderRadius="full" bg="accent.solid" color="accent.contrast">
            <Sparkles size={12} />
          </Flex>
        ) : null}
      </Box>
    </Flex>
  );
}

function RecipeDialog({
  target,
  brandProfiles,
  defaultBrandProfileId,
  finishingAvailable,
  queueAccounts,
  api,
  onClose,
  onSaved,
}: {
  target: DialogTarget;
  brandProfiles: RecipeBrandProfile[];
  defaultBrandProfileId: string | null;
  finishingAvailable: boolean;
  queueAccounts: Array<{ id: string; platform: SocialPlatform; displayName: string }>;
  api: RecipesPanelApi;
  onClose: () => void;
  onSaved: () => void;
}) {
  const recipe = target !== null && target !== "new" && !("starter" in target) ? target : null;
  // A starter opens as a new Recipe filled from its settings; settings the form doesn't show carry over from its pack.
  const starter = target !== null && target !== "new" && "starter" in target ? target.starter : null;
  const hookLabelId = useId();
  const silencesLabelId = useId();
  const fillerLabelId = useId();
  const emojisLabelId = useId();
  // The parent keys this dialog by Recipe, so every open starts a fresh draft.
  const [opened] = useState<RecipeDraft>(() =>
    recipe
      ? draftFromRecipe(recipe)
      : starter
        ? draftFromRecipe({
            name: starter.starter.name,
            brandProfileId: defaultBrandProfileId,
            languageCode: starter.parsed.languageCode ?? null,
            contentPack: starter.parsed.contentPack,
            finishing: starter.parsed.finishing ?? null,
          })
        : emptyRecipeDraft(defaultBrandProfileId),
  );
  const [draft, setDraft] = useState<RecipeDraft>(opened);
  const [error, setError] = useState<string | null>(null);
  // One idempotency key for this dialog's create, kept through a failed or lost attempt.
  const [createIntent] = useState(() => api.createIntent<ParsedRecipeInput>());
  const saveRecipe = useMutation({
    mutationFn: ({ input, changes }: { input: ParsedRecipeInput; changes: ReturnType<typeof recipeChanges> | null }) =>
      recipe && changes
        ? api.actions.update(recipe.id, { ...changes, expectedRevision: recipe.revision })
        : api.actions.create(input, createIntent.keyFor(input)),
    onSuccess: async () => {
      if (!recipe) createIntent.complete();
      await api.changed();
    },
  });
  const saving = saveRecipe.isPending;
  const set = (patch: Partial<RecipeDraft>) => setDraft((current) => ({ ...current, ...patch }));

  async function save() {
    const result = recipeFromDraft(draft, recipe?.contentPack ?? starter?.parsed.contentPack);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    // Send only what changed, on top of the revision this form was opened at.
    const changes = recipe ? recipeChanges(result.input, recipe, JSON.stringify(draft.finishing) !== JSON.stringify(opened.finishing)) : null;
    if (changes && Object.keys(changes).length === 0) {
      onClose();
      return;
    }
    setError(null);
    let saved: Awaited<ReturnType<typeof saveRecipe.mutateAsync>>;
    try {
      saved = await saveRecipe.mutateAsync({ input: result.input, changes });
    } catch (failure) {
      setError(recipeFailureMessage(failure));
      return;
    }
    toaster.create({ type: "success", title: recipe ? "Recipe updated" : "Recipe created", description: draft.name.trim() });
    // The save went through; this says which rules won't do everything it asks.
    const warnings = recipeWarningSchema.array().safeParse("warnings" in saved ? saved.warnings : []);
    const warning = recipe && warnings.success ? describeRecipeWarnings(warnings.data) : null;
    if (warning) toaster.create({ type: "warning", title: "Some rules can't propose posts", description: warning });
    onSaved();
  }

  // A target opens this dialog already open (its key changes with the target); see useOpenAfterMount.
  const open = useOpenAfterMount(target !== null);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(details) => {
        if (saving || details.open) return;
        onClose();
      }}
      placement="center"
      scrollBehavior="inside"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW="520px">
            <Dialog.Header px="6" pt="5" pb="4">
              <Stack gap="0.5">
                <Dialog.Title textStyle="title" fontSize="18px" color="fg">
                  {recipe ? "Edit Recipe" : "New Recipe"}
                </Dialog.Title>
                <Text fontSize="13px" color="fg.muted">
                  New videos start from these settings.
                </Text>
              </Stack>
            </Dialog.Header>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" borderRadius="full" aria-label="Close" />
            </Dialog.CloseTrigger>
            <Dialog.Body px="6" py="1">
              <Stack gap="7">
                <Field label="Name" htmlFor="recipe-name">
                  <Input id="recipe-name" value={draft.name} onChange={(event) => set({ name: event.target.value })} placeholder="e.g. Weekly podcast" fontSize="14px" />
                </Field>

                <SettingsSection title="Clips">
                  <BrandProfileSelect profiles={brandProfiles} value={draft.brandProfileId} onChange={(brandProfileId) => set({ brandProfileId })} />
                  <SegmentedControl
                    aria-label="Format"
                    items={ratioItems}
                    value={draft.defaultAspectRatio}
                    onValueChange={(value) => set({ defaultAspectRatio: value as ContentPack["defaultAspectRatio"] })}
                    size="md"
                    w="full"
                    css={{ "& > [data-part=item]": { flex: "1", justifyContent: "center" } }}
                  />
                  <Select
                    ariaLabel="Clip length"
                    items={clipLengthItems}
                    value={draft.clipLengthPreset}
                    onValueChange={(value) => set({ clipLengthPreset: value as ClipLengthPreset })}
                    startElement={<InlineLabel>Clip length</InlineLabel>}
                    size="md"
                  />
                  <LanguageSelect value={draft.languageCode} onChange={(languageCode) => set({ languageCode })} />
                  <Box pt="1">
                    <SliderField label="Clips per video" value={draft.clipCountTarget}>
                      <Slider
                        aria-label={["Clips per video"]}
                        min={3}
                        max={30}
                        step={1}
                        value={Number(draft.clipCountTarget) || 10}
                        onValueChange={(value) => set({ clipCountTarget: String(value) })}
                      />
                    </SliderField>
                  </Box>
                  <ToggleCard labelId={emojisLabelId} title="Add emojis" description="AI adds emojis that match what is said.">
                    <Switch checked={draft.addEmojis} onCheckedChange={(addEmojis) => set({ addEmojis })} inputProps={{ "aria-labelledby": emojisLabelId }} />
                  </ToggleCard>
                  <ToggleCard labelId={hookLabelId} title="Start with a hook" description="Prioritize attention-grabbing openings.">
                    <Switch checked={draft.autoHook} onCheckedChange={(autoHook) => set({ autoHook })} inputProps={{ "aria-labelledby": hookLabelId }} />
                  </ToggleCard>
                  <ToggleCard labelId={silencesLabelId} title="Remove silences" description="Cuts pauses where the audio is quiet.">
                    <Switch checked={draft.removeSilences} onCheckedChange={(removeSilences) => set({ removeSilences })} inputProps={{ "aria-labelledby": silencesLabelId }} />
                  </ToggleCard>
                  <ToggleCard labelId={fillerLabelId} title="Remove filler words" description="Cuts um, uh and similar sounds.">
                    <Switch checked={draft.removeFillerWords} onCheckedChange={(removeFillerWords) => set({ removeFillerWords })} inputProps={{ "aria-labelledby": fillerLabelId }} />
                  </ToggleCard>
                </SettingsSection>

                <SettingsSection title="Finishing">
                  <FinishingFields idPrefix="recipe-finishing" draft={draft.finishing} onChange={(finishing) => set({ finishing })} available={finishingAvailable} queueAccounts={queueAccounts} />
                </SettingsSection>

                {error ? (
                  <Flex align="center" gap="2" color="danger.fg">
                    <AlertTriangle size={13} strokeWidth={2} aria-hidden />
                    <Text fontSize="12.5px" fontWeight="500">
                      {error}
                    </Text>
                  </Flex>
                ) : null}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer px="6" pt="5" pb="5" gap="2">
              <Dialog.ActionTrigger asChild>
                <Button variant="subtle" size="sm" disabled={saving}>
                  Cancel
                </Button>
              </Dialog.ActionTrigger>
              <Button size="sm" loading={saving} onClick={() => void save()}>
                {recipe ? "Save" : "Create Recipe"}
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
