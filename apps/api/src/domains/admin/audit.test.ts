import { describe, expect, spyOn, test } from "bun:test";
import { adminAudit } from "@narriflow/services/admin/audit";
import type { ApiConfig } from "../../config";
// First, so the cycle through `index` is loaded from the side that could break.
import { createAuditRouteDeps } from "./audit-runtime";

describe("audit filter choices", () => {
  test("offer the actions routes declare and the allowlisted staff", async () => {
    const facets = spyOn(adminAudit, "facets").mockResolvedValue({ actions: [], staff: [] });
    const allowlist = new Set(["user_founder"]);
    await createAuditRouteDeps({ staffAllowlist: allowlist } as unknown as ApiConfig).audit.facets();

    const [actions, staff] = facets.mock.calls[0]!;
    expect(actions).toContain("job.import.retry");
    expect(actions).toContain("announcement.publish");
    expect(new Set(actions).size).toBe(actions.length);
    expect(staff).toBe(allowlist);
    facets.mockRestore();
  });
});
