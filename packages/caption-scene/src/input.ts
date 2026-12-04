import type { SceneFaces, SceneLookInput } from "./look";
import type { CaptionScene, Measure, SceneWindow } from "./scene";

/** One caption cue of a target as a scene program sees it, in clip ms. */
export interface SceneCue {
  readonly index: number;
  readonly startMs: number;
  /** When the cue leaves: the next cue's start, or a short tail after the last word. */
  readonly endMs: number;
  /** The utterance's diarized speaker; null for dubs and unknown. */
  readonly speaker: number | null;
  readonly language: string | null;
  readonly words: readonly SceneWord[];
  /**
   * Where this cue is anchored, percent of the frame, when its scene layout moved it off the target's anchor (a Split
   * seam, say). Absent, the cue sits at `SceneInput.anchor`. `buildSceneProgram` lays each run of cues out at its own anchor.
   */
  readonly anchor?: { readonly xPct: number; readonly yPct: number };
}

/**
 * Whether two cues carry the same planned anchor (both absent counts). A card, glass or paper that holds a run of cues must end
 * where this turns false: `buildSceneProgram` keeps each cue's pieces from the build at that cue's anchor, by the cue number in
 * the piece's id, so a piece spanning cues of two anchors would stay at the first one's while the later words moved.
 */
export function sameCueAnchor(a: SceneCue, b: SceneCue): boolean {
  return a.anchor?.xPct === b.anchor?.xPct && a.anchor?.yPct === b.anchor?.yPct;
}

export interface SceneWord {
  /** Display text, case and punctuation as the plan formatted it. */
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly role: "hero" | "body" | "minor";
  /** Word Key; null for dub captions and demos without source times. */
  readonly key: string | null;
}

export interface SceneColours {
  readonly primary: string;
  readonly highlight: string;
  readonly accent: string;
  readonly shadow: string;
  /** The user's extra template colours by id (`sceneColours`); a program reads them through `sceneColour`. */
  readonly extra?: Readonly<Record<string, string>>;
}

export interface SceneInput {
  /** Every caption cue of the target, in order. */
  readonly cues: readonly SceneCue[];
  readonly canvas: { readonly width: number; readonly height: number };
  /** The preset position; templates lay out around it. */
  readonly anchor: { readonly xPct: number; readonly yPct: number };
  readonly colours: SceneColours;
  /** The user's size scale: the preset's `fontSize` over the sample's body size. 1 = sample size. */
  readonly scale: number;
  readonly measure: Measure;
  /** The render's frame rate, for programs that plan by painted frames (`frame-grid.ts`). Programs decide timing and
   * layout from it (Trail moves a cue that would meet the next on a painted frame), so the Studio passes the clip's
   * `renderFrameRate` too. Absent, programs plan for `SCENE_DEFAULT_FPS`. */
  readonly fps?: number;
  /**
   * When the clip plays an inserted Scene Block, in time order (`sceneInputFromPreset` sets it only when there is one). The
   * clip's own speech stops there, so no piece paints inside one; programs do not read it, `buildCaptionScene` cuts the
   * pieces after the program has run.
   */
  readonly insertedScenes?: readonly SceneWindow[];
  /**
   * The Scene Look's program stage (ADR 0026). `faces`: the user's faces; the registry maps the template's faces inside the
   * program's `measure` and on its pieces, so programs never read it. `keepCase`: the user chose a case, which the plan has
   * already applied, so a template's own capitals are skipped (`sceneCase`). `hidden`: element ids the user hid; the look stage
   * drops their pieces, and a program reads it (`sceneElements(…).hidden`) only where hiding an effect must leave a whole word.
   */
  readonly faces?: SceneFaces;
  readonly keepCase?: boolean;
  readonly hidden?: readonly string[];
  /** The Scene Look's look stage (`applySceneLook`): outline and shadow over the built pieces (hidden elements come from `hidden`). Programs never read it. */
  readonly look?: SceneLookInput;
}

export interface SceneProgram {
  build(input: SceneInput): CaptionScene;
}
