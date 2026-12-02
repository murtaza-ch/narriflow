import { PricingPlans } from "./pricing-plans";
import { Rise } from "./rise";
import { Section, SectionHeader } from "./section-kit";
import type { LandingPlan } from "./types";
import "./pricing.css";

export type PricingProps = {
  /** Free, Creator, Pro, Business from PLAN_CATALOG (see page.tsx). */
  plans: readonly LandingPlan[];
  /** `minimumAnnualSavingsPercent()`, the smallest annual saving across paid plans. */
  savePercent: number;
};

/**
 * Pricing (PAGE-V4 section 10, `#pricing`): the catalog's four plans with a
 * monthly/annual switch. Prices and feature lines arrive computed on the
 * server from the pricing catalog.
 */
export function Pricing({ plans, savePercent }: PricingProps) {
  return (
    <Section id="pricing" wide className="lp-pricing">
      <SectionHeader
        eyebrow="Pricing"
        title={<Rise>Start free. Upgrade when you post more.</Rise>}
        sub="One credit covers each started minute of source video. Re-editing a project is free."
      />
      <PricingPlans plans={plans} savePercent={savePercent} />
    </Section>
  );
}
