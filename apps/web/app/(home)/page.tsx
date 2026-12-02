import type { Metadata } from "next";
import { CAPTION_PRESETS, minimumAnnualSavingsPercent, planLimits } from "@narriflow/validators";
import { JsonLd } from "@/app/_components/json-ld";
import { SITE_DESCRIPTION, siteIdentityJsonLd } from "@/lib/structured-data";
import { CAPTION_LINE_Y } from "./_components/caption-styles";
import { FAQS } from "./_components/landing-data";
import { Faq } from "./_landing/faq";
import { Footer } from "./_landing/footer";
import { Features } from "./_landing/hero/features-section";
import { Nav } from "./_landing/nav";
import { OrbitHero } from "./_landing/orbit/orbit-hero";
import { classicStyles, exportFacts, landingPlans, planTags, sampleCues } from "./_landing/prepare";
import { Pricing } from "./_landing/pricing";
import { SAMPLE } from "./_landing/sample";
import { Editor } from "./_landing/sections/editor";
import { Facts } from "./_landing/sections/facts";
import { How } from "./_landing/sections/how";
import { MoreGrid } from "./_landing/sections/more-grid";
import { Styles } from "./_landing/sections/styles";
import { Tools } from "./_landing/sections/tools";
import { UseCases } from "./_landing/sections/use-cases";
import { Shell } from "./_landing/shell";

export const metadata: Metadata = {
  title: { absolute: "Narriflow · Turn long videos into short clips" },
  description: SITE_DESCRIPTION,
};

/**
 * The landing page (plan and copy: `.scratch/landing-v6/PAGE-V4.md`). Catalog
 * facts are read here on the server and handed to the sections as plain props.
 */
export default function HomePage() {
  const presetCount = CAPTION_PRESETS.length;
  const freeCredits = planLimits("free").monthlyCredits;
  const cues = sampleCues();
  const styles = classicStyles();
  const tags = planTags();

  return (
    <Shell captionLineY={CAPTION_LINE_Y}>
      <JsonLd data={siteIdentityJsonLd()} />
      <Nav />
      <main>
        <OrbitHero />
        <Facts presetCount={presetCount} />
        <Features facts={{ presetCount }} />
        <Styles presetCount={presetCount} />
        <How />
        <Editor sample={SAMPLE} cues={cues} classicStyles={styles} exportFacts={exportFacts()} planTags={tags} />
        <MoreGrid planTags={tags} />
        <UseCases />
        <Tools sample={SAMPLE} planTags={tags} />
        <Pricing plans={landingPlans()} savePercent={minimumAnnualSavingsPercent()} />
        <Faq faqs={FAQS} />
      </main>
      <Footer freeCredits={freeCredits} />
    </Shell>
  );
}
