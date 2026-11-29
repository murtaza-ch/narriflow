import { describe, expect, test } from "bun:test";
import type { CreateBrandProfileInput } from "@narriflow/api-client/brand";
import { createNewBrandSubmitter, NEW_BRAND_COLORS, newBrandDismissal, startNewBrand, type NewBrandDeps } from "./new-brand";

function harness({ putStatus = 200, createFails = 0 }: { putStatus?: number; createFails?: number } = {}) {
  const calls: string[] = [];
  const created: CreateBrandProfileInput[] = [];
  let failures = createFails;
  let presigned = 0;
  const deps: NewBrandDeps = {
    presign: async (input) => {
      calls.push(`presign ${input.contentType} ${input.sizeBytes}`);
      presigned += 1;
      return { key: `pending-uploads/brand-logos/workspaces/w/logo-${presigned}.png`, uploadUrl: `https://r2.test/${presigned}`, contentType: input.contentType };
    },
    put: async (url) => {
      calls.push(`put ${url}`);
      return new Response(null, { status: putStatus });
    },
    create: async (input) => {
      calls.push("create");
      if (failures > 0) {
        failures -= 1;
        throw new Error("Network down");
      }
      created.push(input);
      return { id: "p-new" };
    },
  };
  return { submit: createNewBrandSubmitter(() => deps), calls, created };
}

const png = new File([new Uint8Array(64)], "logo.png", { type: "image/png" });

describe("creating a brand from the dialog", () => {
  test("without a logo, one create with the name and colours", async () => {
    const { submit, calls, created } = harness();
    await expect(submit({ name: "  Acme  ", colors: NEW_BRAND_COLORS, logo: null })).resolves.toEqual({ id: "p-new" });
    expect(calls).toEqual(["create"]);
    expect(created[0]).toEqual({ name: "Acme", identity: { ...NEW_BRAND_COLORS, logo: null } });
  });

  test("with a logo, it uploads first and the create attaches the upload key", async () => {
    const { submit, calls, created } = harness();
    await submit({ name: "Acme", colors: NEW_BRAND_COLORS, logo: png });
    expect(calls).toEqual(["presign image/png 64", "put https://r2.test/1", "create"]);
    expect(created[0]!.identity?.logo).toEqual({ storageKey: "pending-uploads/brand-logos/workspaces/w/logo-1.png", position: "bot-right", center: null, opacity: 80, scalePct: 15 });
  });

  test("a failed upload stops before the create", async () => {
    const { submit, calls } = harness({ putStatus: 403 });
    await expect(submit({ name: "Acme", colors: NEW_BRAND_COLORS, logo: png })).rejects.toThrow("The logo could not be uploaded (403).");
    expect(calls).not.toContain("create");
  });

  test("a file that can't be a logo is refused without an upload", async () => {
    const { submit, calls } = harness();
    const gif = new File([new Uint8Array(8)], "logo.gif", { type: "image/gif" });
    await expect(submit({ name: "Acme", colors: NEW_BRAND_COLORS, logo: gif })).rejects.toThrow("Use a PNG, SVG, JPEG or WebP file");
    expect(calls).toEqual([]);
  });

  test("a retry after a failed create reuses the upload, so the body (and its intent) is the same", async () => {
    const { submit, calls, created } = harness({ createFails: 1 });
    const draft = { name: "Acme", colors: NEW_BRAND_COLORS, logo: png };
    await expect(submit(draft)).rejects.toThrow("Network down");
    await submit(draft);
    expect(calls.filter((call) => call.startsWith("presign"))).toHaveLength(1);
    expect(created[0]!.identity?.logo?.storageKey).toBe("pending-uploads/brand-logos/workspaces/w/logo-1.png");
  });
});

describe("the New brand dialog while a create is in flight", () => {
  test("Escape, the backdrop and the close button cannot dismiss it", () => {
    const changes: boolean[] = [];
    const pending = newBrandDismissal(true, (open) => changes.push(open));
    expect(pending.closeOnEscape).toBe(false);
    expect(pending.closeOnInteractOutside).toBe(false);
    pending.onOpenChange(false);
    expect(changes).toEqual([]);
    const idle = newBrandDismissal(false, (open) => changes.push(open));
    expect([idle.closeOnEscape, idle.closeOnInteractOutside]).toEqual([true, true]);
    idle.onOpenChange(false);
    expect(changes).toEqual([false]);
  });
});

describe("pressing Create brand", () => {
  test("the dialog is locked before the create starts, so Escape can't close it in between", () => {
    let busy = false;
    const seen: Array<{ closeOnEscape: boolean; closeOnInteractOutside: boolean }> = [];
    const started = startNewBrand({ name: "Acme", colors: NEW_BRAND_COLORS, logo: null }, busy, {
      lock: () => {
        busy = true;
      },
      start: () => {
        const { closeOnEscape, closeOnInteractOutside } = newBrandDismissal(busy, () => {});
        seen.push({ closeOnEscape, closeOnInteractOutside });
      },
    });
    expect(started).toBe(true);
    expect(seen).toEqual([{ closeOnEscape: false, closeOnInteractOutside: false }]);
  });

  test("an empty name or a create already in flight starts nothing", () => {
    const calls: string[] = [];
    const handlers = { lock: () => calls.push("lock"), start: () => calls.push("start") };
    expect(startNewBrand({ name: "  ", colors: NEW_BRAND_COLORS, logo: null }, false, handlers)).toBe(false);
    expect(startNewBrand({ name: "Acme", colors: NEW_BRAND_COLORS, logo: null }, true, handlers)).toBe(false);
    expect(calls).toEqual([]);
  });
});
