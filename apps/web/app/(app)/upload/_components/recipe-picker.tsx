"use client";

import { type FormEvent, type ReactNode, useState } from "react";
import { Box, chakra, Flex, Grid, Popover, Portal, Stack, Text } from "@chakra-ui/react";
import { type Intent, isApiError } from "@narriflow/api-client/core";
import { createRecipesActions, invalidateAfterRecipeChange } from "@narriflow/api-client/recipes";
import { Button } from "@narriflow/ui/components/button";
import { CloseButton, Dialog } from "@narriflow/ui/components/dialog";
import { Input } from "@narriflow/ui/components/input";
import { toaster } from "@narriflow/ui/components/toaster";
import {
  type BrandTemplateSummary,
  type CaptionPreset,
  hasFeature,
  RECIPE_STARTERS,
  type RecipeSnapshot,
  recipeWarningSchema,
} from "@narriflow/validators";
import { AlertTriangle, Ban, ChevronDown } from "lucide-react";
import { useApiRuntime } from "@/app/_components/api-provider";
import { clipLengthsLabel, clipLimitLabel } from "../../_shared/clip-limit-and-lengths";
import { LANGUAGE_OPTIONS } from "../../_shared/languages";
import { useWorkspaceBootstrap } from "../../_components/usage";
import { describeRecipeWarnings, type ParsedRecipeInput } from "../../recipes/recipe-form";
import { recipeLookPreset } from "../../recipes/recipe-pipeline";
import { StarterMiniature } from "../../recipes/starter-art";
import { useIntake } from "../_lib/intake-context";
import { FinishingThenRow } from "./finishing-then-row";
import { PICKER_TRIGGER_PROPS, PickerLink, PickerRow, PickerThumb } from "./picker-tiles";
import type { FinishingRights, RecipeFormSettings } from "../_lib/recipe-settings";
import {
  type RecipeChoice,
  recipeCopy,
  type RecipeDrift,
  type RecipeSource,
  recipeUpdate,
  resolveRecipeChoice,
  sourceRecipe,
  type UploadRecipeContext,
  type UploadRecipeForm,
  type UploadRecipeFormState,
} from "../_lib/upload-recipe-form";

/** How a Recipe's clips look, drawn small: built-in style it names, else its brand's look, else the Workspace default look. */
export interface RecipeLooks {
  templates: BrandTemplateSummary[];
  brandProfiles: Array<{ id: string; defaultTemplateId: string | null }>;
  defaultTemplateId: string | null;
  defaultBrandProfileId: string | null;
}

function lookPreset(settings: Pick<RecipeFormSettings, "brandProfileId"> & { captionPreset: string }, looks: RecipeLooks): CaptionPreset {
  const templateId = settings.brandProfileId
    ? (looks.brandProfiles.find((profile) => profile.id === settings.brandProfileId)?.defaultTemplateId ?? null)
    : looks.defaultTemplateId;
  const brandLook = looks.templates.find((template) => template.id === templateId)?.captionPreset ?? null;
  return recipeLookPreset(settings.captionPreset, brandLook);
}

function languageName(code: string | null) {
  if (!code) return null;
  return LANGUAGE_OPTIONS.find((entry) => entry.code === code)?.label.split(" · ")[0] ?? code;
}

/** What a Recipe makes, in one line: "Up to 10 clips · 30–59s · 9:16 · Finishes top 3". */
export function recipeLine(recipe: Pick<RecipeSnapshot, "languageCode" | "contentPack"> & { finishing: { topClips: number } | null }): string {
  const pack = recipe.contentPack;
  const makes =
    pack.mode === "caption_only"
      ? ["Captions only"]
      : [clipLimitLabel(pack.maxClips), clipLengthsLabel(pack.clipLengthRanges)];
  return [languageName(recipe.languageCode), ...makes, pack.defaultAspectRatio, recipe.finishing ? `Finishes top ${recipe.finishing.topClips}` : null]
    .filter(Boolean)
    .join(" · ");
}

/** One option of the picker: a Workspace Recipe or a starter, in the shape the tiles draw. */
export interface RecipeOption {
  choice: RecipeChoice;
  name: string;
  line: string;
  /** The line without "Finishes top N", for the tile when the Then row under it says what finishes. */
  lineWithoutFinishing: string;
  preset: CaptionPreset;
  isDefault: boolean;
}

function lines(recipe: Parameters<typeof recipeLine>[0]) {
  return { line: recipeLine(recipe), lineWithoutFinishing: recipeLine({ ...recipe, finishing: null }) };
}

