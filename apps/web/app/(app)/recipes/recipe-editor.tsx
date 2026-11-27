"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { isApiError, type Intent } from "@narriflow/api-client/core";
import { Box, chakra, Flex, Grid, Stack, Text } from "@chakra-ui/react";
import {
  AlertTriangle,
  ArrowLeft,
  AudioLines,
  Bot,
  Check,
  ChevronDown,
  History,
  Languages,
  Palette,
  Plus,
  Scissors,
  Send,
  Sparkles,
  Star,
} from "lucide-react";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { useConfirm } from "@narriflow/ui/components/confirm-dialog";
import { Input } from "@narriflow/ui/components/input";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { Select } from "@narriflow/ui/components/select";
import { Slider } from "@narriflow/ui/components/slider";
import { Switch } from "@narriflow/ui/components/switch";
import { Textarea } from "@narriflow/ui/components/textarea";
import { toaster } from "@narriflow/ui/components/toaster";
import {
  type CaptionPreset,
  CAPTION_PRESETS,
  type CaptionPresetId,
  clipAspectRatioOptions,
  type ClipLengthPreset,
  type ClipPlatformTarget,
  clipPlatformTargetSchema,
  type ContentPack,
  DEFAULT_CAPTION_PRESET,
  isBrandDefaultCaptionPresetId,
  PLAN_CATALOG,
  type RecipeSnapshot,
  recipeWarningSchema,
  type SocialPlatform,
} from "@narriflow/validators";
import { SocialPlatformMark } from "@/lib/social-platform-mark";
import { SOCIAL_PLATFORM_LABELS } from "@/lib/social-post-status";
import { PlanLimitNotice } from "../_components/plan-limit-notice";
import { UpgradeGem } from "../_components/upgrade";
import { ChoiceChip } from "../_shared/choice-chip";
import { LANGUAGE_OPTIONS } from "../_shared/languages";
import { MomentSuggestions } from "../_shared/moment-suggestions";
import { InlineLabel, SliderField } from "../_shared/settings-fields";
import { StyleThumb } from "../_shared/style-thumb";
import { ToneChips } from "../_shared/tone-chips";
import { PaletteDots } from "../brand-kit/_components/brand-kit-ui";
import { AccessNote, type WorkspaceAccess } from "../settings/_components/access-note";
import { clipLengthItems, RatioIcon } from "../upload/_components/format-settings";
import { LanguageSelect } from "../upload/_components/language-select";
import { describeRecipe } from "./describe-recipe";
import { describeFinishing, finishingFromDraft } from "./finishing-form";
import { DeliverFields, FinishFields, useFinishingUpgrade } from "./finishing-fields";
import { useLeaveGuard } from "./leave-guard";
import { copyInput, describeRecipeWarnings, draftFromRecipe, editorChanges, type ParsedRecipeInput, recipeFromDraft, type RecipeDraft } from "./recipe-form";
import { LENGTH_LABELS, recipeLookLabel, recipeLookPreset } from "./recipe-pipeline";
import type { QueueAccount, RecipeBrandLook, RecipeBrandProfile, RecipesApi } from "./recipes-data";
import { clearStoredDraft, readStoredDraft, writeStoredDraft } from "./stored-draft";

/** A failed Recipe command's sentence: the server's own text, or the network wording when nothing answered. */
export function recipeFailureMessage(error: unknown): string {
  if (isApiError(error)) return error.code === "network_error" ? "Network error — please try again." : error.message;
  return error instanceof Error && error.message ? error.message : "Request failed";
}

/** What the editor opens on: a new Recipe (blank or filled from a starter) or a saved one. */
export type RecipeEditorTarget =
  | { kind: "new"; draft: RecipeDraft; base: ContentPack | undefined }
  | { kind: "edit"; recipe: RecipeSnapshot };

export interface RecipeEditorProps {
  target: RecipeEditorTarget;
  /** Where this tab keeps the unsaved draft (see `stored-draft.ts`); none keeps nothing. */
  draftKey?: string;
  brandProfiles: RecipeBrandProfile[];
  brandLooks: Record<string, RecipeBrandLook>;
  /** The Workspace default look, which clips with no brand get. */
  defaultLook: CaptionPreset | null;
  canEdit: boolean;
  access: WorkspaceAccess;
  finishingAvailable: boolean;
  queueAccounts: QueueAccount[];
  api: RecipesApi;
  /** Moves to another page; `replace` swaps this history entry. */
  navigate: (href: string, mode?: "push" | "replace") => void;
  /** Reads the Recipe again after someone else changed it, and reopens the editor on it; rejects when the read fails. */
  onReload: () => Promise<void>;
  /** Steps open on arrival; by default Find clips on a new Recipe, none on a saved one. */
  initialOpen?: EditorStepKey[];
}

export type EditorStepKey = "source" | "find" | "clean" | "look" | "finish" | "deliver";
type StepKey = EditorStepKey;

const languageName = (code: string) => LANGUAGE_OPTIONS.find((option) => option.code === code)?.label.split(" · ")[0] ?? code;
const platformLabel = (platform: SocialPlatform) => SOCIAL_PLATFORM_LABELS[platform];

const DELIVERY_LABELS = {
  ready_to_review: "Ready to review",
  propose_to_queue: "Propose to the publishing queue",
  send_review_round: "Send a review round",
} as const;

