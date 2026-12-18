import { type CaptionPreset, type CaptionSceneName, applyCaptionTextTransform, captionSceneDefaultPositionY, captionSceneMeta } from "@narriflow/validators";
import { type DemoScript, demoCues } from "./demo";
import { pieceCueNumber, separateCueHandoffs } from "./handoff";
import { cutAtInsertedScenes } from "./inserted-scenes";
import { memoMeasure } from "./measure-memo";
import { type SceneCapabilities, type SceneLookPaint, applySceneLook, sceneLookKey, faceMappedMeasure, remapPieceFaces, sceneFaceMap, sceneFacesKey, sceneLocked } from "./look";
import type { CaptionScene, Measure, Piece, UploadedFace } from "./scene";
import { type SceneCue, sceneCueLook, type SceneInput, type SceneProgram, type SceneWord } from "./input";
import { vendoredFaceNamed } from "./text-layer/fonts";
import { BOOM_CAPABILITIES, BOOM_DEMO, boomProgram } from "./templates/boom";
import { BULLETIN_CAPABILITIES, BULLETIN_DEMO, bulletinProgram } from "./templates/bulletin";
import { CHROME_CAPABILITIES, CHROME_DEMO, chromeProgram } from "./templates/chrome";
import { DIALOGUE_CAPABILITIES, DIALOGUE_DEMO, dialogueProgram } from "./templates/dialogue";
import { DOODLE_CAPABILITIES, DOODLE_DEMO, doodleProgram, doodleStillMs } from "./templates/doodle";
import { DOSSIER_CAPABILITIES, DOSSIER_DEMO, dossierProgram } from "./templates/dossier";
import { FLAP_CAPABILITIES, FLAP_DEMO, flapProgram } from "./templates/flap";
import { HOLLOW_CAPABILITIES, HOLLOW_DEMO, hollowProgram } from "./templates/hollow";
import { INDEX_CAPABILITIES, INDEX_DEMO, indexProgram } from "./templates/index";
import { LYRICS_CAPABILITIES, LYRICS_DEMO, lyricsProgram } from "./templates/lyrics";
import { PUNCHLINE_CAPABILITIES, PUNCHLINE_DEMO, punchlineProgram } from "./templates/punchline";
import { REVEAL_CAPABILITIES, REVEAL_DEMO, revealProgram } from "./templates/reveal";
import { SIGNAL_CAPABILITIES, SIGNAL_DEMO, signalProgram } from "./templates/signal";
import { SPINE_CAPABILITIES, SPINE_DEMO, spineProgram } from "./templates/spine";
import { TICKER_CAPABILITIES, TICKER_DEMO, tickerProgram } from "./templates/ticker";
import { TRACK_CAPABILITIES, TRACK_DEMO, trackProgram } from "./templates/track";
import { VELOCITY_CAPABILITIES, VELOCITY_DEMO, velocityProgram } from "./templates/velocity";
import { WORDFORM_CAPABILITIES, WORDFORM_DEMO, wordformProgram } from "./templates/wordform";
import { POPUP_CAPABILITIES, POPUP_DEMO, popupProgram } from "./templates/popup";
import { TRAIL_CAPABILITIES, TRAIL_DEMO, trailProgram } from "./templates/trail";
import { RANSOM_CAPABILITIES, RANSOM_DEMO, ransomProgram } from "./templates/ransom";
import { LEDGE_CAPABILITIES, LEDGE_DEMO, ledgeProgram } from "./templates/ledge";
import { CASCADE_CAPABILITIES, CASCADE_DEMO, cascadeProgram } from "./templates/cascade";
import { HEFT_CAPABILITIES, HEFT_DEMO, heftProgram } from "./templates/heft";
import { ARTHOUSE_CAPABILITIES, ARTHOUSE_DEMO, arthouseProgram } from "./templates/arthouse";
import { SLICE_CAPABILITIES, SLICE_DEMO, sliceProgram } from "./templates/slice";
import { WALLPAPER_CAPABILITIES, WALLPAPER_DEMO, wallpaperProgram } from "./templates/wallpaper";
import { HYPE_CAPABILITIES, HYPE_DEMO, hypeProgram } from "./templates/hype";
import { STRETCH_CAPABILITIES, STRETCH_DEMO, stretchProgram } from "./templates/stretch";
import { BEAT_CAPABILITIES, BEAT_DEMO, beatProgram } from "./templates/beat";
import { TAPE_CAPABILITIES, TAPE_DEMO, tapeProgram } from "./templates/tape";
import { PREMIERE_CAPABILITIES, PREMIERE_DEMO, premiereProgram } from "./templates/premiere";
import { CURSOR_CAPABILITIES, CURSOR_DEMO, cursorProgram } from "./templates/cursor";
import { VERIFIED_CAPABILITIES, VERIFIED_DEMO, verifiedProgram } from "./templates/verified";
import { WONKY_CAPABILITIES, WONKY_DEMO, wonkyProgram } from "./templates/wonky";
import { AURA_CAPABILITIES, AURA_DEMO, auraProgram } from "./templates/aura";
import { ORBIT_CAPABILITIES, ORBIT_DEMO, orbitProgram } from "./templates/orbit";
import { SHUFFLE_CAPABILITIES, SHUFFLE_DEMO, shuffleProgram } from "./templates/shuffle";
import { SQUASH_CAPABILITIES, SQUASH_DEMO, squashProgram } from "./templates/squash";
import { SLAB_CAPABILITIES, SLAB_DEMO, slabProgram } from "./templates/slab";
import { LABELS_CAPABILITIES, LABELS_DEMO, labelsProgram } from "./templates/labels";
import { GOOGLY_CAPABILITIES, GOOGLY_DEMO, googlyProgram } from "./templates/googly";
import { BUBBLE_CAPABILITIES, BUBBLE_DEMO, bubbleProgram } from "./templates/bubble";
import { STRIKE_CAPABILITIES, STRIKE_DEMO, strikeProgram } from "./templates/strike";
import { SEVENTIES_CAPABILITIES, SEVENTIES_DEMO, seventiesProgram } from "./templates/seventies";
import { THERMAL_CAPABILITIES, THERMAL_DEMO, thermalProgram } from "./templates/thermal";
import { SLOT_CAPABILITIES, SLOT_DEMO, slotProgram } from "./templates/slot";
import { INKUP_CAPABILITIES, INKUP_DEMO, inkupProgram } from "./templates/inkup";
import { PRIMER_CAPABILITIES, PRIMER_DEMO, primerProgram } from "./templates/primer";
import { MANIFESTO_CAPABILITIES, MANIFESTO_DEMO, manifestoProgram } from "./templates/manifesto";
import { SWIPE_CAPABILITIES, SWIPE_DEMO, swipeProgram } from "./templates/swipe";
import { MATCH_CAPABILITIES, MATCH_DEMO, matchProgram } from "./templates/match";
import { SCRIBBLE_CAPABILITIES, SCRIBBLE_DEMO, scribbleProgram } from "./templates/scribble";
import { BARREL_CAPABILITIES, BARREL_DEMO, barrelProgram } from "./templates/barrel";
import { PILLS_CAPABILITIES, PILLS_DEMO, pillsProgram } from "./templates/pills";
import { PIXEL_CAPABILITIES, PIXEL_DEMO, pixelProgram } from "./templates/pixel";
import { DIECUT_CAPABILITIES, DIECUT_DEMO, diecutProgram } from "./templates/diecut";
import { STICKY_CAPABILITIES, STICKY_DEMO, stickyProgram } from "./templates/sticky";
import { BRUTE_CAPABILITIES, BRUTE_DEMO, bruteProgram } from "./templates/brute";
import { MDRN_CAPABILITIES, MDRN_DEMO, mdrnProgram } from "./templates/mdrn";
import { CROSSTAPE_CAPABILITIES, CROSSTAPE_DEMO, crosstapeProgram } from "./templates/crosstape";
import { GUMDROP_CAPABILITIES, GUMDROP_DEMO, gumdropProgram } from "./templates/gumdrop";
import { FLOWING_CAPABILITIES, FLOWING_DEMO, flowingProgram } from "./templates/flowing";
import { TRACE_CAPABILITIES, TRACE_DEMO, traceProgram } from "./templates/trace";
import { SNIPSNAP_CAPABILITIES, SNIPSNAP_DEMO, snipsnapProgram } from "./templates/snipsnap";
import { ANIME_CAPABILITIES, ANIME_DEMO, animeProgram } from "./templates/anime";
import { TUNNEL_CAPABILITIES, TUNNEL_DEMO, tunnelProgram } from "./templates/tunnel";
import { BROADWAY_CAPABILITIES, BROADWAY_DEMO, broadwayProgram } from "./templates/broadway";
import { RIPPLE_CAPABILITIES, RIPPLE_DEMO, rippleProgram } from "./templates/ripple";
import { BENTO_CAPABILITIES, BENTO_DEMO, bentoProgram } from "./templates/bento";
import { LIQUID_CAPABILITIES, LIQUID_DEMO, liquidProgram } from "./templates/liquid";
import { BLINDS_CAPABILITIES, BLINDS_DEMO, blindsProgram } from "./templates/blinds";
import { RECEIPT_CAPABILITIES, RECEIPT_DEMO, receiptProgram } from "./templates/receipt";
import { CHRONICLE_CAPABILITIES, CHRONICLE_DEMO, chronicleProgram } from "./templates/chronicle";
import { COMBO_CAPABILITIES, COMBO_DEMO, comboProgram } from "./templates/combo";
import { RAINBOW_CAPABILITIES, RAINBOW_DEMO, rainbowProgram } from "./templates/rainbow";
import { TILT_CAPABILITIES, TILT_DEMO, tiltProgram } from "./templates/tilt";
import { VIBES_CAPABILITIES, VIBES_DEMO, vibesProgram } from "./templates/vibes";
import { PIXELPOP_CAPABILITIES, PIXELPOP_DEMO, pixelpopProgram } from "./templates/pixelpop";
import { FUNKY_CAPABILITIES, FUNKY_DEMO, funkyProgram } from "./templates/funky";
import { GLINT_CAPABILITIES, GLINT_DEMO, glintProgram } from "./templates/glint";
import { MARQUEE_CAPABILITIES, MARQUEE_DEMO, marqueeProgram } from "./templates/marquee";
import { HORIZON_CAPABILITIES, HORIZON_DEMO, horizonProgram } from "./templates/horizon";
import { HALFTONE_CAPABILITIES, HALFTONE_DEMO, halftoneProgram } from "./templates/halftone";
import { SWOOSH_CAPABILITIES, SWOOSH_DEMO, swooshProgram } from "./templates/swoosh";
import { KEYCAP_CAPABILITIES, KEYCAP_DEMO, keycapProgram } from "./templates/keycap";
import { SPLAT_CAPABILITIES, SPLAT_DEMO, splatProgram } from "./templates/splat";
import { SKETCH_CAPABILITIES, SKETCH_DEMO, sketchProgram } from "./templates/sketch";
import { HANDHELD_CAPABILITIES, HANDHELD_DEMO, handheldProgram } from "./templates/handheld";
import { HELIUM_CAPABILITIES, HELIUM_DEMO, heliumProgram } from "./templates/helium";
import { CAPSULE_CAPABILITIES, CAPSULE_DEMO, capsuleProgram } from "./templates/capsule";
import { PENTOOL_CAPABILITIES, PENTOOL_DEMO, pentoolProgram } from "./templates/pentool";
import { TOON_CAPABILITIES, TOON_DEMO, toonProgram } from "./templates/toon";
import { DRIP_CAPABILITIES, DRIP_DEMO, dripProgram } from "./templates/drip";
import { CONTROLLER_CAPABILITIES, CONTROLLER_DEMO, controllerProgram } from "./templates/controller";
import { ARCADE_CAPABILITIES, ARCADE_DEMO, arcadeProgram } from "./templates/arcade";
import { CLUTCH_CAPABILITIES, CLUTCH_DEMO, clutchProgram } from "./templates/clutch";
import { MOMENTUM_CAPABILITIES, MOMENTUM_DEMO, momentumProgram } from "./templates/momentum";
import { SCOREBOARD_CAPABILITIES, SCOREBOARD_DEMO, scoreboardProgram } from "./templates/scoreboard";
import { HEADSHOT_CAPABILITIES, HEADSHOT_DEMO, headshotProgram } from "./templates/headshot";
import { BITMAP_CAPABILITIES, BITMAP_DEMO, bitmapProgram } from "./templates/bitmap";
import { RIFT_CAPABILITIES, RIFT_DEMO, riftProgram } from "./templates/rift";
import { OVERDRIVE_CAPABILITIES, OVERDRIVE_DEMO, overdriveProgram } from "./templates/overdrive";
import { ALLOY_CAPABILITIES, ALLOY_DEMO, alloyProgram } from "./templates/alloy";
import { POPOUT_CAPABILITIES, POPOUT_DEMO, popoutProgram } from "./templates/popout";
import { FILAMENT_CAPABILITIES, FILAMENT_DEMO, filamentProgram } from "./templates/filament";
import { FRACTURE_CAPABILITIES, FRACTURE_DEMO, fractureProgram } from "./templates/fracture";
import { RUCKUS_CAPABILITIES, RUCKUS_DEMO, ruckusProgram } from "./templates/ruckus";
import { PRISM_CAPABILITIES, PRISM_DEMO, prismProgram } from "./templates/prism";

