import { describe, expect, test } from "bun:test";
import { type EditorDocument, type StudioEdits, studioEditsSchema } from "@narriflow/validators";
import type { AssetFacts } from "./media-overlay-commands";
import type { IntentReceipt } from "./studio-editing-session";
import type { StudioVisualAsset } from "./studio-shell";
import {
  MEDIA_ACCESS_REFRESH_MARGIN_MS,
  MEDIA_ACCESS_URL_LIFETIME_MS,
  bindMediaOverlayCommands,
  createMediaAccessResolver,
  invalidateMediaAccess,
  libraryVisualAsset,
  needsMediaAccess,
  overlayAssetFacts,
  settleMediaAccess,
  withOverlayAccessBound,
} from "./use-media-overlay-commands";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const facts = (n = 900, mediaKind: AssetFacts["mediaKind"] = "image", durationSec: number | null = null): AssetFacts => ({
  id: uuid(n),
  title: `file-${n}.png`,
  fingerprint: "b".repeat(64),
  mediaKind,
  contentType: mediaKind === "video" ? "video/mp4" : mediaKind === "animated-image" ? "image/gif" : "image/png",
  width: 640,
  height: 360,
  durationSec,
  thumbnailUrl: `https://cdn.example.com/thumb-${n}.jpg`,
});

