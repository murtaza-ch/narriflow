import { describe, expect, test } from "bun:test";
import { ApiError } from "@narriflow/api-client";
import { sceneTemplateDefinitionSchema } from "@narriflow/validators";
import {
  awaitValidatedAsset,
  draftOfScene,
  mediaContent,
  sceneDefinition,
  sceneDraftReady,
  sceneDurationRange,
  sceneAssetProblem,
  sceneDefaultUpdate,
  sceneFailureMessage,
  sceneUpdate,
  sceneUploadProblem,
  textContent,
  type SceneAsset,
  type SceneDraft,
} from "./scene-media";

const colors = { primaryColor: "#ffffff", secondaryColor: "#111522" };
const FINGERPRINT = "a".repeat(64);
const image: SceneAsset = { id: "11111111-1111-4111-8111-111111111111", title: "Logo card", kind: "image", fingerprint: FINGERPRINT, accessUrl: "https://assets.test/i.png", durationSec: null, missing: false };
const video: SceneAsset = { id: "22222222-2222-4222-8222-222222222222", title: "Sting", kind: "video", fingerprint: "b".repeat(64), accessUrl: "https://assets.test/v.mp4", durationSec: 6.4, missing: false };

function draft(overrides: Partial<SceneDraft> = {}): SceneDraft {
  return { name: "Intro", role: "intro", durationSec: 3, makeDefault: true, kind: "text", text: textContent(colors, null), media: null, ...overrides };
}

describe("scene uploads", () => {
  test("only the validator's image and video types, by kind, up to the size limit", () => {
    expect(sceneUploadProblem({ type: "image/png", size: 1000 }, "image")).toBeNull();
    expect(sceneUploadProblem({ type: "video/quicktime", size: 1000 }, "video")).toBeNull();
    expect(sceneUploadProblem({ type: "image/svg+xml", size: 1000 }, "image")).toBe("Choose a PNG, JPEG or WebP image.");
    expect(sceneUploadProblem({ type: "image/png", size: 1000 }, "video")).toBe("Choose an MP4 or MOV video.");
    expect(sceneUploadProblem({ type: "video/mp4", size: 3 * 1024 ** 3 }, "video")).toBe("This file is over 2 GB.");
  });

  test("an upload is used only once its validation passes, with the validated id and fingerprint", async () => {
    const reads: string[] = [];
    const states = [{ jobId: "j", status: "pending" }, { jobId: "j", status: "ready", result: { assetId: image.id, fingerprint: FINGERPRINT } }];
    const validated = await awaitValidatedAsset({ jobId: "j", status: "pending", result: null } as never, async (id) => {
      reads.push(id);
      return states.shift() as never;
    }, { sleep: async () => undefined });
    expect(validated).toEqual({ assetId: image.id, fingerprint: FINGERPRINT });
    expect(reads).toEqual(["j", "j"]);
  });

  test("a failed validation is a plain refusal, and a slow one says it is still being checked", async () => {
    await expect(awaitValidatedAsset({ jobId: "j", status: "failed", result: null } as never, async () => ({}) as never)).rejects.toThrow("couldn't be read as an image or video");
    let clock = 0;
    await expect(
      awaitValidatedAsset({ jobId: "j", status: "pending", result: null } as never, async () => ({ jobId: "j", status: "pending" }) as never, {
        sleep: async () => undefined,
        now: () => (clock += 60_000),
      }),
    ).rejects.toThrow("still being checked");
  });
});