/** One Scene Style: the program that draws it, the sample script its thumbnail and fixtures play, and its Scene Look capabilities. */
export interface SceneDefinition {
  readonly program: SceneProgram;
  readonly demo: DemoScript;
  /** What the Customize panel offers (spec 3.3); absent = not yet tagged: no Scene Look applies and the panel shows today's controls. */
  readonly capabilities?: SceneCapabilities;
  /** The poster still for the demo's first hero word, when the shared moment would catch that word unfinished. */
  readonly still?: (hero: SceneWord) => number;
}

export const CAPTION_SCENE_PROGRAMS: Readonly<Record<CaptionSceneName, SceneDefinition>> = {
  lyrics: { program: lyricsProgram, demo: LYRICS_DEMO, capabilities: LYRICS_CAPABILITIES },
  dialogue: { program: dialogueProgram, demo: DIALOGUE_DEMO, capabilities: DIALOGUE_CAPABILITIES },
  dossier: { program: dossierProgram, demo: DOSSIER_DEMO, capabilities: DOSSIER_CAPABILITIES },
  hollow: { program: hollowProgram, demo: HOLLOW_DEMO, capabilities: HOLLOW_CAPABILITIES },
  signal: { program: signalProgram, demo: SIGNAL_DEMO, capabilities: SIGNAL_CAPABILITIES },
  track: { program: trackProgram, demo: TRACK_DEMO, capabilities: TRACK_CAPABILITIES },
  bulletin: { program: bulletinProgram, demo: BULLETIN_DEMO, capabilities: BULLETIN_CAPABILITIES },
  ticker: { program: tickerProgram, demo: TICKER_DEMO, capabilities: TICKER_CAPABILITIES },
  flap: { program: flapProgram, demo: FLAP_DEMO, capabilities: FLAP_CAPABILITIES },
  index: { program: indexProgram, demo: INDEX_DEMO, capabilities: INDEX_CAPABILITIES },
  punchline: { program: punchlineProgram, demo: PUNCHLINE_DEMO, capabilities: PUNCHLINE_CAPABILITIES },
  doodle: { program: doodleProgram, demo: DOODLE_DEMO, capabilities: DOODLE_CAPABILITIES, still: doodleStillMs },
  velocity: { program: velocityProgram, demo: VELOCITY_DEMO, capabilities: VELOCITY_CAPABILITIES },
  wordform: { program: wordformProgram, demo: WORDFORM_DEMO, capabilities: WORDFORM_CAPABILITIES },
  chrome: { program: chromeProgram, demo: CHROME_DEMO, capabilities: CHROME_CAPABILITIES },
  reveal: { program: revealProgram, demo: REVEAL_DEMO, capabilities: REVEAL_CAPABILITIES },
  spine: { program: spineProgram, demo: SPINE_DEMO, capabilities: SPINE_CAPABILITIES },
  boom: { program: boomProgram, demo: BOOM_DEMO, capabilities: BOOM_CAPABILITIES },
  aura: { program: auraProgram, demo: AURA_DEMO, capabilities: AURA_CAPABILITIES },
  wonky: { program: wonkyProgram, demo: WONKY_DEMO, capabilities: WONKY_CAPABILITIES },
  verified: { program: verifiedProgram, demo: VERIFIED_DEMO, capabilities: VERIFIED_CAPABILITIES },
  cursor: { program: cursorProgram, demo: CURSOR_DEMO, capabilities: CURSOR_CAPABILITIES },
  premiere: { program: premiereProgram, demo: PREMIERE_DEMO, capabilities: PREMIERE_CAPABILITIES },
  tape: { program: tapeProgram, demo: TAPE_DEMO, capabilities: TAPE_CAPABILITIES },
  beat: { program: beatProgram, demo: BEAT_DEMO, capabilities: BEAT_CAPABILITIES },
  stretch: { program: stretchProgram, demo: STRETCH_DEMO, capabilities: STRETCH_CAPABILITIES },
  hype: { program: hypeProgram, demo: HYPE_DEMO, capabilities: HYPE_CAPABILITIES },
  wallpaper: { program: wallpaperProgram, demo: WALLPAPER_DEMO, capabilities: WALLPAPER_CAPABILITIES },
  slice: { program: sliceProgram, demo: SLICE_DEMO, capabilities: SLICE_CAPABILITIES },
  arthouse: { program: arthouseProgram, demo: ARTHOUSE_DEMO, capabilities: ARTHOUSE_CAPABILITIES },
  heft: { program: heftProgram, demo: HEFT_DEMO, capabilities: HEFT_CAPABILITIES },
  popup: { program: popupProgram, demo: POPUP_DEMO, capabilities: POPUP_CAPABILITIES },
  trail: { program: trailProgram, demo: TRAIL_DEMO, capabilities: TRAIL_CAPABILITIES },
  ransom: { program: ransomProgram, demo: RANSOM_DEMO, capabilities: RANSOM_CAPABILITIES },
  ledge: { program: ledgeProgram, demo: LEDGE_DEMO, capabilities: LEDGE_CAPABILITIES },
  cascade: { program: cascadeProgram, demo: CASCADE_DEMO, capabilities: CASCADE_CAPABILITIES },
  orbit: { program: orbitProgram, demo: ORBIT_DEMO, capabilities: ORBIT_CAPABILITIES },
  shuffle: { program: shuffleProgram, demo: SHUFFLE_DEMO, capabilities: SHUFFLE_CAPABILITIES },
  squash: { program: squashProgram, demo: SQUASH_DEMO, capabilities: SQUASH_CAPABILITIES },
  slab: { program: slabProgram, demo: SLAB_DEMO, capabilities: SLAB_CAPABILITIES },
  labels: { program: labelsProgram, demo: LABELS_DEMO, capabilities: LABELS_CAPABILITIES },
  googly: { program: googlyProgram, demo: GOOGLY_DEMO, capabilities: GOOGLY_CAPABILITIES },
  bubble: { program: bubbleProgram, demo: BUBBLE_DEMO, capabilities: BUBBLE_CAPABILITIES },
  strike: { program: strikeProgram, demo: STRIKE_DEMO, capabilities: STRIKE_CAPABILITIES },
  seventies: { program: seventiesProgram, demo: SEVENTIES_DEMO, capabilities: SEVENTIES_CAPABILITIES },
  thermal: { program: thermalProgram, demo: THERMAL_DEMO, capabilities: THERMAL_CAPABILITIES },
  slot: { program: slotProgram, demo: SLOT_DEMO, capabilities: SLOT_CAPABILITIES },
  inkup: { program: inkupProgram, demo: INKUP_DEMO, capabilities: INKUP_CAPABILITIES },
  primer: { program: primerProgram, demo: PRIMER_DEMO, capabilities: PRIMER_CAPABILITIES },
  manifesto: { program: manifestoProgram, demo: MANIFESTO_DEMO, capabilities: MANIFESTO_CAPABILITIES },
  swipe: { program: swipeProgram, demo: SWIPE_DEMO, capabilities: SWIPE_CAPABILITIES },
  match: { program: matchProgram, demo: MATCH_DEMO, capabilities: MATCH_CAPABILITIES },
  scribble: { program: scribbleProgram, demo: SCRIBBLE_DEMO, capabilities: SCRIBBLE_CAPABILITIES },
  barrel: { program: barrelProgram, demo: BARREL_DEMO, capabilities: BARREL_CAPABILITIES },
  pills: { program: pillsProgram, demo: PILLS_DEMO, capabilities: PILLS_CAPABILITIES },
  pixel: { program: pixelProgram, demo: PIXEL_DEMO, capabilities: PIXEL_CAPABILITIES },
  diecut: { program: diecutProgram, demo: DIECUT_DEMO, capabilities: DIECUT_CAPABILITIES },
  sticky: { program: stickyProgram, demo: STICKY_DEMO, capabilities: STICKY_CAPABILITIES },
  brute: { program: bruteProgram, demo: BRUTE_DEMO, capabilities: BRUTE_CAPABILITIES },
  mdrn: { program: mdrnProgram, demo: MDRN_DEMO, capabilities: MDRN_CAPABILITIES },
  crosstape: { program: crosstapeProgram, demo: CROSSTAPE_DEMO, capabilities: CROSSTAPE_CAPABILITIES },
  gumdrop: { program: gumdropProgram, demo: GUMDROP_DEMO, capabilities: GUMDROP_CAPABILITIES },
  flowing: { program: flowingProgram, demo: FLOWING_DEMO, capabilities: FLOWING_CAPABILITIES },
  trace: { program: traceProgram, demo: TRACE_DEMO, capabilities: TRACE_CAPABILITIES },
  snipsnap: { program: snipsnapProgram, demo: SNIPSNAP_DEMO, capabilities: SNIPSNAP_CAPABILITIES },
  anime: { program: animeProgram, demo: ANIME_DEMO, capabilities: ANIME_CAPABILITIES },
  tunnel: { program: tunnelProgram, demo: TUNNEL_DEMO, capabilities: TUNNEL_CAPABILITIES },
  broadway: { program: broadwayProgram, demo: BROADWAY_DEMO, capabilities: BROADWAY_CAPABILITIES },
  ripple: { program: rippleProgram, demo: RIPPLE_DEMO, capabilities: RIPPLE_CAPABILITIES },
  bento: { program: bentoProgram, demo: BENTO_DEMO, capabilities: BENTO_CAPABILITIES },
  liquid: { program: liquidProgram, demo: LIQUID_DEMO, capabilities: LIQUID_CAPABILITIES },
  blinds: { program: blindsProgram, demo: BLINDS_DEMO, capabilities: BLINDS_CAPABILITIES },
  receipt: { program: receiptProgram, demo: RECEIPT_DEMO, capabilities: RECEIPT_CAPABILITIES },
  chronicle: { program: chronicleProgram, demo: CHRONICLE_DEMO, capabilities: CHRONICLE_CAPABILITIES },
  combo: { program: comboProgram, demo: COMBO_DEMO, capabilities: COMBO_CAPABILITIES },
  rainbow: { program: rainbowProgram, demo: RAINBOW_DEMO, capabilities: RAINBOW_CAPABILITIES },
  tilt: { program: tiltProgram, demo: TILT_DEMO, capabilities: TILT_CAPABILITIES },
  vibes: { program: vibesProgram, demo: VIBES_DEMO, capabilities: VIBES_CAPABILITIES },
  pixelpop: { program: pixelpopProgram, demo: PIXELPOP_DEMO, capabilities: PIXELPOP_CAPABILITIES },
  funky: { program: funkyProgram, demo: FUNKY_DEMO, capabilities: FUNKY_CAPABILITIES },
  glint: { program: glintProgram, demo: GLINT_DEMO, capabilities: GLINT_CAPABILITIES },
  marquee: { program: marqueeProgram, demo: MARQUEE_DEMO, capabilities: MARQUEE_CAPABILITIES },
  horizon: { program: horizonProgram, demo: HORIZON_DEMO, capabilities: HORIZON_CAPABILITIES },
  halftone: { program: halftoneProgram, demo: HALFTONE_DEMO, capabilities: HALFTONE_CAPABILITIES },
  swoosh: { program: swooshProgram, demo: SWOOSH_DEMO, capabilities: SWOOSH_CAPABILITIES },
  keycap: { program: keycapProgram, demo: KEYCAP_DEMO, capabilities: KEYCAP_CAPABILITIES },
  splat: { program: splatProgram, demo: SPLAT_DEMO, capabilities: SPLAT_CAPABILITIES },
  sketch: { program: sketchProgram, demo: SKETCH_DEMO, capabilities: SKETCH_CAPABILITIES },
  handheld: { program: handheldProgram, demo: HANDHELD_DEMO, capabilities: HANDHELD_CAPABILITIES },
  helium: { program: heliumProgram, demo: HELIUM_DEMO, capabilities: HELIUM_CAPABILITIES },
  capsule: { program: capsuleProgram, demo: CAPSULE_DEMO, capabilities: CAPSULE_CAPABILITIES },
  pentool: { program: pentoolProgram, demo: PENTOOL_DEMO, capabilities: PENTOOL_CAPABILITIES },
  toon: { program: toonProgram, demo: TOON_DEMO, capabilities: TOON_CAPABILITIES },
  drip: { program: dripProgram, demo: DRIP_DEMO, capabilities: DRIP_CAPABILITIES },
  controller: { program: controllerProgram, demo: CONTROLLER_DEMO, capabilities: CONTROLLER_CAPABILITIES },
  arcade: { program: arcadeProgram, demo: ARCADE_DEMO, capabilities: ARCADE_CAPABILITIES },
  clutch: { program: clutchProgram, demo: CLUTCH_DEMO, capabilities: CLUTCH_CAPABILITIES },
  momentum: { program: momentumProgram, demo: MOMENTUM_DEMO, capabilities: MOMENTUM_CAPABILITIES },
  scoreboard: { program: scoreboardProgram, demo: SCOREBOARD_DEMO, capabilities: SCOREBOARD_CAPABILITIES },
  headshot: { program: headshotProgram, demo: HEADSHOT_DEMO, capabilities: HEADSHOT_CAPABILITIES },
  bitmap: { program: bitmapProgram, demo: BITMAP_DEMO, capabilities: BITMAP_CAPABILITIES },
  rift: { program: riftProgram, demo: RIFT_DEMO, capabilities: RIFT_CAPABILITIES },
  overdrive: { program: overdriveProgram, demo: OVERDRIVE_DEMO, capabilities: OVERDRIVE_CAPABILITIES },
  alloy: { program: alloyProgram, demo: ALLOY_DEMO, capabilities: ALLOY_CAPABILITIES },
  popout: { program: popoutProgram, demo: POPOUT_DEMO, capabilities: POPOUT_CAPABILITIES },
  filament: { program: filamentProgram, demo: FILAMENT_DEMO, capabilities: FILAMENT_CAPABILITIES },
  fracture: { program: fractureProgram, demo: FRACTURE_DEMO, capabilities: FRACTURE_CAPABILITIES },
  ruckus: { program: ruckusProgram, demo: RUCKUS_DEMO, capabilities: RUCKUS_CAPABILITIES },
  prism: { program: prismProgram, demo: PRISM_DEMO, capabilities: PRISM_CAPABILITIES },
};

