"use client";

import { captionAnchorPct } from "@narriflow/composition-plan";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Box, Flex, Grid, Stack, Text, chakra } from "@chakra-ui/react";
import { AlertCircle, ArrowLeft } from "lucide-react";
import { describeApiFailure } from "@narriflow/api-client";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { PhoneFrame } from "@narriflow/ui/components/phone-frame";
import { toaster } from "@narriflow/ui/components/toaster";
import {
  CAPTION_MOTIONS,
  CAPTION_PRESETS,
  brandColorsFromCaption,
  brandTitleOrDefault,
  brandTemplateInputSchema,
  captionPresetSchema,
  matchCaptionPreset,
  type BrandTemplateInput,
  type BrandTemplateSummary,
  type BrandTitle,
} from "@narriflow/validators";
import { CaptionSamplePreview } from "../../_shared/caption-preset-preview";
import { CAPTION_BACKDROPS, captionBackdropSrc, captionStyleBackdrop, type CaptionBackdrop } from "../../_shared/caption-preset-backdrops";
import { LookGallery } from "../../_shared/look-gallery";
import { Panel } from "./brand-kit-ui";
import { failureMessage, useBrandApi, useIntent } from "./brand-api";
import { LookControls } from "./look-controls";
import { lookInputOf, withCatalogLook, type LookInput } from "./look-draft";
import { TitlePreviewLayer, TitleSettingsPanel, titlePreviewLayer } from "./title-settings";

interface TemplateFormProps {
  mode: "create" | "edit";
  initialTemplate?: BrandTemplateSummary;
  /** Where Cancel and the back arrow go. */
  cancelHref: string;
}

function defaultInput(): LookInput {
  const captionPreset = captionPresetSchema.parse({});
  // Null is the built-in title default until the form changes it.
  return { name: "Untitled style", captionPreset, ...brandColorsFromCaption(captionPreset), title: null };
}

/**
 * The style editor page for a caption style that belongs to no brand (a brand's
 * looks are edited in its studio): the look gallery, the look's controls and
 * its title beside a live phone preview.
 */
export function TemplateForm({ mode, initialTemplate, cancelHref }: TemplateFormProps) {
  const router = useRouter();
  const { mutations, invalidate, queries, queryClient } = useBrandApi();
  const createIntent = useIntent<BrandTemplateInput>();
  const [error, setError] = useState<string | null>(null);
  const [backdrop, setBackdrop] = useState<CaptionBackdrop | null>(null);
  const [state, setState] = useState<LookInput>(() => (initialTemplate ? lookInputOf(initialTemplate) : defaultInput()));
  /** The revision this edit is made from: saving names it, so a newer save elsewhere is refused instead of undone. */
  const [revision, setRevision] = useState(initialTemplate?.revision ?? 1);

  // Cmd/Ctrl+S saves, as in the Studio.
  const submitRef = useRef<() => void>(() => {});
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        submitRef.current();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** A title change; the first one turns the built-in default (null) into the template's own settings. */
  function updateTitle(patch: Partial<BrandTitle>) {
    setState((prev) => ({ ...prev, title: { ...brandTitleOrDefault(prev.title), ...patch } }));
  }

  function handleSubmit() {
    setError(null);
    const parsed = brandTemplateInputSchema.safeParse(state);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Invalid style");
      return;
    }
    save.mutate(parsed.data);
  }

  const save = useMutation({
    mutationFn: (input: BrandTemplateInput) =>
      mode === "create"
        ? mutations.createTemplate(input, createIntent.keyFor(input))
        : mutations.updateTemplate(initialTemplate?.id ?? "", { ...input, expectedRevision: revision }),
    onSuccess: (saved) => {
      setRevision(saved.revision);
      if (mode === "create") {
        createIntent.complete();
        toaster.create({ type: "success", title: "Style created" });
        router.push(`/brand-kit/styles/${saved.id}`);
      } else {
        toaster.create({ type: "success", title: "Style saved" });
      }
      return invalidate();
    },
    onError: async (submitError) => {
      toaster.create({ type: "error", title: "Save failed", description: failureMessage(submitError) });
      // Changed elsewhere: the form keeps its edits, and saving again replaces the newer style.
      if (mode === "edit" && initialTemplate && describeApiFailure(submitError).kind === "conflict") {
        const latest = await queryClient.fetchQuery({ ...queries.template(initialTemplate.id), staleTime: 0 }).catch(() => null);
        if (latest) setRevision(latest.revision);
        await invalidate();
      }
    },
  });
  const pending = save.isPending;

  submitRef.current = () => {
    if (!pending) handleSubmit();
  };

  /** A catalog look brings its own colors: they become the style's colors so the two never disagree. */
  function applyLook(id: string) {
    const named = CAPTION_PRESETS.find((preset) => preset.id === id);
    if (named) setState((prev) => withCatalogLook(prev, named, brandColorsFromCaption(named.preset)));
  }

  const matched = matchCaptionPreset(state.captionPreset);

  return (
    <Stack gap="8">
      <Flex align="center" justify="space-between" gap="4" wrap="wrap" animation="fade-up" animationFillMode="backwards">
        <Flex align="center" gap="3" minW="0" flex="1">
          <IconButton asChild size="sm" variant="ghost" aria-label="Back" ms="-2">
            <Link href={cancelHref}><ArrowLeft size={16} /></Link>
          </IconButton>
          <Stack gap="0.5" minW="0" flex="1">
            {/* The style's name is the page title, edited in place. */}
            <chakra.h1 m="0">
              <chakra.input
                aria-label="Style name"
                value={state.name}
                onChange={(event) => setState((prev) => ({ ...prev, name: event.target.value }))}
                placeholder={mode === "create" ? "New style" : "Untitled style"}
                maxLength={60}
                textStyle="title"
                fontSize={{ base: "22px", md: "28px" }}
                w="full"
                maxW="560px"
                h="11"
                px="2"
                ms="-2"
                bg="transparent"
                color="fg"
                borderWidth="1px"
                borderColor="transparent"
                borderRadius="control"
                outline="none"
                transition="background 120ms ease, border-color 120ms ease"
                _hover={{ bg: "bg.soft" }}
                _focus={{ bg: "bg.soft", borderColor: "border.focus" }}
                _placeholder={{ color: "fg.subtle" }}
              />
            </chakra.h1>
            <Text fontSize="13px" color="fg.muted">
              {mode === "create" ? "Styles apply when you import a video." : "Changes apply to new projects only."}
            </Text>
          </Stack>
        </Flex>
        <Flex gap="2">
          <Button variant="subtle" asChild>
            <Link href={cancelHref}>Cancel</Link>
          </Button>
          <Button loading={pending} onClick={handleSubmit}>
            {mode === "create" ? "Create style" : "Save style"}
          </Button>
        </Flex>
      </Flex>

      <Grid
        templateColumns={{ base: "1fr", lg: "minmax(0, 1fr) 340px" }}
        gap={{ base: "8", lg: "10" }}
        alignItems="start"
        animation="fade-up"
        animationFillMode="backwards"
        style={{ animationDelay: "60ms" }}
      >
        <Stack gap="5" minW="0">
          <Panel title="Caption look" action={<Text fontSize="12px" color={matched ? "fg.muted" : "accent.fg"} fontWeight="500">{matched ? matched.name : "Custom"}</Text>}>
            <LookGallery value={matched?.id ?? null} onChange={applyLook} maxH="440px" />
          </Panel>

          <Panel title="Caption text">
            <LookControls value={state} onChange={setState} />
          </Panel>

          <TitleSettingsPanel value={brandTitleOrDefault(state.title)} onChange={updateTitle} />

          {error && (
            <Flex align="center" gap="2" color="danger.fg" role="alert">
              <AlertCircle size={15} />
              <Text fontSize="13px" fontWeight="500">
                {error}
              </Text>
            </Flex>
          )}
        </Stack>

        {/* The live phone preview, sticky beside the controls */}
        <Box position={{ base: "static", lg: "sticky" }} top={{ lg: "6" }} justifySelf="center" w="full" maxW="340px">
          <TemplatePreview input={state} backdrop={backdrop} onBackdrop={setBackdrop} />
        </Box>
      </Grid>
    </Stack>
  );
}

