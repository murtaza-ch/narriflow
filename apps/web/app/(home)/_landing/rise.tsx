import type { CSSProperties, ReactNode } from "react";
import "./rise.css";

/*
 * Entrance reveals for the sections below the hero (facts, styles, how, tools,
 * pricing, questions, closing). The Shell's one observer adds `.is-in` to every `[data-reveal]`;
 * these only change what the hidden state looks like. Without JavaScript, when
 * paused and under reduced motion everything is simply shown.
 */

/**
 * A heading's text rising into a mask: the mask is the observed element (an
 * element translated fully outside its clip would never count as visible).
 */
export function Rise({ children, step = 0 }: { children: ReactNode; step?: number }) {
  return (
    <span className="lr-mask" data-reveal="" style={step ? ({ "--i": step } as CSSProperties) : undefined}>
      <span className="lr-mask__text">{children}</span>
    </span>
  );
}

/** A frame or card lifting softly into place. */
export function Lift({
  children,
  step = 0,
  className,
}: {
  children: ReactNode;
  step?: number;
  className?: string;
}) {
  return (
    <div
      className={className ? `lr-lift ${className}` : "lr-lift"}
      data-reveal=""
      style={step ? ({ "--i": step } as CSSProperties) : undefined}
    >
      {children}
    </div>
  );
}