/** A pending `mediaAccess` answer the test settles by hand. */
function deferred() {
  let resolve!: (value: { url: string; expiresAt: string }) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<{ url: string; expiresAt: string }>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const MINUTE = 60_000;
const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

/** A clock and timer queue the test moves by hand. */
function fakeClock(start = T0) {
  let now = start;
  let timers: { run: () => void; at: number }[] = [];
  return {
    now: () => now,
    setTimer: (run: () => void, delayMs: number) => {
      const timer = { run, at: now + delayMs };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer: unknown) => {
      timers = timers.filter((candidate) => candidate !== timer);
    },
    pending: () => timers.map((timer) => timer.at),
    /** Moves the clock and runs every timer that came due, as a browser would (late when the tab slept). */
    advance: (ms: number) => {
      now += ms;
      const due = timers.filter((timer) => timer.at <= now);
      timers = timers.filter((timer) => timer.at > now);
      for (const timer of due) timer.run();
    },
  };
}

/** One Studio: a document with undo, a file registry, a selection and its resolver, as the shell wires them. */
function fakeStudio(options: {
  sceneBlocks?: unknown[];
  receipt?: IntentReceipt;
  calls?: { id: string; answer: ReturnType<typeof deferred> }[];
  clock?: ReturnType<typeof fakeClock>;
  assets?: StudioVisualAsset[];
} = {}) {
  const base = { sceneBlocks: options.sceneBlocks ?? [], studioEdits: studioEditsSchema.parse({}) } as unknown as EditorDocument;
  let history: EditorDocument[] = [base];
  let index = 0;
  let assets: StudioVisualAsset[] = options.assets ?? [];
  const clock = options.clock ?? fakeClock();
  let mounted = true;
  let selected: string | null = null;
  let playhead = 0;
  let ids = 0;
  const calls = options.calls ?? [];
  const resolver = createMediaAccessResolver({
    fetchAccess: (id) => {
      const answer = deferred();
      calls.push({ id, answer });
      return answer.promise;
    },
    settle: (id, result) => {
      assets = settleMediaAccess(assets, id, result);
      // The shell's effect runs again after every registry change, while the Studio is mounted.
      if (mounted) resolver.sync(assets);
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  const commands = bindMediaOverlayCommands({
    getDocument: () => history[index]!,
    writeEdits: (next: StudioEdits) => {
      if (options.receipt && !options.receipt.accepted) return options.receipt;
      history = [...history.slice(0, index + 1), { ...history[index]!, studioEdits: next }];
      index += 1;
      return { accepted: true };
    },
    playheadSec: () => playhead,
    clipBaseDurationSec: () => 30,
    visualAssets: () => assets,
    registerVisualAsset: (asset) => {
      assets = [asset, ...assets.filter((candidate) => candidate.id !== asset.id)];
    },
    selectMediaOverlay: (id) => {
      selected = id;
    },
    endCoalesce: () => undefined,
    newId: () => uuid(++ids),
  });
  return {
    commands,
    calls,
    document: () => history[index]!,
    assets: () => assets,
    selected: () => selected,
    seek: (sec: number) => {
      playhead = sec;
    },
    undo: () => {
      index = Math.max(0, index - 1);
    },
    /** What the shell's effect does after each registry change. */
    sync: () => resolver.sync(assets),
    retry: (id: string) => {
      assets = invalidateMediaAccess(assets, id);
      resolver.sync(assets);
    },
    /** The shell's overlay-file bound, then its resolver effect. */
    bound: (loadedAtMs: number) => {
      assets = withOverlayAccessBound(assets, new Set(history[index]!.studioEdits.mediaOverlays.map((overlay) => overlay.asset.id)), loadedAtMs);
      resolver.sync(assets);
    },
    /** The shell unmounts (clip switch): the effect cleanup stops the timer and no effect runs again. */
    dispose: () => {
      mounted = false;
      resolver.dispose();
    },
    clock,
  };
}

describe("adding from a tile", () => {
  test("is synchronous: the overlay, the registry row and the selection land in one call, with no request", () => {
    const studio = fakeStudio();
    studio.seek(4);
    const outcome = studio.commands.addOverlayAtPlayhead(facts());
    expect(outcome).not.toBeInstanceOf(Promise);
    expect(outcome).toEqual({ kind: "added", overlayId: uuid(1) });
    expect(studio.document().studioEdits.mediaOverlays).toMatchObject([{ id: uuid(1), startSec: 4, endSec: 6, asset: { id: uuid(900) } }]);
    expect(studioEditsSchema.safeParse(studio.document().studioEdits).success).toBe(true);
    expect(studio.selected()).toBe(uuid(1));
    expect(studio.assets()).toEqual([libraryVisualAsset(facts())]);
    expect(studio.assets()[0]).toMatchObject({ accessUrl: null, insertable: true, provenance: "uploaded", width: 640, height: 360, contentType: "image/png" });
    expect(studio.calls).toHaveLength(0);
  });

  test("a playhead inside an inserted scene starts the overlay at the scene's base anchor", () => {
    const studio = fakeStudio({ sceneBlocks: [{ id: "s", anchorSec: 5, durationSec: 3 }] });
    expect(studio.commands.addOverlayAtCompositeTime(facts(), 6.5)).toMatchObject({ kind: "added" });
    expect(studio.document().studioEdits.mediaOverlays[0]).toMatchObject({ startSec: 5, endSec: 7 });
  });

  test("a refusal changes nothing and registers nothing", () => {
    const studio = fakeStudio();
    const before = studio.document();
    expect(studio.commands.addOverlayAtPlayhead(facts(901, "video", 0.3))).toEqual({ kind: "refused", reason: "too_short" });
    expect(studio.document()).toBe(before);
    expect(studio.assets()).toEqual([]);
    expect(studio.selected()).toBeNull();
  });

  test("a write the session refuses is reported and selects nothing", () => {
    const studio = fakeStudio({ receipt: { accepted: false, reason: "read-only" } });
    expect(studio.commands.addOverlayAtPlayhead(facts())).toEqual({ kind: "not-applied", receipt: { accepted: false, reason: "read-only" } });
    expect(studio.document().studioEdits.mediaOverlays).toEqual([]);
    expect(studio.selected()).toBeNull();
  });

  test("a retime reads the file's kind from the registry: a video stops at its source", () => {
    const studio = fakeStudio();
    studio.commands.addOverlayAtPlayhead(facts(902, "video", 4));
    expect(studio.commands.retime(uuid(1), { startSec: 0, endSec: 20 }, "end")).toEqual({ kind: "retimed" });
    expect(studio.document().studioEdits.mediaOverlays[0]).toMatchObject({ startSec: 0, endSec: 4 });
  });
});

describe("the URL resolver", () => {
  test("two adds of one file make one request", () => {
    const studio = fakeStudio();
    studio.commands.addOverlayAtPlayhead(facts());
    studio.sync();
    studio.seek(10);
    studio.commands.addOverlayAtPlayhead(facts());
    studio.sync();
    expect(studio.document().studioEdits.mediaOverlays).toHaveLength(2);
    expect(studio.calls.map((call) => call.id)).toEqual([uuid(900)]);
  });

  test("the answer fills the registry entry only", async () => {
    const studio = fakeStudio();
    studio.commands.addOverlayAtPlayhead(facts());
    studio.sync();
    const document = studio.document();
    studio.calls[0]!.answer.resolve({ url: "https://r2.example.com/file?sig=1", expiresAt: iso(T0 + MEDIA_ACCESS_URL_LIFETIME_MS) });
    await flush();
    expect(studio.document()).toBe(document);
    expect(studio.assets()[0]).toMatchObject({ accessUrl: "https://r2.example.com/file?sig=1", accessExpiresAt: T0 + MEDIA_ACCESS_URL_LIFETIME_MS, accessFailed: false });
    studio.sync();
    expect(studio.calls).toHaveLength(1);
  });

  test("a failure marks the entry, nothing retries by itself, and Try again fetches once more", async () => {
    const studio = fakeStudio();
    studio.commands.addOverlayAtPlayhead(facts());
    studio.sync();
    studio.calls[0]!.answer.reject(new Error("offline"));
    await flush();
    expect(studio.assets()[0]).toMatchObject({ accessUrl: null, accessFailed: true });
    studio.sync();
    expect(studio.calls).toHaveLength(1);
    studio.retry(uuid(900));
    studio.sync();
    expect(studio.calls).toHaveLength(2);
    studio.calls[1]!.answer.resolve({ url: "https://r2.example.com/again", expiresAt: iso(T0 + MEDIA_ACCESS_URL_LIFETIME_MS) });
    await flush();
    expect(studio.assets()[0]).toMatchObject({ accessUrl: "https://r2.example.com/again", accessFailed: false });
  });

  test("add, switch clips before the answer: the first clip keeps the overlay, the second is untouched", async () => {
    const calls: { id: string; answer: ReturnType<typeof deferred> }[] = [];
    const first = fakeStudio({ calls });
    first.commands.addOverlayAtPlayhead(facts());
    first.sync();
    const firstDocument = first.document();
    // The next clip mounts its own Studio: its own document, registry and resolver.
    const second = fakeStudio();
    const secondDocument = second.document();
    calls[0]!.answer.resolve({ url: "https://r2.example.com/late", expiresAt: iso(T0 + MEDIA_ACCESS_URL_LIFETIME_MS) });
    await flush();
    expect(first.document()).toBe(firstDocument);
    expect(first.document().studioEdits.mediaOverlays).toHaveLength(1);
    expect(first.assets()[0]?.accessUrl).toBe("https://r2.example.com/late");
    expect(second.document()).toBe(secondDocument);
    expect(second.document().studioEdits.mediaOverlays).toEqual([]);
    expect(second.assets()).toEqual([]);
  });

  test("add, undo, then the answer: the overlay stays undone", async () => {
    const studio = fakeStudio();
    studio.commands.addOverlayAtPlayhead(facts());
    studio.sync();
    studio.undo();
    expect(studio.document().studioEdits.mediaOverlays).toEqual([]);
    studio.calls[0]!.answer.resolve({ url: "https://r2.example.com/after-undo", expiresAt: iso(T0 + MEDIA_ACCESS_URL_LIFETIME_MS) });
    await flush();
    expect(studio.document().studioEdits.mediaOverlays).toEqual([]);
    expect(studio.assets()[0]?.accessUrl).toBe("https://r2.example.com/after-undo");
  });

  test("only uploaded files that are present and not failed, without a URL or with one about to expire, are fetched", () => {
    const row = libraryVisualAsset(facts());
    expect(needsMediaAccess(row, T0)).toBe(true);
    expect(needsMediaAccess({ ...row, accessUrl: "https://x" }, T0)).toBe(false);
    expect(needsMediaAccess({ ...row, missing: true }, T0)).toBe(false);
    expect(needsMediaAccess({ ...row, accessFailed: true }, T0)).toBe(false);
    expect(needsMediaAccess({ ...row, provenance: "generated" }, T0)).toBe(false);
    const expiring = { ...row, accessUrl: "https://x", accessExpiresAt: T0 + 5 * MINUTE };
    expect(needsMediaAccess(expiring, T0)).toBe(false);
    expect(needsMediaAccess(expiring, T0 + 5 * MINUTE - MEDIA_ACCESS_REFRESH_MARGIN_MS)).toBe(true);
    expect(needsMediaAccess({ ...expiring, missing: true }, T0 + 10 * MINUTE)).toBe(false);
  });

  test("a settle for a file no longer registered changes nothing", () => {
    const assets = [libraryVisualAsset(facts(1))];
    expect(settleMediaAccess(assets, uuid(2), { accessUrl: "https://x", accessExpiresAt: T0 })).toEqual(assets);
  });
});

describe("keeping URLs fresh", () => {
  const LIFETIME = MEDIA_ACCESS_URL_LIFETIME_MS;
  const answered = async (studio: ReturnType<typeof fakeStudio>, call: number, url: string, expiresAtMs: number) => {
    studio.calls[call]!.answer.resolve({ url, expiresAt: iso(expiresAtMs) });
    await flush();
  };

  test("a URL is replaced before it expires, and the old one stays in place until the new one arrives", async () => {
    const studio = fakeStudio();
    studio.commands.addOverlayAtPlayhead(facts());
    studio.sync();
    await answered(studio, 0, "https://r2.example.com/1", T0 + LIFETIME);
    expect(studio.clock.pending()).toEqual([T0 + LIFETIME - MEDIA_ACCESS_REFRESH_MARGIN_MS]);
    studio.clock.advance(LIFETIME - MEDIA_ACCESS_REFRESH_MARGIN_MS - 1);
    expect(studio.calls).toHaveLength(1);
    studio.clock.advance(1);
    expect(studio.calls).toHaveLength(2);
    expect(studio.assets()[0]?.accessUrl).toBe("https://r2.example.com/1");
    const refreshedAt = studio.clock.now();
    await answered(studio, 1, "https://r2.example.com/2", refreshedAt + LIFETIME);
    expect(studio.assets()[0]).toMatchObject({ accessUrl: "https://r2.example.com/2", accessExpiresAt: refreshedAt + LIFETIME, accessFailed: false });
    expect(studio.clock.pending()).toEqual([refreshedAt + LIFETIME - MEDIA_ACCESS_REFRESH_MARGIN_MS]);
  });

  test("a timer that fires late (a sleeping tab) still replaces the expired URL", async () => {
    const studio = fakeStudio();
    studio.commands.addOverlayAtPlayhead(facts());
    studio.sync();
    await answered(studio, 0, "https://r2.example.com/1", T0 + LIFETIME);
    studio.clock.advance(3 * LIFETIME);
    expect(studio.calls).toHaveLength(2);
  });

  test("an unparsable expiry falls back to the server's window from the answer", async () => {
    const studio = fakeStudio();
    studio.commands.addOverlayAtPlayhead(facts());
    studio.sync();
    studio.calls[0]!.answer.resolve({ url: "https://r2.example.com/1", expiresAt: "soon" });
    await flush();
    expect(studio.assets()[0]?.accessExpiresAt).toBe(T0 + LIFETIME);
  });

  test("Try again after a successful answer forgets the URL, expired or not, and fetches a new one", async () => {
    const studio = fakeStudio();
    studio.commands.addOverlayAtPlayhead(facts());
    studio.sync();
    await answered(studio, 0, "https://r2.example.com/1", T0 + LIFETIME);
    // Still valid by its clock, but the layer could not load it.
    studio.retry(uuid(900));
    expect(studio.assets()[0]).toMatchObject({ accessUrl: null, accessExpiresAt: null, accessFailed: false });
    expect(studio.calls).toHaveLength(2);
    await answered(studio, 1, "https://r2.example.com/2", T0 + LIFETIME);
    // Expired, and the refresh failed: Try again recovers it too.
    studio.clock.advance(LIFETIME);
    expect(studio.calls).toHaveLength(3);
    studio.calls[2]!.answer.reject(new Error("offline"));
    await flush();
    expect(studio.assets()[0]).toMatchObject({ accessFailed: true });
    studio.clock.advance(LIFETIME);
    expect(studio.calls).toHaveLength(3);
    studio.retry(uuid(900));
    expect(studio.calls).toHaveLength(4);
    await answered(studio, 3, "https://r2.example.com/4", studio.clock.now() + LIFETIME);
    expect(studio.assets()[0]).toMatchObject({ accessUrl: "https://r2.example.com/4", accessFailed: false });
  });

  test("one request per file while a refresh is in flight, however many syncs, retries and overlays", async () => {
    const studio = fakeStudio();
    studio.commands.addOverlayAtPlayhead(facts());
    studio.seek(10);
    studio.commands.addOverlayAtPlayhead(facts());
    studio.sync();
    await answered(studio, 0, "https://r2.example.com/1", T0 + LIFETIME);
    studio.clock.advance(LIFETIME);
    studio.sync();
    studio.sync();
    studio.retry(uuid(900));
    studio.clock.advance(LIFETIME);
    expect(studio.calls.map((call) => call.id)).toEqual([uuid(900), uuid(900)]);
    await answered(studio, 1, "https://r2.example.com/2", studio.clock.now() + LIFETIME);
    expect(studio.assets()[0]?.accessUrl).toBe("https://r2.example.com/2");
  });

  test("add, undo, then a refresh: only the registry changes and the overlay stays undone", async () => {
    const studio = fakeStudio();
    studio.commands.addOverlayAtPlayhead(facts());
    studio.sync();
    await answered(studio, 0, "https://r2.example.com/1", T0 + LIFETIME);
    studio.undo();
    const undone = studio.document();
    studio.clock.advance(LIFETIME);
    await answered(studio, 1, "https://r2.example.com/2", studio.clock.now() + LIFETIME);
    expect(studio.document()).toBe(undone);
    expect(studio.document().studioEdits.mediaOverlays).toEqual([]);
    expect(studio.assets()[0]?.accessUrl).toBe("https://r2.example.com/2");
  });

  test("switching clips stops the first Studio's refresh; a late answer fills only its own registry", async () => {
    const clock = fakeClock();
    const calls: { id: string; answer: ReturnType<typeof deferred> }[] = [];
    const first = fakeStudio({ clock, calls });
    first.commands.addOverlayAtPlayhead(facts());
    first.sync();
    await answered(first, 0, "https://r2.example.com/1", T0 + LIFETIME);
    clock.advance(LIFETIME);
    expect(calls).toHaveLength(2);
    // The shell remounts for the next clip: the first resolver is disposed, the second has its own registry.
    first.dispose();
    const second = fakeStudio({ clock });
    const secondDocument = second.document();
    calls[1]!.answer.resolve({ url: "https://r2.example.com/late", expiresAt: iso(clock.now() + LIFETIME) });
    await flush();
    expect(first.assets()[0]?.accessUrl).toBe("https://r2.example.com/late");
    expect(second.assets()).toEqual([]);
    expect(second.document()).toBe(secondDocument);
    clock.advance(10 * LIFETIME);
    expect(calls).toHaveLength(2);
    expect(clock.pending()).toEqual([]);
  });

  test("bootstrap URLs an overlay uses are bounded from load and refreshed before the window ends", async () => {
    const loaded = { ...libraryVisualAsset(facts(901)), accessUrl: "https://r2.example.com/boot" };
    const scene = { ...libraryVisualAsset(facts(902)), accessUrl: "https://r2.example.com/scene" };
    const studio = fakeStudio({ assets: [loaded, scene] });
    studio.commands.addOverlayAtPlayhead(facts(901));
    studio.bound(T0);
    expect(studio.assets().find((asset) => asset.id === uuid(901))?.accessExpiresAt).toBe(T0 + LIFETIME);
    // A row no overlay uses keeps its URL and is never refreshed here.
    expect(studio.assets().find((asset) => asset.id === uuid(902))?.accessExpiresAt).toBeUndefined();
    expect(studio.calls).toHaveLength(0);
    studio.clock.advance(LIFETIME - MEDIA_ACCESS_REFRESH_MARGIN_MS);
    expect(studio.calls.map((call) => call.id)).toEqual([uuid(901)]);
  });

  test("the overlay bound leaves rows with an expiry or no URL alone, and returns the registry itself when nothing changes", () => {
    const ids = new Set([uuid(1), uuid(2)]);
    const unchanged = [libraryVisualAsset(facts(1)), { ...libraryVisualAsset(facts(2)), accessUrl: "https://x", accessExpiresAt: T0 + 1 }];
    expect(withOverlayAccessBound(unchanged, ids, T0)).toBe(unchanged);
  });

  test("Try again never touches a row the resolver cannot fetch", () => {
    const generated = { ...libraryVisualAsset(facts(1)), accessUrl: "https://x", provenance: "generated" as const };
    const missing = { ...libraryVisualAsset(facts(2)), accessUrl: "https://y", missing: true };
    expect(invalidateMediaAccess([generated, missing], uuid(1))).toEqual([generated, missing]);
    expect(invalidateMediaAccess([generated, missing], uuid(2))).toEqual([generated, missing]);
  });
});

test("an overlay's file facts come from its registry row", () => {
  expect(overlayAssetFacts(libraryVisualAsset(facts(1, "animated-image", 1.5)))).toEqual({ mediaKind: "animated-image", durationSec: 1.5 });
  expect(overlayAssetFacts(libraryVisualAsset(facts(1, "video", 8)))).toEqual({ mediaKind: "video", durationSec: 8 });
  expect(overlayAssetFacts(undefined)).toEqual({ mediaKind: "image", durationSec: null });
});
