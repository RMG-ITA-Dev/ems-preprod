# Ruizmier ERM — Operations Reference

**Single source of truth** for tooling, project conventions, edge functions, and the Lovable deployment workflow. All agent instruction files and the README link here rather than duplicating this content.

| Consumer | Entry file | Reads this doc via |
|----------|------------|--------------------|
| Claude Code | `CLAUDE.md` | Link |
| Codex / GitHub Copilot | `AGENTS.md` | Link |
| Lovable.dev | `.lovable/instructions.md` | Link |
| Human contributors | `README.md` | Link |
| Greptile (PR review) | — | Reads this file directly |
| GitHub (rendered docs) | — | Reads this file directly |

> **Maintenance rule**: update this file only. The four pointer files above must not duplicate its content. When you add a new edge function, a new Lovable prompt, or change a do-not-edit rule, edit `docs/operations.md` — nothing else.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18 + Vite + TypeScript |
| UI | Tailwind CSS + shadcn/ui (Radix primitives) |
| Backend | Supabase (Lovable Cloud) — project ID `ugqxfnrxvksiltwxzist` |
| State | TanStack Query v5 + React Context |
| Forms | react-hook-form + Zod |
| i18n | react-i18next (EN/ES) |
| Testing | Vitest + React Testing Library |

---

## Key Conventions

- **Date format**: DD/MM/YYYY (Spanish locale default throughout the UI).
- **Numeric input**: locale-aware — Spanish uses commas as the decimal separator. Use `<NumericInput />`, never raw `<input type="number">`.
- **Currency**: multi-currency (USD and BOB). Cells show zero decimals and no currency sign; the currency lives in the column header.
- **Text**: every visible string goes through `react-i18next` (`t("key")`). Never hardcode English or Spanish.
- **Roles** (`app_role` enum): `admin | partner | director | manager | senior | semisenior | staff | viewer | sqr | specialist_it | specialist_tax`.

### Files that must never be hand-edited

| File | Why |
|------|-----|
| `src/integrations/supabase/types.ts` | Auto-generated from the Supabase schema |

`supabase/config.toml`: no longer Lovable-managed (the team moved off Lovable as the
backend administrator, 2026-09). The top-level project settings are hand-maintained
directly in the repo; the per-function `[functions.<name>]` blocks (`dashboard-data`,
`manage-auth-user`, `secure-signin`, `exchange-rate-sync`, ...) have always been added by
hand alongside each function's own migration/commit — that was already the practice
before this note existed, it just wasn't documented here. Note that `project_id` still points
at the Lovable Cloud project, so every CLI command against a different environment needs an
explicit `--project-ref`.

### Scheduler feature flag

`VITE_SCHEDULER_ENABLED` (`src/lib/schedulerFeature.ts`) gates the entire Scheduler module — 4 routes, sidebar/mobile-drawer nav, the staffing sections of Engagement/Work Order forms, and the Timesheet advisory RPC. Fail-closed: only the exact literal `"true"` enables it; absent, empty, or any other value disables it. It is **not** an authorization mechanism — server-side role checks and RLS still gate everything when it's on.

| Environment | How it's set |
|---|---|
| Operator-managed environments (local dev, integration Supabase) | `.env.local` (gitignored, Vite gives it precedence) |
| Railway build | Railway's build-time variables (see "Build-time variables on Railway") |
| Lovable-built environment | Lovable's own environment-variable mechanism. The root `.env` is **no longer tracked** (it is gitignored; `.env.example` documents the names), so a Lovable-triggered `.env` regeneration is not something this repo can rely on — a missing flag stays disabled (fail-closed, never fail-open) |

Activation order: migrate the target Supabase → verify schema/RLS contract → deploy `scheduler-data` and `scheduler-gaps` there → smoke test → only then set the flag. Functional rollback is removing the variable — migrations are forward-only and are never rolled back to disable the feature. Full detail: `docs/scheduler/fase_7/scheduler-fase-7-habilitacion-y-rollback.md`.

---

## Backend (Supabase)