export function recipeOptions(recipes: RecipeSnapshot[], defaultRecipeId: string | null, looks: RecipeLooks) {
  const own = [...recipes]
    .sort((a, b) => Number(b.id === defaultRecipeId) - Number(a.id === defaultRecipeId))
    .map<RecipeOption>((recipe) => ({
      choice: { kind: "recipe", id: recipe.id },
      name: recipe.name,
      ...lines(recipe),
      preset: lookPreset({ brandProfileId: recipe.brandProfileId, captionPreset: recipe.contentPack.captionPreset }, looks),
      isDefault: recipe.id === defaultRecipeId,
    }));
  const starters = RECIPE_STARTERS.flatMap<RecipeOption>((starter) => {
    const source = resolveRecipeChoice({ kind: "starter", id: starter.id }, []);
    if (source?.kind !== "starter") return [];
    return [
      {
        choice: { kind: "starter", id: starter.id },
        name: starter.name,
        ...lines(source.base),
        preset: lookPreset({ brandProfileId: looks.defaultBrandProfileId, captionPreset: source.base.contentPack.captionPreset }, looks),
        isDefault: false,
      },
    ];
  });
  return { own, starters };
}

/** The applied Recipe drawn from its snapshot, for when the list no longer has it. */
function appliedOption(source: RecipeSource): RecipeOption {
  const recipe = sourceRecipe(source);
  return {
    choice: source.kind === "recipe" ? { kind: "recipe", id: source.recipe.id } : { kind: "starter", id: source.starter.id },
    name: recipe.name,
    ...lines(recipe),
    preset: recipeLookPreset(recipe.contentPack.captionPreset, null),
    isDefault: false,
  };
}

const sameChoice = (a: RecipeChoice | null, b: RecipeChoice | null) => a?.kind === b?.kind && a?.id === b?.id;

/** Wide enough for a starter's miniature; every Recipe-side thumb takes this slot so the names line up. */
const RECIPE_THUMB = 44;

/**
 * A Recipe's thumb: a starter draws its own diagram (what comes out of it), a
 * saved Recipe plays its look, and no Recipe is a neutral stand-in. Look
 * portraits of the brand belong to the Brand tile beside it.
 */
function RecipeThumb({ option }: { option: RecipeOption | null }) {
  return (
    <Flex flexShrink={0} justify="center" style={{ width: RECIPE_THUMB }}>
      {option?.choice.kind === "starter" ? (
        <StarterMiniature starterId={option.choice.id} size={RECIPE_THUMB} />
      ) : option ? (
        <PickerThumb preset={option.preset} seed={option.choice.id} />
      ) : (
        <Flex align="center" justify="center" borderRadius="6px" bg="bg.muted" color="fg.muted" style={{ width: RECIPE_THUMB, height: RECIPE_THUMB }}>
          <Ban size={13} aria-hidden />
        </Flex>
      )}
    </Flex>
  );
}

/**
 * The Recipe and Brand tiles share a row while each gets 15rem, and stack
 * when the panel is narrower. A fixed minimum (not `auto`) keeps a long
 * Recipe line from widening its column past the panel: the line truncates.
 */
export const PICKER_PAIR_COLUMNS = "repeat(auto-fit, minmax(min(100%, 15rem), 1fr))";

function PickerSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Stack gap="0.5" role="group" aria-label={title}>
      <Text textStyle="eyebrow" color="fg.muted" px="2" pt="2" pb="1">
        {title}
      </Text>
      {children}
    </Stack>
  );
}

/** The popover's options: no Recipe, the Workspace's own (default first), then the starters. */
export function RecipeOptionList({
  own,
  starters,
  value,
  onChoose,
}: {
  own: RecipeOption[];
  starters: RecipeOption[];
  value: RecipeChoice | null;
  onChoose: (choice: RecipeChoice | null) => void;
}) {
  const row = (option: RecipeOption) => (
    <PickerRow
      key={`${option.choice.kind}:${option.choice.id}`}
      label={option.name}
      selected={sameChoice(option.choice, value)}
      onSelect={() => onChoose(option.choice)}
      thumb={<RecipeThumb option={option} />}
      name={
        <>
          {option.name}
          {option.isDefault ? (
            <Text as="span" ms="2" fontSize="11px" fontWeight="500" color="fg.muted">
              Default
            </Text>
          ) : null}
        </>
      }
      line={option.line}
    />
  );
  return (
    <Stack gap="1">
      <PickerRow
        label="No recipe"
        selected={value === null}
        onSelect={() => onChoose(null)}
        thumb={<RecipeThumb option={null} />}
        name="No recipe"
        line="Set everything for this import yourself"
      />
      {own.length > 0 ? <PickerSection title="Your recipes">{own.map(row)}</PickerSection> : null}
      <PickerSection title="Starters">{starters.map(row)}</PickerSection>
    </Stack>
  );
}

