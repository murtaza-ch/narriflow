import { describe, expect, test } from "bun:test";
import {
  type AudioRow,
  type CutoverStorage,
  type CutoverStore,
  cutoverSucceeded,
  type ObjectProbe,
  planAudioCutover,
  runAudioCutover,
} from "./asset-library-cutover";

const present = (sha256: string, over: Partial<Extract<ObjectProbe, { state: "present" }>> = {}): ObjectProbe => ({ state: "present", sizeBytes: 1000, contentType: "audio/mpeg", sha256, ...over });
const row = (id: string, over: Partial<AudioRow> = {}): AudioRow => ({ id, storageKey: `secret/key/${id}.mp3`, sizeBytes: null, fingerprint: null, contentType: null, ...over });
const SHA_A = "a".repeat(64);

describe("planAudioCutover", () => {
  test("a present object fills size, type and fingerprint; a missing one is soft-deleted", () => {
    const actions = planAudioCutover([row("1"), row("2")], new Map([["1", present(SHA_A)], ["2", { state: "missing" }]]));
    expect(actions).toEqual([
      { kind: "fill", id: "1", sizeBytes: 1000, contentType: "audio/mpeg", fingerprint: SHA_A },
      { kind: "soft_delete", id: "2" },
    ]);
  });

  test("a failed or unprobed row is a failure, never a guess", () => {
    expect(planAudioCutover([row("1"), row("2")], new Map([["1", { state: "failed" }]]))).toEqual([{ kind: "failure", id: "1" }, { kind: "failure", id: "2" }]);
  });

  test("a row that already has all three values needs nothing", () => {
    const complete = row("1", { sizeBytes: 5n, fingerprint: SHA_A, contentType: "audio/mpeg" });
    expect(planAudioCutover([complete], new Map())).toEqual([]);
  });

  test("two rows with the same bytes get the same fingerprint and both stay", () => {
    const actions = planAudioCutover([row("1"), row("2")], new Map([["1", present(SHA_A)], ["2", present(SHA_A)]]));
    expect(actions.map((action) => action.kind)).toEqual(["fill", "fill"]);
    expect(actions.map((action) => action.kind === "fill" && action.fingerprint)).toEqual([SHA_A, SHA_A]);
  });
});

/** An in-memory AudioAsset table that models the database constraint: live user rows need all three values. */
function fakeWorld(initial: AudioRow[], objects: Record<string, ObjectProbe | "throws">) {
  const table = initial.map((value) => ({ ...value, deletedAt: null as Date | null }));
  const memberships = new Set(initial.map((value) => value.id));
  const log: string[] = [];
  const store: CutoverStore = {
    async listIncomplete() { return table.filter((value) => !value.deletedAt && (value.sizeBytes === null || !value.fingerprint || !value.contentType)); },
    async fill(action) {
      log.push(`fill ${action.id}`);
      const target = table.find((value) => value.id === action.id)!;
      Object.assign(target, { sizeBytes: BigInt(action.sizeBytes), contentType: action.contentType, fingerprint: action.fingerprint });
    },
    async softDelete(id) {
      log.push(`softDelete ${id}`);
      memberships.delete(id);
      table.find((value) => value.id === id)!.deletedAt = new Date();
    },
    async validateConstraint() {
      log.push("validate");
      if (table.some((value) => !value.deletedAt && (value.sizeBytes === null || !value.fingerprint || !value.contentType))) throw new Error("constraint violated");
    },
  };
  const storage: CutoverStorage = {
    async probe(key) {
      const result = objects[key];
      if (result === "throws") throw new Error(`cannot read ${key}`);
      return result ?? { state: "missing" };
    },
  };
  return { table, memberships, log, store, storage };
}

describe("runAudioCutover", () => {
  const objects = (): Record<string, ObjectProbe | "throws"> => ({ "secret/key/1.mp3": present(SHA_A), "secret/key/2.mp3": present(SHA_A, { sizeBytes: 2000 }) });

  test("a dry run reads but writes nothing and does not touch the constraint", async () => {
    const world = fakeWorld([row("1"), row("2"), row("3")], objects());
    const summary = await runAudioCutover(world.store, world.storage, { apply: false });
    expect(summary).toEqual({ checked: 3, filled: 2, softDeleted: 1, failures: 0, constraintValidated: "not run" });
    expect(world.log).toEqual([]);
    expect(cutoverSucceeded(summary, false)).toBe(true);
  });

  test("apply fills present rows, soft-deletes a missing one with its memberships, then validates the constraint", async () => {
    const world = fakeWorld([row("1"), row("2"), row("3")], objects());
    const summary = await runAudioCutover(world.store, world.storage, { apply: true });
    expect(summary).toEqual({ checked: 3, filled: 2, softDeleted: 1, failures: 0, constraintValidated: true });
    expect(cutoverSucceeded(summary, true)).toBe(true);
    expect(world.log.at(-1)).toBe("validate");
    expect(world.memberships.has("3")).toBe(false);
    expect(world.memberships.has("1")).toBe(true);
    // The same bytes under two rows: same fingerprint, both live.
    expect(world.table.filter((value) => !value.deletedAt).map((value) => value.fingerprint)).toEqual([SHA_A, SHA_A]);
  });

  test("a second apply fills nothing and the validation still succeeds", async () => {
    const world = fakeWorld([row("1"), row("2")], objects());
    await runAudioCutover(world.store, world.storage, { apply: true });
    world.log.length = 0;
    const again = await runAudioCutover(world.store, world.storage, { apply: true });
    expect(again).toEqual({ checked: 0, filled: 0, softDeleted: 0, failures: 0, constraintValidated: true });
    expect(world.log).toEqual(["validate"]);
  });

  test("an object that fails to read does not stop the run, the constraint refuses, the exit is non-zero, and a rerun completes", async () => {
    const world = fakeWorld([row("1"), row("2"), row("3")], { ...objects(), "secret/key/2.mp3": "throws" });
    const first = await runAudioCutover(world.store, world.storage, { apply: true });
    expect(first).toEqual({ checked: 3, filled: 1, softDeleted: 1, failures: 1, constraintValidated: false });
    expect(cutoverSucceeded(first, true)).toBe(false);
    // The fault clears.
    const second = await runAudioCutover(world.store, { probe: async (key) => objects()[key] as ObjectProbe ?? { state: "missing" } }, { apply: true });
    expect(second).toEqual({ checked: 1, filled: 1, softDeleted: 0, failures: 0, constraintValidated: true });
    expect(cutoverSucceeded(second, true)).toBe(true);
  });

  test("a probe that returns failed is the same as one that throws", async () => {
    const world = fakeWorld([row("1")], { "secret/key/1.mp3": { state: "failed" } });
    const summary = await runAudioCutover(world.store, world.storage, { apply: true });
    expect(summary).toMatchObject({ failures: 1, constraintValidated: false });
  });

  test("a write that fails is a failure and the run goes on", async () => {
    const world = fakeWorld([row("1"), row("2")], objects());
    const fill = world.store.fill;
    world.store.fill = async (action) => { if (action.id === "1") throw new Error("db down"); return fill(action); };
    const summary = await runAudioCutover(world.store, world.storage, { apply: true });
    expect(summary).toMatchObject({ filled: 1, failures: 1, constraintValidated: false });
  });

  test("the summary names no key, url, title or user id", async () => {
    const world = fakeWorld([row("1"), row("3")], objects());
    const text = JSON.stringify(await runAudioCutover(world.store, world.storage, { apply: true }));
    expect(text).not.toContain("secret");
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["checked", "constraintValidated", "failures", "filled", "softDeleted"]);
  });
});
