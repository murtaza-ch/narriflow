"use client";

/**
 * The Features section (PAGE-V4 section 3). On desktop (900 px and wider) it is three columns divided by hairlines,
 * under the section header (`features-section.tsx`):
 *
 * - left, in normal flow: five step blocks (`StepBlocks`), one screen of scroll each, a tag and a heading in each;
 * - centre, `position: sticky` for the whole run: the demo frame with the current step's scene, the typed bar
 *   (`TypedBar`);
 * - right, sticky the same way: the step's paragraph, label and chips, cross-fading between steps (`StepInfo`).
 *
 * The scroll drives the scenes (`features-section.tsx`): the scene position moves from one step to the next as the next
 * heading comes up, and the current step is that position rounded. Under 900 px each step is a
 * block of its own: its text, then its own frame with the bar under it (`FeatureBlocks`). Reduced motion keeps the
 * columns and changes step without movement.
 *
 * ## Feature modules
 *
 * Each feature is a `FeatureModule` registered in `FEATURES` below: its anchor id, its copy (tag, heading, paragraph,
 * label and chips), the action the typed bar spells out, and its `Panel`.
 *
 * - `Panel` is a React component. On desktop every Panel stays mounted for the whole section (so it can react to
 *   being entered and left); it should draw its scene only while `phase === "active"`. It drives the wall through
 *   effects. It receives a `FeatureContext`:
 *
 *   - `wall`: the `WallController` for the five clip elements (`wall.clips`, `wall.reveal(clip)`, `wall.order()`,
 *     `wall.setOrder(order, { animate })`, `wall.root`, `wall.setPreset(clip, presetId | null)`,
 *     `wall.setParked(clips)`). Null until the wall mounts. In blocks mode Panels leave the wall alone.
 *   - `at`: desktop only, a `Signal` with the scene position (0 Find … 4 Publish, fractions between scenes).
 *   - `demo`: desktop only, a `Signal` with this scene's demo progress (0 to 1) across its rest. On desktop a scene's
 *     demo (what its script does in blocks mode) is a function of it, until the visitor takes the scene over.
 *   - `progress`: a `Signal`. On desktop it is 1 once the feature is current or behind, else 0. In blocks mode it is
 *     1 while the feature's block is in view, else 0. Scripts subscribe to it to start.
 *   - `phase`: `"before" | "active" | "after"` relative to this feature (everything is `"before"` until the section
 *     is mostly in view and its wall has formed). In blocks mode a block is active while it is near the viewport.
 *   - `mode`: `"scroll"` (desktop columns) or `"tabs"` (blocks).
 *   - `motion`: false with prefers-reduced-motion (jump to end states, no cursor).
 *   - `playing`: motion allowed and the page pause control is off (scripts and cursors may run).
 *   - `say(text)`: what the typed bar types while the step is current, when it follows the scene's state (the
 *     selected style, layout or post); null goes back to the step's `action`.
 *
 * ## Moving the clips into a scene
 *
 * On desktop the wall's home is the frame: once formed, its row of five is the Find the clips scene. The scroll moves
 * the wall's own clip elements, never copies (`driveDeck` in `features/slot-pose.ts`): one clip, the best one, carries
 * the story from scene to scene while the other four tuck under it, as a function of the scene position `at`. A module
 * that composes its own scene names the box that clip stands on while the scene rests (`setPlace`), shows its layer
 * while `at` is within one scene of its own, fades its panels from `at` (`fadeTo` in `motion.ts`), and runs its script
 * only while `at` is exactly its own number (`useAt`).
 * Scene layers portal into `sceneOf(wall)` (the sticky centre column, `.hs__pin`) and lay out on `frameBoxOf(pin)`
 * (the frame's box), so they sit exactly in the frame; their root is a size container, and scenes size themselves in
 * `cqw` of the frame (about 600 px wide at 1440 and 800 px at 1920).
 *
 * `features/scene-kit.tsx` holds what Clean up and Publish share: `SceneLayer`, `useSceneBox` (the frame's box) and
 * `useInertWall`.
 */

