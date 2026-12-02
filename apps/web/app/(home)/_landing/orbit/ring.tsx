"use client";

import { type CSSProperties, type DragEvent, memo, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ProductCaptionLazy } from "../caption/lazy";
import { CaptionGuard } from "../hero/caption-guard";
import { cardSize, cubicInOut, depthScale, hoverLimit, IDLE_SPEED, labelGap, labelOpacity, type RingLayout } from "./geometry";
import { ORBIT_CAPTION_LOOP_MS, type OrbitCard } from "./orbit-data";

export type RingProps = {
  cards: readonly OrbitCard[];
  layout: RingLayout | null;
  /** Prefers reduced motion: a still, fully formed ring, posters only. */
  reduced: boolean;
  /** The page's pause control is on. */
  paused: boolean;
  /** Where source cards lead (sign-up, or upload when signed in). */
  sourceHref: string;
};

const TAU = Math.PI * 2;
const HOVER_MS = 340;
const ENTRANCE_STEP = 0.014;
/** Drag: 1 radian per this many radiusX of horizontal pointer travel. */
const DRAG_RADII = 1.2;
const DRAG_SLOP = 6;
/** Media plays where cos(angle) is above this (within about ±78° of the front centre): about 7 of 17 cards. */
const PLAY_FROM = 0.2;

type Drag = {
  id: number;
  type: string;
  x0: number;
  y0: number;
  lastX: number;
  lastT: number;
  active: boolean;
};

/** Per-card values the frame loop last wrote, so unchanged styles are not written again. */
type Written = { transform: string; opacity: string; filter: string; z: string; label: string; labelT: string; chip: string; chipT: string; cap: string };

const blankWritten = (): Written => ({ transform: "", opacity: "", filter: "", z: "", label: "", labelT: "", chip: "", chipT: "", cap: "" });

/**
 * The ring of cards around the headline (Melius's orbit): two joined half-ellipses, perspective scale, rear cards
 * faded, blurred and desaturated, one requestAnimationFrame loop writing transform, opacity, filter and z-index per
 * card with no layout reads. Hover or focus slows it to a stop and enlarges the card with its "See how it works" chip;
 * dragging spins it with inertia. Videos load when a card first reaches the front half and play only there.
 */
