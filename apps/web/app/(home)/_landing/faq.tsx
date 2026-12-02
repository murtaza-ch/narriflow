import { FaqList } from "./faq-list";
import { Rise } from "./rise";
import { ROUTES } from "./routes";
import { ArrowLink, Section, SectionHeader } from "./section-kit";
import type { FaqItem } from "./types";
import "./faq.css";

export type FaqProps = {
  /** `FAQS` from landing-data. */
  faqs: readonly FaqItem[];
};

/** Questions (PAGE-V4 section 11, `#faq`): the header on the left, a one-open accordion on the right. */
export function Faq({ faqs }: FaqProps) {
  return (
    <Section id="faq" className="lp-faq">
      <div className="lp-faq__grid">
        <SectionHeader eyebrow="Questions" title={<Rise>Before you start.</Rise>} align="left">
          <ArrowLink href={ROUTES.docs}>More answers in the docs</ArrowLink>
        </SectionHeader>
        <FaqList faqs={faqs} />
      </div>
    </Section>
  );
}
