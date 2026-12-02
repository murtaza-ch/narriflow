"use client";

import { FLIGHT, gsap, ramp, smooth } from "../motion";
import type { WallController } from "../wall";

/**
 * Moves the wall's own clip elements (never copies) to places in a feature's scene and back: the shared-element
 * motion of the composed scenes (Captions to Publish).
 *
 * A pose places a slot's centre at `ax, ay` (screen px) with weight `k` (0: at its home in the wall row, 1: at
 * `ax, ay`), resolved against the slot's live home each time it is written. `s` scales the slot about its centre,
 * `t r b l` inset its frame's clip-path (slot px, before scaling), `rl`/`rr` round its left and right corners (slot
 * px), `o` is its opacity. A posed slot carries `data-posed`.
 *
 * One clip carries the story, and the scroll moves it: `driveDeck` (below) places all five clips for a scene position,
 * as a pure function of that position and the live layout. Scenes only name the box the best clip stands on while they
 * rest (`setPlace`); nothing here runs on a timer.
 */
type Pose = { ax: number; ay: number; k: number; s: number; t: number; r: number; b: number; l: number; rl: number; rr: number; o: number };

export type Rect = { left: number; top: number; width: number; height: number };

/** The wall's clip-card corner radius. */
const SLOT_RADIUS = 16;

const HOME: Omit<Pose, "ax" | "ay"> = { k: 0, s: 1, t: 0, r: 0, b: 0, l: 0, rl: SLOT_RADIUS, rr: SLOT_RADIUS, o: 1 };

let rowCache: { stamp: number; row: HTMLElement; box: DOMRect } | null = null;
/** Bumped by every `driveDeck`. */
let rowStamp = 0;
function rowBox(row: HTMLElement): DOMRect {
  if (!rowCache || rowCache.stamp !== rowStamp || rowCache.row !== row) rowCache = { stamp: rowStamp, row, box: row.getBoundingClientRect() };
  return rowCache.box;
}

/** The wall row a slot sits in. */
function rowOf(el: HTMLElement): HTMLElement {
  return el.parentElement ?? el;
}

/** The slot's home centre (screen px) and the row's scale. */
function homeOf(el: HTMLElement) {
  const row = rowOf(el);
  const box = rowBox(row);
  const unit = box.width / row.offsetWidth || 1;
  return {
    unit,
    x: box.left + (el.offsetLeft - row.scrollLeft + el.offsetWidth / 2) * unit,
    y: box.top + (el.offsetTop + el.offsetHeight / 2) * unit,
  };
}

