import { expect, test } from "bun:test";
import { escapeXml, packageFolderName } from "./names";

test("a clip title in any language becomes a folder name every system accepts", () => {
  expect(packageFolderName("How I lost $10,000")).toBe("How I lost $10,000");
  expect(packageFolderName("कैसे मैंने पैसे खोए")).toBe("कैसे मैंने पैसे खोए");
  expect(packageFolderName("  a/b\\c: \"why?\" <now> | *  ")).toBe("a b c why now");
  expect(packageFolderName("../../etc/passwd")).toBe("etc passwd");
  expect(packageFolderName("line\none\u0000\u202e two 🚀")).toBe("line one two 🚀");
  expect(packageFolderName("CON")).toBe("CON-clip");
  expect(packageFolderName("ends with a dot. ")).toBe("ends with a dot");
  for (const empty of ["", "   ", "...", "???"]) expect(packageFolderName(empty)).toBe("narriflow-clip");
});

test("a long name is cut between characters, never inside an emoji", () => {
  const name = packageFolderName("🚀".repeat(200));
  expect([...name]).toHaveLength(80);
  expect(name).not.toMatch(/\p{Surrogate}/u);
});

test("XML text is escaped, and characters XML cannot hold are dropped", () => {
  expect(escapeXml(`Q&A <"why?">\u0000\u0008 🚀\ud800 कैसे`)).toBe("Q&amp;A &lt;&quot;why?&quot;&gt; 🚀 कैसे");
});
