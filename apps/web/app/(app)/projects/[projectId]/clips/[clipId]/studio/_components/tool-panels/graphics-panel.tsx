"use client";

/**
 * The Graphics panel (motion-graphics spec 2.9), after OpusClip's. Library: search, category chips
 * and a two-column grid of templates, sectioned by category under All; a tile adds its template at
 * the playhead. Settings, for the selected graphic: Hide captions, the template's content fields
 * and its style (fonts, colours). Everything here is drawn from the catalogue: no template ids or
 * category lists in this file.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Box, Button, Flex, Input, SimpleGrid, Stack, Text, Textarea, chakra } from "@chakra-ui/react";
import { Copy, Search, Shapes, Trash2 } from "lucide-react";
import {
  type GraphicFamilySpec,
  type GraphicFieldSpec,
  type GraphicTemplateSpec,
  MOTION_GRAPHIC_FIELD_MAX_CHARS,
  motionGraphicNumberIssue,
  type PricingTier,
  MOTION_GRAPHIC_FONT_ROLES,
  type ResolvedMotionGraphic,
  type StudioMotionGraphic,
  type VisualAssetReference,
  findMotionGraphicTemplate,
  resolveMotionGraphic,
} from "@narriflow/validators";
import { MOTION_GRAPHIC_PREVIEW_FRAME, motionGraphicPreviewCrop } from "@/app/(app)/_shared/motion-graphic-preview-frame";
import { motionGraphicPosterUrl } from "@/app/(app)/_shared/motion-graphic-previews";
import type { CaptionTimeSource } from "../caption-block-painter";
import { CaptionSceneLayers } from "../caption-scene-painter";
import { SettingsSection, ToggleCard } from "@/app/(app)/_shared/settings-fields";
import { EmojiSwitch } from "../emoji/emoji-style-controls";
import { showGraphicsPanelView, useGraphicsPanelView } from "../graphics-panel-view";
import { graphemeCount } from "../motion-graphic-commands";
import { buildMotionGraphicPreviewScene, type MotionGraphicPreviewScene } from "../motion-graphic-preview-scene";
import { motionGraphicPrograms } from "../motion-graphic-scene";
import { StudioLockGem } from "../studio-lock-gem";
import { type MotionGraphicCommands, useMotionGraphicCommands } from "../use-motion-graphic-commands";
import { ColorField } from "./color-field";
import { GraphicImageSlot } from "./graphic-image-slot";
import { type GraphicsChip, authoredFieldText, graphicInitials, graphicPlaceholderSource, graphicSettingsLayout, graphicsEmptyMessage, graphicsLibraryChips, graphicsLibrarySections } from "./graphics-panel-model";
import { PANEL_PX, PanelEmpty, SectionLabel, chipProps, softButtonProps, softFieldProps, softFocusWithin } from "./panel-ui";
import { TextFontMenu } from "./text-style-controls";

export function GraphicsPanel() {
  const commands = useMotionGraphicCommands();
  const view = useGraphicsPanelView();
  const selected = commands.selectedId ? (commands.graphics.find((graphic) => graphic.id === commands.selectedId) ?? null) : null;
  // Losing the selection (a delete, Escape, an undo) returns to the library.
  useEffect(() => {
    if (!commands.selectedId) showGraphicsPanelView("library");
  }, [commands.selectedId]);
  return view === "settings" && selected ? <GraphicSettings graphic={selected} commands={commands} /> : <GraphicsLibrary commands={commands} />;
}

// ─── Library ─────────────────────────────────────────────────────────────────

export function GraphicsLibrary({ commands }: { commands: Pick<MotionGraphicCommands, "insert" | "locked" | "upgradePrompt"> }) {
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<GraphicsChip>("all");
  const chips = useMemo(() => graphicsLibraryChips(), []);
  const sections = useMemo(() => graphicsLibrarySections(query, chip), [query, chip]);
  const lockTier = commands.locked ? (commands.upgradePrompt?.tier ?? null) : null;
  // The one tile whose graphic plays (pointed at or focused): the grid never paints more than one live graphic.
  const [playing, setPlaying] = useState<string | null>(null);
  const reducedMotion = usePrefersReducedMotion();
  // Turning reduced motion on stops the graphic at once; it does not resume when turned off again.
  useEffect(() => {
    if (reducedMotion) setPlaying(null);
  }, [reducedMotion]);
  const preview = (id: string, on: boolean) => setPlaying((current) => (on ? (reducedMotion ? null : id) : current === id ? null : current));

  // A tile places its graphic from its built rest box: start downloading the programs with the library.
  useEffect(() => {
    if (!commands.locked) motionGraphicPrograms.load().catch(() => undefined);
  }, [commands.locked]);

  // A locked plan's tile opens the upgrade dialog (the command does) and adds nothing.
  const add = (template: GraphicTemplateSpec) => void commands.insert(template.id);

  return (
    <Stack gap="4" px={PANEL_PX} pt="1" pb="5">
      <Flex align="center" gap="2" px="3" h="40px" {...softFieldProps} color="studio.fgMuted" _focusWithin={softFocusWithin}>
        <Search size={15} aria-hidden />
        <Input
          type="search"
          aria-label="Search motion graphic templates"
          placeholder="Search motion graphic templates"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          border="0"
          p="0"
          h="full"
          bg="transparent"
          color="studio.fg"
          fontSize="14px"
          _placeholder={{ color: "studio.fgSubtle" }}
          _focusVisible={{ outline: "none", boxShadow: "none" }}
        />
      </Flex>

      <Flex role="group" aria-label="Categories" gap="2" wrap="wrap">
        {chips.map((item) => (
          <chakra.button key={item.id} type="button" aria-pressed={chip === item.id} cursor="pointer" {...chipProps(chip === item.id)} onClick={() => setChip(item.id)}>
            {item.label}
          </chakra.button>
        ))}
      </Flex>

      {sections.length === 0 ? (
        <PanelEmpty icon={<Search size={18} />} title={graphicsEmptyMessage(query)} actions={query ? <Button size="sm" h="32px" fontSize="13px" {...softButtonProps} onClick={() => setQuery("")}>Clear search</Button> : undefined}>
          {query ? "Try another word, or another category." : undefined}
        </PanelEmpty>
      ) : (
        sections.map((section) => (
          <Box key={section.category} as="section" aria-label={section.label ?? undefined}>
            {section.label ? <SectionLabel>{section.label}</SectionLabel> : null}
            <SimpleGrid columns={2} gap="3">
              {section.templates.map((template) => (
                <GraphicTile key={template.id} template={template} lockTier={lockTier} playing={!reducedMotion && playing === template.id} onPreview={(on) => preview(template.id, on)} onAdd={() => add(template)} />
              ))}
            </SimpleGrid>
          </Box>
        ))
      )}
    </Stack>
  );
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void) {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** The viewer's reduced-motion setting, live: it updates when they change it. */
function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, () => window.matchMedia(REDUCED_MOTION).matches, () => false);
}

