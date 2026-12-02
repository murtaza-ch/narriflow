"use client";

import { type CSSProperties, useId, useState } from "react";
import type { FaqItem } from "./types";

/**
 * One-open accordion. Each question is a button (`aria-expanded`,
 * `aria-controls`) and each answer a labelled region. Closed answers are
 * `visibility: hidden` after the 240 ms height transition, so they leave the
 * tab order and the accessibility tree. The first row starts open.
 */
export function FaqList({ faqs }: { faqs: readonly FaqItem[] }) {
  const [open, setOpen] = useState<number | null>(0);
  const base = useId();

  return (
    <div className="lp-faq__list">
      {faqs.map((item, index) => {
        const isOpen = open === index;
        const buttonId = `${base}-q${index}`;
        const panelId = `${base}-a${index}`;
        return (
          <div
            key={item.q}
            className="lp-faq__row"
            data-open={isOpen ? "" : undefined}
            data-reveal=""
            style={{ "--i": index } as CSSProperties}
          >
            <h3 className="lp-faq__q">
              <button
                id={buttonId}
                type="button"
                className="lp-faq__button"
                aria-expanded={isOpen}
                aria-controls={panelId}
                onClick={() => setOpen(isOpen ? null : index)}
              >
                <span>{item.q}</span>
                <span className="lp-faq__icon" aria-hidden="true">
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M3 8h10" />
                    <path className="lp-faq__plus" d="M8 3v10" />
                  </svg>
                </span>
              </button>
            </h3>
            <section id={panelId} aria-labelledby={buttonId} className="lp-faq__panel">
              <div className="lp-faq__clip">
                <p className="lp-faq__a">{item.a}</p>
              </div>
            </section>
          </div>
        );
      })}
    </div>
  );
}