/** Each format's preview frame, sized so every shape reads at the same weight. */
const PREVIEW_FRAMES: Record<ContentPack["defaultAspectRatio"], { width: string; ratio: string; boost: number }> = {
  "9:16": { width: "212px", ratio: "9 / 16", boost: 1.6 },
  "4:5": { width: "250px", ratio: "4 / 5", boost: 1.4 },
  "1:1": { width: "270px", ratio: "1 / 1", boost: 1.3 },
  "16:9": { width: "100%", ratio: "16 / 9", boost: 1 },
};

const ratioItems = clipAspectRatioOptions.map((option) => ({
  value: option.value,
  label: (
    <Flex align="center" gap="1.5">
      <RatioIcon ratio={option.value} />
      {option.value}
    </Flex>
  ),
}));

/**
 * The built-in look a Recipe names, from the code catalog. Shaped like the
 * shared look gallery (a catalog id in, a catalog id out) so the gallery can
 * replace it without touching the editor.
 */
export function BuiltInLookSelect({ value, onChange, disabled }: { value: CaptionPresetId; onChange: (id: CaptionPresetId) => void; disabled?: boolean }) {
  return (
    <Select
      ariaLabel="Built-in look"
      startElement={<InlineLabel>Look</InlineLabel>}
      items={CAPTION_PRESETS.map((preset) => ({ value: preset.id, label: preset.name, description: preset.group }))}
      value={value}
      onValueChange={(next) => onChange(next as CaptionPresetId)}
      disabled={disabled}
      size="md"
    />
  );
}

