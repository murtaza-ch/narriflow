import { describe, expect, test } from "bun:test";
import { heldNavigation, type LinkClick } from "./leave-guard";

const here = "https://app.example/recipes/abc";
const click = (patch: Partial<LinkClick>): LinkClick => ({ href: "https://app.example/autopilot", target: null, download: false, button: 0, modified: false, defaultPrevented: false, ...patch });

describe("the unsaved-changes guard", () => {
  test("holds a plain click on a link to another page of the app", () => {
    expect(heldNavigation(click({}), here)).toBe("/autopilot");
    expect(heldNavigation(click({ href: "/recipes?x=1#top" }), here)).toBe("/recipes?x=1#top");
  });

  test("lets new tabs, downloads, other buttons, other origins and handled clicks through", () => {
    expect(heldNavigation(click({ target: "_blank" }), here)).toBeNull();
    expect(heldNavigation(click({ modified: true }), here)).toBeNull();
    expect(heldNavigation(click({ button: 1 }), here)).toBeNull();
    expect(heldNavigation(click({ download: true }), here)).toBeNull();
    expect(heldNavigation(click({ href: "https://docs.example/recipes" }), here)).toBeNull();
    expect(heldNavigation(click({ defaultPrevented: true }), here)).toBeNull();
  });

  test("a link to this same page, or an anchor on it, is not leaving", () => {
    expect(heldNavigation(click({ href: here }), here)).toBeNull();
    expect(heldNavigation(click({ href: `${here}#finish` }), here)).toBeNull();
    expect(heldNavigation(click({ target: "_self" }), here)).toBe("/autopilot");
  });
});
