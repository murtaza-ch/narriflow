import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const CONTENT = join(import.meta.dir, "../../content/docs");

function pages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? pages(join(dir, entry.name)) : entry.name.endsWith(".mdx") ? [join(dir, entry.name)] : [],
  );
}

describe("docs content links", () => {
  // API reference pages come from the OpenAPI document, not from content files.
  test("every /docs link outside the API reference names a page that exists", () => {
    const broken: string[] = [];
    for (const file of pages(CONTENT)) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/\(\/docs(\/[\w/-]*)?(?:#[\w-]*)?\)|href="\/docs(\/[\w/-]*)?(?:#[\w-]*)?"/g)) {
        const page = (match[1] ?? match[2] ?? "").replace(/^\//, "") || "index";
        if (page.startsWith("api-reference/")) continue;
        if (!existsSync(join(CONTENT, `${page}.mdx`))) broken.push(`${relative(CONTENT, file)} → /docs/${page}`);
      }
    }
    expect(broken).toEqual([]);
  });

  test("every page is in the navigation", () => {
    const navigation = readFileSync(join(import.meta.dir, "navigation.ts"), "utf8");
    const missing = pages(CONTENT)
      .map((file) => relative(CONTENT, file).replace(/\.mdx$/, ""))
      .filter((page) => !navigation.includes(`"${page}"`));
    expect(missing).toEqual([]);
  });
});