/** The cues a program may see: no word without text, no cue without words (the planner never makes them; a template would write NaN for one). */
export function drawableCues(cues: readonly SceneCue[]): SceneCue[] {
  const drawable: SceneCue[] = [];
  for (const cue of cues) {
    const words = cue.words.filter((word) => word.text.trim() !== "");
    if (words.length === cue.words.length) {
      if (words.length > 0) drawable.push(cue);
    } else if (words.length > 0) drawable.push({ ...cue, words });
  }
  return drawable;
}

/** A Scene Style's Scene Look capabilities, or null for a template that is not tagged yet. */
export function captionSceneCapabilities(name: CaptionSceneName): SceneCapabilities | null {
  return CAPTION_SCENE_PROGRAMS[name].capabilities ?? null;
}

/**
 * The program stage of `name` over `input`'s cues (ADR 0026): the program run on the drawable cues with its measurements
 * remembered for the build, in the user's faces when the template takes them (mapped once, inside the measure, then on the
 * pieces). No look and no inserted-scene cut yet (`finishCaptionScene`); a renderer caches this by `sceneBuildKey`.
 */
export function buildSceneProgram(name: CaptionSceneName, input: SceneInput): CaptionScene {
  const runs = anchorRuns(drawableCues(input.cues), input.anchor);
  if (runs.length <= 1) return buildProgramAt(name, runs[0] ? { ...input, anchor: runs[0].anchor } : input);
  // A scene layout moved some cues off the target's anchor (a Split seam). Every program lays all its cues out around one
  // anchor, so build the whole scene once per anchor (cross-cue animation stays whole inside each build) and take from each
  // build the pieces of the cues that sit at its anchor (`pieceCueNumber`). A piece that names no cue (a shared backdrop)
  // is kept only within its run: from the run's first cue start to the next run's first cue start.
  const cueCount = runs.reduce((sum, one) => sum + one.count, 0);
  const runOfCue = runs.flatMap((one, at) => Array.from({ length: one.count }, () => at));
  const builds = new Map<string, CaptionScene>();
  const pieces: Piece[] = [];
  const ids = new Set<string>();
  const slots: Piece[][] = [];
  runs.forEach((one, at) => {
    const key = `${one.anchor.xPct},${one.anchor.yPct}`;
    const built = builds.get(key) ?? buildProgramAt(name, { ...input, anchor: one.anchor });
    builds.set(key, built);
    const outside = [
      ...(at > 0 ? [{ fromMs: Number.NEGATIVE_INFINITY, toMs: one.startMs }] : []),
      ...(runs[at + 1] ? [{ fromMs: runs[at + 1]!.startMs, toMs: Number.POSITIVE_INFINITY }] : []),
    ];
    const own: Piece[] = [];
    const shared: Piece[] = [];
    for (const piece of built.pieces) {
      const cue = pieceCueNumber(piece);
      if (cue !== null && cue < cueCount) {
        if (runOfCue[cue] === at) own.push(piece);
      } else shared.push(piece);
    }
    slots[at] = [...own, ...cutAtInsertedScenes(shared, outside)];
  });
  for (const piece of slots.flat()) {
    let id = piece.id;
    for (let n = 1; ids.has(id); n++) id = `${piece.id}@${n}`;
    ids.add(id);
    pieces.push(id === piece.id ? piece : { ...piece, id });
  }
  return { ...builds.values().next().value!, pieces };
}