import { type ComponentType, type CSSProperties, useEffect, useMemo, useState } from "react";
import { CaptionsPanel } from "./features/captions";
import { CleanupPanel } from "./features/cleanup";
import { ClipsPanel } from "./features/clips";
import { Icon, type IconName } from "./features/icons";
import { PublishPanel } from "./features/publish";
import { ReframePanel } from "./features/reframe";
import type { Signal } from "./motion";
import type { WallController } from "./wall";

export type FeaturePhase = "before" | "active" | "after";

export type FeatureContext = {
  wall: WallController | null;
  progress: Signal;
  /** Desktop: the scene position (0 Find … 4 Publish, fractions between scenes), set on every scroll. Blocks: absent. */
  at?: Signal;
  /** Desktop: this scene's demo progress, 0 to 1, following the scroll while the scene rests. Blocks: absent. */
  demo?: Signal;
  phase: FeaturePhase;
  mode: "scroll" | "tabs";
  motion: boolean;
  playing: boolean;
  /** What the typed bar should say for this step now (the scene's current state); null for the step's `action`. */
  say(text: string | null): void;
};

export type StageFacts = {
  presetCount: number;
};

export type FeatureModule = {
  id: string;
  /** The short name in the step's tag ("FIND" in "01 · FIND"). */
  tag: string;
  heading: string;
  body(facts: StageFacts): string;
  label: string;
  chips(facts: StageFacts): readonly string[];
  /** What the typed bar spells out while this step is current, until the scene says otherwise (`say`). */
  action: { icon: IconName; text: string };
  Panel: ComponentType<FeatureContext>;
};

/* The actions name the scenes' real values: the sample link, the Captions script's last pick (`captions.tsx` SCRIPT),
   the Reframe script's pick (`reframe.tsx` SCRIPT_PICK) and the first post Publish schedules (`publish-data.ts` PLAN). */
export const FEATURES: readonly FeatureModule[] = [
  {
    id: "clips",
    tag: "Find",
    heading: "Find the clips worth posting.",
    body: () => "Narriflow watches the whole video, pulls out the moments that stand on their own and scores each one.",
    label: "Sort by",
    chips: () => ["Virality", "Hook strength", "Duration", "Timeline order"],
    action: { icon: "link", text: "youtube.com/watch?v=sh112" },
    Panel: ClipsPanel,
  },
  {
    id: "captions",
    tag: "Caption",
    heading: "Caption them in your style.",
    body: ({ presetCount }) => `Pick from ${presetCount} styles, from clean subtitles to animated ones. Fix any word by typing over it.`,
    label: "Captions",
    chips: ({ presetCount }) => [`${presetCount} styles`, "Timed word by word", "Emojis", "Your fonts", "Your colours"],
    action: { icon: "captions", text: "Caption style: Lyrics" },
    Panel: CaptionsPanel,
  },
  {
    id: "reframe",
    tag: "Reframe",
    heading: "Reframe wide video for vertical.",
    body: () => "A wide recording becomes a vertical clip with the speaker kept in frame. Two people talking? Stack them.",
    label: "Formats",
    chips: () => ["9:16", "1:1", "4:5", "16:9", "Follows the speaker", "Stacked"],
    action: { icon: "crop", text: "Layout: Stacked, 9:16" },
    Panel: ReframePanel,
  },
  {
    id: "cleanup",
    tag: "Clean up",
    heading: "Cut the pauses and filler.",
    body: () => "Speech cleanup finds the dead air, the ums and the bad takes. Review them, apply once, and the clip gets shorter.",
    label: "Removes",
    chips: () => ["Pauses", "Filler words", "Bad takes"],
    action: { icon: "scissors", text: "Speech cleanup: pauses and filler words" },
    Panel: CleanupPanel,
  },
  {
    id: "publish",
    tag: "Publish",
    heading: "Schedule to every platform.",
    body: () => "Schedule clips to six platforms from one calendar. Drag a post to move it to another day.",
    label: "Posts to",
    chips: () => ["TikTok", "YouTube Shorts", "Instagram Reels", "Facebook Reels", "LinkedIn", "X"],
    action: { icon: "calendar", text: "Schedule: TikTok, Tue 9:00 AM" },
    Panel: PublishPanel,
  },
];

const tagOf = (index: number, feature: FeatureModule) => `${String(index + 1).padStart(2, "0")} · ${feature.tag}`;

