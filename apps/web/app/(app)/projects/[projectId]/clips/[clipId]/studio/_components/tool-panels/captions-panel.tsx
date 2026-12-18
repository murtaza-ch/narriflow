"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Box, Flex, Stack, Grid } from "@chakra-ui/react";
import { useReducedMotion } from "framer-motion";
import { toaster } from "@narriflow/ui/components/toaster";
import { CAPTION_PRESET_GROUPS, CAPTION_PRESETS, applyCaptionPresetLook, clipAspectRatioOptions } from "@narriflow/validators";
import { useStudio } from "../studio-shell";
import { CaptionCue, type CaptionCueWord } from "../caption-style-engine";
import { CaptionBlockFit, staticTimeSource, type CaptionBlockCueInput, type CaptionTimeSource } from "../caption-block-painter";
import { captionCueWordsAt } from "../caption-cue-at";
import { CAPTION_SAMPLE_LOOP_SEC, CAPTION_SAMPLE_WORDS, captionSampleBlockCue } from "../../../../../../../_shared/caption-sample-cue";
import { SceneSample } from "../../../../../../../_shared/caption-preset-preview";
import { createClipsClient, invalidateAfterClipChange } from "@narriflow/api-client/clips";
import { apiFailureBody, requireStudioApi } from "../studio-api";
import { useUpgrade } from "@/app/(app)/_components/upgrade";
import { useStudioApi } from "../use-studio-api";
import { studioCaptionOmissionNote } from "@/lib/caption-omissions";
import { PANEL_SCROLL_ATTRIBUTE, captionsPanelTab, revealPanelSection } from "../tool-target";
import { PANEL_PX, PanelTabs, SectionLabel } from "./panel-ui";
import { PresetCard } from "./preset-card";
import { StudioCaptionOmissionNote } from "./caption-omission-note";
import { CustomizeControls, CustomizeHeader } from "./caption-customize";
import { useLiveCaptionLayer } from "../live-caption-layer";
import { applyAllFailureNotice, captionSelectedPresetId } from "./captions-panel-model";

// ─── Live cue preview ────────────────────────────────────────────────────────
//
// Renders the ACTUAL current caption cue from the composition plan's caption
// layers (the one cue derivation, the same layers the on-video overlay draws)
// with the shared painters: the classic caption engine, or the block painter
// for a Dynamic Style.

const PREVIEW_CANVAS_FALLBACK = { width: 1080, height: 1920 } as const;
const SETTLED_SAMPLE = staticTimeSource(CAPTION_SAMPLE_LOOP_SEC - 0.1);