export function RecipeEditor(props: RecipeEditorProps) {
  const { target, draftKey, brandProfiles, brandLooks, defaultLook, canEdit, access, finishingAvailable, queueAccounts, api, navigate, onReload, initialOpen } = props;
  const { confirm, dialog: confirmDialog } = useConfirm();
  const readOnly = !canEdit;
  const opened = target.kind === "edit" ? draftFromRecipe(target.recipe) : target.draft;
  // The saved state this draft is compared with; a save moves it.
  const [saved, setSaved] = useState<{ recipe: RecipeSnapshot | null; draft: RecipeDraft }>(() => ({
    recipe: target.kind === "edit" ? target.recipe : null,
    draft: opened,
  }));
  // Changes this tab kept from an earlier visit, put back on arrival.
  const [restored] = useState<RecipeDraft | null>(() =>
    canEdit && draftKey ? readStoredDraft(draftKey, target.kind === "edit" ? target.recipe.revision : null, opened) : null,
  );
  const [draft, setDraft] = useState<RecipeDraft>(restored ?? opened);
  const [showRestored, setShowRestored] = useState(restored !== null);
  const [reloading, setReloading] = useState(false);
  const [expanded, setExpanded] = useState<Set<StepKey>>(() => new Set(initialOpen ?? (target.kind === "new" ? ["find"] : [])));
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState<"save" | "copy" | null>(null);
  const [sideOpen, setSideOpen] = useState(false);
  // One idempotency key per create intent, kept through a failed or lost attempt.
  const [createIntent] = useState<Intent<ParsedRecipeInput>>(() => api.createIntent<ParsedRecipeInput>());
  const [copyIntent] = useState<Intent<ParsedRecipeInput>>(() => api.createIntent<ParsedRecipeInput>());

  const recipe = saved.recipe;
  const base = recipe?.contentPack ?? (target.kind === "new" ? target.base : undefined);
  const set = (patch: Partial<RecipeDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved.draft);
  // While a save is in flight nothing changes, so its answer never overwrites newer edits.
  const locked = readOnly || busy !== null;
  const saveOptions = { finishingAvailable };
  const result = recipeFromDraft(draft, base, saveOptions);
  const finishingEdited = JSON.stringify(draft.finishing) !== JSON.stringify(saved.draft.finishing);
  const changes = recipe && "input" in result ? editorChanges(result.input, recipe, finishingEdited, saveOptions) : null;
  const contentChange = changes !== null && Object.keys(changes).some((key) => key !== "name");

  const brand = draft.brandProfileId ? (brandProfiles.find((profile) => profile.id === draft.brandProfileId) ?? null) : null;
  const brandLook = draft.brandProfileId ? (brandLooks[draft.brandProfileId]?.preset ?? null) : defaultLook;
  const preset: CaptionPreset = { ...recipeLookPreset(draft.captionPreset, brandLook), emojis: draft.addEmojis };
  const summary = describeRecipe(draft, { brandName: brand?.name ?? null, languageName, platformLabel, finishingAvailable });

  const revision = recipe?.revision ?? null;
  useEffect(() => {
    if (!draftKey || readOnly) return;
    if (dirty) writeStoredDraft(draftKey, { draft, revision });
    else clearStoredDraft(draftKey);
  }, [draftKey, readOnly, dirty, draft, revision]);

  const confirmLeave = async () => {
    const leave = await confirm({
      title: "Leave without saving?",
      description: "Your changes to this Recipe will be lost.",
      confirmLabel: "Leave",
      destructive: true,
    });
    // Leaving on purpose discards the draft, so it isn't put back next time.
    if (leave && draftKey) clearStoredDraft(draftKey);
    return leave;
  };

  function discardRestored() {
    setDraft(saved.draft);
    setShowRestored(false);
    if (draftKey) clearStoredDraft(draftKey);
  }

  async function reload() {
    setReloading(true);
    setError(null);
    try {
      await onReload();
    } catch {
      setError("The Recipe could not be reloaded. Your changes are still here; try again.");
    } finally {
      setReloading(false);
    }
  }
  useLeaveGuard(dirty && !readOnly && busy === null, confirmLeave, (href) => navigate(href));

  async function back() {
    if (dirty && !readOnly && !(await confirmLeave())) return;
    navigate("/recipes");
  }

  function toggleStep(key: StepKey) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function failed(failure: unknown) {
    if (isApiError(failure) && failure.code === "recipe_revision_conflict") {
      setConflict(true);
      setError(null);
    } else {
      setError(recipeFailureMessage(failure));
    }
  }

  async function create() {
    if ("error" in result) return setError(result.error);
    setError(null);
    setBusy("save");
    try {
      const created = await api.actions.create(result.input, createIntent.keyFor(result.input));
      createIntent.complete();
      // The form was locked while this ran, so the draft is exactly what was created.
      setSaved((current) => ({ ...current, draft }));
      if (draftKey) clearStoredDraft(draftKey);
      await api.changed();
      toaster.create({ type: "success", title: "Recipe created", description: created.name });
      navigate(`/recipes/${created.id}`, "replace");
    } catch (failure) {
      failed(failure);
    } finally {
      setBusy(null);
    }
  }

  async function update() {
    if ("error" in result) return setError(result.error);
    if (!recipe || !changes || Object.keys(changes).length === 0) return;
    setError(null);
    setBusy("save");
    try {
      const updated = await api.actions.update(recipe.id, { ...changes, expectedRevision: recipe.revision });
      const next = draftFromRecipe(updated);
      setSaved({ recipe: updated, draft: next });
      setDraft(next);
      await api.changed();
      toaster.create({ type: "success", title: "Recipe updated", description: updated.name });
      // The save went through; this says which rules won't do everything it asks.
      const warnings = recipeWarningSchema.array().safeParse(updated.warnings);
      const warning = warnings.success ? describeRecipeWarnings(warnings.data) : null;
      if (warning) toaster.create({ type: "warning", title: "Some rules can't propose posts", description: warning });
    } catch (failure) {
      failed(failure);
    } finally {
      setBusy(null);
    }
  }

  async function saveAsNew() {
    if ("error" in result || !recipe) return setError("error" in result ? result.error : null);
    // An unchanged name would make two Recipes read the same.
    const name = result.input.name === recipe.name ? `${recipe.name.slice(0, 112)} (copy)` : result.input.name;
    const input = copyInput(result.input, recipe, name, finishingEdited, saveOptions);
    setError(null);
    setBusy("copy");
    try {
      const created = await api.actions.create(input, copyIntent.keyFor(input));
      copyIntent.complete();
      // The edits went into the new Recipe; this one stays as saved.
      setDraft(saved.draft);
      if (draftKey) clearStoredDraft(draftKey);
      await api.changed();
      toaster.create({ type: "success", title: "Recipe created", description: created.name });
      navigate(`/recipes/${created.id}`, "replace");
    } catch (failure) {
      failed(failure);
    } finally {
      setBusy(null);
    }
  }

  const findOff = draft.mode === "caption_only";
  // Finishing as it would save, for the step's summary line; null while a field is mid-edit.
  const finishing = "input" in result ? result.input.finishing : finishingFromDraftOrNull(draft);
  const cleanups = [draft.removeSilences ? "Silences" : null, draft.removeFillerWords ? "filler words" : null].filter(Boolean).join(" and ");
  const finishOn = draft.finishing.enabled && finishingAvailable;
  const steps: Array<{ key: StepKey; icon: ReactNode; title: string; summary: string; body: ReactNode; control?: ReactNode; notice?: ReactNode; off?: boolean }> = [
    {
      key: "source",
      icon: <Languages size={15} />,
      title: "Source",
      summary: draft.languageCode === "auto" ? "Detects the spoken language" : `Spoken in ${languageName(draft.languageCode)}`,
      body: (
        <Box maxW="sm">
          <LanguageSelect value={draft.languageCode} onChange={(languageCode) => set({ languageCode })} disabled={locked} />
        </Box>
      ),
    },
    {
      key: "find",
      icon: <Scissors size={15} />,
      title: "Find clips",
      summary: findOff
        ? "Caption the whole video as one clip"
        : [
            `${draft.clipCountTarget} clips`,
            draft.clipLengthPreset === "auto" ? "any length" : LENGTH_LABELS[draft.clipLengthPreset],
            draft.autoHook ? "hook first" : null,
            draft.specificMoments.trim() ? "your moments" : null,
          ]
            .filter(Boolean)
            .join(" · "),
      body: <FindClipsFields draft={draft} set={set} readOnly={readOnly} disabled={locked} />,
    },
    {
      key: "clean",
      icon: <AudioLines size={15} />,
      title: "Clean up",
      summary: cleanups ? `Removes ${cleanups.toLowerCase()}` : "Keeps the audio as recorded",
      body: (
        <Stack gap="2">
          <SwitchRow title="Remove silences" description="Cuts pauses where the audio is quiet." checked={draft.removeSilences} onChange={(removeSilences) => set({ removeSilences })} disabled={locked} />
          <SwitchRow title="Remove filler words" description="Cuts um, uh and similar sounds." checked={draft.removeFillerWords} onChange={(removeFillerWords) => set({ removeFillerWords })} disabled={locked} />
        </Stack>
      ),
    },
    {
      key: "look",
      icon: <Palette size={15} />,
      title: "Look",
      summary: [brand?.name ?? (draft.brandProfileId ? "Unavailable brand" : "No brand"), recipeLookLabel(draft.captionPreset, brand?.name ?? null), draft.defaultAspectRatio, draft.addEmojis ? "emojis" : null]
        .filter(Boolean)
        .join(" · "),
      body: <LookFields draft={draft} set={set} readOnly={locked} brandProfiles={brandProfiles} brandLooks={brandLooks} defaultLook={defaultLook} canEdit={canEdit} />,
    },
    {
      key: "finish",
      icon: <Sparkles size={15} />,
      title: "Finish",
      summary: !finishingAvailable
        ? draft.finishing.enabled
          ? "Saved, but off until the Pro plan"
          : "Off"
        : !draft.finishing.enabled
          ? "Off"
          : finishing
            ? `Exports ${describeFinishing(finishing, platformLabel, draft.defaultAspectRatio)}`
            : `Exports the top ${draft.finishing.topClips || "…"} clips`,
      off: !finishOn,
      control: (
        <FinishSwitch
          draft={draft}
          set={set}
          available={finishingAvailable}
          disabled={locked}
          onEnabled={() => setExpanded((current) => new Set([...current, "finish", "deliver"]))}
        />
      ),
      notice: finishingAvailable ? null : <FinishUpgradeNotice />,
      body: <FinishFields idPrefix="recipe-finish" draft={draft.finishing} format={draft.defaultAspectRatio} onChange={(finishing) => set({ finishing })} disabled={locked} />,
    },
    {
      key: "deliver",
      icon: <Send size={15} />,
      title: "Deliver",
      summary: finishOn ? DELIVERY_LABELS[draft.finishing.delivery] : "Clips wait in the Project for you to review",
      off: !finishOn,
      body: <DeliverFields draft={draft.finishing} onChange={(finishing) => set({ finishing })} queueAccounts={queueAccounts} disabled={locked} />,
    },
  ];

  const title = target.kind === "new" ? "New Recipe" : (recipe?.name ?? "Recipe");
  const frame = PREVIEW_FRAMES[draft.defaultAspectRatio];
  const side = (
    <Stack gap="5">
      <Flex justify="center" py="4" borderRadius="l3" bg="bg.soft">
        <Box w={frame.width} maxW="full" borderRadius="14px" overflow="hidden">
          <StyleThumb preset={preset} seed={recipe?.id ?? "new-recipe"} aspectRatio={frame.ratio} boost={frame.boost} imageSizes="280px" />
        </Box>
      </Flex>
      <Stack as="section" aria-label="What this recipe does" gap="2" aria-live="polite">
        <Text as="h2" fontSize="16px" fontWeight="500" color="fg" lineHeight="1.35">
          {summary.outcome}
        </Text>
        <Stack as="ul" gap="1" listStyleType="none">
          {summary.details.map((line) => (
            <Text as="li" key={line} fontSize="13px" color="fg.muted" lineHeight="1.5">
              {line}
            </Text>
          ))}
        </Stack>
      </Stack>
      {recipe ? (
        <Stack gap="1.5" fontSize="12.5px">
          <Flex align="center" gap="2" color="fg.subtle">
            <Bot size={13} aria-hidden />
            {recipe.ruleCount === 0 ? (
              <Text>Not used by an Autopilot rule</Text>
            ) : (
              <chakra.span asChild color="accent.fg" fontWeight="500" textDecoration="underline" textDecorationColor="transparent" textUnderlineOffset="3px" _hover={{ textDecorationColor: "currentColor" }}>
                <Link href="/autopilot">{`Used by ${recipe.ruleCount} Autopilot rule${recipe.ruleCount === 1 ? "" : "s"}`}</Link>
              </chakra.span>
            )}
          </Flex>
          {contentChange && recipe.ruleCount > 0 ? (
            <Flex gap="2" align="flex-start" color="fg.muted">
              <Box mt="0.5" flexShrink={0}>
                <AlertTriangle size={13} aria-hidden />
              </Box>
              <Text lineHeight="1.45">
                Saving pauses automation approvals for {recipe.ruleCount === 1 ? "that rule" : "those rules"} until someone approves {recipe.ruleCount === 1 ? "it" : "them"} again.
              </Text>
            </Flex>
          ) : null}
        </Stack>
      ) : null}
    </Stack>
  );

  return (
    <Stack gap="6">
      <Flex align="center" justify="space-between" gap="3" wrap="wrap" animation="fade-up" animationFillMode="backwards">
        <Flex align="center" gap="2" minW="0" flex="1 1 280px">
          <IconButton size="sm" variant="ghost" aria-label="Back to Recipes" ms="-2" onClick={() => void back()}>
            <ArrowLeft size={16} />
          </IconButton>
          {readOnly ? (
            <Text as="h1" textStyle="title" fontSize={{ base: "20px", md: "24px" }} truncate>
              {draft.name || title}
            </Text>
          ) : (
            <Input
              aria-label="Recipe name"
              value={draft.name}
              onChange={(event) => set({ name: event.target.value })}
              placeholder="Name this recipe"
              maxLength={120}
              disabled={busy !== null}
              h="11"
              px="2.5"
              fontSize={{ base: "20px", md: "24px" }}
              fontWeight="500"
              letterSpacing="-0.01em"
              bg="transparent"
              _hover={{ bg: "bg.soft" }}
              _focus={{ bg: "bg.soft" }}
              transition="background-color 150ms ease"
            />
          )}
        </Flex>
        {readOnly ? null : (
          <Flex gap="2" align="center" flexShrink={0}>
            {target.kind === "new" ? (
              <Button loading={busy === "save"} disabled={busy !== null} onClick={() => void create()}>
                Create recipe
              </Button>
            ) : (
              <>
                <Button variant="subtle" loading={busy === "copy"} disabled={busy !== null} onClick={() => void saveAsNew()}>
                  Save as new recipe
                </Button>
                <Button loading={busy === "save"} disabled={!dirty || busy !== null} onClick={() => void update()}>
                  Update recipe
                </Button>
              </>
            )}
          </Flex>
        )}
      </Flex>

      {readOnly ? <AccessNote access={access} capability="content.edit" action="change this Recipe" mt="-2" /> : null}
      {showRestored && dirty && !readOnly ? (
        <Flex align="center" gap="2" mt="-3" fontSize="12.5px" color="fg.muted" role="status">
          <History size={13} aria-hidden />
          <Text>Restored your unsaved changes</Text>
          <Text aria-hidden color="fg.subtle">
            ·
          </Text>
          <Button size="xs" variant="ghost" px="1.5" ms="-1" disabled={busy !== null} onClick={discardRestored}>
            Discard
          </Button>
        </Flex>
      ) : null}

      {conflict ? (
        <Flex role="alert" align="center" justify="space-between" gap="3" wrap="wrap" px="4" py="3" borderRadius="l2" bg="bg.subtle">
          <Flex align="center" gap="2" color="fg">
            <AlertTriangle size={14} aria-hidden />
            <Text fontSize="13px">Someone else changed this Recipe. Reload it, then make your change again.</Text>
          </Flex>
          <Button size="sm" variant="subtle" loading={reloading} onClick={() => void reload()}>
            Reload recipe
          </Button>
        </Flex>
      ) : null}
      {error ? (
        <Flex role="alert" align="center" gap="2" color="danger.fg">
          <AlertTriangle size={13} strokeWidth={2} aria-hidden />
          <Text fontSize="13px" fontWeight="500">
            {error}
          </Text>
        </Flex>
      ) : null}

      <Grid templateColumns={{ base: "minmax(0, 1fr)", lg: "minmax(0, 1fr) 340px" }} gap={{ base: "5", lg: "8" }} alignItems="start">
        <Box as="ol" aria-label="Recipe steps" listStyleType="none" minW="0" animation="fade-up" animationDelay="60ms" animationFillMode="backwards">
          {steps.map((step, index) => (
            <PipelineStep
              key={step.key}
              stepKey={step.key}
              icon={step.icon}
              title={step.title}
              summary={step.summary}
              control={step.control}
              notice={step.notice}
              off={step.off ?? false}
              open={!step.off && expanded.has(step.key)}
              onToggle={() => toggleStep(step.key)}
              last={index === steps.length - 1}
            >
              {step.body}
            </PipelineStep>
          ))}
        </Box>

        <Box as="aside" aria-label="Recipe preview" order={{ base: -1, lg: 0 }} position={{ lg: "sticky" }} top={{ lg: "6" }} minW="0">
          {/* Narrow screens: a compact strip that opens into the full preview. */}
          <chakra.button
            type="button"
            display={{ base: "flex", lg: "none" }}
            alignItems="center"
            gap="3"
            w="full"
            p="2.5"
            borderRadius="l3"
            bg="bg.subtle"
            textAlign="left"
            cursor="pointer"
            aria-expanded={sideOpen}
            onClick={() => setSideOpen((open) => !open)}
            _focusVisible={{ outline: "2px solid", outlineColor: "accent.focusRing", outlineOffset: "2px" }}
          >
            <Box w="38px" flexShrink={0} borderRadius="8px" overflow="hidden">
              <StyleThumb preset={preset} seed={recipe?.id ?? "new-recipe"} aspectRatio="9 / 16" boost={1.6} imageSizes="60px" />
            </Box>
            <Text fontSize="13px" color="fg.muted" lineClamp={2} flex="1" minW="0">
              {summary.outcome}
            </Text>
            <Box color="fg.muted" transition="transform 150ms ease" transform={sideOpen ? "rotate(180deg)" : undefined} _motionReduce={{ transition: "none" }}>
              <ChevronDown size={16} aria-hidden />
            </Box>
          </chakra.button>
          <Box display={{ base: sideOpen ? "block" : "none", lg: "block" }} mt={{ base: "3", lg: "0" }}>
            {side}
          </Box>
        </Box>
      </Grid>
      {confirmDialog}
    </Stack>
  );
}

