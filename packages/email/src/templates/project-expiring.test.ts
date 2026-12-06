import { describe, expect, test } from "bun:test";
import { projectExpiring } from "./project-expiring";

describe("project expiring email", () => {
  const email = projectExpiring({
    projectTitle: "Founder interview",
    expiresAt: "2026-12-10T14:30:00.000Z",
    upgradeLink: "https://app.example/settings/billing",
  });

  test("says when the project expires and that Free keeps projects 3 days", () => {
    expect(email.subject).toBe("Founder interview expires in about 24 hours");
    expect(email.text).toContain(
      "Projects on the Free plan are kept for 3 days. Founder interview expires on Dec 10, 2026, 14:30 UTC. Upgrade before then to keep it. After that it can't be recovered.",
    );
    expect(email.html).toContain("Upgrade before then to keep it.");
  });

  test("does not call expiry a deletion at the deadline", () => {
    expect(email.text).not.toContain("permanent deletion");
    expect(email.html).not.toContain("permanent deletion");
  });
});