function LiveCuePreview({ sticky = false }: { sticky?: boolean }) {
  const { captionPreset, playbackClock, captionLayers, aspectRatio, clipInfo } =
    useStudio("captionPreset", "playbackClock", "captionLayers", "aspectRatio", "clipInfo");
  const live = useLiveCaptionLayer(playbackClock, captionLayers);
  const reducedMotion = useReducedMotion() ?? false;

  const stageRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setStage({ width: rect.width, height: rect.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const renderOption = clipAspectRatioOptions.find((o) => o.value === aspectRatio);
  const renderWidth = renderOption?.width ?? 1080;
  const canvas = useMemo(
    () => (renderOption ? { width: renderOption.width, height: renderOption.height } : PREVIEW_CANVAS_FALLBACK),
    [renderOption],
  );
  // The stage is narrower than the render surface; show the cue at twice the
  // true scale so it stays legible, fitted to the stage like the export.
  const scale = stage.width > 0 ? (stage.width / renderWidth) * 2 : 0.5;

  // Between cues the first cue of the clip stands in, settled; with no cues
  // at all (captions hidden, no transcript yet) the style's sample phrase.
  const layer = live.layer ?? captionLayers[0] ?? null;
  const settledAt = useMemo(
    () => (layer && !live.layer ? staticTimeSource(layer.activeRange.endSec - 0.001) : null),
    [layer, live.layer],
  );
  const sampleBlock = useMemo(
    () => (layer ? null : captionSampleBlockCue(captionPreset, { xPct: 50, yPct: 50 }, clipInfo.captionLanguage)),
    [layer, captionPreset, clipInfo.captionLanguage],
  );

  let cue: ReactNode = null;
  if (stage.width > 0 && captionPreset.scene) {
    // A Scene Style's stage plays its own sample: the template's motion is the point. `fill` sizes it by the stage's width
    // (as a portrait frame of that width would), not by the strip's short height, then centres and fits what it draws.
    cue = <SceneSample preset={captionPreset} width={stage.width} height={stage.height} captionTopPct={50} boost={2} animate={!reducedMotion} fill />;
  } else if (stage.width > 0) {
    const blockCue = layer?.block ? (layer as CaptionBlockCueInput) : sampleBlock;
    if (blockCue) {
      const timeSource: CaptionTimeSource = layer ? (settledAt ?? playbackClock) : SETTLED_SAMPLE;
      cue = (
        <CaptionBlockFit
          cue={blockCue}
          canvas={layer ? { width: layer.destination.width, height: layer.destination.height } : canvas}
          boxWidth={stage.width}
          boxHeight={stage.height}
          maxScale={scale}
          timeSource={timeSource}
          reducedMotion={reducedMotion}
        />
      );
    } else if (layer) {
      cue = (
        <CaptionCue
          preset={layer.preset}
          words={captionCueWordsAt(layer, live.layer ? playbackClock.getSnapshot() : layer.activeRange.endSec - 0.001)}
          scale={scale}
          frameWidth={stage.width}
          cueKey={layer.id}
          lookIndex={layer.lookIndex}
          reducedMotion={reducedMotion}
          preformatted
          language={layer.language}
        />
      );
    } else {
      const words: CaptionCueWord[] = CAPTION_SAMPLE_WORDS.slice(0, captionPreset.wordsPerCue).map((word, index) => ({
        word: word.text,
        isActive: index === Math.min(1, captionPreset.wordsPerCue - 1),
      }));
      cue = (
        <CaptionCue
          preset={captionPreset}
          words={words}
          scale={scale}
          frameWidth={stage.width}
          cueKey="sample"
          reducedMotion={reducedMotion}
          language={clipInfo.captionLanguage}
        />
      );
    }
  }

  return (
    // Sticky and compact on Customize so the style stays in view while its controls scroll
    <Box
      data-panel-sticky={sticky ? "" : undefined}
      position={sticky ? "sticky" : undefined}
      top="0"
      zIndex="2"
      bg="studio.canvas"
      px={PANEL_PX}
      pt={sticky ? "3" : "4"}
      pb={sticky ? "4" : "5"}
    >
      <Flex
        ref={stageRef}
        h={sticky ? "120px" : "112px"}
        borderRadius="12px"
        overflow="hidden"
        position="relative"
        align="center"
        justify="center"
        aria-hidden="true"
        style={{ background: "radial-gradient(120% 140% at 30% 20%, #2B3242 0%, #12151B 70%)" }}
      >
        {cue}
      </Flex>
    </Box>
  );
}

// ─── Presets Grid ────────────────────────────────────────────────────────────

function PresetsGrid({ onCustomize }: { onCustomize: () => void }) {
  const { captionPreset, setCaptionPreset } = useStudio("captionPreset", "setCaptionPreset");

  // Derived, not stored: undo/redo/reset change captionPreset without going
  // through handleSelect, so a useState selection silently goes stale. A
  // customised look keeps its preset's card (its `presetId`).
  const selectedPresetId = useMemo(() => captionSelectedPresetId(captionPreset), [captionPreset]);
  const selectedRef = useRef(selectedPresetId);
  selectedRef.current = selectedPresetId;

  const handleSelect = useCallback(
    (presetId: string) => {
      const named = CAPTION_PRESETS.find((p) => p.id === presetId);
      if (!named) return;
      // A preset sets the whole look (font, size, motion, colours) but keeps
      // where the user placed the captions and their display toggles.
      setCaptionPreset((prev) => applyCaptionPresetLook(prev, named));
    },
    [setCaptionPreset],
  );

  // The pencil: the selected preset opens with its customised look; another preset is picked first (a pick resets its look).
  const handleCustomize = useCallback(
    (presetId: string) => {
      if (selectedRef.current !== presetId) handleSelect(presetId);
      onCustomize();
    },
    [handleSelect, onCustomize],
  );

  return (
    <Stack gap="6" px={PANEL_PX} pb="4">
      {CAPTION_PRESET_GROUPS.map((group) => (
        <Box key={group}>
          <SectionLabel>{group}</SectionLabel>
          <Grid templateColumns="repeat(2, minmax(0, 1fr))" gap="10px">
            {CAPTION_PRESETS.filter((p) => p.group === group).map((p) => (
              <PresetCard
                key={p.id}
                namedPreset={p}
                isSelected={selectedPresetId === p.id}
                onSelect={handleSelect}
                onCustomize={handleCustomize}
              />
            ))}
          </Grid>
        </Box>
      ))}
    </Stack>
  );
}

// ─── Main Panel ──────────────────────────────────────────────────────────────

export function CaptionsPanel() {
  const { captionPreset, clipInfo, editorDocument, toolTarget, clearToolTarget } = useStudio("captionPreset", "clipInfo", "editorDocument", "toolTarget", "clearToolTarget");
  // Opened at a place (the AI tools panel): read once, choose the tab, then scroll the section in.
  const [opening] = useState(() => (toolTarget?.tool === "captions" ? toolTarget : null));
  const [activeTab, setActiveTab] = useState<"presets" | "customize">(() => captionsPanelTab(opening));
  const rootRef = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the target is read once, on mount.
  useEffect(() => {
    if (!opening) return;
    clearToolTarget();
    const frame = requestAnimationFrame(() => revealPanelSection(rootRef.current, opening.section));
    return () => cancelAnimationFrame(frame);
  }, []);
  // Customize from a card's pencil: switch tabs, then start the panel at its top (the header and preview). The pencil
  // unmounts with the grid, so focus moves to the selected tab rather than falling to the page.
  const openCustomize = useCallback(() => {
    setActiveTab("customize");
    requestAnimationFrame(() => {
      const root = rootRef.current;
      root?.closest<HTMLElement>(`[${PANEL_SCROLL_ATTRIBUTE}]`)?.scrollTo({ top: 0 });
      root?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
    });
  }, []);
  const omissionNote = useMemo(() => studioCaptionOmissionNote(editorDocument), [editorDocument]);
  const [applyState, setApplyState] = useState<
    "idle" | "applying" | "applied" | "error"
  >("idle");
  const studioApi = useStudioApi();
  const { openUpgrade } = useUpgrade();

  async function handleApplyToAll() {
    if (applyState === "applying") return;
    setApplyState("applying");
    try {
      const api = requireStudioApi(studioApi);
      // excludeClipId: this session's own clip already has the preset
      // applied locally (it's already `captionPreset` in the open
      // document) and will persist it through the normal revision-guarded
      // boundary commit — including it here would bump its editorRevision
      // server-side and 409 that commit.
      const response = await createClipsClient(api.runtime.transport.scoped(api.scope)).projects[":id"].clips[
        "apply-caption-preset"
      ].$post({
        param: { id: clipInfo.projectId },
        json: { captionPreset, excludeClipId: clipInfo.id },
      });
      const { updated, captionEmojis } = (await response.json()) as { updated: number; captionEmojis: { failed: number } };
      void invalidateAfterClipChange(api.runtime.queryClient, api.scope, clipInfo.projectId);
      setApplyState("applied");
      toaster.create({
        type: "success",
        title:
          updated > 0
            ? `Applied to ${updated} other clip${updated === 1 ? "" : "s"}`
            : "Every other clip already matches",
        description:
          captionEmojis.failed > 0
            ? `Emojis could not be added to ${captionEmojis.failed} clip${captionEmojis.failed === 1 ? "" : "s"}. Open a clip and choose Add with AI.`
            : undefined,
      });
      setTimeout(() => setApplyState("idle"), 2000);
    } catch (error) {
      setApplyState("error");
      const notice = applyAllFailureNotice(apiFailureBody(error));
      if (notice.upgrade) openUpgrade(notice.upgrade);
      toaster.create({
        type: notice.upgrade ? "info" : "error",
        title: notice.title,
        description: notice.description,
      });
      setTimeout(() => setApplyState("idle"), 3000);
    }
  }

  return (
    <Stack gap="0" ref={rootRef}>
      {/* Tabs */}
      <PanelTabs
        ariaLabel="Caption editing"
        items={[
          { id: "presets", label: "Presets" },
          { id: "customize", label: "Customize" },
        ]}
        value={activeTab}
        onChange={setActiveTab}
      />

      {activeTab === "customize" && <CustomizeHeader />}
      {/* Live caption preview — the actual current cue, fully styled */}
      <LiveCuePreview sticky={activeTab === "customize"} />
      <StudioCaptionOmissionNote note={omissionNote} />

      {activeTab === "presets" && <PresetsGrid onCustomize={openCustomize} />}
      {activeTab === "customize" && <CustomizeControls />}

      {/* Apply to all — secondary action (Export owns the solid button) */}
      <Box px={PANEL_PX} pb="5" pt="2">
        <Flex
          as="button"
          w="100%"
          align="center"
          justify="center"
          h="44px"
          borderRadius="10px"
          bg="studio.raised"
          border="none"
          color={applyState === "error" ? "studio.danger" : "studio.fg"}
          fontSize="14px"
          fontWeight="500"
          cursor={applyState === "applying" ? "default" : "pointer"}
          opacity={applyState === "applying" ? 0.8 : 1}
          transition="background 120ms ease"
          _hover={applyState === "applying" ? {} : { bg: "studio.borderStrong" }}
          onClick={handleApplyToAll}
        >
          {applyState === "applying"
            ? "Applying…"
            : applyState === "applied"
              ? "Applied to all clips ✓"
              : applyState === "error"
                ? "Failed — try again"
                : "Apply to all clips"}
        </Flex>
      </Box>
    </Stack>
  );
}