function TemplatePreview({
  input,
  backdrop,
  onBackdrop,
}: {
  input: LookInput;
  backdrop: CaptionBackdrop | null;
  onBackdrop: (backdrop: CaptionBackdrop) => void;
}) {
  const { captionPreset } = input;
  const title = brandTitleOrDefault(input.title);
  const titleLayer = useMemo(() => (title.enabled ? titlePreviewLayer(title) : null), [title]);
  const frame = backdrop ?? captionStyleBackdrop(captionPreset, input.name);

  return (
    <Stack gap="4" align="center">
      <PhoneFrame width="100%" maxW="300px">
        <Box position="absolute" inset="0">
          <CaptionSamplePreview
            preset={captionPreset}
            backdropSrc={captionBackdropSrc(frame)}
            aspectRatio="9 / 16"
            captionTopPct={captionAnchorPct(captionPreset).yPct}
            boost={1}
            imageSizes="300px"
          >
            {/* The clip title as a new clip opens with it, drawn by the real painter */}
            <TitlePreviewLayer layer={titleLayer} />
          </CaptionSamplePreview>
        </Box>
      </PhoneFrame>

      <Stack gap="2" align="center">
        <Flex role="radiogroup" aria-label="Preview background" gap="1.5">
          {CAPTION_BACKDROPS.slice(0, 6).map((item) => {
            const selected = item === frame;
            return (
              <chakra.button
                key={item}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={`Preview over ${item.replace("-", " ")}`}
                boxSize="7"
                borderRadius="full"
                overflow="hidden"
                cursor="pointer"
                outline="2px solid"
                outlineColor={selected ? "accent.solid" : "transparent"}
                outlineOffset="2px"
                transition="outline-color 120ms ease, transform 120ms ease"
                _hover={{ transform: "scale(1.08)" }}
                onClick={() => onBackdrop(item)}
              >
                <chakra.img src={captionBackdropSrc(item)} alt="" w="full" h="full" objectFit="cover" />
              </chakra.button>
            );
          })}
        </Flex>
        <Text fontSize="12px" color="fg.subtle">
          {CAPTION_MOTIONS[captionPreset.animation].label} · {captionPreset.position} · {captionPreset.fontAsset ? "custom font" : captionPreset.fontName}
          {title.enabled ? " · with title" : ""}
        </Text>
      </Stack>
    </Stack>
  );
}
