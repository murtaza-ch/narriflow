import { describe, expect, test } from "bun:test";
import type { BrandProfileUpdateInput, BrandVisualIdentity } from "@narriflow/validators";
import { ProfileWriteQueue, type AcknowledgedProfile } from "./profile-write-queue";

const base: BrandVisualIdentity = { primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: null, logo: null };
const logo = { storageKey: "workspaces/w/brand-logos/k.png", position: "bot-right" as const, opacity: 80, scalePct: 15 };

/** A server that applies each PATCH like the API (whole identity replaced, revision checked) once the test releases it. */
function server(initial: AcknowledgedProfile = { revision: 1, identity: base }) {
  let state = initial;
  const sent: BrandProfileUpdateInput[] = [];
  const waiting: Array<() => void> = [];
  const failures: unknown[] = [];
  const queue = new ProfileWriteQueue(initial, {
    send: (body) => {
      sent.push(body);
      return new Promise((resolve, reject) => {
        waiting.push(() => {
          if (body.revision !== state.revision) return reject(Object.assign(new Error("conflict"), { kind: "conflict" }));
          state = { revision: state.revision + 1, identity: body.identity ?? state.identity };
          resolve(state);
        });
      });
    },
    onFailure: (error) => failures.push(error),
  });
  const release = async () => {
    await Promise.resolve();
    waiting.shift()?.();
    // Let the queue take the response and start its next write.
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
  };
  return { queue, sent, release, failures, state: () => state, edit: (next: AcknowledgedProfile) => (state = next) };
}

describe("the profile write queue", () => {
  test("two quick edits never start from the same revision", async () => {
    const { queue, sent, release } = server();
    const first = queue.patch({ name: "Acme" });
    const second = queue.patch({ approvalRule: "approval_required" });
    await release();
    await release();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(sent.map((body) => body.revision)).toEqual([1, 2]);
  });

  test("a colour saved while a logo upload is in flight is not reverted by the logo write", async () => {
    const { queue, sent, release, state } = server();
    // The upload starts (presign and PUT happen outside the queue) ...
    // ... and the colour is picked and saved meanwhile.
    const colour = queue.editIdentity((identity) => ({ ...identity, primaryColor: "#FF3355" }));
    await release();
    expect(await colour).toBe(true);
    // The upload finishes: only its logo change is sent, merged onto the acknowledged identity.
    const upload = queue.editIdentity((identity) => ({ ...identity, logo }));
    await release();
    expect(await upload).toBe(true);
    expect(sent[1]!.identity).toEqual({ ...base, primaryColor: "#FF3355", logo });
    expect(sent[1]!.revision).toBe(2);
    expect(state().identity.primaryColor).toBe("#FF3355");
  });

  test("edits made while a write is in flight go out together, built on the acknowledged identity", async () => {
    const { queue, sent, release } = server();
    void queue.editIdentity((identity) => ({ ...identity, primaryColor: "#000000" }));
    for (let tick = 0; tick < 3; tick += 1) await Promise.resolve();
    expect(sent).toHaveLength(1);
    // The first edit is sending; the next two wait and coalesce into one write.
    void queue.editIdentity((identity) => ({ ...identity, logo }));
    void queue.editIdentity((identity) => ({ ...identity, logo: identity.logo && { ...identity.logo, position: "top-left" } }));
    expect(queue.view().identity).toEqual({ ...base, primaryColor: "#000000", logo: { ...logo, position: "top-left" } });
    expect(queue.view().status).toBe("saving");
    await release();
    await release();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ revision: 2, identity: { ...base, primaryColor: "#000000", logo: { ...logo, position: "top-left" } } });
    expect(queue.view().status).toBe("saved");
  });

  test("a preview shows at once and writes nothing until it is committed", async () => {
    const { queue, sent, release } = server({ revision: 1, identity: { ...base, logo } });
    await queue.editIdentity((identity) => ({ ...identity, logo: identity.logo && { ...identity.logo, opacity: 40 } }), { commit: false });
    expect(queue.view().identity.logo?.opacity).toBe(40);
    expect(sent).toHaveLength(0);
    const commit = queue.editIdentity((identity) => ({ ...identity, logo: identity.logo && { ...identity.logo, opacity: 45 } }));
    await release();
    expect(await commit).toBe(true);
    expect(sent[0]!.identity?.logo?.opacity).toBe(45);
  });

  test("an edit from another session is refused once, dropped, and the refetched profile becomes the base", async () => {
    const { queue, release, failures, edit, sent } = server();
    edit({ revision: 5, identity: { ...base, secondaryColor: "#2438E8" } });
    const refused = queue.editIdentity((identity) => ({ ...identity, primaryColor: "#000000" }));
    await release();
    expect(await refused).toBe(false);
    expect(failures).toHaveLength(1);
    expect(queue.view()).toEqual({ identity: base, status: "failed" });
    queue.adopt({ revision: 5, identity: { ...base, secondaryColor: "#2438E8" } });
    const retry = queue.editIdentity((identity) => ({ ...identity, primaryColor: "#000000" }));
    await release();
    expect(await retry).toBe(true);
    expect(sent[1]).toEqual({ revision: 5, identity: { ...base, secondaryColor: "#2438E8", primaryColor: "#000000" } });
    expect(queue.view().status).toBe("saved");
  });

  test("an older refetch never replaces a newer acknowledged profile", async () => {
    const { queue, release } = server();
    void queue.patch({ name: "Acme" });
    await release();
    queue.adopt({ revision: 1, identity: { ...base, primaryColor: "#123456" } });
    expect(queue.view().identity.primaryColor).toBe("#FFFFFF");
  });
});