describe("scene definitions", () => {
  test("a text card saves its trimmed words in the brand's colours", () => {
    const definition = sceneDefinition(draft({ text: { ...textContent(colors, null), text: "  Welcome  " } }), []);
    expect(sceneTemplateDefinitionSchema.parse(definition)).toEqual(definition);
    expect(definition.content).toMatchObject({ kind: "text", text: "Welcome", color: "#FFFFFF", backgroundColor: "#111522", fontFamily: "Archivo", fontAsset: null });
    expect(definition.durationSec).toBe(3);
  });

  test("a text card uses the brand's font when it has one", () => {
    const font = { id: "33333333-3333-4333-8333-333333333333", family: "Acme Sans", fingerprint: "c".repeat(64) };
    expect(textContent(colors, font)).toMatchObject({ fontFamily: "Acme Sans", fontAsset: { kind: "brand_font", id: font.id, fingerprint: font.fingerprint } });
  });

  test("an image scene names the brand asset by id and fingerprint", () => {
    const definition = sceneDefinition(draft({ kind: "image", media: mediaContent(image, "#000000") }), [image]);
    expect(sceneTemplateDefinitionSchema.parse(definition).content).toEqual({ kind: "image", asset: { kind: "visual_asset", id: image.id, fingerprint: FINGERPRINT }, fit: "cover", backgroundColor: "#000000" });
  });

  test("a video plays exactly its selected range, never past the file", () => {
    const media = mediaContent(video, "#000000");
    expect(media).toMatchObject({ kind: "video", sourceStartSec: 0, sourceEndSec: 6.4, muted: false });
    const long = draft({ kind: "video", media, durationSec: 20 });
    expect(sceneDurationRange(long, [video])).toEqual({ min: 1, max: 6.4, value: 6.4 });
    const definition = sceneDefinition({ ...long, durationSec: 4 }, [video]);
    expect(definition.content).toMatchObject({ sourceStartSec: 0, sourceEndSec: 4 });
    expect(definition.durationSec).toBe(4);
    expect(sceneTemplateDefinitionSchema.safeParse(definition).success).toBe(true);
  });

  test("Image or Video with nothing picked can't be saved; switching back keeps the card's words", () => {
    const picking = draft({ kind: "image" });
    expect(sceneDraftReady(picking)).toBe(false);
    expect(sceneDraftReady({ ...picking, kind: "text" })).toBe(true);
    expect(sceneDraftReady(draft({ name: " " }))).toBe(false);
  });

  test("an existing scene opens as its own draft", () => {
    const definition = sceneDefinition(draft({ kind: "image", media: mediaContent(image, "#000000") }), [image]);
    const opened = draftOfScene({ name: "Opener", role: "outro", isDefault: true, definition }, textContent(colors, null));
    expect(opened).toMatchObject({ name: "Opener", role: "outro", makeDefault: true, kind: "image", media: definition.content });
  });
});

describe("picking a video", () => {
  test("a video shorter than a tenth of a second can't become a scene", () => {
    expect(sceneAssetProblem({ ...video, durationSec: 0.07 })).toBe("This video is too short to play as a scene. Choose a longer one.");
    expect(sceneAssetProblem({ ...video, durationSec: 0.1 })).toBeNull();
    expect(sceneAssetProblem(image)).toBeNull();
  });
});

