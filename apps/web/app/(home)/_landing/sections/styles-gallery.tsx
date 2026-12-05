"use client";

import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useInView, useReducedMotion } from "../demo/hooks";
import { usePageMotion } from "../demo/page-motion";
import "./styles-gallery.css";

export type GalleryTileView = {
  id: string;
  /** The style's display name, the tile's label. */
  name: string;
  width: number;
  height: number;
  alt: string;
  video: string;
  poster: string;
};

/** The plane's rows in DOM order: a filler edge row, the three main rows, a filler edge row. Speeds are px/s, the sign is the direction. */
const ROW_SPEEDS = [30, -34, 26, -42, 32];
/** Where each row starts in its loop, as a share of one set. */
const ROW_STARTS = [0.35, 0.12, 0.5, 0.3, 0.7];
/**
 * A row holds this many copies of its set, each placed on its own (see `place`). A copy only jumps while it is fully
 * outside the row, so a set must be at least as wide as the row over `COPIES - 1`.
 */
const COPIES = 4;
/** Page scroll speed (px/s) that gives the full boost, and the most the boost adds to the drift. */
const SCROLL_FULL = 1800;
const SCROLL_GAIN = 5;
/** Drag inertia decay, per second. */
const INERTIA = 3.2;

type RowState = { sets: HTMLElement[]; speed: number; offset: number; period: number };

/**
 * The Caption styles gallery: a tilted plane of burned-in clips in rows that drift sideways, glide faster
 * with the page's scroll and can be dragged. The whole thing is server-rendered posters; video elements
 * are attached only to tiles on screen, and the loop runs only while the section is in view, the page is
 * not paused and the tab is visible. Reduced motion leaves the posters still.
 */
