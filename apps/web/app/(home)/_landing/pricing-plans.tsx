"use client";

import Link from "next/link";
import { type CSSProperties, useState } from "react";
import { StartLink } from "./link-field";
import { ROUTES } from "./routes";
import type { LandingPlan } from "./types";

type Billing = "monthly" | "annual";

const BILLING: ReadonlyArray<{ value: Billing; label: string }> = [
  { value: "monthly", label: "Monthly" },
  { value: "annual", label: "Annual" },
];

/** `$19`, or `$15.83` when the annual monthly figure has cents. */
function money(value: number): string {
  return Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`;
}

/**
 * The billing switch and the four plan cards: name, price, one button, what
 * you get. Switching billing swaps each paid price with a short vertical
 * number transition (only after the visitor switches, never on load). The
 * featured plan sits on a tinted surface, is labelled and carries the primary
 * button.
 */
export function PricingPlans({ plans, savePercent }: { plans: readonly LandingPlan[]; savePercent: number }) {
  const [billing, setBilling] = useState<Billing>("monthly");
  const [switched, setSwitched] = useState(false);
  const annual = billing === "annual";

  function choose(next: Billing) {
    if (next === billing) return;
    setBilling(next);
    setSwitched(true);
  }

  return (
    <div className="lp-pricing__body">
      <fieldset className="lp-pricing__switch" data-value={billing}>
        <legend className="lp-sr">Billing period</legend>
        <span className="lp-pricing__thumb" aria-hidden="true" />
        {BILLING.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={billing === option.value}
            className="lp-pricing__option"
            onClick={() => choose(option.value)}
          >
            {option.label}
            {option.value === "annual" && savePercent > 0 ? <span className="lp-pricing__save">Save {savePercent}%</span> : null}
          </button>
        ))}
      </fieldset>

      <div className="lp-pricing__grid">
        {plans.map((plan, index) => {
          const paid = plan.monthly > 0;
          const price = annual ? plan.annualMonthly : plan.monthly;
          return (
            <article
              key={plan.tier}
              className="lp-plan"
              data-featured={plan.featured ? "" : undefined}
              data-reveal=""
              style={{ "--i": index } as CSSProperties}
              aria-labelledby={`lp-plan-${plan.tier}`}
            >
              <header className="lp-plan__head">
                <h3 id={`lp-plan-${plan.tier}`} className="lp-plan__name">
                  {plan.name}
                </h3>
                {plan.featured ? <span className="lp-plan__tag">Recommended</span> : null}
              </header>
              <p className="lp-plan__blurb">{plan.blurb}</p>

              <div className="lp-plan__price">
                <span className="lp-plan__amount">
                  <span key={`${plan.tier}-${billing}`} className={switched && paid ? "lp-plan__num is-new" : "lp-plan__num"}>
                    {money(price)}
                  </span>
                </span>
                <span className="lp-plan__per">/ month</span>
                {annual && paid ? <s className="lp-plan__was">{money(plan.monthly)}</s> : null}
              </div>
              <p className="lp-plan__terms">
                {!paid ? "Free forever" : annual ? `${money(plan.annualTotal)} billed once a year` : "Billed monthly"}
              </p>

              <StartLink className={plan.featured ? "lp-btn lp-btn--primary lp-plan__cta" : "lp-btn lp-btn--secondary lp-plan__cta"}>
                {paid ? `Start with ${plan.name}` : "Start free"}
              </StartLink>

              <ul className="lp-plan__features">
                {plan.features.map((feature) => (
                  <li key={feature}>
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M3.5 8.5l3 3 6-7" />
                    </svg>
                    {feature}
                  </li>
                ))}
              </ul>
            </article>
          );
        })}
      </div>

      <p className="lp-pricing__note">
        Prices in USD. Credits renew on the 1st of each month.{" "}
        <Link href={ROUTES.pricingPage} className="lp-pricing__more lp-tap">
          Compare every plan
        </Link>
      </p>
    </div>
  );
}