- Supabase project ID: `ugqxfnrxvksiltwxzist`
- 13 Edge Functions en el repo, 12 desplegables (inventory below). `test-minmax-settings` se eliminó el
  02/10/2026 y `test-resubmission-state` quedó **sin desplegar**: son arneses de prueba que llaman RPC de
  negocio con `service_role` y sin comprobación de llamador, así que desplegados eran alcanzables por
  cualquiera con la clave publishable (barrido de seguridad, `bugs/seguridad/barrido_report.md`). Las
  cuatro validaciones de `test-minmax-settings` ya están dentro de la propia RPC; los escenarios S1–S15 de
  `test-resubmission-state`, en cambio, **no tienen equivalente en `npm test`** — son la única cobertura de
  integración de `submit_timesheet_safe` y `enforce_holiday_blocking`, y su destino es portarlos a
  `supabase/tests/` (harness RLS, base efímera local) en vez de ejecutarlos contra un proyecto vivo.
  Borrar el código del repo **no** retira una función ya desplegada: en cada proyecto hay que correr
  `supabase functions list --project-ref <ref>` y, si aparece alguna de las dos,
  `supabase functions delete <nombre> --project-ref <ref>`. Estado por proyecto: Test, borradas el
  02/10/2026; Dev 2.0, las dos estaban ACTIVE (desplegadas en julio) y se retiraron el 08/10/2026;
  producción nunca tuvo funciones; Lovable está fuera de uso.