export interface RecipeSetupViewProps {
  options: { own: RecipeOption[]; starters: RecipeOption[] };
  value: RecipeChoice | null;
  drift: RecipeDrift;
  /** Why the applied Recipe's brand is not on this import: the plan can't apply brands, or it is gone. */
  brandUnavailable: "plan" | "missing" | null;
  /** Update recipe was refused: the Recipe changed since this form applied it. */
  conflict?: boolean;
  /** Re-applies the Recipe as it is now, after a conflict. */
  onApplyLatest?: () => void;
  /** What Save as new leaves out of the copy, shown before saving. */
  saveNote?: string | null;
  /** Members who can edit content can save Recipes. */
  canEdit: boolean;
  busy: boolean;
  onChoose: (choice: RecipeChoice | null) => void;
  onReset: () => void;
  onUpdate: () => void;
  /** Saves the form as a new Recipe with this name; resolves true when it saved. */
  onSaveAs: (name: string) => Promise<boolean>;
  /** The brand picker, beside the Recipe picker. */
  brand?: ReactNode;
  /** What runs after the clips are ready (the "Then" row), under the pair; the tile then leaves "Finishes top N" to it. */
  thenRow?: ReactNode;
  /** "bar" shows only the save-back row, for a later step where the settings are edited. */
  variant?: "pair" | "bar";
}

/**
 * The Recipe and Brand pair at the top of the upload settings: the Recipe sets
 * what runs, the brand sets the look. Under them, when the form has drifted
 * from its Recipe, the way to save it back or reset.
 */