function write(el: HTMLElement, pose: Pose, home: ReturnType<typeof homeOf>) {
  const x = (pose.k * (pose.ax - home.x)) / home.unit;
  const y = (pose.k * (pose.ay - home.y)) / home.unit;
  el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${pose.s.toFixed(4)})`;
  el.style.opacity = pose.o >= 0.999 ? "" : Math.max(0, pose.o).toFixed(3);
  const frame = el.querySelector<HTMLElement>(".hw__frame");
  if (frame) {
    const px = (value: number) => `${Math.max(0, value).toFixed(2)}px`;
    frame.style.clipPath = `inset(${px(pose.t)} ${px(pose.r)} ${px(pose.b)} ${px(pose.l)} round ${px(pose.rl)} ${px(pose.rr)} ${px(pose.rr)} ${px(pose.rl)})`;
  }
}

/** Clears the slot's styles: it is the wall's again. */
function releaseSlot(el: HTMLElement) {
  delete el.dataset.posed;
  el.style.transform = "";
  el.style.opacity = "";
  el.style.zIndex = "";
  const frame = el.querySelector<HTMLElement>(".hw__frame");
  if (frame) frame.style.clipPath = "";
}

/** The clip that carries the story: the highest-scored one (index into `wall.clips`). */
export function bestClipIndex(wall: WallController): number {
  let best = 0;
  wall.clips.forEach((entry, index) => {
    if (entry.clip.score > (wall.clips[best]?.clip.score ?? 0)) best = index;
  });
  return best;
}

/**
 * The pose that shows slot `el` exactly over `target` (screen px): scaled to cover it, its frame inset to its shape,
 * corners `radius` (screen px, left and right) at that scale.
 */
function poseOver(el: HTMLElement, target: Rect, radius: { l: number; r: number }, o = 1): Pose {
  const { unit } = homeOf(el);
  const w0 = el.offsetWidth;
  const h0 = el.offsetHeight;
  const s = Math.max(target.width / (w0 * unit), target.height / (h0 * unit));
  const ix = Math.max(0, (w0 - target.width / (unit * s)) / 2);
  const iy = Math.max(0, (h0 - target.height / (unit * s)) / 2);
  return {
    ax: target.left + target.width / 2,
    ay: target.top + target.height / 2,
    k: 1,
    s,
    t: iy,
    b: iy,
    l: ix,
    r: ix,
    rl: radius.l / (unit * s),
    rr: radius.r / (unit * s),
    o,
  };
}

/** Screen rect of an element. */
export function rectOf(el: Element): Rect {
  const box = el.getBoundingClientRect();
  return { left: box.left, top: box.top, width: box.width, height: box.height };
}

/** The pinned scene element that feature layers portal into. */
export function sceneOf(wall: WallController | null): HTMLElement | null {
  return wall?.root.closest<HTMLElement>(".hs__pin") ?? null;
}

/* ---------- The deck follows the scroll ---------- */

/** The box the best clip stands on while a composed scene rests, and its corner radius there (screen px). */
export type Place = { el(): Element | null; radius: number };

const places = new Map<number, Place>();
/** Clips already hidden under the best one (not written again until they show). */
const tucked = new WeakSet<HTMLElement>();
let lastDrive: { wall: WallController; x: number } | null = null;
let parkedKey = "";

/**
 * Where in the change into Reframe the best clip gives way to the result, and where in the change out of it the clip
 * comes back over it. Cuts, not fades: the result is the same shot at the same second under the clip (reframe.tsx keeps
 * the two videos in step), and a fade between two videos a frame apart would show both.
 */
export const GIVE_WAY = [0.9, 0.9] as const;
export const COME_BACK = [0.1, 0.1] as const;
/**
 * The change into Publish on a fresh queue: from the first point the best clip is held still (parked) while its own
 * card, carrying that same frame, fades in over it (publish.tsx `fan`); at the second the clip, now covered, is gone.
 */
export const TO_QUEUE = [0.08, 0.22] as const;
/** The part of the change into Publish in which the best clip, arrived on its own post in the calendar, gives way to it. */
export const TO_POST = [0.92, 0.98] as const;
/** The part of the change out of Find in which the four other clips fade. */
const TUCK = [0.06, 0.4] as const;

/**
 * A composed scene (1 Caption, 2 Reframe, 3 Clean up) names the box the best clip stands on while the scene rests;
 * Publish (4) names the clip's own post once that post stands in the calendar. The deck is placed again at once, so a
 * scene that mounts late, or whose box has moved, takes the clip without a scroll.
 */
export function setPlace(scene: number, place: Place | null) {
  if (place) places.set(scene, place);
  else places.delete(scene);
  if (lastDrive) driveDeck(lastDrive.wall, lastDrive.x);
}

/** Screen rect of scene's place for the best clip, if the scene has mounted. */
export function placeRect(scene: number): Rect | null {
  const box = places.get(scene)?.el();
  if (!box) return null;
  const rect = rectOf(box);
  return rect.width > 0 ? rect : null;
}

function placePose(el: HTMLElement, scene: number): Pose | null {
  const rect = placeRect(scene);
  const radius = places.get(scene)?.radius ?? SLOT_RADIUS;
  return rect ? poseOver(el, rect, { l: radius, r: radius }) : null;
}

const MIXED = ["ax", "ay", "k", "s", "t", "r", "b", "l", "rl", "rr"] as const;

function mix(a: Pose, b: Pose, e: number, o: number): Pose {
  const pose = { ...a, o };
  for (const key of MIXED) pose[key] = a[key] + (b[key] - a[key]) * e;
  return pose;
}

function place(el: HTMLElement, pose: Pose, z: string, home: ReturnType<typeof homeOf>) {
  if (!("posed" in el.dataset)) el.dataset.posed = "";
  if (el.style.zIndex !== z) el.style.zIndex = z;
  write(el, pose, home);
}

/**
 * Places the five clips for scene position `x` (0 Find … 4 Publish, fractions between scenes): a pure function of `x`
 * and the live layout, called on every scroll and resize, so the clips follow the scroll in both directions and need no
 * timers, owners or resize handling.
 *
 * - 0: every clip is the wall's (all styles cleared).
 * - 0 → 1: the best clip grows from its slot into Caption's preview; the other four slide under it and fade.
 * - 1 → 2: it crosses to Reframe's result and gives way to it over `GIVE_WAY` (the scene shows its result under it).
 * - 2 → 3: it comes back over the result (`COME_BACK`) and crosses to Clean up's clip box.
 * - 3 → 4: it stays there, held still, while its own card fades in over it and the queue fans out (`TO_QUEUE`); or, when its own
 *   post already stands in the calendar (Publish has a place), it travels to that post and gives way to it (`TO_POST`).
 *
 * A scene that has not mounted yet has no place: the deck stays as it is until `setPlace` runs.
 */
export function driveDeck(wall: WallController, x: number) {
  lastDrive = { wall, x };
  rowStamp++;
  const heroIndex = bestClipIndex(wall);
  const hero = wall.clips[heroIndex];
  if (!hero) return;
  if (x <= 0) {
    for (const entry of wall.clips) {
      tucked.delete(entry.el);
      if ("posed" in entry.el.dataset) releaseSlot(entry.el);
    }
    if (parkedKey !== "") {
      parkedKey = "";
      wall.setParked([]);
    }
    return;
  }
  const seg = Math.min(3, Math.floor(x));
  const p = Math.min(1, x - seg);
  // Every read first (the places, each slot's home), then every write, so the layout is measured once per scroll.
  const from = seg === 0 ? null : placePose(hero.el, seg);
  const post = seg === 3 ? placePose(hero.el, 4) : null;
  const to = seg === 3 ? (post ?? from) : placePose(hero.el, seg + 1);
  if (!to || (seg > 0 && !from)) return;
  const homes = wall.clips.map((entry) => homeOf(entry.el));
  const heroHome = homes[heroIndex];
  if (!heroHome) return;
  // A reorder slide still running in the row ends where it was going: the poses own the transforms from here.
  for (const entry of wall.clips) {
    if (!gsap.isTweening(entry.el)) continue;
    gsap.killTweensOf(entry.el);
    gsap.set(entry.el, { clearProps: "transform,zIndex" });
  }
  const flight = seg === 3 && !post ? undefined : FLIGHT[seg];
  const e = flight ? smooth(ramp(p, flight[0], flight[1])) : 1;
  let pose: Pose;
  if (seg === 0) pose = mix({ ...HOME, ax: to.ax, ay: to.ay }, to, e, 1);
  else if (seg === 1) pose = mix(from as Pose, to, e, 1 - ramp(p, GIVE_WAY[0], GIVE_WAY[1]));
  else if (seg === 2) pose = mix(from as Pose, to, e, ramp(p, COME_BACK[0], COME_BACK[1]));
  else if (post) pose = mix(from as Pose, post, e, 1 - ramp(p, TO_POST[0], TO_POST[1]));
  else pose = { ...to, o: p < TO_QUEUE[1] ? 1 : 0 };
  place(hero.el, pose, "3", heroHome);
  // The other four: under the best clip's middle at their own size, gone early in the first change.
  const under: Pose = seg === 0 ? { ...HOME, ax: to.ax, ay: to.ay, k: e, o: 1 - ramp(p, TUCK[0], TUCK[1]) } : { ...HOME, ax: pose.ax, ay: pose.ay, k: 1, o: 0 };
  // Once they are gone they are written a last time and left alone.
  const gone = under.o <= 0.001;
  wall.clips.forEach((entry, i) => {
    const home = homes[i];
    if (entry.index === heroIndex || !home) return;
    if (gone && tucked.has(entry.el)) return;
    place(entry.el, under, "2", home);
    if (gone) tucked.add(entry.el);
    else tucked.delete(entry.el);
  });
  // Clips nobody can see pause and leave the tab order. The best clip keeps playing under Reframe's result (which
  // keeps the two in step for the hand-over back); it is parked only once Publish has taken over.
  const othersGone = gone;
  const heroGone = seg === 3 && (post ? pose.o <= 0.001 : p >= TO_QUEUE[0]);
  const key = `${othersGone}:${heroGone}`;
  if (key !== parkedKey) {
    parkedKey = key;
    wall.setParked(wall.clips.filter((entry) => (entry.index === heroIndex ? heroGone : othersGone)).map((entry) => entry.index));
  }
}
