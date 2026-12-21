import { describe, expect, test } from "bun:test";
import { checkSourceFile, checkSourceLink } from "./source-checks";

const message = (input: string) => {
  const check = checkSourceLink(input);
  return check.ok ? null : check.problem.message;
};

describe("checkSourceLink", () => {
  test("accepts one YouTube video, in each of its link forms", () => {
    for (const url of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtu.be/dQw4w9WgXcQ",
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=30",
    ]) {
      expect(checkSourceLink(url)).toEqual({ ok: true, url, provider: "youtube" });
    }
  });

  test("reads a link typed without https", () => {
    expect(checkSourceLink("  youtube.com/watch?v=dQw4w9WgXcQ ")).toEqual({
      ok: true,
      url: "https://youtube.com/watch?v=dQw4w9WgXcQ",
      provider: "youtube",
    });
  });

  test("accepts a Dropbox link", () => {
    expect(checkSourceLink("https://www.dropbox.com/s/abc/talk.mp4?dl=0")).toMatchObject({ ok: true, provider: "dropbox" });
  });

  test("names what is wrong with everything else", () => {
    expect(message("")).toBe("Paste a YouTube or Dropbox link.");
    expect(message("not a link")).toBe("That isn't a link. Paste a YouTube or Dropbox link.");
    expect(message("https://www.youtube.com/@channel")).toBe("Paste a link to one video, not a channel or playlist.");
    expect(message("https://www.youtube.com/playlist?list=PL123")).toBe("Paste a link to one video, not a channel or playlist.");
    expect(message("https://drive.google.com/file/d/abc/view")).toContain("Google Drive links can't be pasted");
    expect(message("https://vimeo.com/123")).toBe("Only YouTube and Dropbox links can be imported. For anything else, upload the file.");
  });

  test("sends podcast feeds to Autopilot", () => {
    for (const url of ["https://feeds.example.com/show.xml", "https://example.com/podcast/rss", "https://podcasts.apple.com/us/podcast/x/id1"]) {
      const check = checkSourceLink(url);
      expect(check.ok).toBe(false);
      if (!check.ok) expect(check.problem.action?.href).toBe("/autopilot");
    }
  });
});

describe("checkSourceFile", () => {
  test("accepts a video or audio file, by type or by extension", () => {
    expect(checkSourceFile({ name: "talk.mp4", type: "video/mp4", size: 10 })).toBeNull();
    expect(checkSourceFile({ name: "talk.MKV", type: "", size: 10 })).toBeNull();
    expect(checkSourceFile({ name: "episode.m4a", type: "", size: 10 })).toBeNull();
  });

  test("refuses other types, empty files and files over 10 GB", () => {
    expect(checkSourceFile({ name: "notes.pdf", type: "application/pdf", size: 10 })).toContain("isn't supported");
    expect(checkSourceFile({ name: "talk.mp4", type: "video/mp4", size: 0 })).toBe("That file is empty. Choose another one.");
    expect(checkSourceFile({ name: "talk.mp4", type: "video/mp4", size: 11 * 1024 ** 3 })).toBe("That file is 11.0 GB. Files can be up to 10 GB.");
  });
});