describe("what the queue reports as saved", () => {
  test("a delayed response never rolls the base back below a newer refetch", async () => {
    const { queue, sent, release, edit } = server();
    const rename = queue.patch({ name: "Acme" });
    for (let tick = 0; tick < 3; tick += 1) await Promise.resolve();
    // The rename lands (revision 2) and another session saves (revision 3); the refetch arrives first.
    queue.adopt({ revision: 3, identity: { ...base, secondaryColor: "#2438E8" } });
    await release();
    expect(await rename).toBe(true);
    edit({ revision: 3, identity: { ...base, secondaryColor: "#2438E8" } });
    const next = queue.patch({ approvalRule: "approval_required" });
    await release();
    expect(await next).toBe(true);
    expect(sent[1]!.revision).toBe(3);
    expect(queue.view().identity.secondaryColor).toBe("#2438E8");
  });

  test("a logo attachment queued behind a refused rename is refused too, never reported saved", async () => {
    const { queue, sent, release, edit, failures } = server();
    edit({ revision: 4, identity: base });
    const rename = queue.patch({ name: "Acme" });
    const attach = queue.editIdentity((identity) => ({ ...identity, logo }));
    await release();
    expect(await rename).toBe(false);
    expect(await attach).toBe(false);
    expect(sent).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(queue.view().status).toBe("failed");
  });

  test("an edit made after the refusal starts a new write instead of joining the dropped one", async () => {
    const { queue, sent, release, edit } = server();
    edit({ revision: 4, identity: base });
    const rename = queue.patch({ name: "Acme" });
    const dropped = queue.editIdentity((identity) => ({ ...identity, primaryColor: "#000000" }));
    await release();
    expect(await rename).toBe(false);
    expect(await dropped).toBe(false);
    queue.adopt({ revision: 4, identity: base });
    const fresh = queue.editIdentity((identity) => ({ ...identity, logo }));
    await release();
    expect(await fresh).toBe(true);
    expect(sent.at(-1)).toEqual({ revision: 4, identity: { ...base, logo } });
  });

  test("a settling change is written at once when the screen goes away", async () => {
    const { queue, sent, release } = server();
    queue.settleIdentity((identity) => ({ ...identity, primaryColor: "#FF3355" }), { key: "colors", delayMs: 60_000 });
    expect(queue.view().identity.primaryColor).toBe("#FF3355");
    expect(sent).toHaveLength(0);
    queue.flush();
    await release();
    expect(sent).toEqual([{ revision: 1, identity: { ...base, primaryColor: "#FF3355" } }]);
    queue.flush();
    expect(sent).toHaveLength(1);
  });

  test("a refused write cancels a colour still settling: it is never written later", async () => {
    const { queue, sent, release, edit } = server();
    edit({ revision: 5, identity: base });
    const rename = queue.patch({ name: "Acme" });
    queue.settleIdentity((identity) => ({ ...identity, primaryColor: "#FF3355" }), { key: "colors", delayMs: 20 });
    await release();
    expect(await rename).toBe(false);
    expect(queue.view()).toEqual({ identity: base, status: "failed" });
    queue.adopt({ revision: 5, identity: base });
    await new Promise((resolve) => setTimeout(resolve, 40));
    queue.flush();
    expect(sent).toHaveLength(1);
  });

  test("only a settling change's last value is written", async () => {
    const { queue, sent, release } = server();
    queue.settleIdentity((identity) => ({ ...identity, primaryColor: "#111111" }), { key: "colors", delayMs: 60_000 });
    queue.settleIdentity((identity) => ({ ...identity, primaryColor: "#222222" }), { key: "colors", delayMs: 60_000 });
    queue.flush();
    await release();
    expect(sent.map((body) => body.identity?.primaryColor)).toEqual(["#222222"]);
  });
});

describe("previews per control", () => {
  test("a colour being picked and a logo slider being dragged show together", async () => {
    const { queue, sent } = server({ revision: 1, identity: { ...base, logo } });
    await queue.editIdentity((identity) => ({ ...identity, primaryColor: "#FF3355" }), { commit: false, key: "colors" });
    await queue.editIdentity((identity) => ({ ...identity, logo: identity.logo && { ...identity.logo, scalePct: 30 } }), { commit: false, key: "logo" });
    expect(queue.view().identity).toEqual({ ...base, primaryColor: "#FF3355", logo: { ...logo, scalePct: 30 } });
    queue.discardPreview("logo");
    expect(queue.view().identity).toEqual({ ...base, primaryColor: "#FF3355", logo });
    expect(sent).toHaveLength(0);
  });
});
