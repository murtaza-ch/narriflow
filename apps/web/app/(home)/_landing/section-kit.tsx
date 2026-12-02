import type { CSSProperties, ReactNode } from "react";
import "./section-kit.css";

/**
 * The shared look of every landing section below the hero (page plan:
 * `.scratch/landing-v6/PAGE-V4.md`). Sections are built from these four
 * pieces so the page reads as one design: a header, a framed demo card, a
 * text block for feature rows, and an arrow link.
 */

/** A page section: generous vertical space, centred container. */
export function Section({ id, wide, children, className }: { id?: string; wide?: boolean; children: ReactNode; className?: string }) {
  return (
    <section id={id} className={`lk-section${wide ? " lk-section--wide" : ""}${className ? ` ${className}` : ""}`}>
      {children}
    </section>
  );
}

/** Eyebrow, heading and one supporting line. `align` defaults to centre. */
export function SectionHeader({
  eyebrow,
  title,
  sub,
  align = "center",
  as: Heading = "h2",
  id,
  children,
}: {
  eyebrow?: string;
  title: ReactNode;
  sub?: ReactNode;
  align?: "center" | "left";
  as?: "h2" | "h3";
  id?: string;
  /** Actions under the sub-line (buttons, links). */
  children?: ReactNode;
}) {
  return (
    <header className="lk-head" data-align={align}>
      {eyebrow ? <p className="lk-eyebrow">{eyebrow}</p> : null}
      <Heading id={id} className="lk-title">
        {title}
      </Heading>
      {sub ? <p className="lk-sub">{sub}</p> : null}
      {children ? <div className="lk-head__actions">{children}</div> : null}
    </header>
  );
}

export type FrameTone = "indigo" | "teal" | "plum" | "amber" | "slate";

/**
 * The framed card every demo sits in: a dark tinted surface with a soft wash
 * of its tone, large radius, no border. `ratio` reserves the space. Children
 * are laid out inside a size container (`cqw`/`cqh` units work), so a demo
 * scales with the frame at any viewport.
 */
export function Frame({
  tone = "indigo",
  ratio,
  children,
  className,
  style,
  label,
}: {
  tone?: FrameTone;
  ratio?: string;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Accessible name when the frame is a demo region. */
  label?: string;
}) {
  const frameClass = `lk-frame${className ? ` ${className}` : ""}`;
  const frameStyle = { ...(ratio ? { aspectRatio: ratio } : null), ...style };
  const inner = <div className="lk-frame__inner">{children}</div>;
  if (label) {
    return (
      // biome-ignore lint/a11y/useSemanticElements: a named demo region inside a section, not a form fieldset
      <div className={frameClass} data-tone={tone} style={frameStyle} role="group" aria-label={label}>
        {inner}
      </div>
    );
  }
  return (
    <div className={frameClass} data-tone={tone} style={frameStyle}>
      {inner}
    </div>
  );
}

/** Title, short paragraph, optional bullet list and link, for a feature beside its demo. */
export function FeatureText({
  kicker,
  title,
  body,
  points,
  children,
}: {
  kicker?: string;
  title: ReactNode;
  body: ReactNode;
  points?: readonly string[];
  children?: ReactNode;
}) {
  return (
    <div className="lk-text">
      {kicker ? <p className="lk-kicker">{kicker}</p> : null}
      <h3 className="lk-text__title">{title}</h3>
      <p className="lk-text__body">{body}</p>
      {points?.length ? (
        <ul className="lk-points">
          {points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      ) : null}
      {children ? <div className="lk-text__actions">{children}</div> : null}
    </div>
  );
}

/** A text link with an arrow that moves on hover. */
export function ArrowLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="lk-arrow" href={href}>
      {children}
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3 8h10M9 4l4 4-4 4" />
      </svg>
    </a>
  );
}