export function Ring({ cards, layout, reduced, paused, sourceHref }: RingProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const cardEls = useRef<(HTMLAnchorElement | null)[]>([]);
  const labelEls = useRef<(HTMLSpanElement | null)[]>([]);
  const chipEls = useRef<(HTMLSpanElement | null)[]>([]);
  const capEls = useRef<(HTMLSpanElement | null)[]>([]);
  const videoEls = useRef<(HTMLVideoElement | null)[]>([]);
  const posterDone = useRef<boolean[]>(cards.map(() => false));

  // Which clips have reached the front (captions mounted) and which are there now (captions running).
  const [armed, setArmed] = useState<readonly boolean[]>(() => cards.map(() => false));
  const [front, setFront] = useState<readonly boolean[]>(() => cards.map(() => false));
  const [inView, setInView] = useState(true);

  const props = useRef({ layout, reduced, paused, inView });
  props.current = { layout, reduced, paused, inView };

  // The loop's state lives here, outside React.
  const st = useRef({
    phase: 0,
    v: 0,
    entrance: 0,
    started: false,
    last: 0,
    frame: 0,
    running: false,
    hover: -1,
    selected: -1,
    hoverP: cards.map(() => 0),
    wantPlay: cards.map(() => false),
    srcSet: cards.map(() => false),
    front: cards.map(() => false),
    armed: cards.map(() => false),
    written: cards.map(blankWritten),
    tabbable: cards.map(() => true),
    chipW: cards.map(() => 0),
    dragging: false,
    dragV: 0,
    suppressClick: false,
    pointerType: "mouse",
    visible: true,
  });

  const wakeRef = useRef<() => void>(() => {});

  /** The cards in the current layout (phone keeps 10) and each one's ring slot. */
  const activeSlots = useCallback((): { index: number; slot: number }[] => {
    const phone = props.current.layout?.phone ?? false;
    const out: { index: number; slot: number }[] = [];
    cards.forEach((card, index) => {
      if (!phone || card.onPhones) out.push({ index, slot: out.length });
    });
    return out;
  }, [cards]);

  /** Plays or pauses each video to match `wantPlay`, given whether anything may play at all. */
  const syncMedia = useCallback(() => {
    const s = st.current;
    const { reduced: still, paused: stopped, inView: seen, layout: lay } = props.current;
    const slots = activeSlots();
    const ready = slots.every(({ index }) => posterDone.current[index]);
    const allow = !still && !stopped && seen && s.visible && ready && lay !== null;
    const active = new Set(slots.map(({ index }) => index));
    cards.forEach((card, index) => {
      const video = videoEls.current[index];
      const want = allow && active.has(index) && (s.front[index] || s.hover === index);
      if (!video) return;
      if (want && !s.srcSet[index]) {
        video.src = card.video;
        s.srcSet[index] = true;
      }
      if (want && video.paused) void video.play().catch(() => {});
      else if (!want && !video.paused) video.pause();
      s.wantPlay[index] = want;
    });
  }, [cards, activeSlots]);

  // The frame loop.
  useEffect(() => {
    const s = st.current;

    const frame = (now: number) => {
      s.frame = 0;
      const lay = props.current.layout;
      if (!lay || !s.running) return;
      const dt = s.last ? Math.min(64, now - s.last) : 16;
      s.last = now;
      const still = props.current.reduced;
      const k = dt / 16;

      // Speed: idle drift, relaxing to a stop on hover (and while paused or under reduced motion).
      if (!s.dragging) {
        const stopped = s.hover >= 0 || props.current.paused || still;
        const target = stopped ? 0 : IDLE_SPEED;
        const keep = s.hover >= 0 ? 0.88 : 0.975;
        s.v += (target - s.v) * (1 - keep ** k);
        if (still && !s.dragging && s.hover < 0 && Math.abs(s.v) < 1e-4) s.v = 0;
        s.phase += s.v * k;
      }
      if (s.entrance < 1) s.entrance = Math.min(1, s.entrance + ENTRANCE_STEP * k);
      const unfold = 1 - (1 - s.entrance) ** 3;
      const extra = 1.2 * (1 - unfold);
      const rx = lay.radiusX;
      const rxNow = rx * (0.35 + 0.65 * unfold);
      const S = lay.frontScale;
      const slots = activeSlots();
      const count = slots.length;
      let frontChanged = false;
      let animating = s.entrance < 1 || s.dragging || Math.abs(s.v) > 1e-6;

      for (const { index, slot } of slots) {
        const el = cardEls.current[index];
        const card = cards[index];
        if (!el || !card) continue;
        // Hover progress, 340 ms each way (immediate under reduced motion).
        const target = s.hover === index ? 1 : 0;
        let hp = s.hoverP[index] ?? 0;
        if (hp !== target) {
          hp = still ? target : target > hp ? Math.min(1, hp + dt / HOVER_MS) : Math.max(0, hp - dt / HOVER_MS);
          s.hoverP[index] = hp;
          animating = true;
        }
        const h = cubicInOut(hp);

        const theta = s.phase + extra + (slot * TAU) / count;
        const c = Math.cos(theta);
        const x = rxNow * Math.sin(theta);
        const y = c * (c > 0 ? lay.radiusFront : lay.radiusBack) * unfold;
        const depth = (c + 1) / 2;
        const scale = depthScale(lay.depthRadius, c);
        let opacity = 0.35 + 0.65 * depth;
        let blur = c > 0 ? 0 : (1 - depth) * 2.2;
        let sat = c > 0 ? 1 : 0.6 + 0.4 * depth;
        let z = c > 0 ? 150 + Math.round(40 * c) : 10 + Math.round(40 * depth);
        let m = 1;
        if (h > 0) {
          const size = cardSize(card.kind, lay.base);
          const max = hoverLimit(lay, lay.ox + x, lay.oy + y, size.w * scale, size.h * scale, labelGap(lay.k) * scale, c > 0);
          m = 1 + (max - 1) * h;
          opacity += (1 - opacity) * h;
          blur *= 1 - h;
          sat += (1 - sat) * h;
          z = 300;
        }
        opacity *= unfold;
        const labelO = Math.max(labelOpacity(c), h);

        const w = s.written[index] ?? blankWritten();
        s.written[index] = w;
        const transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) scale(${((scale * m) / S).toFixed(4)})`;
        if (transform !== w.transform) el.style.transform = w.transform = transform;
        const op = opacity.toFixed(3);
        if (op !== w.opacity) el.style.opacity = w.opacity = op;
        const filter = blur < 0.05 && sat > 0.995 ? "none" : `blur(${blur.toFixed(1)}px) saturate(${sat.toFixed(2)})`;
        if (filter !== w.filter) el.style.filter = w.filter = filter;
        const zi = String(z);
        if (zi !== w.z) el.style.zIndex = w.z = zi;

        const label = labelEls.current[index];
        const lo = labelO.toFixed(3);
        if (label && lo !== w.label) label.style.opacity = w.label = lo;
        const lt = m === 1 ? "none" : `scale(${(1 / m).toFixed(4)})`;
        if (label && lt !== w.labelT) label.style.transform = w.labelT = lt;
        const chip = chipEls.current[index];
        const co = h.toFixed(3);
        if (chip && co !== w.chip) chip.style.opacity = w.chip = co;
        // Constant screen size, but never wider than the card (small rear cards): its width is read once, on first hover.
        let chipScale = S / (scale * m);
        if (chip && h > 0) {
          if (!s.chipW[index]) s.chipW[index] = chip.offsetWidth;
          const room = ((cardSize(card.kind, lay.base).w * scale * m - 16) / (s.chipW[index] || 1)) * (S / (scale * m));
          chipScale = Math.min(chipScale, room);
        }
        const ct = `translateX(-50%) scale(${chipScale.toFixed(4)})`;
        if (chip && h > 0 && ct !== w.chipT) chip.style.transform = w.chipT = ct;
        const cap = capEls.current[index];
        if (cap && lo !== w.cap) cap.style.opacity = w.cap = lo;

        // Videos and captions run on the front of the ring (about seven cards), once it has unfolded, so the entrance's
        // sweep loads nothing it leaves behind. Elsewhere they hold their frame.
        const isFront = c > PLAY_FROM && s.entrance >= 1;
        if (isFront !== s.front[index]) {
          s.front[index] = isFront;
          frontChanged = true;
          if (isFront) s.armed[index] = true;
        }
        const tabbable = c > 0;
        if (tabbable !== s.tabbable[index]) {
          s.tabbable[index] = tabbable;
          el.tabIndex = tabbable ? 0 : -1;
        }
      }

      if (frontChanged) {
        syncMedia();
        setFront([...s.front]);
        setArmed((prior) => (prior.every((value, i) => value === s.armed[i]) ? prior : [...s.armed]));
      }
      const idle = !props.current.paused && !still;
      if (animating || idle) s.frame = requestAnimationFrame(frame);
      else s.running = false;
    };

    wakeRef.current = () => {
      const { layout: lay, inView: seen } = props.current;
      if (!lay || !seen || !s.visible) {
        s.running = false;
        cancelAnimationFrame(s.frame);
        s.frame = 0;
        return;
      }
      if (!s.started) {
        s.started = true;
        s.entrance = lay.phone || props.current.reduced ? 1 : 0;
      }
      if (!s.running) {
        s.running = true;
        s.last = 0;
      }
      if (!s.frame) s.frame = requestAnimationFrame(frame);
    };

    const visibility = () => {
      s.visible = document.visibilityState === "visible";
      syncMedia();
      wakeRef.current();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      cancelAnimationFrame(s.frame);
      s.frame = 0;
      s.running = false;
    };
  }, [cards, activeSlots, syncMedia]);

  // Out of view: the loop stops and every video pauses.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new IntersectionObserver((entries) => setInView(entries[0]?.isIntersecting ?? true));
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  // Any change to what may run: resync videos and restart the loop.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these props are read through `props`; listing them re-runs the sync when they change.
  useEffect(() => {
    syncMedia();
    wakeRef.current();
  }, [layout, reduced, paused, inView, syncMedia]);

  // Drag to spin; a drag of more than 6 px suppresses the click. On touch, vertical movement stays a page scroll.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const s = st.current;
    let drag: Drag | null = null;

    const down = (event: PointerEvent) => {
      s.pointerType = event.pointerType;
      s.suppressClick = false;
      if (event.button !== 0) return;
      drag = { id: event.pointerId, type: event.pointerType, x0: event.clientX, y0: event.clientY, lastX: event.clientX, lastT: event.timeStamp, active: false };
    };
    const move = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      const total = event.clientX - drag.x0;
      const dy = event.clientY - drag.y0;
      if (!drag.active) {
        if (drag.type !== "mouse" && Math.abs(dy) > DRAG_SLOP && Math.abs(dy) >= Math.abs(total)) {
          drag = null;
          return;
        }
        if (Math.abs(total) <= DRAG_SLOP || (drag.type !== "mouse" && Math.abs(total) <= Math.abs(dy))) return;
        drag.active = true;
        s.dragging = true;
        s.suppressClick = true;
        s.hover = -1;
        s.dragV = 0;
        root.setPointerCapture(drag.id);
        root.dataset.dragging = "";
        wakeRef.current();
      }
      const lay = props.current.layout;
      if (!lay) return;
      const dPhase = (event.clientX - drag.lastX) / (DRAG_RADII * lay.radiusX);
      const dt = event.timeStamp - drag.lastT;
      s.phase += dPhase;
      if (dt > 0) s.dragV = 0.6 * (dPhase / (dt / 16)) + 0.4 * s.dragV;
      drag.lastX = event.clientX;
      drag.lastT = event.timeStamp;
    };
    const up = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      if (drag.active) {
        const stale = event.timeStamp - drag.lastT > 80;
        s.v = props.current.reduced || stale ? 0 : Math.max(-0.08, Math.min(0.08, s.dragV));
        s.dragging = false;
        delete root.dataset.dragging;
        if (root.hasPointerCapture(drag.id)) root.releasePointerCapture(drag.id);
        wakeRef.current();
      }
      drag = null;
    };
    const click = (event: MouseEvent) => {
      if (!s.suppressClick) return;
      event.preventDefault();
      event.stopPropagation();
      s.suppressClick = false;
    };
    // A tap outside the cards clears a touch selection.
    const outside = (event: PointerEvent) => {
      if (s.selected < 0) return;
      if (event.target instanceof Element && event.target.closest(".o-card")) return;
      s.selected = -1;
      s.hover = -1;
      wakeRef.current();
    };

    root.addEventListener("pointerdown", down);
    root.addEventListener("pointermove", move);
    root.addEventListener("pointerup", up);
    root.addEventListener("pointercancel", up);
    root.addEventListener("click", click, true);
    document.addEventListener("pointerdown", outside);
    return () => {
      root.removeEventListener("pointerdown", down);
      root.removeEventListener("pointermove", move);
      root.removeEventListener("pointerup", up);
      root.removeEventListener("pointercancel", up);
      root.removeEventListener("click", click, true);
      document.removeEventListener("pointerdown", outside);
    };
  }, []);

  const setHover = useCallback(
    (index: number, on: boolean) => {
      const s = st.current;
      if (on) {
        if (s.dragging) return;
        s.hover = index;
      } else if (s.hover === index) s.hover = -1;
      syncMedia();
      wakeRef.current();
    },
    [syncMedia],
  );

  const onPosterDone = useCallback(
    (index: number) => {
      posterDone.current[index] = true;
      syncMedia();
    },
    [syncMedia],
  );

  const onCardClick = useCallback((index: number, event: ReactMouseEvent) => {
    const s = st.current;
    // Touch: the first tap shows the chip, the second follows the link.
    if (s.pointerType !== "mouse" && s.selected !== index) {
      event.preventDefault();
      s.selected = index;
      s.hover = index;
      wakeRef.current();
    }
  }, []);

  const S = layout?.frontScale ?? 1.31;
  const base = layout?.base ?? 172;
  const k = layout?.k ?? 1;
  const allow = !paused && inView;

  return (
    <div
      ref={rootRef}
      className="o-ring"
      data-ready={layout ? "" : undefined}
      style={{ "--o-s": S, "--o-k": k } as CSSProperties}
    >
      {cards.map((card, index) => {
        const size = cardSize(card.kind, base);
        return (
          <OrbitCardView
            key={card.id}
            card={card}
            index={index}
            width={size.w * S}
            height={size.h * S}
            href={card.href ?? sourceHref}
            reduced={reduced}
            captionOn={card.kind === "clip" && (armed[index] ?? false)}
            captionPlaying={allow && (front[index] ?? false)}
            refs={{ cardEls, labelEls, chipEls, capEls, videoEls }}
            onHover={setHover}
            onPosterDone={onPosterDone}
            onClick={onCardClick}
          />
        );
      })}
    </div>
  );
}

type CardRefs = {
  cardEls: RefObject<(HTMLAnchorElement | null)[]>;
  labelEls: RefObject<(HTMLSpanElement | null)[]>;
  chipEls: RefObject<(HTMLSpanElement | null)[]>;
  capEls: RefObject<(HTMLSpanElement | null)[]>;
  videoEls: RefObject<(HTMLVideoElement | null)[]>;
};

type CardViewProps = {
  card: OrbitCard;
  index: number;
  width: number;
  height: number;
  href: string;
  reduced: boolean;
  captionOn: boolean;
  captionPlaying: boolean;
  refs: CardRefs;
  onHover(index: number, on: boolean): void;
  onPosterDone(index: number): void;
  onClick(index: number, event: ReactMouseEvent): void;
};

const OrbitCardView = memo(function OrbitCardView({
  card,
  index,
  width,
  height,
  href,
  reduced,
  captionOn,
  captionPlaying,
  refs,
  onHover,
  onPosterDone,
  onClick,
}: CardViewProps) {
  const [playing, setPlaying] = useState(false);
  const posterRef = useRef<HTMLImageElement>(null);
  const isAnchor = href.startsWith("#");

  // A poster already decoded before hydration fires no load event.
  useEffect(() => {
    const img = posterRef.current;
    if (img?.complete) onPosterDone(index);
  }, [index, onPosterDone]);

  const style = {
    width: `${width}px`,
    height: `${height}px`,
    marginLeft: `${-width / 2}px`,
    marginTop: `${-height / 2}px`,
    "--o-focus": `${card.focusY}%`,
  } as CSSProperties;

  const children = (
    <>
      <span
        ref={(node) => {
          refs.labelEls.current[index] = node;
        }}
        className="o-card__label"
        aria-hidden="true"
      >
        {card.icon === "film" ? <FilmIcon /> : <ClipIcon />}
        {card.label}
      </span>
      <span className="o-card__media">
        <img
          ref={posterRef}
          className="o-card__poster"
          src={card.poster}
          alt=""
          loading={card.onPhones ? "eager" : "lazy"}
          decoding="async"
          draggable={false}
          onLoad={() => onPosterDone(index)}
          onError={() => onPosterDone(index)}
        />
        {reduced ? null : (
          <video
            ref={(node) => {
              refs.videoEls.current[index] = node;
            }}
            className="o-card__video"
            data-playing={playing ? "" : undefined}
            muted
            loop
            playsInline
            preload="none"
            disablePictureInPicture
            tabIndex={-1}
            aria-hidden="true"
            onPlaying={() => setPlaying(true)}
            onError={() => setPlaying(false)}
          />
        )}
        {card.kind === "clip" && captionOn ? (
          <span
            ref={(node) => {
              refs.capEls.current[index] = node;
            }}
            className="o-card__cap"
            aria-hidden="true"
          >
            <CaptionGuard resetKey={card.presetId}>
              <ProductCaptionLazy
                presetId={card.presetId}
                words={card.words as OrbitClipWords}
                loopMs={ORBIT_CAPTION_LOOP_MS}
                playing={captionPlaying}
                anchorYPct={74}
                boost={card.boost}
                stillMs={(card.words.at(-1)?.startMs ?? 0) + 900}
              />
            </CaptionGuard>
          </span>
        ) : null}
      </span>
      <span
        ref={(node) => {
          refs.chipEls.current[index] = node;
        }}
        className="o-card__chip"
        aria-hidden="true"
      >
        {card.kind === "source" ? "Start free" : "See how it works"}
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 12h14M13 6l6 6-6 6" />
        </svg>
      </span>
    </>
  );

  const shared = {
    ref: (node: HTMLAnchorElement | null) => {
      refs.cardEls.current[index] = node;
    },
    className: "o-card",
    "data-kind": card.kind,
    "data-phone": card.onPhones ? "" : undefined,
    style,
    draggable: false,
    "aria-label": `${card.label}. ${card.alt}. See how it works`,
    onPointerEnter: (event: ReactPointerEvent) => {
      if (event.pointerType === "mouse") onHover(index, true);
    },
    onPointerLeave: (event: ReactPointerEvent) => {
      if (event.pointerType === "mouse") onHover(index, false);
    },
    onFocus: () => onHover(index, true),
    onBlur: () => onHover(index, false),
    onClick: (event: ReactMouseEvent) => onClick(index, event),
    onDragStart: (event: DragEvent) => event.preventDefault(),
  };

  return isAnchor ? (
    <a href={href} {...shared}>
      {children}
    </a>
  ) : (
    <Link href={href} scroll={false} {...shared}>
      {children}
    </Link>
  );
});

type OrbitClipWords = { text: string; startMs: number; endMs: number }[];

function FilmIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M7 5v14M17 5v14M3 9.5h4M3 14.5h4M17 9.5h4M17 14.5h4" />
    </svg>
  );
}

function ClipIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="6.5" y="3" width="11" height="18" rx="2.5" />
      <path d="M10.5 9.5v5l4-2.5z" />
    </svg>
  );
}