export function RecipeSetupView({
  options,
  value,
  drift,
  brandUnavailable,
  conflict = false,
  onApplyLatest,
  saveNote = null,
  canEdit,
  busy,
  onChoose,
  onReset,
  onUpdate,
  onSaveAs,
  brand,
  thenRow,
  variant = "pair",
}: RecipeSetupViewProps) {
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  // A Recipe deleted since it was applied is no longer listed, but the form still holds it.
  const chosen =
    drift.kind === "none"
      ? null
      : ([...options.own, ...options.starters].find((option) => sameChoice(option.choice, value)) ?? appliedOption(drift.source));
  const modified = drift.kind === "modified";
  const chosenLine = chosen ? (thenRow ? chosen.lineWithoutFinishing : chosen.line) : "Your saved settings, or a starter";
  const isStarter = drift.kind !== "none" && drift.source.kind === "starter";
  const offerSaveNew = canEdit && (modified || (drift.kind === "none" && drift.changed));
  const conflictRow =
    conflict && chosen ? (
      <Flex role="status" align="center" gap="1" wrap="wrap" px="3" py="1.5" borderRadius="l2" bg="bg.soft">
        <Text fontSize="12px" color="fg.muted" me="auto">
          {`${chosen.name} changed since you applied it.`}
        </Text>
        {canEdit ? (
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => setNaming(true)}>
            Save as new recipe
          </Button>
        ) : null}
        <Button size="xs" variant="subtle" disabled={busy} onClick={onApplyLatest}>
          Apply latest
        </Button>
      </Flex>
    ) : null;
  const driftRow = conflictRow ? conflictRow : modified || offerSaveNew ? (
      <Flex align="center" gap="1" wrap="wrap" px="3" py="1.5" borderRadius="l2" bg="bg.soft">
        <Text fontSize="12px" color="fg.muted" me="auto">
          {modified && chosen ? `You changed ${chosen.name} for this import.` : "Keep these settings for next time."}
        </Text>
        {modified ? (
          <Button size="xs" variant="ghost" disabled={busy} onClick={onReset}>
            Reset
          </Button>
        ) : null}
        {offerSaveNew ? (
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => setNaming(true)}>
            {modified ? "Save as new recipe" : "Save as recipe"}
          </Button>
        ) : null}
        {modified && canEdit && !isStarter ? (
          <Button size="xs" variant="subtle" disabled={busy} onClick={onUpdate}>
            Update recipe
          </Button>
        ) : null}
      </Flex>
    ) : null;
  const dialog = <SaveAsRecipeDialog open={naming} onOpenChange={setNaming} busy={busy} note={saveNote} onSave={onSaveAs} />;

  if (variant === "bar") {
    return (
      <>
        {driftRow}
        {dialog}
      </>
    );
  }

  return (
    <Stack gap="2.5">
      <Grid templateColumns={PICKER_PAIR_COLUMNS} gap="2" minW="0">
        <Popover.Root
          open={open}
          onOpenChange={(details) => setOpen(details.open)}
          positioning={{ placement: "bottom-start", offset: { mainAxis: 6 }, fitViewport: true }}
          lazyMount
          unmountOnExit
        >
          <Popover.Trigger asChild>
            <chakra.button type="button" aria-label={`Recipe: ${chosen?.name ?? "none"}${modified ? ", modified" : ""}`} {...PICKER_TRIGGER_PROPS}>
              <RecipeThumb option={chosen} />
              <Stack gap="0" flex="1" minW="0">
                <Flex align="center" gap="2" minW="0">
                  <Text fontSize="13px" fontWeight="500" color="fg" truncate>
                    {chosen?.name ?? "Start from a recipe"}
                  </Text>
                  {modified ? (
                    <Text as="span" flexShrink={0} fontSize="11px" fontWeight="500" color="accent.fg">
                      Modified
                    </Text>
                  ) : null}
                </Flex>
                <Text fontSize="12px" color="fg.muted" truncate title={chosenLine}>
                  {chosenLine}
                </Text>
              </Stack>
              <Box color="fg.muted" flexShrink={0}>
                <ChevronDown size={15} />
              </Box>
            </chakra.button>
          </Popover.Trigger>
          <Portal>
            <Popover.Positioner>
              <Popover.Content display="block" w="min(380px, calc(100vw - 24px))" maxH="min(480px, var(--available-height, 60vh))" overflowY="auto" p="1.5">
                <RecipeOptionList
                  own={options.own}
                  starters={options.starters}
                  value={value}
                  onChoose={(choice) => {
                    onChoose(choice);
                    setOpen(false);
                  }}
                />
                <Box mt="1.5">
                  <PickerLink href="/recipes">Manage recipes</PickerLink>
                </Box>
              </Popover.Content>
            </Popover.Positioner>
          </Portal>
        </Popover.Root>
        {brand}
      </Grid>

      <Text fontSize="12px" color="fg.muted">
        The recipe sets what runs. The brand sets the look.
      </Text>

      {thenRow}

      {brandUnavailable ? (
        <Flex role="status" align="center" gap="2" px="3" py="2" borderRadius="l2" bg="warning.subtle" color="warning.fg">
          <AlertTriangle size={13} aria-hidden />
          <Text fontSize="12px">
            {brandUnavailable === "plan"
              ? "Your plan doesn't include brands, so this import has no brand."
              : "This recipe's brand is no longer available. The brand above stays as it was."}
          </Text>
        </Flex>
      ) : null}

      {driftRow}

      {dialog}
    </Stack>
  );
}

function SaveAsRecipeDialog({
  open,
  onOpenChange,
  busy,
  note,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy: boolean;
  note: string | null;
  onSave: (name: string) => Promise<boolean>;
}) {
  const [name, setName] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    if (await onSave(name.trim())) {
      setName("");
      onOpenChange(false);
    }
  }
  return (
    <Dialog.Root open={open} onOpenChange={(details) => onOpenChange(details.open)} placement="center" lazyMount unmountOnExit>
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner px="4">
          <Dialog.Content maxW="400px">
            <form onSubmit={submit}>
              <Dialog.Header>
                <Dialog.Title>New recipe</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Input
                  autoFocus
                  aria-label="Recipe name"
                  placeholder="Name this recipe"
                  value={name}
                  maxLength={120}
                  onChange={(event) => setName(event.target.value)}
                />
                {note ? (
                  <Text mt="2.5" fontSize="12px" color="fg.muted">
                    {note}
                  </Text>
                ) : null}
              </Dialog.Body>
              <Dialog.Footer>
                <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busy || !name.trim()}>
                  Save recipe
                </Button>
              </Dialog.Footer>
            </form>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

function failureMessage(error: unknown): string {
  if (isApiError(error)) return error.code === "network_error" ? "Network error. Please try again." : error.message;
  return error instanceof Error && error.message ? error.message : "The recipe could not be saved.";
}