function runsMoved(input: Omit<SceneInput, "measure">): boolean {
  return input.cues.some((cue) => cue.anchor && (cue.anchor.xPct !== input.anchor.xPct || cue.anchor.yPct !== input.anchor.yPct));
}

/** Consecutive cues at one anchor, with the start of the run's first cue. */
function anchorRuns(cues: readonly SceneCue[], fallback: SceneInput["anchor"]): { anchor: SceneInput["anchor"]; startMs: number; count: number }[] {
  const runs: { anchor: SceneInput["anchor"]; startMs: number; count: number }[] = [];
  for (const cue of cues) {
    const anchor = cue.anchor ?? fallback;
    const last = runs[runs.length - 1];
    if (!last || last.anchor.xPct !== anchor.xPct || last.anchor.yPct !== anchor.yPct) runs.push({ anchor, startMs: cue.startMs, count: 0 });
    runs[runs.length - 1]!.count++;
  }
  return runs;
}

function buildProgramAt(name: CaptionSceneName, input: SceneInput): CaptionScene {
  const definition = CAPTION_SCENE_PROGRAMS[name];
  const capabilities = definition.capabilities;
  const map = capabilities ? sceneFaceMap(capabilities, input.faces) : null;
  const caseKept = capabilities !== undefined && !sceneLocked(capabilities, "case") && input.keepCase === true;
  const { look: _look, faces: _faces, keepCase: _keepCase, hidden, ...rest } = input;
  const cues = drawableCues(input.cues);
  const measure = memoMeasure(map ? faceMappedMeasure(input.measure, map) : input.measure);
  const built = definition.program.build({
    ...rest,
    cues,
    measure,
    ...(caseKept ? { keepCase: true } : {}),
    ...(capabilities && hidden && hidden.length > 0 ? { hidden } : {}),
  });
  // One rule for every program: two cues spoken one after the other hand over at one time instead of painting over each other's words.
  const separated = separateCueHandoffs(built.pieces, cues, measure, input.fps);
  const scene = separated === built.pieces ? built : { ...built, pieces: separated };
  return map ? { ...scene, pieces: remapPieceFaces(scene.pieces, map) } : scene;
}