/** Finishing alone, when the rest of the draft is not valid yet (a blank name, say). */
function finishingFromDraftOrNull(draft: RecipeDraft) {
  const result = finishingFromDraft(draft.finishing);
  return "settings" in result ? result.settings : null;
}

function PipelineStep({
  stepKey,
  icon,
  title,
  summary,
  control,
  notice,
  off,
  open,
  onToggle,
  last,
  children,
}: {
  stepKey: StepKey;
  icon: ReactNode;
  title: string;
  summary: string;
  control?: ReactNode;
  notice?: ReactNode;
  off: boolean;
  open: boolean;
  onToggle: () => void;
  last: boolean;
  children: ReactNode;
}) {
  const bodyId = useId();
  return (
    <Flex as="li" gap={{ base: "3", md: "4" }} data-step={stepKey}>
      {/* The drawn line: a node per step, joined top to bottom. */}
      <Flex direction="column" align="center" flexShrink={0} aria-hidden>
        <Flex
          boxSize="9"
          mt="3"
          align="center"
          justify="center"
          borderRadius="full"
          bg={open ? "accent.solid" : off ? "bg.subtle" : "bg.soft"}
          color={open ? "accent.contrast" : off ? "fg.subtle" : "fg"}
          transition="background-color 160ms ease, color 160ms ease"
          _motionReduce={{ transition: "none" }}
        >
          {icon}
        </Flex>
        {last ? null : <Box flex="1" w="2px" my="1.5" borderRadius="full" bg="bg.emphasized" minH="4" />}
      </Flex>
      <Box flex="1" minW="0" pb={last ? "0" : "3"}>
        <Box borderRadius="l3" bg="bg.subtle" opacity={off ? 0.85 : 1}>
          <Flex align="center" gap="3" pe="3.5">
            <chakra.button
              type="button"
              onClick={off ? undefined : onToggle}
              aria-expanded={off ? undefined : open}
              aria-controls={off ? undefined : bodyId}
              aria-disabled={off || undefined}
              flex="1"
              minW="0"
              textAlign="left"
              ps="4"
              py="3.5"
              cursor={off ? "default" : "pointer"}
              borderRadius="l3"
              _focusVisible={{ outline: "2px solid", outlineColor: "accent.focusRing", outlineOffset: "-2px" }}
            >
              <Flex align="center" gap="2">
                <Text as="h3" fontSize="14.5px" fontWeight="500" color={off ? "fg.muted" : "fg"}>
                  {title}
                </Text>
                {off ? null : (
                  <Box color="fg.subtle" transition="transform 150ms ease" transform={open ? "rotate(180deg)" : undefined} _motionReduce={{ transition: "none" }}>
                    <ChevronDown size={14} aria-hidden />
                  </Box>
                )}
              </Flex>
              <Text fontSize="12.5px" color="fg.muted" mt="0.5" truncate>
                {summary}
              </Text>
            </chakra.button>
            {control}
          </Flex>
          {notice ? (
            <Box px="4" pb="3.5">
              {notice}
            </Box>
          ) : null}
          {open ? (
            <Box id={bodyId} px="4" pb="4" pt="1" animation="fade-in" animationDuration="160ms">
              {children}
            </Box>
          ) : null}
        </Box>
      </Box>
    </Flex>
  );
}

