import { describe, expect, test } from "bun:test";
import { readableLink } from "./commit-step";

describe("the source row's link", () => {
  test("keeps a YouTube video's id and drops its playlist, index and tracking", () => {
    expect(readableLink("https://www.youtube.com/watch?v=J8XQJmRPD3w&list=RDZEwj_XntWW0&index=13")).toBe(
      "youtube.com/watch?v=J8XQJmRPD3w",
    );
    expect(readableLink("https://youtu.be/J8XQJmRPD3w?si=abc")).toBe("youtu.be/J8XQJmRPD3w");
  });

  test("shows a Dropbox file's path readably, without its query", () => {
    expect(readableLink("https://www.dropbox.com/s/abc/My%20Talk.mp4?dl=0")).toBe("dropbox.com/s/abc/My Talk.mp4");
  });

  test("falls back to the text without its scheme when it isn't a URL", () => {
    expect(readableLink("not a url")).toBe("not a url");
  });
});
