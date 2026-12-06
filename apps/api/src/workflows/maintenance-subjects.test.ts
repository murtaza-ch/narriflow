import { expect, test } from "bun:test";
import { isMaintenanceRuntimeSubject } from "./maintenance-subjects";

test("the Worker router sends every maintenance runtime subject, the closure inventory included, to the runtime", () => {
  const workspaceId = "0b6f3c1e-8f0a-4c4b-9a55-2f7d9d1a6e42";
  for (const id of [
    "mt1.d.1796256000000.dispatches",
    "rs2.1.2.3.1796256000000.attempts",
    `pr1.${workspaceId}.1796256000000.1796256000000.keys`,
    `pw1.${workspaceId}.1796256000000`,
    `wc1.${workspaceId}.1796256000000.rows`,
    `wc1.${workspaceId}.1796256000000.storage.0.${workspaceId.replaceAll("-", "")}`,
  ]) expect(isMaintenanceRuntimeSubject(id)).toBe(true);
  for (const id of ["mc1.abc", "wn1.abc", "wc2.x", "wc1", "xwc1.a"]) expect(isMaintenanceRuntimeSubject(id)).toBe(false);
});
