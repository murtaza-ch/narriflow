import { serializeJsonLd } from "@/lib/structured-data";

/** Structured data, server-rendered as a plain script tag (the Next JSON-LD guide's pattern). */
export function JsonLd({ data }: { data: Parameters<typeof serializeJsonLd>[0] }) {
  return (
    <script
      type="application/ld+json"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON built from repo content, with `<` escaped by serializeJsonLd.
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  );
}
