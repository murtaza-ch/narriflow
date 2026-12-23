# API rules

- Each customer domain is `src/domains/<domain>/{routes,admission,runtime}.ts`. Staff routes differ: `src/domains/admin/<resource>.ts` holds one resource's admission table and handlers, with `<resource>-runtime.ts` beside it (recipe: `apps/admin/README.md`). Routes admit, validate, call `packages/services` and serialize; business logic stays in services.
- Declare every route's capability, rate scope or independent trust in its admission table. `bun run --cwd apps/api test:inventory` fails on an undeclared route or a phantom declaration.
- After changing a public REST route, run `bun run --cwd apps/api openapi:generate` and commit `packages/api-client/src/openapi/public-v1.json`.
- Import narrow `@narriflow/services/<module>` exports. The full services barrel is banned from the Worker bundle; `bun run --cwd apps/api build:worker` audits it.
- Build links from `WEB_ORIGIN`, `API_ORIGIN` and `ADMIN_ORIGIN`, never from the `Host` header. Human links use the web origin; callbacks, webhooks, MCP and REST use the API origin.
- Support Sessions can read only customer routes that declare `support: true` (`src/http/support-session.ts`).
- Workflows and the wake Queue only schedule references. PostgreSQL owns execution state (ADR 0019).
