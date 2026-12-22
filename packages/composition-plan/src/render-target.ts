import type {
  ClipCompositionPlan,
  CompositionLayer,
  CompositionRect,
  CompositionTargetPlan,
  CompositionVisualLayer,
} from "./clip-composition-plan";
import type { CompositionMotionPlan, CompositionMotionState } from "./motion-plan";

/** 4K is exactly twice the 1080-class plan canvas, so every even pixel value stays even and tiles still meet. */
const RENDER_SCALE_4K = 2;

/** Rendered pixels per plan-canvas pixel: 2 for a target delivered in 4K, 1 for every other. (720p is a trailing downscale.) */
export function compositionRenderScale(target: Pick<CompositionTargetPlan, "visualLayers">): 1 | 2 {
  return target.visualLayers.some((layer) => layer.kind === "output-treatment" && layer.resolution === "4k")
    ? RENDER_SCALE_4K
    : 1;
}

const px = (value: number) => value * RENDER_SCALE_4K;

function size<T extends { readonly width: number; readonly height: number }>(value: T): T {
  return { ...value, width: px(value.width), height: px(value.height) };
}

function rect<T extends CompositionRect>(value: T): T {
  return { ...size(value), x: px(value.x), y: px(value.y) };
}

function motionState(state: CompositionMotionState): CompositionMotionState {
  return {
    ...state,
    transform: {
      ...state.transform,
      translateX: px(state.transform.translateX),
      translateY: px(state.transform.translateY),
    },
    crop: rect(state.crop),
    clip: rect(state.clip),
  };
}

function motion(plan: CompositionMotionPlan): CompositionMotionPlan {
  const window = (value: CompositionMotionPlan["entrance"]) =>
    value && { ...value, from: motionState(value.from), to: motionState(value.to) };
  return {
    ...plan,
    restingState: motionState(plan.restingState),
    entrance: window(plan.entrance),
    exit: window(plan.exit),
  };
}

function sceneLayer(layer: CompositionLayer): CompositionLayer {
  const destination = rect(layer.destination);
  switch (layer.kind) {
    case "source-video":
      // `sourceCrop` and its track are source pixels: the footage is scaled once, from the source to its tile.
      return {
        ...layer,
        destination,
        ...(layer.mask ? { mask: { ...layer.mask, radiusPx: px(layer.mask.radiusPx) } } : {}),
      };
    case "background":
      return {
        ...layer,
        destination,
        fill: layer.fill.kind === "blur" ? { ...layer.fill, sigmaPx: px(layer.fill.sigmaPx) } : layer.fill,
      };
    case "inserted-scene":
      return {
        ...layer,
        destination,
        motion: layer.motion && motion(layer.motion),
        textRender: layer.textRender && {
          ...layer.textRender,
          fontSizePx: px(layer.textRender.fontSizePx),
          lineHeightPx: px(layer.textRender.lineHeightPx),
          maxWidthPx: px(layer.textRender.maxWidthPx),
        },
      };
    case "broll-video":
    case "broll-image":
    case "audiogram":
      return { ...layer, destination };
    default:
      return layer satisfies never;
  }
}

function visualLayer(layer: CompositionVisualLayer): CompositionVisualLayer {
  const destination = rect(layer.destination);
  switch (layer.kind) {
    case "media-overlay":
      // `source` and `crop` are the file's own pixels.
      return {
        ...layer,
        destination,
        geometry: { ...layer.geometry, size: size(layer.geometry.size), box: rect(layer.geometry.box) },
      };
    case "logo":
      return {
        ...layer,
        destination,
        widthPx: px(layer.widthPx),
        margin: { xPx: px(layer.margin.xPx), yPx: px(layer.margin.yPx) },
      };
    // Captions, Text Layers and Motion Graphics are ASS scripts, written from the plan and scaled by libass. Picture
    // effects are fractions of the canvas. A watermark is placed in delivered pixels.
    case "caption":
    case "text":
    case "motion_graphic":
    case "picture_effects":
    case "picture_covers":
    case "output-treatment":
      return { ...layer, destination };
    default:
      return layer satisfies never;
  }
}

/**
 * The target the FFmpeg graph is compiled from: for 4K, the planned target with every canvas pixel doubled; otherwise
 * the target itself. ASS scripts are always written from the planned target.
 */
export function compositionRenderTarget(target: CompositionTargetPlan): CompositionTargetPlan {
  if (compositionRenderScale(target) === 1 || target.planCanvas) return target;
  return {
    ...target,
    canvas: size(target.canvas),
    planCanvas: { width: target.canvas.width, height: target.canvas.height },
    scenes: target.scenes.map((scene) => ({ ...scene, layers: scene.layers.map(sceneLayer) })),
    visualLayers: target.visualLayers.map(visualLayer),
  };
}

/** The plan the FFmpeg graph is compiled from (`compositionRenderTarget` on every target). */
export function compositionRenderPlan(plan: ClipCompositionPlan): ClipCompositionPlan {
  return { ...plan, targets: plan.targets.map(compositionRenderTarget) };
}
