# The admin dashboard is a separate browser client of the same API, admitted by its own staff chain

**Status:** accepted, 2026-12-22.

## Context

Narriflow's staff need to find people and Workspaces, see why something failed, and correct credits, plans and access. The tool has to reach every Workspace, which is the authority the customer API is built never to give.

## Decision

- **A separate app, `apps/admin`,** on its own origin: Vite, React, TanStack Router, Query and Table, and `@narriflow/ui`. It is a client-rendered page behind a sign-in, so it needs no server of its own. Like web, it holds no secret and imports no backend package.
- **The same API Worker serves it at `/api/admin`,** through its own Hono chain. The chain exists only when `ADMIN_ORIGIN` is set. It accepts only sessions issued to that origin (Clerk `azp`), and the customer chain refuses them, so neither app's token works in the other.
- **Staff is a separate fact from Workspace membership.** Each route declares one staff permission; four roles map to permissions in one place. `PLATFORM_STAFF_CLERK_USER_IDS` names people who are always Owner, so nobody can be locked out by a database row. Risky routes also need a sign-in confirmed in the last ten minutes.
- **Every change goes through one admin action.** It takes a reason and an idempotency key, and writes the audit event. A database-only action commits both together. An action that calls Stripe or Clerk records that it started, then its outcome.
- **Staff look inside a Workspace through a Support Session:** one person, one Workspace, 30 minutes, read only. The gate refuses every customer route that does not declare `support: true`, so a new route is closed until someone opens it.
- **Plans stay in code.** Staff adjust one Workspace with Credit Grants and Limit Overrides. The limit in force is the larger of the plan's and the override's, so an expired override can never take away what was paid for.
- **Suspension is a column, not a billing state.** `suspendedAt` is set and cleared only by staff. Billing keeps its own facts underneath, and lifting a suspension projects the status again from the plan and members of that moment.
- **Staff see details, not content.** Lists and job pages carry names, states, errors and costs. Seeing a customer's video or transcript takes a Support Session, which is audited.

## Alternatives

- **An `/admin` area in `apps/web`.** One deployment fewer, but it ships staff screens beside the customer app and shares its origin, session and release cycle.
- **An off-the-shelf admin panel over the database.** Fast for tables, but it would bypass the usage lock, billing and the audit.
- **Clerk impersonation for "log in as".** It gives a full session with write access, where the requirement is view only.

## Consequences

- Three browser origins need configuration: web, admin and API.
- A new customer read is hidden from Support Sessions until it declares `support: true`.
- Revenue figures come from list prices, not Stripe invoices, and AI model cost is not recorded per Workspace.
- An account that signs in only with Google cannot confirm its identity again, so it cannot take risky actions until it has a password or passkey.
