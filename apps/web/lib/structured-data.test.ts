import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { frontmatter } from "fumadocs-core/content/md/frontmatter";
import { PLAN_CATALOG, PRICING_TIER_ORDER } from "@narriflow/validators";
import { absoluteUrl } from "./docs/site";
import { SITE_DESCRIPTION, serializeJsonLd, siteIdentityJsonLd, softwareApplicationJsonLd } from "./structured-data";

describe("site identity", () => {
  test("the homepage emits one described Organization and one WebSite, with no sameAs", () => {
    const [organization, website, ...rest] = siteIdentityJsonLd();
    expect(rest).toEqual([]);
    expect(organization).toEqual({
      "@context": "https://schema.org",
      "@type": "Organization",
      name: "Narriflow",
      url: absoluteUrl("/"),
      logo: { "@type": "ImageObject", url: absoluteUrl("/icon.svg") },
      description: SITE_DESCRIPTION,
    });
    expect(website).toEqual({ "@context": "https://schema.org", "@type": "WebSite", name: "Narriflow", url: absoluteUrl("/"), description: SITE_DESCRIPTION });
  });

  test("the docs introduction describes Narriflow with the same sentence", () => {
    const source = readFileSync(join(import.meta.dir, "../content/docs/index.mdx"), "utf8");
    expect(frontmatter(source).data.description).toBe(SITE_DESCRIPTION);
  });
});

describe("softwareApplicationJsonLd", () => {
  test("offers every public plan at its catalog monthly price, and no ratings", () => {
    const data = softwareApplicationJsonLd() as { offers: Record<string, unknown>[] } & Record<string, unknown>;
    expect(data).toMatchObject({
      "@type": "SoftwareApplication",
      name: "Narriflow",
      applicationCategory: "MultimediaApplication",
      operatingSystem: "Web",
      description: SITE_DESCRIPTION,
    });
    expect(data).not.toHaveProperty("aggregateRating");
    expect(data).not.toHaveProperty("review");
    expect(data.offers.map((offer) => offer.name)).toEqual(PRICING_TIER_ORDER.map((tier) => PLAN_CATALOG[tier].name));
    expect(data.offers[0]).toEqual({
      "@type": "Offer",
      name: "Free",
      price: "0.00",
      priceCurrency: "USD",
      priceSpecification: { "@type": "UnitPriceSpecification", price: "0.00", priceCurrency: "USD", unitText: "month" },
      url: absoluteUrl("/pricing"),
    });
  });

  test("formats cents as a decimal price", () => {
    const plan = { ...PLAN_CATALOG.creator, monthlyPriceCents: 1950 };
    const [offer] = (softwareApplicationJsonLd([plan]) as { offers: { price: string }[] }).offers;
    expect(offer?.price).toBe("19.50");
  });

  test("serializes with `<` escaped", () => {
    expect(serializeJsonLd({ name: "</script>" })).toBe('{"name":"\\u003c/script>"}');
  });
});
