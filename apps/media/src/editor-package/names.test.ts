import { expect, test } from "bun:test";
import { escapeXml, packageFolderName } from "./names";

test("a clip title in any language becomes a folder name every system accepts", () => {
  expect(packageFolderName("How I lost $10,000")).toBe("How I lost $10,000");
  expect(packageFolderName("कैसे मैंने पैसे खोए")).toBe("कैसे मैंने पैसे खोए");
  expect(packageFolderName("  a/b\\c: \"why?\" <now> | *  ")).toBe("a b c why now");
  expect(packageFolderName("../../etc/passwd")).toBe("etc passwd");
  expect(packageFolderName("line\none\u0000\u202e two 🚀")).toBe("line one two 🚀");
  for (const name of ["CON", "con.txt", "COM¹", "lpt9.tar.gz"]) expect(packageFolderName(name)).toBe(`Clip ${name}`);
  expect(packageFolderName("Contents")).toBe("Contents");
  expect(packageFolderName("ends with a dot. ")).toBe("ends with a dot");
  for (const empty of ["", "   ", "...", "???"]) expect(packageFolderName(empty)).toBe("narriflow-clip");
});

test("a long name is cut between characters, never inside an emoji", () => {
  const name = packageFolderName("🚀".repeat(200));
  expect(name).toBe("🚀".repeat(60));
  expect(packageFolderName("a".repeat(200))).toHaveLength(80);
  // A file name holds 255 bytes on macOS and Linux, and one character here is four.
  for (const long of ["🚀", "語", "é", "a"]) expect(Buffer.byteLength(packageFolderName(long.repeat(200)))).toBeLessThanOrEqual(240);
});

test("XML text is escaped, and characters XML cannot hold are dropped", () => {
  expect(escapeXml(`Q&A <"why?">\u0000\u0008 🚀\ud800 कैसे`)).toBe("Q&amp;A &lt;&quot;why?&quot;&gt; 🚀 कैसे");
});