describe("editing a scene", () => {
  const long: SceneAsset = { ...video, durationSec: 60 };
  const stored = {
    schemaVersion: 1 as const,
    durationSec: 45,
    content: { kind: "video" as const, asset: { kind: "visual_asset" as const, id: long.id, fingerprint: long.fingerprint }, sourceStartSec: 0, sourceEndSec: 45, fit: "cover" as const, backgroundColor: "#000000", muted: false, volume: 100 },
    motion: { entrance: "none" as const, exit: "none" as const, durationSec: 0.5 },
  };
  const scene = { name: "Opener", role: "intro" as const, isDefault: false, definition: stored };
  const opened = () => draftOfScene(scene, textContent(colors, null));

  test("a rename sends only the name", () => {
    expect(sceneUpdate({ ...opened(), name: "Launch" }, scene, [long])).toEqual({ name: "Launch" });
    expect(sceneUpdate(opened(), scene, [long])).toEqual({});
  });

  test("another edit keeps the stored motion and the stored 45 s length", () => {
    const edited = opened();
    const update = sceneUpdate({ ...edited, media: { ...stored.content, fit: "contain" } }, scene, [long]);
    expect(update.definition).toMatchObject({ durationSec: 45, motion: stored.motion, content: { fit: "contain", sourceEndSec: 45 } });
    expect(sceneTemplateDefinitionSchema.safeParse(update.definition).success).toBe(true);
  });

  test("a stored fractional trim is never rounded: a rename sends only the name, and a fit change keeps 3.24 s", () => {
    const trimmed = {
      ...stored,
      durationSec: 3.24,
      content: { ...stored.content, sourceStartSec: 1.5, sourceEndSec: 4.74 },
    };
    const short = { ...scene, definition: trimmed };
    const reopened = () => draftOfScene(short, textContent(colors, null));
    expect(sceneUpdate({ ...reopened(), name: "Launch" }, short, [long])).toEqual({ name: "Launch" });
    const refit = sceneUpdate({ ...reopened(), media: { ...trimmed.content, fit: "contain" } }, short, [long]);
    expect(refit.definition).toMatchObject({ durationSec: 3.24, content: { fit: "contain", sourceStartSec: 1.5, sourceEndSec: 4.74 } });
    // A length the person sets is the slider's tenth of a second.
    const longer = sceneUpdate({ ...reopened(), durationSec: 5.04 }, short, [long]);
    expect(longer.definition).toMatchObject({ durationSec: 5, content: { sourceEndSec: 6.5 } });
  });

  test("the default switch is sent only when the person changed it", () => {
    const opener = { role: "intro" as const, isDefault: true };
    // Another tab made a different intro the default since this opened: an untouched switch says nothing.
    expect(sceneDefaultUpdate({ ...opened(), makeDefault: true }, opener, true)).toEqual({});
    expect(sceneDefaultUpdate({ ...opened(), makeDefault: false }, opener, true)).toEqual({ makeDefault: false });
    expect(sceneDefaultUpdate({ ...opened(), makeDefault: true }, { role: "intro" as const, isDefault: false }, true)).toEqual({ makeDefault: true });
    // Setting a default needs the plan; clearing one does not.
    expect(sceneDefaultUpdate({ ...opened(), makeDefault: true }, { role: "intro" as const, isDefault: false }, false)).toEqual({});
    expect(sceneDefaultUpdate({ ...opened(), makeDefault: false }, opener, false)).toEqual({ makeDefault: false });
    // An inline scene is never a default.
    expect(sceneDefaultUpdate({ ...opened(), role: "inline", makeDefault: true }, opener, true)).toEqual({ makeDefault: false });
    expect(sceneDefaultUpdate({ ...opened(), role: "inline" }, { role: "intro" as const, isDefault: false }, true)).toEqual({});
  });

  test("moving a default scene to the other role sends the switch for its new slot", () => {
    const opener = { role: "intro" as const, isDefault: true };
    // The default intro becomes an outro with the switch on: it becomes the default outro.
    expect(sceneDefaultUpdate({ ...opened(), role: "outro", makeDefault: true }, opener, true)).toEqual({ makeDefault: true });
    // With the switch off, the role change alone takes it out of the intro slot.
    expect(sceneDefaultUpdate({ ...opened(), role: "outro", makeDefault: false }, opener, true)).toEqual({});
    expect(sceneDefaultUpdate({ ...opened(), role: "outro", makeDefault: true }, { role: "intro", isDefault: false }, true)).toEqual({ makeDefault: true });
    // Setting a default still needs the plan.
    expect(sceneDefaultUpdate({ ...opened(), role: "outro", makeDefault: true }, opener, false)).toEqual({});
  });

  test("a new scene fades in and out", () => {
    expect(sceneDefinition(draft(), []).motion).toEqual({ entrance: "fade", exit: "fade", durationSec: 0.5 });
  });
});

describe("refusals in plain words", () => {
  const refusal = (code: string, details?: Record<string, unknown>) => new ApiError({ code, message: "Scene template asset is missing or changed", status: 422, ...(details ? { details } : {}) });

  test("a video range past the file says what to do", () => {
    expect(sceneFailureMessage(refusal("scene_template_asset_range_invalid"))).toBe("This video is shorter than the part the scene plays. Shorten the scene or choose another video.");
  });

  test("an asset in use names where", () => {
    expect(sceneFailureMessage(refusal("asset_library_asset_in_use", { clips: [{ clipId: "c1", projectId: "p1", title: "Launch" }], moreClips: 0, sceneTemplates: ["Intro"], brandKits: [], exporting: false }))).toBe("It's used in the clip Launch and the scene Intro. Remove it there first, then delete it.");
    expect(sceneFailureMessage(refusal("asset_library_asset_in_use", { clips: [], moreClips: 0, sceneTemplates: [], brandKits: ["Main"], exporting: true }))).toBe("It's used in an export in progress. Remove it there first, then delete it.");
    expect(sceneFailureMessage(refusal("asset_library_asset_in_use"))).toContain("clip or a scene");
  });

  test("anything else keeps the server's message", () => {
    expect(sceneFailureMessage(new Error("Network down"))).toBe("Network down");
  });
});