function SwitchRow({ title, description, checked, onChange, disabled }: { title: string; description: string; checked: boolean; onChange: (on: boolean) => void; disabled: boolean }) {
  const labelId = useId();
  return (
    <Flex align="center" justify="space-between" gap="4" bg="bg.soft" borderRadius="l2" px="3.5" py="3">
      <Box minW="0">
        <Text id={labelId} fontSize="13.5px" fontWeight="500" color="fg">
          {title}
        </Text>
        <Text fontSize="12.5px" color="fg.muted" mt="0.5">
          {description}
        </Text>
      </Box>
      <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} inputProps={{ "aria-labelledby": labelId }} />
    </Flex>
  );
}

function FieldLabel({ htmlFor, children, aside }: { htmlFor?: string; children: string; aside?: ReactNode }) {
  return (
    <Flex align="baseline" justify="space-between" gap="3" mb="2">
      <chakra.label htmlFor={htmlFor} fontSize="13px" fontWeight="500" color="fg">
        {children}
      </chakra.label>
      {aside}
    </Flex>
  );
}

/** `readOnly` is a viewer, who reads the settings; `disabled` also covers a save in flight. */
function FindClipsFields({ draft, set, readOnly, disabled }: { draft: RecipeDraft; set: (patch: Partial<RecipeDraft>) => void; readOnly: boolean; disabled: boolean }) {
  const momentsId = useId();
  const clipMode = draft.mode === "clip";
  function togglePlatform(platform: ClipPlatformTarget) {
    const on = draft.platformTargets.includes(platform);
    // At least one platform stays chosen.
    if (on && draft.platformTargets.length === 1) return;
    set({ platformTargets: on ? draft.platformTargets.filter((value) => value !== platform) : [...draft.platformTargets, platform] });
  }
  return (
    <Stack gap="5">
      <SegmentedControl
        aria-label="Mode"
        items={[
          { value: "clip", label: "AI clips" },
          { value: "caption_only", label: "Caption only" },
        ]}
        value={draft.mode}
        onValueChange={(mode) => set({ mode: mode as RecipeDraft["mode"] })}
        disabled={disabled}
        size="md"
        alignSelf="flex-start"
      />
      {clipMode ? (
        <>
          <Grid templateColumns={{ base: "1fr", md: "minmax(0, 1fr) minmax(0, 1fr)" }} gap="4" alignItems="end">
            <SliderField label="Clips per video" value={draft.clipCountTarget}>
              <Slider aria-label={["Clips per video"]} min={3} max={30} step={1} value={Number(draft.clipCountTarget) || 10} onValueChange={(value) => set({ clipCountTarget: String(value) })} disabled={disabled} />
            </SliderField>
            <Select
              ariaLabel="Clip length"
              items={clipLengthItems}
              value={draft.clipLengthPreset}
              onValueChange={(value) => set({ clipLengthPreset: value as ClipLengthPreset })}
              startElement={<InlineLabel>Clip length</InlineLabel>}
              disabled={disabled}
              size="md"
            />
          </Grid>
          <Box>
            <FieldLabel
              htmlFor={momentsId}
              aside={
                draft.specificMoments.length > 0 ? (
                  <Text fontSize="12px" color="fg.subtle" fontVariantNumeric="tabular-nums">
                    {draft.specificMoments.length}/500
                  </Text>
                ) : (
                  <Text fontSize="12px" color="fg.subtle">
                    Optional
                  </Text>
                )
              }
            >
              Moments to include
            </FieldLabel>
            <Textarea id={momentsId} value={draft.specificMoments} onChange={(event) => set({ specificMoments: event.target.value })} placeholder="e.g. When they discuss pricing" rows={2} maxLength={500} fontSize="13px" readOnly={disabled} />
            {readOnly ? null : <MomentSuggestions value={draft.specificMoments} onChange={(specificMoments) => set({ specificMoments })} count={2} disabled={disabled} />}
          </Box>
          <SwitchRow title="Start with a hook" description="Prefers clips that open on an attention-grabbing line." checked={draft.autoHook} onChange={(autoHook) => set({ autoHook })} disabled={disabled} />
          <Box role="group" aria-label="Platforms">
            <FieldLabel>Platforms</FieldLabel>
            <Flex wrap="wrap" gap="1.5">
              {clipPlatformTargetSchema.options.map((platform) => (
                <ChoiceChip key={platform} on={draft.platformTargets.includes(platform)} disabled={disabled} icon={<SocialPlatformMark platform={platform} size="4" />} onToggle={() => togglePlatform(platform)}>
                  {SOCIAL_PLATFORM_LABELS[platform]}
                </ChoiceChip>
              ))}
            </Flex>
          </Box>
          <Box role="group" aria-label="Tone">
            <FieldLabel>Tone</FieldLabel>
            {readOnly ? (
              <Text fontSize="13px" color="fg.muted">
                {draft.toneConstraints.join(", ") || "No tone set"}
              </Text>
            ) : (
              <ToneChips value={draft.toneConstraints} onChange={(toneConstraints) => set({ toneConstraints })} disabled={disabled} />
            )}
          </Box>
        </>
      ) : (
        <Text fontSize="12.5px" color="fg.muted">
          The whole video becomes one captioned clip, so clip count, length, moments and platforms don&apos;t apply.
        </Text>
      )}
    </Stack>
  );
}

