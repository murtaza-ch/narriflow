import { describe, expect, test } from "bun:test";
import { retentionNotice } from "./retention-notice";
import { retentionNotice as fromWorker } from "../worker";

const base = {
  planName: "Business",
  workspaceName: "Acme Studio",
  projectCount: 40,
  deadline: "2027-02-01T10:00:00.000Z",
  postCount: 3,
  billingLink: "https://app.narriflow.example/settings/billing",
};

describe("retention notice email", () => {
  test("the worker entry exports the template", () => {
    expect(fromWorker).toBe(retentionNotice);
  });

  test("start: subject and body follow the policy copy with the values substituted", () => {
    const mail = retentionNotice({ ...base, milestone: "start" });
    expect(mail.subject).toBe("Your Business plan has ended. Your projects stay until Feb 1, 2027");
    expect(mail.text).toContain(
      "Your workspace Acme Studio is now on the Free plan. The 40 projects from your paid plan stay until Feb 1, 2027, 10:00 UTC, then expire. 3 scheduled posts won't be sent. Subscribe again before Feb 1, 2027, 10:00 UTC to keep these projects.",
    );
    expect(mail.text).toContain(base.billingLink);
    expect(mail.html).toContain(`href="${base.billingLink}"`);
  });

  test("start: no queued posts leaves the sentence out, and a missing plan reads paid", () => {
    const mail = retentionNotice({ ...base, milestone: "start", planName: null, postCount: 0 });
    expect(mail.subject).toBe("Your paid plan has ended. Your projects stay until Feb 1, 2027");
    expect(mail.text).not.toContain("scheduled post");
  });

  test("start: one project and one post use singular grammar", () => {
    const mail = retentionNotice({ ...base, milestone: "start", projectCount: 1, postCount: 1 });
    expect(mail.text).toContain("The 1 project from your paid plan stays until");
    expect(mail.text).toContain("then expires. 1 scheduled post won't be sent.");
    expect(mail.text).toContain("to keep this project.");
  });

  test("7 days: subject and body", () => {
    const mail = retentionNotice({ ...base, milestone: "days_7" });
    expect(mail.subject).toBe("7 days left to keep 40 projects");
    expect(mail.text).toContain(
      "40 projects in Acme Studio expire on Feb 1, 2027, 10:00 UTC. Download what you need, or subscribe again to keep them.",
    );
    expect(mail.text).not.toContain("scheduled post");
  });

  test("1 day: the 7-day body with tomorrow", () => {
    const mail = retentionNotice({ ...base, milestone: "days_1" });
    expect(mail.subject).toBe("40 projects expire tomorrow");
    expect(mail.text).toContain(
      "40 projects in Acme Studio expire tomorrow, Feb 1, 2027, 10:00 UTC. Download what you need, or subscribe again to keep them.",
    );
  });

  test("a Workspace name is escaped in the HTML and left as written in the text", () => {
    const mail = retentionNotice({ ...base, milestone: "days_7", workspaceName: `<b>"Acme" & Co</b>` });
    expect(mail.html).toContain("&lt;b&gt;&quot;Acme&quot; &amp; Co&lt;/b&gt;");
    expect(mail.html).not.toContain("<b>");
    expect(mail.text).toContain(`<b>"Acme" & Co</b>`);
  });
});
