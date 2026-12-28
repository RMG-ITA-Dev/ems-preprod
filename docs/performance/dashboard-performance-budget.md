# Dashboard Performance Budget

**Status:** Active. Established 2026-04-26 at the close of the EMS dashboard performance remediation (PRs #14–#26).

**Purpose:** Codify the performance gains from the remediation as **named budgets** that future PRs must respect or explicitly bump. Prevents regressions from creeping back during normal feature work.

**How to use:** Reviewers check incoming PRs against the hard budgets below. Authors flag any intentional budget bumps in the PR description and update this doc in the same PR.

---

## Hard budgets — PRs that violate these need explicit reviewer sign-off

### Round-trip budgets (Supabase calls per dashboard tab load)

Measured under typical conditions: a single user hitting one tab with the standard period selector (4-week range), no rapid navigation. Counted via DevTools Network panel filtered to `*supabase*` requests.

| Path | Budget | Established by |
|---|---|---|
| Practica `practiceMetrics` query | ≤ 5 round-trips | S-01, S-08 |
| Practica `partnerLeaderboard` query | ≤ 5 round-trips (constant — does NOT scale with partner count) | S-02 (was 1 + 4·N before) |
| Practica `weeklyTrend` (sparkline) | ≤ 1 round-trip | S-03 (was 8 before) |
| Cartera `portfolio_overview` query | ≤ 1 round-trip (constant — single `SECURITY DEFINER` RPC, does not scale with engagements, activities, or approvals) | dash_cartera (2026-09-17) — replaces the 3 rows above (`portfolio`, `pendingApprovals`, `weeklyTrend` queries), all retired with the `CarteraTab.tsx` rewrite |
| Encargo `list_dashboard_engagements` query (selector) | ≤ 1 round-trip, fires whenever the tab mounts (list of accessible engagements, independent of selection). 261215-horas_usadas: `p_include_finalized` (key-bearing) — toggling «Incluir finalizados» is one extra call; **typing in the search box fires none** (the `Command` list filters locally) | dash_encargo (2026-09-18), 261215-horas_usadas (2026-12-16) |
| Encargo `engagement_overview` query (detail) | ≤ 1 round-trip once an engagement is selected (constant — single `SECURITY DEFINER` RPC with the staffing weeks precomputed server-side: the current week plus every week with executed hours, 261215-horas_usadas; does not scale with team size, categories, or expense lines) | dash_encargo (2026-09-18) — replaces the row below |
| Encargo «Ver detalle de horas» (`StaffHoursDetailDialog`, **on demand** al abrir el diálogo; no entra en el total de la carga inicial) | **≤ 1 round-trip** (was 2 until 261215-horas_usadas): un solo RPC `engagement_hours_detail` (`SECURITY DEFINER`, misma vista de ejecución que el resumen), con `.abortSignal(signal)`, `staleTime: 0` y `enabled: open`; ya no se leen `time_entries` ni `timesheet_line_approvals` desde el cliente. Historial: antes de B3d eran 1; con B3d, 2 (medido en DevTools el 2026-10-12 en Dev 2.0: `time_entries?select=hours_logged,staff_id,…` y `timesheet_line_approvals?select=period_id,activity_id,status…`, ambas 200 y en paralelo). **Pendiente de medir en DevTools Network** con el RPC desplegado: el conteo de 1 está probado en Vitest (`useEngagementHoursDetail.test.tsx`: una sola llamada, solo con el diálogo abierto), no capturado en un navegador | B3d (2026-10-12), reducido por 261215-horas_usadas (2026-12-16) |
| ~~Encargo full tab load (6 queryFns)~~ | ~~≤ 7 round-trips~~ — retired with the `EncargoTab.tsx` rewrite (dash_encargo, 2026-09-18): 2 round-trips total with an engagement selected (list + detail), 1 with none selected, 0 for the "Ver otras semanas" modal (the weeks — current + every week with executed hours — arrive precomputed in the detail payload, no per-week RPC) | S-05, S-06 (historical baseline) |
| Personal: consultas al abrir | ≤ 3 round-trips (`personal_overview_v2`, `personal_history`, `personal_approval_summary`), aprobado por Marcelo el 27/12/2026. Constantes: no escalan con asignaciones, semanas ni solicitudes. Filtros internos, «Ver todos» y Excel: 0 adicionales. Verificación en DevTools: **pendiente** (checklist manual). | dash_personal (2026-12-27) — reemplaza la fila de `personal_overview` |
| ~~Personal full tab load~~ | ~~≤ 6 round-trips~~ — this row understated the real baseline: a static read of `PersonalTab.tsx` (pre-rewrite) found **6** `useQuery` calls in the component itself, plus a **7th** in `PendingHoursAlert.tsx` (`useWeekStatuses`, mounted unconditionally inside `PersonalTab`) — 7 queryFns total, not 6. This pre-rewrite baseline count is a static read, not a live DevTools capture (the old design was already being retired, so there was nothing left to profile live) — the static count is the evidence on record for the *baseline*; the *post-rewrite* result (single round-trip) was confirmed live, see row above. Retired with the `PersonalTab.tsx` rewrite (dash_personal, 2026-09-21) and the deletion of `PendingHoursAlert.tsx`. | S-03, S-06 (historical baseline, corrected) |
| Socio `partner_overview` query | ≤ 1 round-trip (constant — does not scale with engagements, managers, or clients; single `SECURITY DEFINER` RPC) | dash_socio (2026-09-15) |
| Socio `partner_overview_engagements` query (Bloque F) | ≤ 1 round-trip, **fires on every initial tab load, not on demand** (updated 2026-09-17, review.md iteración 4, MF-03) — since the 2026-09-17 Bloque F redesign this is the sole source of that block's rows (server-side sort/filter), so it always runs alongside `partner_overview`; "Ver todos" reuses the same query with a higher `limit`, no extra round-trip. This row previously said "on demand", which stopped being true when the redesign shipped and was never corrected here. | dash_socio (2026-09-15), corrected 2026-09-17 |
| **Total typical first dashboard load (active tab + practiceMetrics)** | **≤ 15 round-trips** (was ≤ 13 — +2 for Personal's history and approval RPCs, approved 27/12/2026) | sum of above |

**Note (dash_cartera, 2026-09-17):** the Cartera tab went from up to 9 round-trips (3 separate `useQuery` client-side aggregations: `portfolio-engagements`, `pending-approvals`, `cartera-weekly-trend`) down to 1 (`portfolio_overview`, single `SECURITY DEFINER` RPC — same architecture as `partner_overview` for Socio). The round-trip rows above are historical baselines being replaced, not additive.

### Bundle size budgets

Measured by inspecting `dist/assets/` after `npm run build`. Sizes are uncompressed; gzip is roughly 1/3.

| Chunk | Budget | Currently |
|---|---|---|
| Dashboard route shell `Index-<hash>.js` | ≤ 50 KB | ~13.25 KB ✅ (measured 2026-12-16, `vite build`; was ~12.25 KB on 2026-09-17) |
| Per-tab chunk (`PracticaTab`) | ≤ 30 KB each | `PracticaTab` 14.15–17.90 KB ✅ (measured 2026-09-17) |
| `PersonalTab` chunk | ≤ 30 KB | **20.55 KB (5.88 KB gzip)** ✅ (medido el 2026-12-27, `npm run build`; 30.34 KB antes del cambio). Las tarjetas se cargan con `React.lazy`: `PersonalHistoryCard` 13.00 KB, `PersonalHoursChart` 5.91 KB, `PersonalFundsCard` 4.65 KB, `PersonalComplianceCard` 4.45 KB, `PersonalWorkloadCard` 3.55 KB, `PersonalApprovalsCard` 2.52 KB. Los agregadores de la gráfica y del histórico viajan dentro del chunk de su tarjeta. `Index`: 13.35 KB. |
| `EncargoTab` chunk | **≤ 30 KB (standard per-tab cap — NOT raised)** | **31.83 KB (8.23 kB gzip)** ⚠️ **over the cap by ~1.8 KB — sign-off granted (review.md dash_encargo iteración 1, MF-06, 2026-09-21).** Measured 2026-09-21, `npm run build`, after the approval_queue block (Cola de Aprobación by person, added alongside Gastos — see `bugs/dashboard/encargo/reporte_ejecucion.md` §11.2) plus the review-iteración-1 fixes (list-error propagation, original-amount tooltip). Was 29.93 KB (under cap) before the Cola de Aprobación card; the operator accepted the overage rather than trim that card. Same pattern as `CarteraTab` below — do not silently raise the cap further, any additional growth needs its own explicit sign-off. **Re-measured 2026-12-16 (261215-horas_usadas, `vite build`): 34.80 KB before → 30.28 KB after** (the HEAD figure of 31.83 KB above is stale: the chunk had grown to 34.80 KB with both dialogs inlined). The tab now carries the range modes, partial/later-hours notices, TOTAL row, `StaffingTable` and the staffing tabs, and in exchange `EngagementStaffingDialog` (2.44 KB) and `StaffHoursDetailDialog` (13.45 KB) load on demand through `React.lazy` — so it ends **under** the 31.83 KB gate. **Re-measured 2026-12-21 (review.md it.5 R5-02, mobile cards for the category/activity breakdown, `vite build`): 32.34 KB (8.63 KB gzip), +0.51 KB over the 31.83 KB gate — sign-off pending (it includes the +0.27 KB of the 2026-12-17 entry below).** `CategoryActivityCards` (2.25 KB) is another `React.lazy` chunk that only downloads below `md`; this chunk only pays the lazy wrapper and the `isMobile` branch (+0.24 KB). `StaffHoursDetailDialog` (already lazy) is now 31.40 KB (10.37 KB gzip) because it carries the card view of its nine-column table; it is not part of any per-tab gate. **Re-measured 2026-12-17 (review.md it.4 R4-01, mobile cards for `StaffingTable`, `vite build`): 32.10 KB (8.58 KB gzip), +0.27 KB over the 31.83 KB gate — sign-off pending.** The card view (`StaffingCards`, 3.20 KB) is a separate `React.lazy` chunk that only downloads below `md`, so desktop pays only the lazy wrapper, `useIsMobile` and the shared `StaffingRowSubtitle` (inlining the subtitle back into the table only saved 0.14 KB and duplicated logic, so it was not done). The 30 KB cap is not raised; the overage needs the operator's explicit approval. **Re-measured 2026-12-17 (review.md it.1, fiscal-week title on the Staffing card + «Incluir finalizados» in the context, `vite build`): 31.75 KB** — still under the 31.83 KB gate (only 0.08 KB of headroom: any further growth of this chunk needs its own review). **Re-measured 2026-12-17 (amber no-budget alert, `vite build`): 31.14 KB** — still under the 31.83 KB gate. Before that, **re-measured 2026-12-16 (Staffing ordered by category): 31.00 KB** — still under the 31.83 KB gate. `StaffHoursDetailDialog` now measures 26.35 KB (9.11 KB gzip) because it carries the Excel report builder; it is still lazy-loaded, and `exceljs` itself (940 KB, 271 KB gzip) is a separate chunk fetched with `import("exceljs")` only when the user clicks «Exportar Excel» — it never loads with the tab. |
| `CarteraTab` chunk | **≤ 30 KB (standard per-tab cap — NOT raised)** | **32.26 KB (7.86 KB gzip)** ⚠️ **over the cap by ~2.3 KB — sign-off pending, not granted.** Measured 2026-09-17, `npm run build`. Recharts is required for the Cascada de Actividades' floating-bar waterfall (decisiones.md §5.1.1, cannot be done in CSS/HTML alone) plus the bicolor KPI bars; everything else (Facturación, Horas por categoría, Presupuesto de personal, Cola, Hitos, Horas por encargo) is plain HTML/Tailwind per plan_v2.md §3.1. Corrected 2026-09-20 (`bugs/dashboard/cartera/review.md` iteración 1, MF-06) on two counts: (1) this row previously published **≤ 35 KB** as if the bump were already approved, while admitting in the same cell that the sign-off was pending — a budget is not raised by writing the new number down, so the cap stays at 30 KB and the overage is recorded as an overage; (2) it credited Recharts partly to "the Facturación stacked bar", which **does not exist** — that block ships as plain text rows, and the operator confirmed on 2026-09-20 that the current shape is the approved one (MF-01 rejected), so the bar is not coming. **Re-measured 2026-12-14 (1214-act-cascada, `npm run build`): 38.75 KB (9.39 KB gzip) before → 39.39 KB (9.69 KB gzip) after, +0.64 KB** — the activity-cascade chart now lists the whole practice catalogue and its X-axis labels are truncated with `…` (new pure helpers `truncateLabel`/`axisLabelMaxChars` + `ActivityAxisTick`). Growth accepted up to +1 KB by the operator (decision D22, 2026-12-14); the 30 KB cap itself is still **not** raised and the overage sign-off above is still pending. No new queries: still 1 `portfolio_overview` round-trip. **Re-measured 2026-12-16 (261215-horas_usadas, `vite build`): 39.38 KB** — hours now go through the shared `formatHours` (up to 2 decimals instead of `Math.round`) via a local `fh()` closure, which keeps the chunk inside the 39.39 KB gate (a first version calling `formatHours(x, i18n.language)` at every site measured 39.51 KB and was shrunk). Still 1 `portfolio_overview` round-trip. **Re-measured 2026-12-16 (searchable client selector, `vite build`): 41.66 KB (10.66 KB gzip), +2.28 KB over the 39.39 KB gate.** Cause: the client filter is now a Popover + Command combobox (`ClientCombobox`, search by NIT, legal name and short name) instead of a `Select`, plus the category-order sort and 0/0 filters in `staffingRows` / `categoryBarRows`. The growth was requested by the operator (2026-12-16); the 30 KB cap is **not** raised and the sign-off above is still **pending** — it now needs to cover this extra +2.28 KB too. If it must come down, the next step is `React.lazy` for `ClientCombobox`. **Re-measured 2026-12-17 (pending billing/collection list + installment milestones, `vite build`): 47.05 KB (11.94 KB gzip), +5.39 KB over the 41.66 KB above.** Cause: `CarteraPendingList` (mora, facturación atrasada y próximos 7 días con código y cuota, grupos de más de 90 días, ícono de reprogramar y línea de facturadas por cobrar), the two new milestone kinds and their view-model mapping. Requested by the operator; the 30 KB cap is **not** raised and the sign-off is **still pending** — it now has to cover the whole overage. Still 1 `portfolio_overview` round-trip (the payload grew by `pending`, `pending_aged`, `invoiced_open` and the milestone `installment_number`). Candidates to bring it down if required: `React.lazy` for `CarteraPendingList` and `ClientCombobox` (both only matter once the block is on screen). **Re-measured 2026-12-17 (review.md it.1 MF-08, `vite build`): 41.96 KB (10.62 KB gzip), −5.09 KB from the 47.05 KB above, still +2.57 KB over the 39.39 KB gate.** `CarteraPendingList` (4.35 KB) and `ClientCombobox` (2.18 KB; the Popover/cmdk code is shared with other chunks) now load on demand through `React.lazy` + `Suspense` (skeleton while the combobox loads). What remains is the view-model mapping for the new milestone kinds and the pending/collections blocks, which render on first paint and cannot be deferred without a visible flash. The 30 KB cap is **not** raised and the overage sign-off is **still pending** — it must now cover the remaining +2.57 KB over the gate (+11.96 KB over the 30 KB cap); the operator has to sign it or ask for further trimming. |
| `PartnerTab` chunk | ≤ 60 KB (bumped from the 30 KB per-tab cap — see note below) | ~60.54 KB (14.24 KB gzip) — measured 2026-09-17 after the dash_cartera build (down from the ~69.4 KB recorded 2026-09-16): `CarteraTab.tsx` now also imports `partnerOverviewAggregation.ts` for its 6 reused pure functions (plan_v2.md §15 forbids extracting them to a new shared module, but it reuses the existing file as-is), so Rollup split it into its own shared chunk (`partnerOverviewAggregation-<hash>.js`, 9.67 KB) instead of inlining it into `PartnerTab`. `PartnerTab.tsx` itself was **not modified** by this work. dash_socio (2026-09-15/16): fila D+E+G (dos donas de sector + tabla de gerentes + barra de Top clientes sobre el total) + tabla de Bloque F (Horas por encargo, con pp de cumplimiento y orden) sumaron ~9.5 KB el 2026-09-16. **Decisión del operador (review.md iteración 1, MF-10, 2026-09-17): aceptado tal cual por ahora** — no hay lentitud reportada; ver la nota de remediación futura más abajo en vez de tocar código hoy. **Re-measured 2026-12-16 (261215-horas_usadas, `vite build`): 36.88 KB** (the ~60.54 KB above predates the Recharts/aggregation split); the hour tooltips and the two hours KPIs now use `formatHours`. |
| Pure aggregation helper chunks (when split out) | ≤ 5 KB each | varies (most fold into tab chunks) |
| Shared sparkline/recharts chunk (`weeklyHoursBucket-<hash>.js`) | ≤ 400 KB | ~376 KB (recharts dependency dominates — accepted) |

**Note on the recharts chunk:** the 376 KB shared chunk is dominated by the `recharts` library imported transitively via `Sparkline.tsx`. It's loaded once on first sparkline-using tab visit, then cached. Replacing recharts with a lighter charting library would unlock the next significant improvement here, but is out of remediation scope.

**Note on the `PartnerTab` bump (dash_socio, 2026-09-16, intentional):** an earlier CSS-only version of `PartnerTab` fit the standard 30 KB per-tab cap, but the operator decided to prioritize visual fidelity over bundle size — `PartnerTab` uses real Recharts components (`BarChart`, `PieChart`/donut, interactive `Tooltip`s) instead of CSS-only bars, matching the approved layout in `bugs/dashboard/socio/plan_v2.md` §3 more closely than the CSS version could. `PartnerTab` is the only per-tab chunk with an **approved raised cap** (60 KB). `CarteraTab` and `EncargoTab` are a different case: their caps were **not** raised (both stay at the standard 30 KB) and both simply run over it — but their sign-off status is **not** the same (corrected 2026-09-21, `bugs/dashboard/encargo/review.md` iteración 2, SF-06, after this note previously and incorrectly implied both were approved): `EncargoTab`'s overage has sign-off **granted** (`bugs/dashboard/encargo/review.md` iteración 1, MF-06); `CarteraTab`'s overage sign-off is still **pending, not granted** (see its row above — `bugs/dashboard/cartera/review.md` iteración 1, MF-06 recorded the overage, it did not approve it). Only `PracticaTab` and `PersonalTab` stay within the original 30 KB cap with no overage recorded. Do not silently raise any of these caps — any additional growth needs its own explicit sign-off.

**Future remediation if slowness is ever reported (review.md iteración 1, MF-10):** the chunk is currently ~69.4 KB against a 60 KB cap, and the operator explicitly parked this — no code change now, just documented here so it isn't rediscovered from scratch later. If a future PR needs to actually shrink it, the two options evaluated (not started) are:
1. **Split the D/E/G row and the Bloque F table into their own lazily-loaded sub-chunks**, loaded only when `PartnerTab` mounts and its data resolves (they're the ~9.5 KB added on 2026-09-16) — same per-file lazy-loading pattern S-10 already uses for the top-level tab chunks.
2. **Defer the Recharts imports used only by the donut/table blocks** (`PieChart`, table-only `BarChart` variants) behind a dynamic `import()` gated on the first render of those specific blocks, instead of importing them eagerly at the top of `PartnerTab.tsx`.
Either option is a `PartnerTab.tsx`-only change (no RPC/contract impact). Re-measure with `npm run build` after either one before closing this note.

### Query semantics — invariants that must hold

These are not "budgets" in the size sense; they are **structural rules** future PRs must not violate.

| Rule | Established by |
|---|---|
| Every `queryKey` parameter must affect the query body. Adding a parameter to the key without filtering on it is a bug (see PR #19 for the regression this prevents). | S-05 — there is an explicit `INVARIANT` comment in `EncargoTab.tsx` codifying this. |
| Time-range queries must filter `date_worked` at the query level (`.gte/.lte`), not in JS post-filter | S-03, S-05 |
| Empty-array short-circuit before any `.in('col', [])` — use `hasItems(arr)` from `src/lib/queryHelpers.ts` | S-02, S-04, S-07a |
| Abort signal must be threaded through every Supabase call inside a dashboard `useQuery` queryFn (`.abortSignal(signal)` chained on the builder) | S-07b |
| Numeric coercion via `safeNumber()` from `src/lib/queryHelpers.ts` (not inline `Number(x \|\| 0)`) | S-07a |
| No `select('*')` on data-returning queries (count-only `head: true` queries are exempt) | S-06 |
| Per-tab error containment via `<TabErrorBoundary>` + `<Suspense>` in `Index.tsx` | S-10 |
| Encargo: `engagement_overview` takes `p_start = p_end = NULL` for the full engagement and the `queryKey` carries `"full"` in that case, so «completo» and an explicit period never share a cache entry. Going back to «Encargo completo» does not touch `DashboardContext` (other tabs keep their period). | 261215-horas_usadas (2026-12-16) |
| Encargo dialogs (`EngagementStaffingDialog`, `StaffHoursDetailDialog`) are `React.lazy` chunks mounted on first open; the hours detail reads one RPC only while open. | 261215-horas_usadas (2026-12-16) |

---

## Soft budgets — review-time signals, not hard gates

| Signal | Tool / mechanism |
|---|---|
| Slow query warning threshold | 500 ms (`SLOW_QUERY_THRESHOLD_MS` in `src/lib/queryPerfLogger.ts`). Dev-only `console.warn` via opt-in `withPerfLogging()` wrapper. |
| Sparkline week-bucket cache | Must invalidate on Monday boundary via `getWeekStamp()` from `src/components/dashboard/weeklyHoursBucket.ts` |
| KPI parity per dashboard PR | Snapshot 5 representative engagements (small / medium / large by hours) before and after; cell-by-cell diff must be 0 |
| p95 of `partner_overview` (Test) | ≤ 500 ms (same `SLOW_QUERY_THRESHOLD_MS` convention as above). Not yet measured in this PR — no telemetry exists for it and this workstream does not touch Supabase; measure with `EXPLAIN ANALYZE` in Test before/at merge (bugs/dashboard/socio/plan_v2.md §9.4, §11). |

---

## Optional dev-time instrumentation

`src/lib/queryPerfLogger.ts` exposes `withPerfLogging(queryKey, fn, options?)` for **opt-in** instrumentation of any individual queryFn. Wrapping is per-call:

```ts
queryFn: ({ signal }) => withPerfLogging(
  ['my-query', selectedEngagementId],
  () => supabase.from('my_table').select('*').abortSignal(signal),
  { rowCountSelector: (r) => r.data?.length },
)
```

In production (`!import.meta.env.DEV`), the wrapper short-circuits to `fn()` with zero overhead. In development, it warns to `console.warn` if the query exceeds the threshold (default 500 ms; configurable per call via `options.thresholdMs`).

The remediation did NOT retroactively wire `withPerfLogging` into the existing 18 dashboard queryFns. Adoption is opportunistic — wrap any new heavy queryFn at the time it's added.

---

## When to break a budget

Acceptable reasons to update a budget (in the same PR that introduces the change):

1. **New feature requires a new query.** Document the new round-trip count in the PR description; bump the relevant budget here.
2. **Backend redesign per `docs/plans/LATE_STAGE_S-09_AND_S-11_PLAN.md`.** All budgets get re-derived once the dashboard data flows through a single backend contract.
3. **DB volume growth requires a new index.** New index migration → re-run the verification queries in the S-08 CHANGELOG entry → confirm planner uses the index → no budget change needed (round-trip count stays the same; latency improves).
4. **A library upgrade increases bundle size.** Document the upgrade and net impact in the PR description. Bumping the bundle budget is acceptable for justified upgrades (e.g. security patch); replace the budget number here.

Unacceptable reasons:

- "It's just one more query" — stop. Bulk-fetch instead. See S-02, S-04 for the pattern.
- "The N is small in practice" — N+1 patterns silently regress when data grows. Use a bulk fetch even when N=2.
- "We can index it later" — add the index at the same time as the new query.

---

## Reference: how each budget was achieved

| Budget category | Step(s) responsible |
|---|---|
| Round-trip caps (N+1 elimination) | S-02 (Practica leaderboard), S-03 (3 sparklines), S-04 (Cartera approvals) |
| Cache invalidation (correct period semantics) | S-01 (defaults), S-03 (week-stamp), S-05 (Encargo invariant) |
| Empty-array safety | S-02, S-04, S-07a (`hasItems`) |
| Abort signal coverage | S-07b (33 `.abortSignal` insertions across 18 queryFns) |
| DB-side index support | S-08 (7 indexes via Lovable) |
| Bundle size (route-shell + per-tab) | S-10 (per-file lazy-loading + 4 chunks) |
| Per-tab error containment | S-10 (`TabErrorBoundary`) |
| Numeric coercion safety (no NaN/Infinity leaks) | S-07a (`safeNumber`) |

---

## Cross-references

- **Entire remediation history** — `docs/changelogs/CHANGELOG-2026-04-24.md` (S-01 through S-12 entries)
- **Architecture decisions** — `docs/plans/LATE_STAGE_S-09_AND_S-11_PLAN.md` (deferred backend dashboard contract)
- **Lovable preview reindex runbook** — `AGENTS.md` (after any new-file PR)
- **Dashboard PR perf checklist** — `AGENTS.md`

---

## Resumption: when to revisit this doc

Review and revise this doc when:

1. A dashboard tab gets a new queryFn → update the round-trip table
2. A new tab is added → add its budget rows (e.g. the Socio tab added 2026-09-15, dash_socio: `partner_overview` + `partner_overview_engagements`, `PartnerTab` chunk). Cartera was **rediseñada** (not new) 2026-09-17, dash_cartera: `portfolio_overview` replaces its 3 legacy client-side queries, `CarteraTab` chunk re-measured. Encargo was **rediseñada** 2026-09-18, dash_encargo: `list_dashboard_engagements` + `engagement_overview` replace the 6 legacy `queryFn`s, `EncargoTab` chunk re-measured (29.65 KB; 29.93 KB after the 2026-09-21 correcciones post-ejecución; 30.28 KB after 261215-horas_usadas with both dialogs lazy-loaded). Personal was **rediseñada** 2026-09-21, dash_personal: `personal_overview` replaces the 6 legacy `queryFn`s of `PersonalTab.tsx` plus the 7th in the now-deleted `PendingHoursAlert.tsx`, `PersonalTab` chunk re-measured. Personal volvió a rediseñarse el 2026-12-27 (horas registradas, fondos e histórico): `personal_overview_v2`, `personal_history` y `personal_approval_summary` reemplazan a `personal_overview`.
3. `Index.tsx` or any tab gets a major refactor → re-measure bundle sizes
4. The deferred S-09/S-11 plan is executed → all budgets are re-derived for the new architecture
5. Production telemetry shows actual p95s diverging from the budgets (drift in either direction is informative)
6. A new charting library replaces recharts → revisit the shared-chunk budget