function LookFields({
  draft,
  set,
  readOnly,
  brandProfiles,
  brandLooks,
  defaultLook,
  canEdit,
}: {
  draft: RecipeDraft;
  set: (patch: Partial<RecipeDraft>) => void;
  readOnly: boolean;
  brandProfiles: RecipeBrandProfile[];
  brandLooks: Record<string, RecipeBrandLook>;
  defaultLook: CaptionPreset | null;
  canEdit: boolean;
}) {
  const builtIn = !isBrandDefaultCaptionPresetId(draft.captionPreset);
  const unavailable = draft.brandProfileId !== null && !brandProfiles.some((profile) => profile.id === draft.brandProfileId);
  const tiles: Array<{ id: string | null; name: string; look: RecipeBrandLook | null; isDefault: boolean; gone?: boolean }> = [
    { id: null, name: "No brand", look: null, isDefault: false },
    ...(unavailable ? [{ id: draft.brandProfileId, name: "Unavailable brand", look: null, isDefault: false, gone: true }] : []),
    ...brandProfiles.map((profile) => ({ id: profile.id, name: profile.name, look: brandLooks[profile.id] ?? null, isDefault: profile.isDefault })),
  ];
  return (
    <Stack gap="5">
      <Box>
        <FieldLabel>Brand</FieldLabel>
        <Grid role="radiogroup" aria-label="Brand" templateColumns="repeat(auto-fill, minmax(118px, 1fr))" gap="2">
          {tiles.map((tile) => {
            const selected = tile.id === draft.brandProfileId;
            return (
              <chakra.button
                key={tile.id ?? "none"}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={tile.name}
                disabled={readOnly}
                onClick={() => set({ brandProfileId: tile.id })}
                position="relative"
                display="flex"
                flexDirection="column"
                gap="2"
                p="2"
                borderRadius="l2"
                bg={selected ? "accent.subtle" : "bg.soft"}
                textAlign="left"
                cursor={readOnly ? "default" : "pointer"}
                transition="background-color 150ms ease"
                _hover={readOnly ? undefined : { bg: selected ? "accent.muted" : "bg.softHover" }}
                _focusVisible={{ outline: "2px solid", outlineColor: "accent.focusRing", outlineOffset: "2px" }}
                _motionReduce={{ transition: "none" }}
              >
                <Box borderRadius="8px" overflow="hidden" opacity={tile.gone ? 0.5 : 1}>
                  <StyleThumb preset={tile.look?.preset ?? (tile.id === null ? (defaultLook ?? DEFAULT_CAPTION_PRESET) : DEFAULT_CAPTION_PRESET)} seed={tile.id ?? "no-brand"} aspectRatio="4 / 3" boost={1.1} imageSizes="140px" />
                </Box>
                <Box minW="0" px="0.5">
                  <Flex align="center" gap="1" minW="0">
                    <Text fontSize="12.5px" fontWeight="500" color="fg" truncate>
                      {tile.name}
                    </Text>
                    {tile.isDefault ? (
                      <Box color="fg.subtle" flexShrink={0} title="Default brand">
                        <Star size={10} fill="currentColor" aria-label="Default brand" />
                      </Box>
                    ) : null}
                  </Flex>
                  <Box h="3.5" mt="1">
                    {tile.look ? <PaletteDots colors={tile.look.colors} size={10} /> : null}
                  </Box>
                </Box>
                {selected ? (
                  <Flex position="absolute" top="3" right="3" boxSize="18px" align="center" justify="center" bg="accent.solid" color="accent.contrast" borderRadius="full">
                    <Check size={11} strokeWidth={3} />
                  </Flex>
                ) : null}
              </chakra.button>
            );
          })}
          {canEdit ? (
            <Box
              asChild
              display="flex"
              flexDirection="column"
              alignItems="center"
              justifyContent="center"
              gap="1.5"
              minH="28"
              borderRadius="l2"
              bg="bg.soft"
              color="fg.muted"
              fontSize="12.5px"
              fontWeight="500"
              transition="background-color 150ms ease, color 150ms ease"
              _hover={{ bg: "bg.softHover", color: "fg" }}
              _focusVisible={{ outline: "2px solid", outlineColor: "accent.focusRing", outlineOffset: "2px" }}
            >
              <Link href="/brand-kit/new">
                <Plus size={15} aria-hidden />
                New brand
              </Link>
            </Box>
          ) : null}
        </Grid>
      </Box>

      <Box>
        <FieldLabel>Caption style</FieldLabel>
        <Stack gap="2.5">
          <SegmentedControl
            aria-label="Caption style"
            items={[
              { value: "brand", label: "Brand default" },
              { value: "builtin", label: "Built-in look" },
            ]}
            value={builtIn ? "builtin" : "brand"}
            onValueChange={(value) => set({ captionPreset: value === "brand" ? "brand_default" : ((CAPTION_PRESETS[0]?.id ?? "brand_default") as CaptionPresetId) })}
            disabled={readOnly}
            size="md"
            alignSelf="flex-start"
          />
          {builtIn ? <BuiltInLookSelect value={draft.captionPreset} onChange={(captionPreset) => set({ captionPreset })} disabled={readOnly} /> : null}
          <Text fontSize="12px" color="fg.subtle">
            {builtIn ? "Every clip starts in this look, whatever the brand." : "Clips start in the brand's default look. Pick a saved look in the brand."}
          </Text>
        </Stack>
      </Box>

      <Box>
        <FieldLabel>Format</FieldLabel>
        <SegmentedControl
          aria-label="Format"
          items={ratioItems}
          value={draft.defaultAspectRatio}
          onValueChange={(value) => set({ defaultAspectRatio: value as ContentPack["defaultAspectRatio"] })}
          disabled={readOnly}
          size="md"
          w="full"
          css={{ "& > [data-part=item]": { flex: "1", justifyContent: "center" } }}
        />
      </Box>

      <SwitchRow title="Add emojis" description="AI adds emojis that match what is said." checked={draft.addEmojis} onChange={(addEmojis) => set({ addEmojis })} disabled={readOnly} />
    </Stack>
  );
}

