import { z } from "zod";

/**
 * Picture effects: Transitions cover a seam, Animations run over a block of
 * the edited timeline. Every effect is single-stream (a pose and a cover on
 * the footage picture); the shared evaluator lives in
 * `@narriflow/composition-plan` (`picture-effects.ts`).
 */
export const TRANSITION_TYPES = [
  "flash-black",
  "flash-white",
  "slide-left",
  "slide-right",
  "slide-up",
  "slide-down",
  "push-in",
  "stretch",
  "wink",
  "blur",
  "light",
] as const;

export const ANIMATION_TYPES = [
  "cross-fade",
  "cross-zoom",
  "zoom-in",
  "zoom-out",
  "fade-in",
  "fade-out",
  "punch-in",
  "slow-push",
] as const;

/** The two styles Auto zoom can place. */
export const AUTO_ZOOM_STYLES = ["punch-in", "slow-push"] as const;

export const PICTURE_EFFECT_LIMITS = {
  seamTransitions: 128,
  animationBlocks: 40,
  transitionMinSec: 0.2,
  transitionMaxSec: 5,
  transitionDefaultSec: 0.5,
  seamSideMinSec: 1,
  autoLongSideMinSec: 5,
  /** Matching window between a stored Seam Key and a live seam. */
  seamKeyToleranceMs: 50,
  animationMinSec: 0.2,
  animationDefaultSec: 1,
} as const;

export type TransitionType = (typeof TRANSITION_TYPES)[number];
export type AnimationType = (typeof ANIMATION_TYPES)[number];
export type AutoZoomStyle = (typeof AUTO_ZOOM_STYLES)[number];

/** Float slack for `end - start >= min` and neighbour comparisons. */
const TIME_EPSILON_SEC = 1e-9;

export const seamTransitionSchema = z.strictObject({
  /** Seam Key: source ms of the first kept frame after the seam. */
  sourceMs: z.number().int().min(0).max(86_400_000),
  /** "none" opts this seam out of Auto transitions. */
  type: z.enum(["none", ...TRANSITION_TYPES]),
  durationSec: z
    .number()
    .finite()
    .min(PICTURE_EFFECT_LIMITS.transitionMinSec)
    .max(PICTURE_EFFECT_LIMITS.transitionMaxSec)
    .default(PICTURE_EFFECT_LIMITS.transitionDefaultSec),
});

export const studioTransitionsSchema = z
  .strictObject({
    auto: z.strictObject({
      enabled: z.boolean(),
      type: z.enum(TRANSITION_TYPES),
    }),
    seams: z.array(seamTransitionSchema).max(PICTURE_EFFECT_LIMITS.seamTransitions),
  })
  .superRefine((transitions, context) => {
    transitions.seams.forEach((seam, index) => {
      const previous = transitions.seams[index - 1];
      if (previous && seam.sourceMs <= previous.sourceMs) {
        context.addIssue({
          code: "custom",
          path: ["seams", index, "sourceMs"],
          message: "seam transitions must be in strictly increasing sourceMs order",
        });
      }
    });
  });

export const animationBlockSchema = z
  .strictObject({
    id: z.string().uuid(),
    type: z.enum(ANIMATION_TYPES),
    /** Base edited seconds. */
    startSec: z.number().finite().min(0),
    endSec: z.number().finite().min(0),
    /** Placed by Auto zoom and untouched since. */
    auto: z.boolean().default(false),
  })
  .superRefine((block, context) => {
    if (block.endSec - block.startSec < PICTURE_EFFECT_LIMITS.animationMinSec - TIME_EPSILON_SEC) {
      context.addIssue({
        code: "custom",
        path: ["endSec"],
        message: `an animation block must last at least ${PICTURE_EFFECT_LIMITS.animationMinSec} s`,
      });
    }
  });

export const studioAnimationsSchema = z
  .strictObject({
    autoZoom: z.strictObject({
      enabled: z.boolean(),
      style: z.enum(AUTO_ZOOM_STYLES),
    }),
    blocks: z.array(animationBlockSchema).max(PICTURE_EFFECT_LIMITS.animationBlocks),
  })
  .superRefine((animations, context) => {
    if (new Set(animations.blocks.map((block) => block.id)).size !== animations.blocks.length) {
      context.addIssue({ code: "custom", path: ["blocks"], message: "animation block ids must be unique" });
    }
    animations.blocks.forEach((block, index) => {
      const previous = animations.blocks[index - 1];
      if (previous && block.startSec < previous.endSec - TIME_EPSILON_SEC) {
        context.addIssue({
          code: "custom",
          path: ["blocks", index],
          message: "animation blocks must be in timeline order and cannot overlap",
        });
      }
    });
  });

export type SeamTransition = z.infer<typeof seamTransitionSchema>;
export type StudioTransitions = z.infer<typeof studioTransitionsSchema>;
export type AnimationBlock = z.infer<typeof animationBlockSchema>;
export type StudioAnimations = z.infer<typeof studioAnimationsSchema>;

export const defaultStudioTransitions = (): StudioTransitions => ({
  auto: { enabled: false, type: "flash-black" },
  seams: [],
});

export const defaultStudioAnimations = (): StudioAnimations => ({
  autoZoom: { enabled: false, style: "slow-push" },
  blocks: [],
});

export function studioTransitionsEqual(left: StudioTransitions, right: StudioTransitions): boolean {
  if (left === right) return true;
  return (
    left.auto.enabled === right.auto.enabled &&
    left.auto.type === right.auto.type &&
    left.seams.length === right.seams.length &&
    left.seams.every((seam, index) => {
      const other = right.seams[index]!;
      return seam.sourceMs === other.sourceMs && seam.type === other.type && seam.durationSec === other.durationSec;
    })
  );
}

export function studioAnimationsEqual(left: StudioAnimations, right: StudioAnimations): boolean {
  if (left === right) return true;
  return (
    left.autoZoom.enabled === right.autoZoom.enabled &&
    left.autoZoom.style === right.autoZoom.style &&
    left.blocks.length === right.blocks.length &&
    left.blocks.every((block, index) => {
      const other = right.blocks[index]!;
      return (
        block.id === other.id &&
        block.type === other.type &&
        block.startSec === other.startSec &&
        block.endSec === other.endSec &&
        block.auto === other.auto
      );
    })
  );
}