/** The section's eyebrow and title (shared by both modes). */
export function FeaturesHeader({ id }: { id?: string }) {
  return (
    <header className="hs-head">
      <p className="hs-head__eyebrow">What it does</p>
      <h2 id={id} className="hs-head__title">
        From long video to posted clip.
      </h2>
    </header>
  );
}

/** A step's paragraph, label and chips (both modes). */
function StepCopy({ feature, facts }: { feature: FeatureModule; facts: StageFacts }) {
  return (
    <>
      <p className="hs-copy__body">{feature.body(facts)}</p>
      <p className="hs-copy__label">{feature.label}</p>
      <ul className="hs-copy__chips">
        {feature.chips(facts).map((chip) => (
          <li key={chip} className="hs-chip">
            {chip}
          </li>
        ))}
      </ul>
    </>
  );
}

export type StepBlocksProps = {
  facts: StageFacts;
  onSelect(index: number): void;
  blockRef(index: number, node: HTMLElement | null): void;
  titleRef(index: number, node: HTMLElement | null): void;
};

/**
 * The left column: five blocks in normal flow, each a screen tall, with the step's tag and heading (one button that
 * scrolls to the step). The paragraph and chips are here for screen readers; on screen they are in the right column.
 */
export function StepBlocks({ facts, onSelect, blockRef, titleRef }: StepBlocksProps) {
  return (
    <ol className="hs-steps">
      {FEATURES.map((feature, index) => (
        <li key={feature.id} ref={(node) => blockRef(index, node)} id={feature.id} className="hs-step">
          <div className="hs-step__group">
            <h3 className="hs-step__heading">
              <button type="button" className="hs-step__go" onClick={() => onSelect(index)}>
                <span className="hs-tag">{tagOf(index, feature)}</span>
                <span ref={(node) => titleRef(index, node)} className="hs-step__title">
                  {feature.heading}
                </span>
              </button>
            </h3>
            <div className="lp-sr">
              <StepCopy feature={feature} facts={facts} />
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

/**
 * The right column: every step's copy laid over the others. Each one's opacity and rise follow the scene position
 * (set by `features-section.tsx` on every scroll): the old one is gone before the new one starts to show. The copy is a visual
 * duplicate of what the left blocks carry for screen readers.
 */
export function StepInfo({ facts }: { facts: StageFacts }) {
  return (
    <div className="hs-aside">
      <div className="hs-infos" aria-hidden="true">
        {FEATURES.map((feature) => (
          <div key={feature.id} className="hs-info">
            <StepCopy feature={feature} facts={facts} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Milliseconds per character the bar types at, and the pause before it starts. */
const TYPE_MS = 22;
const TYPE_DELAY_MS = 80;

/** Characters `a` and `b` share from the start. */
function sharedStart(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

export type TypedBarProps = {
  step: number;
  /** The scene's own text for the step (its `say`), else the step's action. */
  text?: string | null;
  /** The step is current: (re)type its action. */
  live: boolean;
  /** Reduced motion or a paused page: the action shows complete, nothing types. */
  instant: boolean;
};

/**
 * The typed bar under the frame, in the page's link-field look: the step's icon, its text typing out with a caret,
 * and a round button that turns white once the text is complete. A new text keeps what it shares with the shown one
 * from the start and types the rest (from the first paint: the count belongs to the text it was typed for).
 * Decorative.
 */
export function TypedBar({ step, text: said, live, instant }: TypedBarProps) {
  const action = (FEATURES[step] ?? FEATURES[0])?.action ?? { icon: "link" as const, text: "" };
  const text = said ?? action.text;
  const [typed, setTyped] = useState({ text, count: instant ? text.length : 0 });
  const count = instant ? text.length : typed.text === text ? typed.count : Math.min(typed.count, sharedStart(typed.text, text));

  // biome-ignore lint/correctness/useExhaustiveDependencies: `count` is read once, where typing resumes
  useEffect(() => {
    if (instant) {
      setTyped({ text, count: text.length });
      return;
    }
    if (!live) return;
    let shown = count >= text.length ? 0 : count;
    setTyped({ text, count: shown });
    if (shown >= text.length) return;
    let timer = window.setTimeout(function next() {
      shown += 1;
      setTyped({ text, count: shown });
      if (shown < text.length) timer = window.setTimeout(next, TYPE_MS);
    }, TYPE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [text, live, instant]);

  const shown = text.slice(0, count);
  return (
    <div className="hs-bar" aria-hidden="true" data-complete={count >= text.length ? "" : undefined}>
      <Icon name={action.icon} size={18} className="hs-bar__icon" />
      <span className="hs-bar__text">
        {shown}
        <span className="hs-bar__caret lp-loop" />
      </span>
      <span className="hs-bar__go">
        <Icon name="arrowUp" size={18} strokeWidth={2} />
      </span>
    </div>
  );
}

export type ScenePanelsProps = {
  wall: WallController | null;
  active: number;
  /** False until the section is mostly in view and its wall has formed: every module is "before". */
  engaged: boolean;
  progress: readonly Signal[];
  /** The scene position, shared by every module. */
  at: Signal;
  /** Each module's demo progress. */
  demo: readonly Signal[];
  motion: boolean;
  playing: boolean;
  say(index: number, text: string | null): void;
};

/** One stable `say` per step. */
function useSayers(say: (index: number, text: string | null) => void) {
  return useMemo(() => FEATURES.map((_, index) => (text: string | null) => say(index, text)), [say]);
}

/** Desktop: every module's Panel, mounted for the whole section; each draws into the frame while active. */
export function ScenePanels({ wall, active, engaged, progress, at, demo, motion, playing, say }: ScenePanelsProps) {
  const sayers = useSayers(say);
  return (
    <>
      {FEATURES.map((feature, index) => {
        const phase: FeaturePhase = !engaged || index > active ? "before" : index < active ? "after" : "active";
        const { Panel } = feature;
        const signal = progress[index];
        const sayer = sayers[index];
        if (!signal || !sayer) return null;
        return <Panel key={feature.id} wall={wall} progress={signal} at={at} demo={demo[index]} phase={phase} mode="scroll" motion={motion} playing={playing} say={sayer} />;
      })}
    </>
  );
}

export type FeatureBlocksProps = {
  facts: StageFacts;
  phases: readonly FeaturePhase[];
  progress: readonly Signal[];
  /** Each block is in view (its bar types). */
  visible: readonly boolean[];
  motion: boolean;
  playing: boolean;
  said: readonly (string | null)[];
  say(index: number, text: string | null): void;
  blockRef(index: number, node: HTMLElement | null): void;
};

/** Under 900 px: each step is its tag, heading and copy, then its own frame with the bar under it. */
export function FeatureBlocks({ facts, phases, progress, visible, motion, playing, said, say, blockRef }: FeatureBlocksProps) {
  const sayers = useSayers(say);
  return (
    <div className="hs-blocks">
      {FEATURES.map((feature, index) => {
        const { Panel } = feature;
        const signal = progress[index];
        const sayer = sayers[index];
        if (!signal || !sayer) return null;
        return (
          <article
            key={feature.id}
            ref={(node) => blockRef(index, node)}
            id={feature.id}
            className="hs-block"
            aria-labelledby={`hs-block-${feature.id}`}
            style={{ "--hs-i": index } as CSSProperties}
          >
            <div className="hs-block__text">
              <span className="hs-tag">{tagOf(index, feature)}</span>
              <h3 id={`hs-block-${feature.id}`} className="hs-block__title">
                {feature.heading}
              </h3>
              <StepCopy feature={feature} facts={facts} />
            </div>
            <div className="hs-block__demo">
              <div className="hs-block__frame lk-frame" data-tone="indigo" data-feature={feature.id}>
                {/* biome-ignore lint/a11y/useSemanticElements: a named live-demo region, not a form fieldset */}
                <div className="hs-block__inner" role="group" aria-label={`${feature.heading} Live demo`}>
                  <Panel wall={null} progress={signal} phase={phases[index] ?? "before"} mode="tabs" motion={motion} playing={playing} say={sayer} />
                </div>
              </div>
              <TypedBar step={index} text={said[index]} live={visible[index] ?? false} instant={!playing} />
            </div>
          </article>
        );
      })}
    </div>
  );
}