/** The Finish step's switch. Below Pro turning it on opens the upgrade instead,
 * while saved Finishing can always be turned off. */
function FinishSwitch({
  draft,
  set,
  available,
  disabled,
  onEnabled,
}: {
  draft: RecipeDraft;
  set: (patch: Partial<RecipeDraft>) => void;
  available: boolean;
  disabled: boolean;
  onEnabled: () => void;
}) {
  const { upgrade, openUpgrade } = useFinishingUpgrade(available);
  return (
    <Flex align="center" gap="2" flexShrink={0}>
      {upgrade?.tier ? <UpgradeGem label={`Needs ${PLAN_CATALOG[upgrade.tier].name}`} /> : null}
      <Switch
        checked={draft.finishing.enabled}
        disabled={disabled || (!available && !draft.finishing.enabled && !upgrade?.tier)}
        onCheckedChange={(enabled) => {
          if (enabled && !available) {
            if (upgrade) openUpgrade(upgrade);
            return;
          }
          set({ finishing: { ...draft.finishing, enabled } });
          if (enabled) onEnabled();
        }}
        inputProps={{ "aria-label": "Finish new clips automatically" }}
      />
    </Flex>
  );
}

function FinishUpgradeNotice() {
  const { upgrade } = useFinishingUpgrade(false);
  return <PlanLimitNotice message="Finishing needs the Pro plan. Videos still import and generate clips without it." upgrade={upgrade} />;
}
