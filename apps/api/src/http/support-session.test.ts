import { describe, expect, test } from "bun:test";
import { presignDownloadUrl } from "@narriflow/services/r2-storage";
import { withServiceEnvironment } from "@narriflow/services/runtime-environment";
import { supportSessionResponse } from "./support-session";

const R2 = {
  R2_ACCOUNT_ID: "account",
  R2_ACCESS_KEY_ID: "access",
  R2_SECRET_ACCESS_KEY: "secret",
  R2_BUCKET: "bucket",
};

/** A session with ten minutes left. */
const endsAt = () => new Date(Date.now() + 600_000);

/** `sessionEnd` null: the request has no session to outlive. */
async function read(body: unknown, sessionEnd: Date | null = endsAt()) {
  const response = await supportSessionResponse(Response.json(body), sessionEnd ?? undefined);
  return response?.json();
}

describe("what a support session reads", () => {
  test("has no source address or storage key, at any depth, in the shape the page parses", async () => {
    const body = {
      projects: [
        {
          title: "Launch",
          sourceMediaUrl: "https://drive.example/private?key=1",
          sourceInput: "https://drive.example/private?key=1",
          sourceStorageKey: "uploads/u1/raw.mp4",
          thumbnail: { storageKey: null, previewStorageKeys: ["a", "b"] },
          mirror: "r2://bucket/uploads/u1/raw.mp4",
        },
      ],
    };
    expect(await read(body)).toEqual({
      projects: [
        {
          title: "Launch",
          sourceMediaUrl: "",
          sourceInput: null,
          sourceStorageKey: "hidden",
          thumbnail: { storageKey: null, previewStorageKeys: ["hidden", "hidden"] },
          mirror: "",
        },
      ],
    });
  });

  test("offers no action on a post, whatever the member's own role allows", async () => {
    expect(await read({ items: [{ allowedActions: ["cancel", "reschedule"] }] })).toEqual({
      items: [{ allowedActions: [] }],
    });
  });

  test("a signed link plays inline and ends with the session", () =>
    withServiceEnvironment(R2, async () => {
      const key = "projects/p1/renders/c1/9x16 take.mp4";
      const signed = await presignDownloadUrl({ key, fileName: "clip.mp4", cacheControl: "private, max-age=60" });
      const { url } = (await read({ url: signed })) as { url: string };
      const shortened = new URL(url);
      expect(shortened.pathname).toBe(new URL(signed).pathname);
      expect(shortened.searchParams.get("response-content-disposition")).toBeNull();
      expect(shortened.searchParams.get("response-cache-control")).toBe("private, max-age=60");
      const lifetime = Number(shortened.searchParams.get("X-Amz-Expires"));
      expect(lifetime).toBeGreaterThan(590);
      expect(lifetime).toBeLessThanOrEqual(600);
    }));

  test("a link never gets longer than it was granted", () =>
    withServiceEnvironment(R2, async () => {
      const signed = await presignDownloadUrl({ key: "brand/logo.png", expiresIn: 60 });
      const { url } = (await read({ url: signed })) as { url: string };
      expect(new URL(url).searchParams.get("X-Amz-Expires")).toBe("60");
    }));

  test("there is no link to an export, after the session, or to anything unrecognised", () =>
    withServiceEnvironment(R2, async () => {
      const exported = await presignDownloadUrl({ key: "projects/p1/exports/e1/v1-9x16.mp4" });
      const bundle = await presignDownloadUrl({ key: "projects/p1/export-bundles/b1/all.zip" });
      const render = await presignDownloadUrl({ key: "projects/p1/renders/c1/9x16.mp4" });
      const pathStyle = "https://account.r2.cloudflarestorage.com/bucket/projects/p1/exports/e1/v.mp4?X-Amz-Expires=60&X-Amz-Signature=a";
      const foreign = "https://files.example/clip.mp4?X-Amz-Expires=60&X-Amz-Signature=a";
      expect(await read({ links: [exported, bundle, pathStyle, foreign] })).toEqual({ links: [null, null, null, null] });
      expect(await read({ url: render }, new Date(Date.now() - 1))).toEqual({ url: null });
      expect(await read({ url: render }, null)).toEqual({ url: null });
    }));

  test("an answer that cannot be checked is refused", async () => {
    for (const response of [
      new Response("video bytes", { headers: { "content-type": "video/mp4" } }),
      new Response(null, { status: 302, headers: { location: "https://files.example/clip.mp4" } }),
    ]) {
      expect(await supportSessionResponse(response, endsAt())).toBeNull();
    }
    const empty = new Response(null, { status: 204 });
    expect(await supportSessionResponse(empty, endsAt())).toBe(empty);
    const missing = new Response("Not found", { status: 404 });
    expect(await supportSessionResponse(missing, endsAt())).toBe(missing);
  });
});