/**
 * The Recipe picker wired to the form and the Recipes API. Saving never starts
 * or blocks the import: it shows a toast, and the saved Recipe becomes the
 * applied snapshot, so Modified clears. Update recipe sends only what changed
 * against the revision this form applied; when someone saved a newer one, it
 * says so and offers Apply latest or Save as new instead of overwriting.
 */
export function RecipeSetup({
  form,
  context,
  looks,
  brand,
  variant,
  onApplied,
}: {
  form: UploadRecipeForm;
  context: UploadRecipeContext;
  looks: RecipeLooks;
  brand?: ReactNode;
  variant?: "pair" | "bar";
  /** Called with the form a choice, Apply latest or Reset filled, for a step that keeps its own Finishing (Configure). */
  onApplied?: (state: UploadRecipeFormState) => void;
}) {
  const runtime = useApiRuntime();
  const { scope } = useIntake();
  const bootstrap = useWorkspaceBootstrap(scope);
  const canEdit = bootstrap.data?.capabilities["content.edit"] ?? false;
  const tier = bootstrap.data?.usage.tier;
  const rights: FinishingRights = {
    finishingAvailable: hasFeature(tier, "campaign.operations"),
    canManagePublishing: bootstrap.data?.capabilities["publishing.manage"] ?? false,
    reviewRoundsAvailable: hasFeature(tier, "review.rooms"),
  };
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  // One idempotency key per new Recipe, kept through a failed or lost attempt.
  const [createIntent, setCreateIntent] = useState<Intent<ParsedRecipeInput>>(() => runtime.createIntent<ParsedRecipeInput>());
  const actions = createRecipesActions(runtime.transport, scope);
  const refresh = () => invalidateAfterRecipeChange(runtime.queryClient, scope);
  const copyPreview = recipeCopy(form.state, "Copy", rights);
  const saveNote = "note" in copyPreview ? copyPreview.note : null;

  async function update() {
    const pending = recipeUpdate(form.state);
    if (!pending) return;
    setBusy(true);
    try {
      const { warnings, ...updated } = await actions.update(pending.recipeId, pending.patch);
      form.adopt(updated);
      await refresh();
      toaster.create({ type: "success", title: "Recipe updated", description: updated.name });
      const parsed = recipeWarningSchema.array().safeParse(warnings);
      const warning = parsed.success ? describeRecipeWarnings(parsed.data) : null;
      if (warning) toaster.create({ type: "warning", title: "Some rules can't propose posts", description: warning });
    } catch (error) {
      if (isApiError(error) && error.code === "recipe_revision_conflict") {
        setConflict(true);
        await refresh();
      } else {
        toaster.create({ type: "error", title: "Recipe not saved", description: failureMessage(error) });
      }
    } finally {
      setBusy(false);
    }
  }

  async function saveAs(name: string): Promise<boolean> {
    const result = recipeCopy(form.state, name, rights);
    if ("error" in result) {
      toaster.create({ type: "error", title: "Recipe not saved", description: result.error });
      return false;
    }
    setBusy(true);
    try {
      const created = await actions.create(result.input, createIntent.keyFor(result.input));
      createIntent.complete();
      setCreateIntent(runtime.createIntent<ParsedRecipeInput>());
      form.adopt(created);
      setConflict(false);
      await refresh();
      toaster.create({ type: "success", title: "Recipe created", description: created.name });
      return true;
    } catch (error) {
      toaster.create({ type: "error", title: "Recipe not saved", description: failureMessage(error) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  // Applying always runs; only then is a step that keeps its own Finishing told.
  const applied = (state: UploadRecipeFormState) => {
    setConflict(false);
    onApplied?.(state);
  };
  const choose = (choice: RecipeChoice | null) => applied(form.choose(choice));

  return (
    <RecipeSetupView
      options={recipeOptions(context.recipes, context.defaultRecipeId, looks)}
      value={form.choice}
      drift={form.drift}
      brandUnavailable={form.unavailableBrand?.reason ?? null}
      conflict={conflict}
      onApplyLatest={() => choose(form.choice)}
      saveNote={saveNote}
      canEdit={canEdit}
      busy={busy}
      onChoose={choose}
      onReset={() => applied(form.reset())}
      onUpdate={() => void update()}
      onSaveAs={saveAs}
      brand={brand}
      thenRow={
        form.finishing.kind === "none" ? null : (
          <FinishingThenRow plan={form.finishing} mode={form.state.settings.clip.mode} onSkippedChange={form.setSkipFinishing} />
        )
      }
      variant={variant}
    />
  );
}