/**
 * One template: its preview and name. Offscreen tiles skip layout and paint (`content-visibility`),
 * so a 300-template grid scrolls like a short one. Pointing at or focusing a tile plays its graphic.
 */
function GraphicTile({ template, lockTier, playing, onPreview, onAdd }: { template: GraphicTemplateSpec; lockTier: PricingTier | null; playing: boolean; onPreview: (on: boolean) => void; onAdd: () => void }) {
  return (
    <Box
      as="button"
      aria-label={`Add ${template.name}`}
      aria-haspopup={lockTier ? "dialog" : undefined}
      textAlign="left"
      bg="transparent"
      border="none"
      p="0"
      cursor="pointer"
      borderRadius="12px"
      color="studio.fgMuted"
      _hover={{ color: "studio.fg" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" }}
      css={{ contentVisibility: "auto", containIntrinsicSize: "auto 140px" }}
      onClick={onAdd}
      onPointerEnter={() => onPreview(true)}
      onPointerLeave={() => onPreview(false)}
      onFocus={() => onPreview(true)}
      onBlur={() => onPreview(false)}
    >
      <Box position="relative">
        <GraphicTilePreview templateId={template.id} playing={playing} />
        {lockTier ? (
          <Flex position="absolute" top="2" insetEnd="2" boxSize="22px" align="center" justify="center" borderRadius="full" bg="studio.scrim">
            <StudioLockGem tier={lockTier} size={12} />
          </Flex>
        ) : null}
      </Box>
      <Text mt="1.5" px="0.5" fontSize="13px" fontWeight="500" textAlign="center" truncate>
        {template.name}
      </Text>
    </Box>
  );
}

/**
 * A tile's picture: the template's pre-rendered poster (lazy) at rest and, while `playing`, the graphic itself over it,
 * built by its family program and painted live by the Studio's scene painter, looping its intro into its hold. A
 * template without a poster, or a poster that fails to load, shows a plain card.
 */
function GraphicTilePreview({ templateId, playing }: { templateId: string; playing: boolean }) {
  const poster = motionGraphicPosterUrl(templateId);
  const [failed, setFailed] = useState(false);
  return (
    <Box data-tile-preview position="relative" overflow="hidden" aspectRatio={MOTION_GRAPHIC_PREVIEW_FRAME.aspectRatio} borderRadius="12px" bg="studio.raised" aria-hidden>
      {poster && !failed ? <chakra.img src={poster} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} position="absolute" inset="0" w="full" h="full" objectFit="cover" /> : null}
      {playing ? <GraphicTileLive templateId={templateId} /> : null}
    </Box>
  );
}

/** Built tile scenes by template id: pointing at a tile again replays at once. A failed build is forgotten, so the next hover retries. */
const tileScenes = new Map<string, Promise<MotionGraphicPreviewScene>>();

function tileScene(templateId: string): Promise<MotionGraphicPreviewScene> {
  let scene = tileScenes.get(templateId);
  if (!scene) {
    const template = findMotionGraphicTemplate(templateId);
    scene = template ? motionGraphicPrograms.load().then((programs) => buildMotionGraphicPreviewScene(template, programs)) : Promise.reject(new Error(`${templateId}: not in the catalogue`));
    scene.catch(() => tileScenes.delete(templateId));
    tileScenes.set(templateId, scene);
  }
  return scene;
}

/** A clock that loops 0 → `loopMs` on animation frames, from when it is created, until `stop`. */
function loopClock(loopMs: number): { source: CaptionTimeSource; stop: () => void } {
  const start = performance.now();
  let now = 0;
  let frame = 0;
  const listeners = new Set<() => void>();
  const tick = (at: number) => {
    now = ((at - start) % loopMs) / 1000;
    for (const listener of listeners) listener();
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  return {
    source: {
      getSnapshot: () => now,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    stop: () => cancelAnimationFrame(frame),
  };
}

/**
 * The hovered tile's live graphic, cropped as its poster is. The poster stays visible until the graphic is built (fonts
 * loaded), then the graphic covers it and plays from its first frame. A graphic that cannot be built leaves the poster.
 */
function GraphicTileLive({ templateId }: { templateId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState<MotionGraphicPreviewScene | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    let live = true;
    tileScene(templateId).then(
      (built) => live && setScene(built),
      (error: unknown) => console.warn(JSON.stringify({ level: "warn", message: "motion graphic tile preview failed", templateId, error: error instanceof Error ? error.message : String(error) })),
    );
    return () => {
      live = false;
    };
  }, [templateId]);
  useEffect(() => setWidth(ref.current?.clientWidth ?? 0), []);
  const [clock, setClock] = useState<ReturnType<typeof loopClock> | null>(null);
  useEffect(() => {
    if (!scene) return;
    const next = loopClock(scene.clipMs);
    setClock(next);
    return () => {
      next.stop();
      setClock(null);
    };
  }, [scene]);
  const crop = scene ? motionGraphicPreviewCrop(scene.box) : null;
  const scale = crop && width > 0 ? width / crop.width : 0;
  return (
    <Box ref={ref} data-tile-live position="absolute" inset="0" bg={scene && scale > 0 ? "studio.raised" : undefined}>
      {scene && clock && crop && scale > 0 ? (
        <Box position="absolute" left={`${-crop.x * scale}px`} top={`${-crop.y * scale}px`}>
          <CaptionSceneLayers built={scene.built} canvas={MOTION_GRAPHIC_PREVIEW_FRAME.canvas} scale={scale} timeSource={clock.source} />
        </Box>
      ) : null}
    </Box>
  );
}

// ─── Settings ────────────────────────────────────────────────────────────────

export function GraphicSettings({ graphic, commands }: { graphic: StudioMotionGraphic; commands: MotionGraphicCommands }) {
  const resolved = resolveMotionGraphic(graphic);
  if (!resolved) return <TemplateUnavailable onDelete={() => commands.remove(graphic.id)} />;
  const { setFont, setColour, update, endCoalesce, duplicate, remove } = commands;
  const { family, template } = resolved;
  const layout = graphicSettingsLayout(family);
  return (
    <Stack gap="6" px={PANEL_PX} pt="1" pb="5">
      <ToggleCard labelId={`graphic-hide-captions-${graphic.id}`} title="Hide captions" description="When motion graphics are on screen">
        <EmojiSwitch label="Hide captions" checked={graphic.hideCaptions} onChange={(hideCaptions) => update(graphic.id, { hideCaptions })} />
      </ToggleCard>

      {layout.fields.length > 0 ? (
        <SettingsSection title={`${template.name} content`}>
          {layout.fields.map((field) => (
            <GraphicField key={field.key} graphicId={graphic.id} field={field} family={family} resolved={resolved} authored={authoredFieldText(graphic, template, field)} onChange={(value) => commands.setField(graphic.id, field.key, value)} onImage={(image) => commands.setImage(graphic.id, field.key, image)} onEnd={endCoalesce} />
          ))}
        </SettingsSection>
      ) : null}

      {layout.hasStyle ? (
        <SettingsSection title="Style settings">
          {MOTION_GRAPHIC_FONT_ROLES.map((role) => {
            const slot = family.fonts[role];
            const value = resolved.fonts[role];
            if (!slot || !value) return null;
            return (
              <Box key={role}>
                <FieldLabel>{slot.label}</FieldLabel>
                <Flex>
                  <TextFontMenu familiesOnly label={slot.label} value={{ font: value, fontAsset: null }} onChange={(patch) => patch.font && setFont(graphic.id, role, patch.font)} />
                </Flex>
              </Box>
            );
          })}
          {family.colours.map((slot) => (
            <Flex key={slot.key} align="center" justify="space-between" gap="3" minH="40px">
              <Text fontSize="13px" color="studio.fgMuted">
                {slot.label}
              </Text>
              <ColorField compact label={slot.label} value={resolved.colours[slot.key] ?? slot.default} onChange={(hex) => setColour(graphic.id, slot.key, hex)} onChangeEnd={endCoalesce} />
            </Flex>
          ))}
        </SettingsSection>
      ) : null}

      <Flex gap="2">
        <SettingsAction icon={<Copy size={14} />} label="Duplicate" lockTier={commands.locked ? (commands.upgradePrompt?.tier ?? null) : null} onClick={() => void duplicate(graphic.id)} />
        <SettingsAction icon={<Trash2 size={14} />} label="Delete" onClick={() => remove(graphic.id)} />
      </Flex>
    </Stack>
  );
}

function FieldLabel({ children, htmlFor, count }: { children: string; htmlFor?: string; count?: string | null }) {
  return (
    <Flex align="baseline" justify="space-between" gap="3" mb="2">
      <chakra.label htmlFor={htmlFor} fontSize="13px" fontWeight="500" color="studio.fgMuted">
        {children}
      </chakra.label>
      {count ? (
        <Text fontSize="12px" color="studio.fgSubtle" fontVariantNumeric="tabular-nums">
          {count}
        </Text>
      ) : null}
    </Flex>
  );
}

/** The count shows from this many graphemes before the limit. */
const COUNT_WITHIN = 10;

type FieldChange = (value: string) => boolean;

/** One content field, drawn from its descriptor. */
/** One content field, drawn from its descriptor. Its input shows the authored text; the graphic draws the resolved value. */
function GraphicField({ graphicId, field, family, resolved, authored, onChange, onImage, onEnd }: { graphicId: string; field: GraphicFieldSpec; family: GraphicFamilySpec; resolved: ResolvedMotionGraphic; authored: string; onChange: FieldChange; onImage: (image: VisualAssetReference | null) => void; onEnd: () => void }) {
  if (field.kind === "image") {
    const source = graphicPlaceholderSource(family);
    return <GraphicImageSlot target={`${graphicId}:${field.key}`} label={field.label} shape={field.imageShape} initials={graphicInitials(source ? (resolved.fields[source.key]?.text ?? "") : "")} value={resolved.images[field.key] ?? null} onChange={onImage} />;
  }
  return <TextualField id={`graphic-field-${graphicId}-${field.key}`} field={field} resolved={resolved} value={authored} onChange={onChange} onEnd={onEnd} />;
}

/**
 * A text, multiline or number field. Typing writes the document live (one undo step per editing run,
 * closed on blur). The command fits text to the field's limit (a number keeps its whole text, up to
 * the storage bound); when it had to cut, the field says so, so nothing is lost silently. A number
 * the graphic cannot use (not a number, or too long) gets a quiet hint: the graphic shows the default.
 * The count shows near the limit.
 */
function TextualField({ id, field, resolved, value, onChange, onEnd }: { id: string; field: GraphicFieldSpec; resolved: ResolvedMotionGraphic; value: string; onChange: FieldChange; onEnd: () => void }) {
  const [cut, setCut] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another graphic's field starts without the note.
  useEffect(() => setCut(false), [id]);
  const max = field.maxChars ?? MOTION_GRAPHIC_FIELD_MAX_CHARS;
  const used = graphemeCount(value);
  const count = cut || used >= max - COUNT_WITHIN ? `${used} / ${max}` : null;
  const change = (next: string) => setCut(onChange(next));
  const noteId = `${id}-note`;
  const hintId = `${id}-hint`;
  // A rating out of another field's maximum is judged against that field as the graphic resolves it.
  const issue = field.kind === "number" ? motionGraphicNumberIssue(field, value, resolved.fields) : null;
  const describedBy = [cut ? noteId : null, issue ? hintId : null].filter(Boolean).join(" ") || undefined;
  const common = { id, value, placeholder: field.placeholder, onBlur: onEnd, fontSize: "14px", "aria-describedby": describedBy, ...softFieldProps } as const;
  return (
    <Box>
      <FieldLabel htmlFor={id} count={count}>
        {field.label}
      </FieldLabel>
      {field.kind === "multiline" ? (
        <Textarea {...common} rows={3} lineHeight="1.5" resize="vertical" onChange={(event) => change(event.target.value)} />
      ) : (
        <Input {...common} h="40px" inputMode={field.kind === "number" ? "decimal" : undefined} onChange={(event) => change(event.target.value)} />
      )}
      {cut ? (
        <Text id={noteId} role="status" mt="1.5" fontSize="12px" color="studio.fgMuted">
          The text was shortened to fit: this field holds up to {field.kind === "number" ? MOTION_GRAPHIC_FIELD_MAX_CHARS : max} characters.
        </Text>
      ) : null}
      {issue ? (
        <Text id={hintId} mt="1.5" fontSize="12px" color="studio.fgMuted">
          {issue === "invalid" ? "Not a number — the graphic shows the default" : `Too long (up to ${max} characters) — the graphic shows the default`}
        </Text>
      ) : null}
    </Box>
  );
}

function SettingsAction({ icon, label, lockTier = null, onClick }: { icon: React.ReactNode; label: string; lockTier?: PricingTier | null; onClick: () => void }) {
  return (
    <Flex as="button" flex="1" align="center" justify="center" gap="2" h="40px" borderRadius="10px" color="studio.fgMuted" fontSize="13px" cursor="pointer" aria-haspopup={lockTier ? "dialog" : undefined} _hover={{ bg: "studio.subtle", color: "studio.fg" }} onClick={onClick}>
      {icon}
      {label}
      {lockTier ? <StudioLockGem tier={lockTier} size={12} /> : null}
    </Flex>
  );
}

/** A graphic whose template left the catalogue: it is not drawn or exported, and can be deleted. */
function TemplateUnavailable({ onDelete }: { onDelete: () => void }) {
  return (
    <Box px={PANEL_PX} pt="1" pb="5">
      <PanelEmpty
        icon={<Shapes size={18} />}
        title="Template unavailable"
        actions={
          <Button size="sm" h="32px" fontSize="13px" {...softButtonProps} onClick={onDelete}>
            <Trash2 size={14} />
            Delete
          </Button>
        }
      >
        This graphic's template is no longer in the library, so it isn't shown in the preview or the export.
      </PanelEmpty>
    </Box>
  );
}
