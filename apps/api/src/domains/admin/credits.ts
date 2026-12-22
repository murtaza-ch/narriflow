import type { readAdminCreditDays } from "@narriflow/services/admin/credit-days";
import type { AdminCredits } from "@narriflow/services/admin/credits";
import {
  adminCreditDaysQuery,
  adminCreditGrantsQuery,
  adminCreditReasonSchema,
  adminCreditUsageQuery,
  adminGrantCreditsSchema,
  adminRemoveLimitOverrideSchema,
  adminSetLimitOverrideSchema,
  overridableLimitKeySchema,
} from "@narriflow/validators/admin/credits";
import { z } from "zod";
import { adminActionRequest } from "../../http/admin";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";
import { uuidParams } from "../platform/params";
import { found } from "./found";

const read = { kind: "staff", permission: "platform.read" } as const;

export const creditsAdmission = {
  "GET /admin/credits/workspaces/:workspaceId": read,
  "GET /admin/credits/workspaces/:workspaceId/grants": read,
  "GET /admin/credits/workspaces/:workspaceId/usage": read,
  "GET /admin/workspaces/:workspaceId/credits/daily": read,
  "POST /admin/credits/workspaces/:workspaceId/grants": { kind: "staff", permission: "credits.grant", audit: "credits.grant" },
  "POST /admin/credits/workspaces/:workspaceId/grants/:grantId/revoke": { kind: "staff", permission: "credits.grant", audit: "credits.revoke" },
  "PUT /admin/credits/workspaces/:workspaceId/overrides/:limitKey": { kind: "staff", permission: "limits.override", audit: "limits.set" },
  "POST /admin/credits/workspaces/:workspaceId/overrides/:limitKey/remove": { kind: "staff", permission: "limits.override", audit: "limits.remove" },
  "POST /admin/credits/workspaces/:workspaceId/projects/:projectId/refund": { kind: "staff", permission: "usage.refund", audit: "usage.refund" },
} as const satisfies AdmissionTable;

/** Services the credits routes call. `credits-runtime.ts` supplies the production instances. */
export interface CreditsRouteDeps {
  credits: AdminCredits;
  creditDays: typeof readAdminCreditDays;
}

const target = (workspaceId: string) => ({ type: "workspace" as const, id: workspaceId, workspaceId });

export function createCreditsRoutes({ credits, creditDays }: CreditsRouteDeps) {
  const overrideParams = validate("param", z.object({ workspaceId: z.string().uuid(), limitKey: overridableLimitKeySchema }));
  return createRouteApp(creditsAdmission)
    .get("/admin/credits/workspaces/:workspaceId", uuidParams("workspaceId"), async (c) =>
      c.json(found(await credits.read(c.req.valid("param").workspaceId))),
    )
    .get("/admin/credits/workspaces/:workspaceId/grants", uuidParams("workspaceId"), validate("query", adminCreditGrantsQuery), async (c) =>
      c.json(found(await credits.grants(c.req.valid("param").workspaceId, c.req.valid("query")))),
    )
    .get("/admin/credits/workspaces/:workspaceId/usage", uuidParams("workspaceId"), validate("query", adminCreditUsageQuery), async (c) =>
      c.json(await credits.usage(c.req.valid("param").workspaceId, c.req.valid("query"))),
    )
    .get("/admin/workspaces/:workspaceId/credits/daily", uuidParams("workspaceId"), validate("query", adminCreditDaysQuery), async (c) =>
      c.json(await creditDays(c.req.valid("param").workspaceId, c.req.valid("query").days)),
    )
    .post("/admin/credits/workspaces/:workspaceId/grants", uuidParams("workspaceId"), validate("json", adminGrantCreditsSchema), async (c) => {
      const { workspaceId } = c.req.valid("param");
      const command = c.req.valid("json");
      const request = adminActionRequest(c, { target: target(workspaceId), input: command, reason: command.reason });
      return c.json(await credits.grant(workspaceId, command, request));
    })
    .post("/admin/credits/workspaces/:workspaceId/grants/:grantId/revoke", uuidParams("workspaceId", "grantId"), validate("json", adminCreditReasonSchema), async (c) => {
      const { workspaceId, grantId } = c.req.valid("param");
      const { reason } = c.req.valid("json");
      const request = adminActionRequest(c, { target: target(workspaceId), input: { grantId, reason }, reason });
      return c.json(await credits.revoke(workspaceId, grantId, request));
    })
    .put("/admin/credits/workspaces/:workspaceId/overrides/:limitKey", overrideParams, validate("json", adminSetLimitOverrideSchema), async (c) => {
      const { workspaceId, limitKey } = c.req.valid("param");
      const command = c.req.valid("json");
      const request = adminActionRequest(c, { target: target(workspaceId), input: { limitKey, ...command }, reason: command.reason });
      return c.json(await credits.setOverride(workspaceId, limitKey, command, request));
    })
    .post("/admin/credits/workspaces/:workspaceId/overrides/:limitKey/remove", overrideParams, validate("json", adminRemoveLimitOverrideSchema), async (c) => {
      const { workspaceId, limitKey } = c.req.valid("param");
      const { reason, reviewedAt } = c.req.valid("json");
      const request = adminActionRequest(c, { target: target(workspaceId), input: { limitKey, reason, reviewedAt }, reason });
      return c.json(await credits.removeOverride(workspaceId, limitKey, reviewedAt, request));
    })
    .post("/admin/credits/workspaces/:workspaceId/projects/:projectId/refund", uuidParams("workspaceId", "projectId"), validate("json", adminCreditReasonSchema), async (c) => {
      const { workspaceId, projectId } = c.req.valid("param");
      const { reason } = c.req.valid("json");
      const request = adminActionRequest(c, { target: target(workspaceId), input: { projectId, reason }, reason });
      return c.json(await credits.refund(workspaceId, projectId, reason, request));
    });
}

export type CreditsRoutes = ReturnType<typeof createCreditsRoutes>;
