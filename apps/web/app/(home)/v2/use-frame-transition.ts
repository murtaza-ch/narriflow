import { type RefObject, useEffect } from "react";
import { useReducedMotion } from "../_landing/demo/hooks";
import styles from "./features.module.css";

function ease(progress: number) {
  const t = Math.max(0, Math.min(progress, 1));
  return t * t * (3 - 2 * t);
}

// Both resting positions stay in document flow. Only the photograph and the
// prints move, so scrolling backwards uses exactly the same geometry.
export function useFrameTransition(root: RefObject<HTMLElement | null>, portrait: boolean) {
  const reduced = useReducedMotion();
  useEffect(() => {
    const source = root.current;
    const slot = document.getElementById("caption-slot");
    const fan = document.getElementById("captions");
    const lab = document.getElementById("caption-lab");
    if (reduced || !portrait || !source || !lab || !slot || !fan) return;
    const image = source.querySelector<HTMLElement>("." + styles.image)!;
    const frame = source.querySelector<HTMLElement>("." + styles.frame)!;
    const mask = frame.parentElement!;
    const stage = image.parentElement!;
    const surround = source.querySelectorAll<HTMLElement>(`.${styles.copy}, .${styles.console}, :scope > a`);
    const controls = frame.querySelector<HTMLElement>("." + styles.controls)!;
    const grip = frame.querySelector<SVGElement>("." + styles.drag)!;
    let running = false;
    let raf = 0;
    const reset = () => {
      if (!running) return;
      running = false;
      for (const item of [image, fan, lab, controls, grip, ...surround]) {
        item.style.removeProperty("opacity");
        item.style.removeProperty("pointer-events");
      }
      for (const key of ["z-index", "transform-origin", "transform", "clip-path"]) image.style.removeProperty(key);
      fan.style.removeProperty("transform");
      fan.style.removeProperty("--spread");
      lab.style.removeProperty("--offset");
      lab.style.removeProperty("--title");
    };
    const paint = () => {
      raf = 0;
      const origin = stage.getBoundingClientRect();
      const end = lab.getBoundingClientRect().top;
      if ((end >= innerHeight && origin.top >= 0) || end <= 105) {
        reset();
        return;
      }

      const bounds = slot.getBoundingClientRect();
      const p = Math.max(0, -origin.top / (end - origin.top - 105));
      const travel = ease(p);
      const close = ease(p / 0.42);
      const spread = ease((p - 0.34) / 0.61);
      const wipe = ease((p - 0.58) / 0.28);

      // Offset measurements are independent of the transforms applied last frame.
      const width = frame.offsetWidth;
      const height = frame.offsetHeight;
      const left = mask.offsetLeft + frame.offsetLeft;
      const right = image.offsetWidth - left - width;
      const inset = ((image.offsetHeight - height) / 2) * close;
      const dx = bounds.left + bounds.width / 2 - (origin.left + image.offsetLeft + left + width / 2);
      const dy = bounds.top + bounds.height / 2 - (origin.top + image.offsetTop + image.offsetHeight / 2);
      const scale = 1 + (bounds.height / height - 1) * ease(p / 0.58);
      const offset = dy * (p - 1);

      running = true;
      image.style.zIndex = p > 0 ? "3" : "";
      image.style.transformOrigin = `${left + width / 2}px 50%`;
      image.style.transform = `translate3d(${dx * travel}px,${dy * p}px,0) scale(${scale})`;
      image.style.clipPath = `inset(${inset}px ${right * close + wipe * width}px ${inset}px ${left * close}px round ${17 * close}px)`;
      image.style.opacity = wipe === 1 ? "0" : "1";
      image.style.pointerEvents = p > 0.15 ? "none" : "";
      for (const item of [controls, grip, ...surround]) {
        item.style.opacity = String(1 - ease(p / 0.29));
        item.style.pointerEvents = p > 0.15 ? "none" : "";
      }
      fan.style.transform = `translate3d(calc(-50% + ${dx * (travel - 1)}px),${offset}px,0)`;
      fan.style.setProperty("--spread", String(spread));
      fan.style.opacity = String(ease((p - 0.3) / 0.25));
      fan.style.pointerEvents = p < 0.86 ? "none" : "";
      lab.style.setProperty("--offset", offset + "px");
      lab.style.setProperty("--title", String(ease((p - 0.76) / 0.23)));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(paint);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(stage);
    observer.observe(slot);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    paint();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(raf);
      reset();
    };
  }, [root, portrait, reduced]);
}
