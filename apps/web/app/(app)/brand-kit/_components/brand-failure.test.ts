import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { ApiError } from "@narriflow/api-client";
import { toaster } from "@narriflow/ui/components/toaster";

// Every export the app imports from next/navigation: module mocks are shared across test files.
mock.module("next/navigation", () => ({
  RedirectType: { push: "push", replace: "replace" },
  redirect: () => {},
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/brand-kit",
  notFound: () => {},
}));
const { isKitLockedFailure, notifyBrandFailure } = await import("./brand-api");
const { fontValidationFailureMessage } = await import("./font-manager");
const { reportCatalogCreateFailure } = await import("./catalog-looks");
const { reportSceneFailure } = await import("./scene-media");

const locked = new ApiError({
  code: "brand_kit_locked",
  status: 402,
  message: "This plan includes 1 editable Brand Profile. Make this one the default, or delete another, to edit it.",
  details: { profileId: "p2", limit: "brandProfiles", max: 1, currentTier: "creator", requiredTier: "pro" },
});

const created = spyOn(toaster, "create").mockImplementation((() => "toast") as never);
afterEach(() => created.mockClear());

describe("a refused brand write", () => {
  test("a locked kit is recognised by its code, nothing else", () => {
    expect(isKitLockedFailure(locked)).toBe(true);
    expect(isKitLockedFailure(new ApiError({ code: "plan_limit_reached", status: 402, message: "x" }))).toBe(false);
    expect(isKitLockedFailure(new Error("brand_kit_locked"))).toBe(false);
  });

  test("a locked kit says so in the lock's own words and reads the kit again, instead of a generic error toast", () => {
    const reread = mock(() => {});
    notifyBrandFailure(locked, "Could not save the brand", reread);
    expect(reread).toHaveBeenCalledTimes(1);
    expect(created).toHaveBeenCalledTimes(1);
    expect(created.mock.calls[0]?.[0]).toMatchObject({ type: "info", title: "This brand kit is locked" });
    expect((created.mock.calls[0]?.[0] as { description: string }).description).toContain("Make this one the default");
  });

  test("any other failure keeps the screen's own error toast and reads nothing again", () => {
    const reread = mock(() => {});
    notifyBrandFailure(new Error("Boom"), "Could not save the brand", reread);
    expect(reread).not.toHaveBeenCalled();
    expect(created.mock.calls[0]?.[0]).toMatchObject({ type: "error", title: "Could not save the brand", description: "Boom" });
  });
});

describe("a kit that became locked since the page loaded", () => {
  test("Use in a brand says so in the lock's words and reads the kits again, instead of 'Could not add the look'", () => {
    const reread = mock(() => {});
    reportCatalogCreateFailure(locked, reread);
    expect(reread).toHaveBeenCalledTimes(1);
    expect(created.mock.calls[0]?.[0]).toMatchObject({ type: "info", title: "This brand kit is locked" });
    expect(created.mock.calls.some(([toast]) => (toast as { title: string }).title === "Could not add the look")).toBe(false);
  });

  test("a deleted brand keeps its own message and reads again; any other failure is the generic one and reads nothing", () => {
    const reread = mock(() => {});
    reportCatalogCreateFailure(new ApiError({ code: "brand_profile_not_found", status: 404, message: "gone" }), reread);
    expect(created.mock.calls[0]?.[0]).toMatchObject({ type: "error", title: "That brand is gone" });
    expect(reread).toHaveBeenCalledTimes(1);
    created.mockClear();
    reread.mockClear();
    reportCatalogCreateFailure(new Error("Boom"), reread);
    expect(created.mock.calls[0]?.[0]).toMatchObject({ type: "error", title: "Could not add the look", description: "Boom" });
    expect(reread).not.toHaveBeenCalled();
  });

  test("scene saving and choosing a default scene take the same route; other scene refusals keep their own words", () => {
    const reread = mock(() => {});
    reportSceneFailure(locked, "Scene not saved", reread);
    expect(reread).toHaveBeenCalledTimes(1);
    expect(created.mock.calls[0]?.[0]).toMatchObject({ type: "info", title: "This brand kit is locked" });
    created.mockClear();
    reportSceneFailure(new ApiError({ code: "scene_template_revision_conflict", status: 409, message: "x" }), "Scene not saved", reread);
    expect(created.mock.calls[0]?.[0]).toMatchObject({ type: "error", title: "Scene not saved", description: "This scene changed in another tab. Reopen it and try again." });
    expect(reread).toHaveBeenCalledTimes(1);
  });
});

describe("a font the validation refused", () => {
  test("the font cap says what happened and what to do", () => {
    const message = fontValidationFailureMessage("brand_font_cap_reached");
    expect(message).toContain("font limit");
    expect(message).toContain("Delete a font");
  });

  test("any other failure keeps the generic file advice", () => {
    expect(fontValidationFailureMessage(null)).toContain("valid TTF, OTF or WOFF2");
    expect(fontValidationFailureMessage("native_validation_object_invalid")).toContain("valid TTF, OTF or WOFF2");
  });
});