export function StylesGallery({ rows, edges }: { rows: GalleryTileView[][]; edges: [GalleryTileView[], GalleryTileView[]] }) {
  const stage = useRef<HTMLDivElement>(null);
  const spot = useRef<HTMLDivElement>(null);
  const states = useRef<RowState[]>([]);
  const drag = useRef({ active: false, pending: 0, lastX: 0 });
  const reduced = useReducedMotion();
  const { paused } = usePageMotion();
  const inView = useInView(stage, "100px");
  const [tabHidden, setTabHidden] = useState(false);
  const running = inView && !paused && !reduced && !tabHidden;
  const videos = useRef<TileVideos | null>(null);
  const runningNow = useRef(running);
  runningNow.current = running;
  const plane = [edges[0], ...rows, edges[1]];

  useEffect(() => {
    const onVisibility = () => setTabHidden(document.hidden);
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // Loading: videos are attached to tiles near the viewport (and dropped far from it) for as long as the gallery is mounted,
  // whether or not it is running, so a gallery scrolled into view finds its videos already buffered under their posters.
  // Reduced motion leaves the posters alone.
  useEffect(() => {
    const root = stage.current;
    if (!root || reduced) return;
    const loader = new TileVideos(root);
    videos.current = loader;
    if (runningNow.current) loader.startPlayback();
    return () => {
      loader.destroy();
      videos.current = null;
    };
  }, [reduced]);

  // Playback: only while running, and only for tiles actually on screen.
  useEffect(() => {
    if (!running) return;
    videos.current?.startPlayback();
    return () => videos.current?.stopPlayback();
  }, [running]);

  // Rows: switched from the server's plain flow (posters in a line) to stacked copies that each carry their own
  // transform, measured now and on every resize, placed at the row's own starting point before the first paint.
  useLayoutEffect(() => {
    const root = stage.current;
    if (!root) return;
    root.setAttribute("data-live", "");
    const list = Array.from(root.querySelectorAll<HTMLElement>("[data-row]"), (row, index): RowState => ({
      sets: Array.from(row.querySelectorAll<HTMLElement>("[data-set]")),
      speed: ROW_SPEEDS[index] ?? 30,
      offset: 0,
      period: 0,
    }));
    states.current = list;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const index = list.findIndex((row) => row.sets[0] === entry.target);
        const state = list[index];
        if (!state) continue;
        const period = entry.borderBoxSize[0]?.inlineSize ?? entry.contentRect.width;
        if (period <= 0) {
          state.period = 0;
          continue;
        }
        if (state.period === 0) state.offset = period * (ROW_STARTS[index] ?? 0);
        state.period = period;
        place(state);
      }
    });
    for (const row of list) if (row.sets[0]) observer.observe(row.sets[0]);
    return () => {
      observer.disconnect();
      root.removeAttribute("data-live");
    };
  }, []);

  // The loop: drift, scroll boost, drag and inertia.
  useEffect(() => {
    const root = stage.current;
    if (!root || !running) return;
    let frame = 0;
    let last = performance.now();
    let lastScroll = window.scrollY;
    let boost = 0;
    let velocity = 0;
    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (dt > 0) {
        const scroll = window.scrollY;
        const target = Math.min(Math.abs(scroll - lastScroll) / dt / SCROLL_FULL, 1);
        lastScroll = scroll;
        boost += (target - boost) * (1 - Math.exp(-dt * (target > boost ? 10 : 2.5)));
        const pull = drag.current;
        let moved = 0;
        if (pull.active) {
          moved = pull.pending;
          pull.pending = 0;
          velocity += (moved / dt - velocity) * 0.35;
        } else {
          velocity *= Math.exp(-dt * INERTIA);
          moved = velocity * dt;
        }
        for (const row of states.current) {
          if (row.period === 0) continue;
          const drift = pull.active ? 0 : Math.sign(row.speed) * (Math.abs(row.speed) * (1 + boost * SCROLL_GAIN)) * dt;
          row.offset += drift + moved;
          place(row);
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [running]);

  const moveSpot = (x: number, y: number) => {
    const node = spot.current;
    if (!node) return;
    node.style.setProperty("--sg-x", `${x}px`);
    node.style.setProperty("--sg-y", `${y}px`);
  };
  const point = (event: React.PointerEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  return (
    <div
      ref={stage}
      className="sg"
      data-running={running ? "" : undefined}
      onPointerEnter={(event) => {
        if (event.pointerType === "touch" || !spot.current) return;
        const at = point(event);
        moveSpot(at.x, at.y);
        spot.current.dataset.on = "";
      }}
      onPointerLeave={() => {
        if (spot.current) delete spot.current.dataset.on;
      }}
      onPointerMove={(event) => {
        if (event.pointerType === "touch") return;
        const at = point(event);
        moveSpot(at.x, at.y);
        const pull = drag.current;
        if (pull.active) {
          pull.pending += event.clientX - pull.lastX;
          pull.lastX = event.clientX;
        }
      }}
      onPointerDown={(event) => {
        if (event.pointerType === "touch" || event.button !== 0 || !running) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { active: true, pending: 0, lastX: event.clientX };
        event.currentTarget.dataset.dragging = "";
      }}
      onPointerUp={(event) => {
        drag.current.active = false;
        delete event.currentTarget.dataset.dragging;
      }}
      onPointerCancel={(event) => {
        drag.current.active = false;
        delete event.currentTarget.dataset.dragging;
      }}
    >
      <div className="sg__plane">
        {plane.map((tiles, rowIndex) => {
          // The first and last rows are fillers: posters only, hidden from assistive technology, gone on phones.
          const edge = rowIndex === 0 || rowIndex === plane.length - 1;
          return (
            <div className="sg__row" data-row={rowIndex} data-edge={edge ? "" : undefined} aria-hidden={edge ? true : undefined} key={rowIndex}>
              <div className="sg__track">
                {Array.from({ length: COPIES }, (_, copy) => (
                  // Copies after the first only fill the loop: hidden from assistive technology with empty alt text.
                  <ul className="sg__set" data-set={copy} aria-hidden={copy > 0 ? true : undefined} key={copy}>
                    {tiles.map((tile) => (
                      <li key={tile.id}>
                        <figure
                          className="sg__tile"
                          data-video={edge ? undefined : tile.video}
                          style={{ "--sg-ratio": `${tile.width} / ${tile.height}` } as CSSProperties}
                        >
                          <img
                            className="sg__poster"
                            src={tile.poster}
                            alt={!edge && copy === 0 ? tile.alt : ""}
                            width={tile.width}
                            height={tile.height}
                            loading="lazy"
                            decoding="async"
                            draggable={false}
                          />
                          {edge ? null : <figcaption className="sg__label">{tile.name}</figcaption>}
                        </figure>
                      </li>
                    ))}
                  </ul>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className="sg__fade" aria-hidden="true" />
      <div className="sg__spot" ref={spot} aria-hidden="true" />
    </div>
  );
}

/** `x` brought into `[0, m)`. */
function mod(x: number, m: number): number {
  return ((x % m) + m) % m;
}

/**
 * Writes every copy's own transform from the row's one continuous offset. Copy `k` sits at
 * `mod(offset + k * period + period, COPIES * period) - period`, so it lives in `[-period, (COPIES - 1) * period)` and
 * only ever jumps from the right end of that range to the left end (or back) while it is wholly off the row on that side,
 * given a row narrower than `(COPIES - 1) * period`. A copy on screen keeps its element, its video and its time.
 */
function place(row: RowState): void {
  const { period } = row;
  const span = COPIES * period;
  row.sets.forEach((set, k) => {
    const x = mod(row.offset + (k + 1) * period, span) - period;
    set.style.transform = `translate3d(${x}px,0,0)`;
  });
}

/** Tiles this far outside the viewport (px) get a video loaded, and only tiles farther than `DETACH_MARGIN` lose it. */
const ATTACH_MARGIN = 600;
const DETACH_MARGIN = 1200;

/**
 * Loading and playing are separate, with separate lifetimes. From construction until `destroy`, a tile within
 * `ATTACH_MARGIN` of the viewport gets a muted looping `<video>` that buffers under its poster, and it is dropped only
 * beyond `DETACH_MARGIN`, so the band between keeps a loaded, paused video ready to play without a gap. Playback is
 * switched on and off by the caller (`startPlayback`, `stopPlayback`): while on, a video plays only while its tile is
 * actually on screen (an observer with no margin) and pauses the moment it leaves, so an offscreen tile never decodes.
 * The files are small and cached, so a re-attached tile starts at once under its poster.
 */
class TileVideos {
  private readonly attachObserver: IntersectionObserver;
  private readonly detachObserver: IntersectionObserver;
  private playObserver: IntersectionObserver | null = null;
  private readonly tiles: HTMLElement[];
  private readonly attached = new Map<Element, HTMLVideoElement>();
  private readonly onScreen = new Set<Element>();
  /** `disconnect()` does not drop entries already queued, so late callbacks check this and their observer. */
  private destroyed = false;

  constructor(root: HTMLElement) {
    this.tiles = Array.from(root.querySelectorAll<HTMLElement>("[data-video]"));
    this.attachObserver = new IntersectionObserver(
      (entries) => {
        if (this.destroyed) return;
        for (const entry of entries) if (entry.isIntersecting) this.attach(entry.target as HTMLElement);
      },
      { rootMargin: `${ATTACH_MARGIN}px` },
    );
    this.detachObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (!entry.isIntersecting) this.detach(entry.target);
      },
      { rootMargin: `${DETACH_MARGIN}px` },
    );
    for (const tile of this.tiles) {
      this.attachObserver.observe(tile);
      this.detachObserver.observe(tile);
    }
  }

  startPlayback(): void {
    if (this.playObserver || this.destroyed) return;
    this.playObserver = new IntersectionObserver((entries, observer) => {
      if (observer !== this.playObserver) return;
      for (const entry of entries) {
        if (entry.isIntersecting) this.onScreen.add(entry.target);
        else this.onScreen.delete(entry.target);
        this.sync(entry.target);
      }
    });
    for (const tile of this.tiles) this.playObserver.observe(tile);
  }

  stopPlayback(): void {
    this.playObserver?.disconnect();
    this.playObserver = null;
    this.onScreen.clear();
    for (const video of this.attached.values()) video.pause();
  }

  destroy(): void {
    this.destroyed = true;
    this.attachObserver.disconnect();
    this.detachObserver.disconnect();
    this.stopPlayback();
    for (const tile of [...this.attached.keys()]) this.detach(tile);
  }

  private attach(tile: HTMLElement): void {
    const url = tile.dataset.video;
    if (!url || this.destroyed || this.attached.has(tile)) return;
    const video = document.createElement("video");
    video.className = "sg__video";
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = "auto";
    video.disablePictureInPicture = true;
    video.setAttribute("aria-hidden", "true");
    video.tabIndex = -1;
    video.addEventListener("playing", () => video.setAttribute("data-ready", ""), { once: true });
    video.src = url;
    tile.insertBefore(video, tile.querySelector("figcaption"));
    this.attached.set(tile, video);
    this.sync(tile);
  }

  /** Plays the tile's video while the tile is on screen, pauses it otherwise. */
  private sync(tile: Element): void {
    const video = this.attached.get(tile);
    if (!video) return;
    if (this.onScreen.has(tile)) video.play().catch(() => {});
    else video.pause();
  }

  private detach(tile: Element): void {
    const video = this.attached.get(tile);
    if (!video) return;
    video.pause();
    video.removeAttribute("src");
    video.load();
    video.remove();
    this.attached.delete(tile);
  }
}
