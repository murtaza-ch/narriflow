import { describe, expect, test } from "bun:test";
import { DEFAULT_BRAND_TITLE } from "@narriflow/validators";
import { STUDIO_SECTIONS, studioSectionFromParam, studioSectionsDone, type StudioProgressInput } from "./studio-sections";

const empty: StudioProgressInput = {
  hasLogo: false,
  defaultLook: null,
  defaultIntroSceneTemplateId: null,
  defaultOutroSceneTemplateId: null,
  audio: [],
  fonts: [],
  voice: { audience: "", tone: [], preferredTerms: [], blockedTerms: [], hashtagGuidance: "" },
};

const doneIds = (input: StudioProgressInput) =>
  Object.entries(studioSectionsDone(input)).filter(([, done]) => done).map(([id]) => id);

describe("brand studio sections", () => {
  test("nine sections in page order", () => {
    expect(STUDIO_SECTIONS.map((section) => section.label)).toEqual(["Logo", "Colors", "Looks", "Title", "Intro & outro", "Music", "Fonts", "Voice", "Publishing"]);
  });

  test("old tab values keep scrolling to where their content went", () => {
    expect(studioSectionFromParam("identity")).toBe("logo");
    expect(studioSectionFromParam("styles")).toBe("looks");
    expect(studioSectionFromParam("scenes")).toBe("intro-outro");
    expect(studioSectionFromParam("audio")).toBe("music");
    expect(studioSectionFromParam("voice")).toBe("voice");
    expect(studioSectionFromParam("music")).toBe("music");
    expect(studioSectionFromParam("nonsense")).toBeNull();
    expect(studioSectionFromParam(null)).toBeNull();
  });

  test("a new brand has only the sections that always hold a choice", () => {
    expect(doneIds(empty)).toEqual(["colors", "publishing"]);
  });

  test("each section is done once it has real content", () => {
    const full: StudioProgressInput = {
      hasLogo: true,
      defaultLook: { title: null },
      defaultIntroSceneTemplateId: null,
      defaultOutroSceneTemplateId: "scene-1",
      audio: [{ kind: "sfx" }, { kind: "music" }],
      fonts: [{}],
      voice: { ...empty.voice, tone: ["warm"] },
    };
    expect(doneIds(full)).toHaveLength(9);
  });

  test("a title that is off, sound effects alone and blank voice text do not count", () => {
    const done = studioSectionsDone({
      ...empty,
      defaultLook: { title: { ...DEFAULT_BRAND_TITLE, enabled: false } },
      audio: [{ kind: "sfx" }],
      voice: { ...empty.voice, audience: "  " },
    });
    expect(done.looks).toBe(true);
    expect(done.title).toBe(false);
    expect(done.music).toBe(false);
    expect(done.voice).toBe(false);
  });
});