- Migrations in `supabase/migrations/` (run `ls supabase/migrations | sort` for the current count/list — it's not tracked as a fixed number here): 14 are the consolidated "migración cero" set (`bugs/migracion_cero/plan_v2.md`), which replaced the prior 184-migration history: 7 schema files (`20251204000001..7_cero_01..07_*.sql`, renamed `services→practicas` / `taxonomies→servicios`) + 7 production-seed files (`20251204001001..7_cero_10..16_*.sql`, no demo data). Verified against the pre-consolidation baseline fingerprint — see `docs/migraciones/legado-consolidacion.md` and `docs/migraciones/DIFF-INTENCIONAL-consolidacion.md` for the accepted diff and rationale. The incremental files on top of that set (e.g. `20260825120000_0825-183_worksheet_activity_practice_scope.sql`) predate the from-zero decision; new changes are **edited into the existing files**, not added as new migrations — see [Migration policy](#migration-policy-from-zero-deployment).
- Key RPC functions: `submit_timesheet_safe(p_period_id uuid, p_staff_id uuid, p_engagement_ids uuid[], p_activity_ids uuid[], p_is_auto_approved boolean) returns jsonb` (5-arg signature; the old 4-arg overload was dropped in `20260716000000`; errors include `EMPTY_ENGAGEMENTS` and `ARRAY_LENGTH_MISMATCH`), `get_staff_assignment_segments(p_staff_id uuid, p_week_start date, p_week_end date) returns table(engagement_id uuid, start_date date, end_date date)` (Scheduler Fase 2/5/6 — canonical Monday `week_start`, span ≤ 6 days, `SECURITY DEFINER`), `assign_user_role_atomic()`, `update_timesheet_minmax_settings()`

### Edge Function Inventory

| Function | Purpose |
|----------|---------|
| `assign-user-role` | Atomic first-user-admin role assignment during bootstrap |
| `exchange-rate-sync` | Fetches the TC Ruizmier microservice (USD/BOB oficial BCB) and upserts `exchange_rate_history`; sync mode is unauthenticated by design (future Railway cron), test mode is admin-gated in-handler (BUG 0722-156, Fase 1) |
| `dashboard-data` | Aggregates dashboard analytics (utilization, hours, budget vs actual). **No frontend caller today; NOT deployed to production (xcdc).** Kept in the repo until the caller audit of `docs/plans/LATE_STAGE_S-09_AND_S-11_PLAN.md` §2 is documented (S-11). Utilization, `my-week` and `timesheet-status` exclude the roles that do not log their own hours (`senior_partner`, `_shared/horasPropias.ts`, mirror of `public.rol_exento_horas_propias()`) |
| `manage-auth-user` | Auth user management (create, update, delete) |
| `secure-signin` | Sole legitimate caller of the account-lockout RPCs (`check_login_allowed`, `record_failed_login`); fronts sign-in so `anon` can no longer trip lockout directly (BUG 0514-115) |
| `scheduler-data` | Scheduler L1/staff-load/staff-timeline read-only queries, scoped by role visibility and effective engagement state (Fase 3) |
| `scheduler-gaps` | Firmwide Gap Reporting aggregates (headcount/hours/competency/bench), firmwide roles only (Fase 3) |
| `test-resubmission-state` | Escenarios S1–S15 de integración de `submit_timesheet_safe` / `enforce_holiday_blocking`. **No desplegar**: usa `service_role` sin comprobación de llamador. Pendiente de portar a `supabase/tests/` |
| `unlock-account` | Admin manual account unlock — clears `staff.is_blocked` + sends password reset email (BUG 0601-132) |
| `auth-email-hook` | Supabase Auth Send Email Hook — renders the account emails (signup / recovery / admin unlock) and sends them through Microsoft Graph instead of Supabase's built-in mail service. Authenticated by the Standard Webhooks signature, not a JWT (`docs/plan-correos-notificaciones.md` §3) |
| `request-password-reset` | Public "forgot password" endpoint. Asks GoTrue for the recovery token with `generateLink()` (which sends no email) and delivers it through Microsoft Graph, so the flow is no longer capped by Supabase's built-in 2-emails/hour limit. Abuse control is `claim_auth_email_slot()`, and the response is identical whether or not the account exists |
| `register-user` | Public sign-up endpoint. Creates the account with `generateLink({type:"signup"})` (no email sent by GoTrue) and delivers the confirmation through Microsoft Graph. Enforces `ALLOWED_EMAIL_DOMAIN` server-side — the form is bypassable — and answers identically whether or not the address already has an account, mailing an "you already have an account" notice instead |
| `send-notification-emails` | Drains `public.notification_emails` and delivers through Microsoft Graph. Fired every 5 minutes by the `notif-email-drain` pg_cron job (scheduled in the notifications catalogue migration, section H.4.b), authenticated by the `x-cron-secret` header. That job needs `pg_net` and two vault secrets loaded per project — the migration warns instead of failing when they are missing, so check its output on a fresh deploy. Templates live in `supabase/functions/_shared/plantillas/`. Copies: the `cc_emails` column of the queue row (filled by `notif_attach_cc`, constancy only, no bell) travels as Graph `ccRecipients`; a payload with `importance = 'high'` (the daily digest when it carries something URGENT) is sent with Outlook high importance. The message is built by the pure module `_shared/mail-mensaje.ts` (unit-tested with Vitest). The daily digest is emitted by the `notif-digest-daily` pg_cron job (`0 13 * * 1-5` UTC = 09:00 La Paz, Mon–Fri), which the migration creates **inactive**: it is switched on by the operator, after `notif-email-drain` is verified |

---

## Deployment

**Target model (decided 2026-09-11): frontend on Railway, backend on Supabase, no Lovable.**
The Lovable Cloud project (`ugqxfnrxvksiltwxzist`) is the environment that exists today; everything
below describes how the target model is operated, and it is already how the EMS-Test project
(`slkqdcwwvmjtcbakajib`) is driven.

`development` is the integration branch — feature branches merge there first via Pull Request, with
CI required. `main` is production; `development` reaching `main` is a separate, deliberate
promotion step, not automatic.

### What ships where

| Change | How it ships |
|--------|--------------|
| Frontend (`src/**`), translations (`src/locales/*.json`) | Railway builds from the branch it watches |
| Migrations (`supabase/migrations/*.sql`) | `supabase db push --project-ref <ref>` |
| Edge functions (`supabase/functions/<name>/`) | `supabase functions deploy <name> --project-ref <ref>` |
| Secrets / env vars for functions | `supabase secrets set --project-ref <ref> --env-file <file>` |
| Auth redirect allowlist, Site URL, Auth Hooks | Dashboard only — no CLI equivalent |

Nothing deploys itself: a migration merged to `main` is **not** applied until someone runs
`db push`, and an edited edge function keeps serving its previous version until it is redeployed.

### Bringing up a Supabase project from zero

```bash
supabase link --project-ref <ref>
supabase db push                                     # every migration, in order; creates the ledger
supabase secrets set --project-ref <ref> --env-file <secrets.env>
supabase functions deploy <name> --project-ref <ref> # one per function
```

`supabase db push` records what it applied in `supabase_migrations.schema_migrations`, so a second
run is a no-op. Projects populated by pasting SQL into the Studio editor have no such ledger and
re-run everything — see [Migration policy](#migration-policy-from-zero-deployment).

### Migration policy (from-zero deployment)

**Decided 2026-10-08, reconfirmed 2026-10-28 and 2026-10-30.** Target Supabase projects are brought
up **from zero**: there is no production data to migrate and no in-flight records at deploy time.
That changes the usual rules:

- **Edit migrations in place.** Change the file that holds the *last* definition of the object
  (`grep` first — several objects are redefined in later files). New objects go into the
  consolidated set too: functions in `cero_02`, triggers in `cero_04`, grants/`REVOKE` at the end of
  `cero_06`, seed rows in the matching `cero_1x` file. A new migration file is the exception, only
  for something with no natural home — ask before creating one.
- **No transition logic.** No backfills, no "rows that predate this trigger", no compatibility
  shims for legacy columns: a fresh project never has those rows.
- **Projects that already have the ledger** (EMS-Test, the sample/mirror projects) skip edited files
  on `db push`. They get the change from an idempotent paste script in `bugs/<ID>/NN_*.sql`
  (gitignored), run in the Studio SQL editor. Any backfill those projects need goes there too, never
  into a migration.
- **CI:** any schema change turns `consolidated-replay` red; re-accept the route fingerprints from
  the CI artifact (`gh run download`), never from a local recapture.

Reviewers (human or bot): editing an existing migration and the absence of a backfill are expected
under this policy, not defects.

Function deploys read `[functions.<name>]` from `supabase/config.toml`, so `verify_jwt` travels with
the repo. Setting it by hand in the dashboard is only needed for functions pasted into the web
editor.

### Manual, per project, in the dashboard

These have no CLI path and must be repeated on every environment:

1. **Authentication → URL Configuration** — Site URL, plus every frontend origin in Redirect URLs.
   GoTrue ignores a `redirect_to` that is not listed and silently falls back to the Site URL.
2. **Authentication → Auth Hooks → Send Email hook** — HTTPS, pointing at
   `https://<ref>.supabase.co/functions/v1/auth-email-hook`. It generates its own secret, which then
   has to be loaded as `AUTH_EMAIL_HOOK_SECRET`.

### Mail delivery secrets

Every outbound email in the system — signup confirmations, password recovery, admin unlock, and
the whole notification catalogue — goes through Microsoft Graph, not Supabase's built-in mailer.
These secrets are what make that work, and they have no CLI-independent default:

| Secret | Purpose |
|--------|---------|
| `MAIL_ENABLED` | `true` sends through Graph; `false` logs what would have been sent and returns without touching the network. **There is no default** — leave it unset and the first send throws. That is deliberate: a project whose secret was never loaded used to simulate every email while reporting success, so signup created accounts and told people to check an inbox nothing had been sent to. |
| `MAIL_TEST_RECIPIENT` | When set, replaces *all* recipients with this address **and drops every copy (CC)**: a single `to`, no `ccRecipients`, and the log records the original `to` and `cc` lists. Useful against a staging project; leaving it set in production silently misroutes every message. |
| `MS_GRAPH_TENANT_ID` | Entra ID tenant of the app registration. |
| `MS_GRAPH_CLIENT_ID` | Application (client) ID. |
| `MS_GRAPH_CLIENT_SECRET` | Client secret for that registration. |
| `MS_GRAPH_SENDER_EMAIL` | Mailbox the messages are sent as. Needs `Mail.Send` granted on it. |
| `MS_GRAPH_SENDER_NAME` | Display name on the From line. Exchange may override it. |
| `CRON_SECRET` | Shared secret in the `x-cron-secret` header that `send-notification-emails` checks. Must match the `notif_email_cron_secret` vault entry. |
| `AUTH_EMAIL_HOOK_SECRET` | Standard Webhooks secret that Supabase generates for the Send Email hook. |
| `FRONTEND_URL` | Base URL for every link in those emails. Required by `register-user` and `request-password-reset` too — see below. |

`supabase/functions/.env` holds the local values for `supabase functions serve` and is gitignored.
In the cloud these are project secrets, loaded with `supabase secrets set` or one Lovable prompt
per variable.

### Vault entries for the email drain

`notif-email-drain` — the pg_cron job that calls `send-notification-emails` every five minutes —
reads its target and its secret from the vault by name, so no migration contains either value.
Create both once per project:

```sql
select vault.create_secret('https://<ref>.supabase.co/functions/v1/send-notification-emails',
                           'notif_email_drain_url', 'URL del drenaje de correos');
select vault.create_secret('<the same value as the CRON_SECRET function secret>',
                           'notif_email_cron_secret', 'Header x-cron-secret del drenaje');
```

The migration installs `pg_net` and `supabase_vault` itself and schedules the job; if the secrets
are not there yet it still schedules, warns, and the job posts to a null URL until you add them.
`SELECT status, COUNT(*), MIN(created_at) FROM public.notification_emails GROUP BY status` is the
check that cannot lie: `pending` rows older than ten minutes mean the drain is not running.

### Origins the frontend is served from

Three functions keep a hardcoded allowlist and reject anything else: `dashboard-data`,
`scheduler-data`, `scheduler-gaps` (plus `FRONTEND_URL` from the environment). A new frontend
domain has to be added there as well as to the Auth redirect list, or those endpoints answer with
the wrong `Access-Control-Allow-Origin` and the browser blocks the call.

`register-user` and `request-password-reset` also need `FRONTEND_URL`, for a different reason:
both are public (`verify_jwt = false`, CORS `*`) and both send mail, so the links in those
messages are built from that secret and never from the request's `Origin` header — which the
caller picks. Without the secret set they refuse to run rather than fall back to the `Origin`.
`send-notification-emails` needs it too, for the links in the catalogue mails.

### Build-time variables on Railway

Vite inlines `VITE_*` at build time, so these must exist **when Railway builds**, not just at
runtime: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID`,
`VITE_SCHEDULER_ENABLED`.

**`VITE_EDGE_REGION` (optional, build-time): pins the Edge Function region.** Without it Supabase
serves each function from whichever region answers first, which can be far from the database
(measured in Test, 18/11/2026: functions served from `sa-east-1`, database in `us-west-1`; every
call the function makes to Auth/PostgREST crossed the continent, ≈ 0.46 s each; login → panel 5.3 s
→ 4.0 s once pinned). Set it to the **database's** region: `us-west-2` for production
(`xcdcxtduotwgwmhxvsiz`), `us-west-1` for Test. Empty or `any` keeps today's behaviour. Valid
values are the `FunctionRegion` ones of `@supabase/supabase-js`; an invalid value is ignored.
The functions called from the browser must list `x-region` in `Access-Control-Allow-Headers`
(`secure-signin`, `assign-user-role`, `scheduler-data`, `scheduler-gaps`), otherwise the browser
blocks the call at the preflight and **login breaks** — deploy the functions *before* the frontend
build that sets the variable. See `src/lib/edgeRegion.ts`.

### Regenerating `types.ts`

```bash
supabase gen types typescript --project-ref <ref> > src/integrations/supabase/types.ts
```

Needed after any migration that adds or changes an RPC. Until it is regenerated, new RPCs have to be
called through an `as never` cast, and there are several of those waiting to be removed.

### ETL phase 1: first administrator (console)

A fresh install has **no accounts**: `cero_14` is a no-op and there is no fixed seed admin. The first
administrator and the holiday calendar are created by a dedicated console, not by a migration:

```bash
node scripts/etl/fase1.mjs preflight  --config <file>   # read-only: connection guard + pre-state
node scripts/etl/fase1.mjs initialize --config <file>   # generic admin (admin@ruizmier.com) + 28 holidays
node scripts/etl/fase1.mjs verify     --config <file>
node scripts/etl/fase2.mjs validate   --config <file>   # offline: CSV, contrato y jerarquía
node scripts/etl/fase2.mjs preflight  --config <file>   # lectura del destino después de fase 1
node scripts/etl/fase2.mjs load       --config <file>   # journal externo; sin migraciones
node scripts/etl/fase2.mjs verify     --config <file>
node scripts/etl/fase3.mjs validate   --config <file>   # offline: seis CSV F3 y conciliación
node scripts/etl/fase3.mjs reconcile-legacy --config <file>   # solo lectura: lo cargado contra los CSV legacy (local o Test)
```

After F3, the initial staffing of the 155 migrated client engagements is loaded by its own console (plan frozen with a SHA-256, backup, one transaction with notifications suppressed, verify, restore — design in `bugs/ETL/asignaciones/plan_v2.md`):

```bash
node scripts/etl/asignaciones.mjs plan      --config <file>                                   # read-only: plan.json + SHA-256
node scripts/etl/asignaciones.mjs preflight --config <file> --intent <plan.json>              # read-only: target gates
node scripts/etl/asignaciones.mjs apply     --config <file> --intent <plan.json> --approve <sha> --write   # needs ETL_ASIG_WINDOW_CONFIRMED=<ref>
node scripts/etl/asignaciones.mjs verify    --config <file> --intent <plan.json>              # read-only
node scripts/etl/asignaciones.mjs restore   --config <file> --intent <plan.json> --approve <backup-sha> --write
```

In production (and in the Test runs) the console runs through **runbook step 55** (`bash scripts/etl/runbook/55-asignaciones.sh --env <env> --run-id <id>` for plan + preflight, then the same command with `--apply` after reviewing the plan): the step asks for the window phrase (it is what sets `ETL_PRODUCTION_ENABLE`, without which the console refuses to connect to production), applies the production code gate and the paused-crons check, and asks for `APRUEBO asignaciones <12 hex of the plan SHA>` before writing. `restore` stays manual.

SQL goes through `psql` (remote = the Supabase pooler, user `postgres.<ref>`) and Auth through the Admin
API. Credentials come only from the environment (`PG*`, `SUPABASE_SERVICE_ROLE_KEY`,
`SUPABASE_ANON_KEY`, `ADMIN_TEMP_PASSWORD`, `ETL_F1_STATE_DIR`); the durable journal lives outside Git.
Public sign-up (Bootstrap, `register-user`) must be closed while it runs. It is a separate step from
`supabase/tests/local/reset-desde-cero.sh`, which only rebuilds and verifies the `preinit` state, and a
remote run needs its own authorization. Full reference: `scripts/etl/README.md`. The runbook steps 60–85
(contractual payment-plan adjustment of the 71 Pelaez work orders) are documented only in
`scripts/etl/runbook/README.md`.

---

## Running Locally

```bash
npm install
npm run dev            # Start dev server
npm run build          # Production build
npm test                    # Run all tests (alias for `npx vitest run`)
npx vitest run [file]        # Run a single test file
npm run lint                 # ESLint
npm run typecheck            # tsc -p tsconfig.app.json --noEmit
npm run test:rls             # SQL/RLS harness — requires the local Supabase stack (R-LOCAL), never R-APP
npm run verify:vendor        # SVAR gantt vendor bundle integrity (3 layers: origins, capability allowlist, sha256)
```

Prerequisites: Node.js 24.x and npm 11.21.1 (as pinned in `package.json`).

`npm run typecheck` currently reports a non-zero, pinned baseline (183 errors, all pre-existing debt unrelated to the Scheduler integration — see the CI ratchet in `.github/workflows/test.yml` and `docs/scheduler/fase_7/scheduler-fase-7-verificacion.md`). The count must never grow; driving it to zero is scoped to the joint merge with `feat/roles-permisos`, not to any single phase.

---

## UI/UX Conventions

UI/UX rules (design system, page patterns, components, Lovable prompt templates) live in `docs/skills/` — see `docs/skills/README.md` for the index. Those docs are the canonical source for visual conventions and are referenced by every agent instruction file; do not duplicate their content here.
