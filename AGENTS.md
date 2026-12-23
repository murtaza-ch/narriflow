# AGENTS.md

Narriflow turns long videos into short, captioned, virality-scored clips
(OpusClip-class), plus content repurposing, dubbing, and social publishing.
Bun + Turborepo monorepo.

## Engineering principles

Slowness is a bug. Never mistake patience for progress. When a workflow drags, stop waiting it out; diagnose the bottleneck, fix it before you run it again, and record reusable findings in your project notes.

## Git and releases

- Work on `dev` in the main checkout. No worktrees or feature branches; this overrides any skill that creates them. Parallel agents own disjoint files.
- Other sessions share this tree and its git index. Stage new files by name (`git add <paths>`) and commit by name (`git commit <paths>`), never with `git add -A` or `git commit -a`. Leave changes you did not make alone.
- Commit finished work locally. Push or deploy only when the owner asks: a push to `dev` deploys the web app.
- Deploy the Worker from a clean export of the commit (`git archive <sha>`), never from this working tree. Never use `wrangler rollback`: it also reverts the Worker's secrets. See `docs/runbooks/api-deployment-checks.md`.
- Narriflow has no production users or data. Replace an old path or data shape in the same change and reset local test data: no dual reads or writes, legacy parsers or shadow modes. Fallbacks in the product contract, such as typed degradation when analysis is unavailable, stay.

## Boundaries

- Before changing `apps/web` or `apps/api`, read that folder's `AGENTS.md`. `apps/admin/README.md` has the recipe for a dashboard page.
- `apps/web` and `apps/admin` are browser clients of the API. They never import `@narriflow/{services,db,auth,mcp-core,email,api}`.
- Clerk versions differ: `apps/web` uses `@clerk/nextjs` 6 (Core 2) and `apps/admin` uses `@clerk/react` 6 (Core 3, the current SDK). The `clerk` skill's version table gets the admin one wrong.
- Business logic lives in `packages/services`. Zod schemas live in `packages/validators`.
- `apps/media` executors (Modal and the laptop fetch agent) hold no database credential. Every mutation goes through signed API commands.
- Studio preview and export must match, so both draw from shared packages: `composition-plan`, `caption-scene`, `caption-emoji`, `motion-graphics`. Change the shared package, never one side.
- Caption preview, burn-in and subtitle files share one cue model: `deriveCaptionCues` in `packages/composition-plan/src/clip-composition-plan.ts` and `CAPTION_POSITION_Y_DEFAULTS` in `packages/validators/src/caption-preset.ts`. Never fork it.

## Critical paths (where bugs hurt most)

- Plan catalog (prices, credits, features, limits): `packages/validators/src/pricing.ts`. Every plan check goes through `hasFeature`/`planLimits` or `requirePlanFeature`/`requireWithinPlanLimit` (`packages/services/src/plan-features.ts`), never a bare tier comparison.
- Credits and capacity: `packages/services/src/processing-usage.ts`. Stripe billing: `packages/services/src/{workspace-billing,billing}.service.ts`.
- Request admission: `apps/api/src/http/request-policy.ts` and each domain's `admission.ts` (ADR 0009). Web-side gating: `apps/web/app/_components/workspace-query-gate.tsx`.
- Staff access: `apps/api/src/http/admin.ts`, `packages/auth/src/staff.ts`. Every staff change goes through `packages/services/src/admin/admin-action.ts` (ADR 0036).
- Upload admission, verification and ingest handoff: `packages/services/src/upload-session.service.ts`.
- Execution authority and recovery: `packages/services/src/{executor-control,execution-dispatch,workflow-run-lifecycle}.ts`. Durable scheduling: `apps/api/src/workflows`.
- Clip render: `apps/media/src/tasks/clip-render-attempt.ts`, `apps/media/src/composition-ffmpeg-adapter.ts`.
- Social publishing: `packages/services/src/{publication-execution,social-publication-attempt,social-publication-recovery}.ts`.

## Verification

- While working, run the test files you touched: `bun test <path>`.
- Before calling work done, run `bun run lint`, `bun run typecheck` and `bun run test`. For API changes add `bun run --cwd apps/api <script>` for `test:inventory`, `openapi:check` and `build:worker`. For web changes add `bun run check:web-split`.
- These checks read the whole shared tree, including other sessions' uncommitted files. If one fails only in files you did not touch, report it and leave those files alone.
- The pre-push hook runs all of these plus `bun run env:check`. There is no CI. Ask before pushing with `--no-verify`.
- The owner disabled PostgreSQL gates and heavy suites on 2026-11-04: `test:*:db` scripts, full `next build`, Docker native images, workerd gates, MCP integration, Zapier and Make suites, the dependency audit. Do not run or recreate them. A change to Postgres behaviour therefore has no automated gate, so review it closely.

## Conventions

- Use the vocabulary in `GLOSSARY.md`. Read the ADRs for the area you are changing (`docs/adr/README.md` is the index). If a proposal conflicts with an ADR, say so and give the evidence for reopening it.
- Style with the tokens in `packages/ui/src/theme.ts`. Blue `accent` marks interactive state (focus, checked, selected, current, progress). Neutral `brand` is for primary buttons, text and surfaces. The Studio follows the same roles through `studio.*`.
- Structured logs: `console.warn(JSON.stringify({ level, message, ...ctx }))`.
- In `packages/services`, `<concept>-runtime.ts` holds a module's production wiring and `<concept>.ts` its injected implementation. `.service.ts` marks a service implementation.
- Specs and tickets are local Markdown in `.scratch/`: `docs/agents/issue-tracker.md`. Blog posts follow `docs/agents/blog.md`.

## Environment and database

- Local and deployed development share one Neon database, R2 bucket, Worker and Modal workspace. Local work changes real shared data. Never point a local API at one environment's database and another's scheduler. Resource IDs and setup: `docs/runbooks/environments.md`.
- Env files are app-local (`apps/api/.dev.vars`, `apps/web/.env.local`, `packages/db/.env`), never a root `.env`; do not let `neon env pull` write one. Run `bun run env:check` before starting the apps.
- Migrations are SQL files in `packages/db/prisma/migrations`. After adding one, run `bun run --cwd apps/api migrations:generate` and `bun run --cwd packages/db prisma:generate`, and commit `apps/api/src/generated/database-migrations.json` with it. Never run `prisma:migrate:dev` or `prisma:push:test`: they change the shared database at once.
- Apply pending migrations together, just before deploying the code that needs them: `bun run --cwd packages/db prisma:migrate:deploy`. The running Worker shares the database, so first check that its current code still works on the new schema.