/** The look the template accepts: none for an untagged template, without the locked parts, hiding `input.hidden`. */
function acceptedLook(name: CaptionSceneName, input: Pick<SceneInput, "look" | "hidden">): SceneLookPaint | undefined {
  const capabilities = CAPTION_SCENE_PROGRAMS[name].capabilities;
  if (!capabilities) return undefined;
  const look = input.look;
  const outline = look?.outline !== undefined && !sceneLocked(capabilities, "outline") ? look.outline : undefined;
  const shadow = look?.shadow !== undefined && !sceneLocked(capabilities, "shadow") ? look.shadow : undefined;
  const hidden = input.hidden;
  if (outline === undefined && shadow === undefined && !hidden?.length) return undefined;
  return { ...(outline !== undefined ? { outline } : {}), ...(shadow !== undefined ? { shadow } : {}), ...(hidden?.length ? { hidden } : {}) };
}

/** The look key of an input as `name` accepts it (`sceneLookKey`): what the look stage over a cached program is a function of. */
export function sceneLookBuildKey(name: CaptionSceneName, input: Pick<SceneInput, "look" | "hidden">): string {
  return sceneLookKey(acceptedLook(name, input));
}

/** The look stage and the inserted-scene cut over a program build of the same input. */
export function finishCaptionScene(name: CaptionSceneName, program: CaptionScene, input: Pick<SceneInput, "look" | "hidden" | "insertedScenes">): CaptionScene {
  const scene = applySceneLook(program, acceptedLook(name, input));
  const windows = input.insertedScenes;
  return windows && windows.length > 0 ? { pieces: cutAtInsertedScenes(scene.pieces, windows), insertedScenes: windows } : scene;
}

