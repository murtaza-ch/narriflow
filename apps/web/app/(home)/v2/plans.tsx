"use client";

import { ArrowUpRight, Check, ChevronDown, Calculator } from "lucide-react";
import Link from "next/link";
import { type CSSProperties, useState } from "react";
import { StartLink } from "../_landing/link-field";
import { ROUTES } from "../_landing/routes";
import type { LandingPlan } from "../_landing/types";
import page from "./page.module.css";
import styles from "./plans.module.css";

type Plan = LandingPlan & { minutes: number; maxLength: number };

function price(value: number) {
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
  });
}

export function Plans({ plans, savings }: { plans: Plan[]; savings: number }) {
  const [annual, setAnnual] = useState(false);
  const [minutes, setMinutes] = useState(60);
  const [videos, setVideos] = useState(1);
  const total = minutes * videos;
  const suggested = plans.find((plan) => plan.minutes >= total && plan.maxLength >= minutes);
  const max = Math.max(...plans.map((plan) => plan.maxLength));
  const [estimate, setEstimate] = useState(false);
  // Leave the visitor free to inspect another plan until the next estimate.
  const [selection, setSelection] = useState<Plan["tier"] | null | "auto">("auto");
  const expanded = selection === "auto" ? (estimate ? suggested?.tier : plans.find((p) => p.featured)?.tier) : selection;
  const maximum = plans[plans.length - 1]!.minutes;
  return (
    <section id="pricing" className={page.section + " " + styles.pricing} aria-labelledby="plans-title">
      <div className={styles.header}>
        <div>
          <h2 id="plans-title">Pricing</h2>
          <p>One credit per started minute of video. Re-edit the same project as often as you like for free.</p>
        </div>
        <div className={styles.billing}>
          <button type="button" aria-pressed={!annual} onClick={() => setAnnual(false)}>
            Monthly
          </button>
          <button type="button" aria-pressed={annual} onClick={() => setAnnual(true)}>
            Annual {savings > 0 && <span>−{savings}%</span>}
          </button>
        </div>
        <button
          className={styles.calculate}
          type="button"
          aria-expanded={estimate}
          aria-controls="estimate"
          onClick={() => {
            setEstimate(!estimate);
            setSelection("auto");
          }}
        >
          <Calculator size={16} />
          {estimate ? "Hide calculator" : "Find my plan"}
          <ChevronDown size={16} />
        </button>
        <div id="estimate" hidden={!estimate}>
          <div className={styles.estimate}>
            <div className={styles.knobs}>
              <label>
                Videos per month <output>{videos}</output>
                <input
                  aria-label="Videos per month"
                  type="range"
                  min="1"
                  max="30"
                  value={videos}
                  onChange={(e) => {
                    setVideos(e.target.valueAsNumber);
                    setSelection("auto");
                  }}
                  style={{ "--pct": ((videos - 1) / 29) * 100 + "%" } as CSSProperties}
                />
              </label>
              <label>
                Minutes per video <output>{minutes}</output>
                <input
                  aria-label="Minutes per video"
                  type="range"
                  min="1"
                  max={max}
                  value={minutes}
                  onChange={(e) => {
                    setMinutes(e.target.valueAsNumber);
                    setSelection("auto");
                  }}
                  style={{ "--pct": ((minutes - 1) / (max - 1)) * 100 + "%" } as CSSProperties}
                />
              </label>
            </div>
            <div className={styles.result} aria-live="polite">
              <strong>
                {total.toLocaleString("en-US")} <span>min / month</span>
              </strong>
              {suggested ? (
                <span>
                  Fits the <b>{suggested.name}</b> plan
                </span>
              ) : (
                <span>
                  Above the {maximum.toLocaleString("en-US")} included minutes on {plans.at(-1)?.name}.
                </span>
              )}
            </div>
          </div>
        </div>
        <div className={styles.links}>
          <StartLink className={styles.action}>
            Start free <ArrowUpRight size={16} />
          </StartLink>
          <Link href={ROUTES.pricingPage}>
            Compare plans <ArrowUpRight size={15} />
          </Link>
        </div>
      </div>
      <div className={styles.plans}>
        {plans.map((plan, index) => {
          const cost = annual ? plan.annualMonthly : plan.monthly;
          return (
            <article key={plan.tier} data-fit={estimate && plan.tier === suggested?.tier}>
              <h3>
                <button
                  type="button"
                  aria-expanded={expanded === plan.tier}
                  aria-controls={"benefits-" + plan.tier}
                  onClick={() => setSelection(expanded === plan.tier ? null : plan.tier)}
                >
                  <span className={styles.meter} aria-hidden="true">
                    {[0, 1, 2, 3].map((i) => (
                      <i key={i} data-on={i <= index} />
                    ))}
                  </span>
                  <span className={styles.name}>
                    {plan.name}
                    <small>{estimate && plan.tier === suggested?.tier ? "Fits your usage" : plan.blurb}</small>
                  </span>
                  <span className={styles.limit}>
                    {plan.minutes.toLocaleString("en-US")} min / month<small>Up to {plan.maxLength} min per video</small>
                  </span>
                  <span className={styles.price}>
                    {price(cost)} <span>/ mo</span>
                    <small>
                      {cost === 0 ? "Free forever" : annual ? price(plan.annualTotal) + " yearly" : "Billed monthly"}
                    </small>
                  </span>
                  <ChevronDown size={21} />
                </button>
              </h3>
              <ul id={"benefits-" + plan.tier} hidden={expanded !== plan.tier}>
                {plan.features
                  .filter((f) => !f.includes("credits / month") && !f.startsWith("Videos up to"))
                  .map((feature) => (
                    <li key={feature}>
                      <Check size={14} />
                      {feature}
                    </li>
                  ))}
              </ul>
            </article>
          );
        })}
        <p>All prices in USD.</p>
      </div>
    </section>
  );
}