/**
 * The scene of `name` over `input`'s cues: program stage, look stage, then one rule for every program: no piece paints inside
 * an inserted scene (the clip's speech stops there, as classic and Dynamic cues do).
 */
export function buildCaptionScene(name: CaptionSceneName, input: SceneInput): CaptionScene {
  return finishCaptionScene(name, buildSceneProgram(name, input), input);
}

/** The cues and length (ms) of a Scene Style's sample script. */
export function captionSceneDemo(name: CaptionSceneName): { cues: SceneCue[]; duration: number } {
  return demoCues(CAPTION_SCENE_PROGRAMS[name].demo);
}

/**
 * A Scene Style's sample cues in the preset's case: the plan applies `textTransform` to every Scene cue word
 * (`applyCaptionTextTransform`), and the sample does the same so a chosen case previews as it exports.
 */
export function captionSceneSampleCues(name: CaptionSceneName, transform: CaptionPreset["textTransform"]): { cues: SceneCue[]; duration: number } {
  const demo = captionSceneDemo(name);
  if (transform === "none") return demo;
  return { ...demo, cues: demo.cues.map((cue) => ({ ...cue, words: cue.words.map((word) => ({ ...word, text: applyCaptionTextTransform(word.text, transform, cue.language) })) })) };
}

/** The scene input a Scene Style preset implies: its colours, its size over the sample's, and its anchor. */
export function sceneInputFromPreset(
  preset: CaptionPreset,
  args: {
    readonly cues: readonly SceneCue[];
    readonly canvas: { readonly width: number; readonly height: number };
    readonly measure: Measure;
    /** Where the scene is anchored, percent of the frame; the preset's own position by default. */
    readonly anchor?: { readonly xPct: number; readonly yPct: number };
    /** The render's frame rate (`renderFrameRate` of the source); `SCENE_DEFAULT_FPS` when absent. */
    readonly fps?: number;
    /** The target's inserted scenes, composition seconds (`insertedSceneRanges` of the plan target). */
    readonly insertedScenes?: readonly { readonly startSec: number; readonly endSec: number }[];
    /** The internal name of the preset's uploaded text face (`fontAsset`) once the renderer has it; null or absent until then. */
    readonly uploadName?: (upload: UploadedFace) => string | null;
  },
): SceneInput {
  const name = preset.scene;
  if (!name) throw new Error("sceneInputFromPreset needs a Scene Style preset");
  const meta = captionSceneMeta(name);
  const scale = preset.fontSize / meta.bodyPx;
  const asset = preset.fontAsset ? { id: preset.fontAsset.id, fingerprint: preset.fontAsset.fingerprint } : undefined;
  // An upload named like a vendored caption face is drawn as that face, as a Text Layer's is (`vendoredFaceNamed`): libass picks a
  // face by name, so the vendored file keeps the name in both renderers.
  const uploadName = asset && args.uploadName ? args.uploadName(asset) : null;
  const vendored = uploadName ? vendoredFaceNamed(uploadName) : null;
  const upload = vendored ? undefined : asset;
  const textFace = vendored ?? preset.sceneFontName;
  const text = textFace || upload ? { ...(textFace ? { face: textFace } : {}), ...(upload ? { upload } : {}) } : undefined;
  const faces = text || preset.heroFontName ? { ...(text ? { text } : {}), ...(preset.heroFontName ? { hero: preset.heroFontName } : {}) } : undefined;
  // The outline width is in 1080-reference px, scaled with the template (`sceneSpace`'s `u`).
  const u = (Math.min(args.canvas.width, args.canvas.height) / 1080) * scale;
  const outline = preset.sceneOutlineWidth === undefined ? undefined : preset.sceneOutlineWidth === 0 ? ("none" as const) : { widthPx: preset.sceneOutlineWidth * u, colour: preset.outlineColor };
  const shadow = preset.sceneShadow === undefined ? undefined : preset.sceneShadow === "none" ? ("none" as const) : { kind: preset.sceneShadow, colour: preset.shadowColor };
  const look = outline !== undefined || shadow !== undefined ? { ...(outline !== undefined ? { outline } : {}), ...(shadow !== undefined ? { shadow } : {}) } : undefined;
  return {
    cues: args.cues,
    canvas: args.canvas,
    anchor: args.anchor ?? { xPct: preset.positionX ?? 50, yPct: preset.positionY ?? captionSceneDefaultPositionY(name) },
    colours: {
      primary: preset.primaryColor,
      highlight: preset.highlightColor,
      accent: preset.accentColor ?? meta.colours.accent,
      shadow: preset.shadowColor,
      ...(preset.sceneColours ? { extra: preset.sceneColours } : {}),
    },
    scale,
    measure: args.measure,
    ...(faces ? { faces } : {}),
    ...(preset.textTransform !== "none" ? { keepCase: true } : {}),
    ...(preset.sceneHidden ? { hidden: preset.sceneHidden } : {}),
    ...(look ? { look } : {}),
    ...(args.fps ? { fps: args.fps } : {}),
    ...(args.insertedScenes && args.insertedScenes.length > 0
      ? { insertedScenes: args.insertedScenes.map((range) => ({ fromMs: range.startSec * 1000, toMs: range.endSec * 1000 })).sort((a, b) => a.fromMs - b.fromMs) }
      : {}),
  };
}

/**
 * What a scene's program stage is a function of, as a string: the style, its cues (looks, times, texts, roles, keys, speakers), the canvas, the anchor, the
 * colours, the size scale, the language, the frame rate when given, when there are any, the inserted scenes it is cut at, and the
 * Scene Look's program inputs (faces, case, extra colours, hidden elements). The look stage has its own key (`sceneLookBuildKey`). Two inputs with the same key build the same scene, whatever else about the clip's
 * document changed (a volume, a logo drag), so a renderer rebuilds when the key changes and not when an object does.
 */
export function sceneBuildKey(name: CaptionSceneName, input: Omit<SceneInput, "measure">, language: string | null): string {
  const { canvas, anchor, colours, scale } = input;
  return JSON.stringify([
    name,
    language,
    canvas.width,
    canvas.height,
    anchor.xPct,
    anchor.yPct,
    colours.primary,
    colours.highlight,
    colours.accent,
    colours.shadow,
    scale,
    input.cues.map((cue) => [cue.index, sceneCueLook(cue), cue.startMs, cue.endMs, cue.speaker, cue.language, cue.words.map((word) => [word.text, word.startMs, word.endMs, word.role, word.key])]),
    input.fps ?? null,
    // The cues a scene layout moved off the target's anchor, only when there are any (the key of a plain build is unchanged).
    ...(runsMoved(input) ? [input.cues.map((cue) => (cue.anchor ? [cue.anchor.xPct, cue.anchor.yPct] : null))] : []),
    ...(input.insertedScenes ? [input.insertedScenes.map((window) => [window.fromMs, window.toMs])] : []),
    // The Scene Look's program stage, only when set (the key of a plain build is unchanged).
    ...(input.faces || input.keepCase || input.colours.extra || input.hidden?.length
      ? [[sceneFacesKey(input.faces), input.keepCase === true, input.colours.extra ? Object.entries(input.colours.extra).sort(([a], [b]) => (a < b ? -1 : 1)) : null, input.hidden ?? null]]
      : []),
  ]);
}

/** A time (ms into the sample) near the end of its first hero word, while that word is still being spoken, unless the style picks its own. */
export function captionSceneStillMs(name: CaptionSceneName): number {
  const { cues } = captionSceneDemo(name);
  const cue = cues.find((candidate) => candidate.words.some((word) => word.role === "hero")) ?? cues[0]!;
  const word = cue.words.find((candidate) => candidate.role === "hero") ?? cue.words[0]!;
  const own = CAPTION_SCENE_PROGRAMS[name].still;
  if (own) return Math.round(own(word));
  // The last quarter of the spoken word lets its entrance land without reaching the cue's exit. Waiting until
  // after the cue's last word can capture an already-empty scene (Premiere, Tape and Cursor clear early).
  return Math.round(word.startMs + (word.endMs - word.startMs) * 0.75);
}
