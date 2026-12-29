#!/usr/bin/env bash
# RLS/RPC/schema assertion harness against a SCRATCH PostgreSQL (PR #222 finding 3: the
# suite must be executed by automation, not just documented). Connection comes from the
# standard PG* env vars; the script creates and drops its own database, so point it ONLY
# at a disposable server (CI service container or a local scratch cluster — never the
# live project).
#
# Safety (PR #222 adversarial verification P2): the database name is validated BEFORE any
# command runs — it must be `ems_rls_test` or start with `ems_rls_test_`, lowercase
# [a-z0-9_] only — and all create/drop calls go through createdb/dropdb with `--` argument
# separation, never interpolated SQL. `--self-test` exercises the validator against
# hostile names without touching any database.
#
# Safety (review.md dash_encargo iteración 1, SF-04): the db-name check alone does not stop
# a misconfigured PGHOST from pointing this script's dropdb/createdb at a real server — this
# repo's own rule is that no migration/suite from here ever touches a real Supabase project
# (Lovable/Dev 2.0/Test; those live in ../EMS_Dev_Supabase/). PGHOST is validated to be a
# loopback address (or unset, i.e. the local Unix socket) BEFORE anything destructive runs.
# This is defense in depth on top of the db-name check, not a replacement for it.
#
# Migración cero (bugs/migracion_cero/plan_v2.md §2.5.b): reescrito para aplicar el set
# consolidado UNA VEZ sobre la base scratch (00-shim-auth.sql + cero_01..cero_06 — cero_07
# no aplica aquí, agrega triggers/policies sobre auth.users/storage.objects que este
# Postgres liso no tiene, y ninguna suite los necesita) y correr las suites de aserciones
# existentes sobre el estado final. Se retiran las 4 lanes anteriores (rollout histórico,
# drift, failure-path, shim de servicio del Scheduler Fase 2): probaban la mecánica de un
# historial de migraciones puntuales que ya no existe — el estado que verificaban ahora es
# simplemente el estado final del set consolidado, cubierto por estas mismas suites.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
DB="${RLS_TEST_DB:-ems_rls_test}"

validate_db_name() {
  local name="$1"
  case "$name" in
    ems_rls_test | ems_rls_test_*) ;;
    *)
      echo "FATAL: RLS_TEST_DB must be 'ems_rls_test' or start with 'ems_rls_test_' (got: '${name}')" >&2
      return 1
      ;;
  esac
  if ! [[ "$name" =~ ^[a-z0-9_]{1,63}$ ]]; then
    echo "FATAL: RLS_TEST_DB may contain only lowercase [a-z0-9_], max 63 chars (got: '${name}')" >&2
    return 1
  fi
}

# review.md dash_encargo iteración 1, SF-04: rejects any PGHOST that is not a loopback
# address. Unset (the default local Unix socket) and the standard loopback spellings pass;
# anything else — a hostname, a remote IP, a real Supabase pooler — is refused before dropdb/
# createdb ever run.
validate_server() {
  local host="${PGHOST:-}"
  case "$host" in
    "" | "localhost" | "127.0.0.1" | "::1") ;;
    *)
      echo "FATAL: PGHOST ('${host}') is not a loopback address — refusing to run dropdb/createdb against it. This harness must only ever touch a disposable local Postgres; point PGHOST at localhost/127.0.0.1 (or unset it) — never at Lovable/Dev 2.0/Test." >&2
      return 1
      ;;
  esac
}

if [[ "${1:-}" == "--self-test" ]]; then
  fail=0
  for bad_host in 'db.supabase.co' 'aws-0-us-east-1.pooler.supabase.com' '10.0.0.5' 'production-db'; do
    if PGHOST="$bad_host" validate_server 2>/dev/null; then
      echo "SELF-TEST FAIL: unsafe PGHOST accepted: '${bad_host}'" >&2
      fail=1
    fi
  done
  for good_host in '' 'localhost' '127.0.0.1' '::1'; do
    if ! PGHOST="$good_host" validate_server 2>/dev/null; then
      echo "SELF-TEST FAIL: safe PGHOST rejected: '${good_host}'" >&2
      fail=1
    fi
  done
  # First group: rejected by the case-glob arm (no valid prefix).
  # Second group (ems_rls_test_<metachar>): PASSES the glob and is
  # rejectable ONLY by the regex — this exercises the regex rejection
  # arm, so a future weakening/removal of the regex fails the self-test.
  for bad in '' 'postgres' 'template1' 'ems_prod' 'main' \
             'ems_rls_test; DROP DATABASE postgres' 'ems_rls_test;x' \
             'Ems_Rls_Test' 'ems_rls_testX' 'xems_rls_test' \
             'ems_rls_test-ci' 'ems_rls_test ' \
             'ems_rls_test_;x' 'ems_rls_test_$(id)' 'ems_rls_test_a;b' \
             'ems_rls_test_ci ' 'ems_rls_test_CI' 'ems_rls_test_a.b'; do
    if validate_db_name "$bad" 2>/dev/null; then
      echo "SELF-TEST FAIL: unsafe name accepted: '${bad}'" >&2
      fail=1
    fi
  done
  for good in 'ems_rls_test' 'ems_rls_test_ci' 'ems_rls_test_2026'; do
    if ! validate_db_name "$good" 2>/dev/null; then
      echo "SELF-TEST FAIL: safe name rejected: '${good}'" >&2
      fail=1
    fi
  done
  [[ "$fail" -eq 0 ]] || exit 1
  echo "OK: db-name + server validators self-test passed (18 hostile names + 4 hostile hosts rejected, 3 safe names + 4 safe hosts accepted)"
  exit 0
fi

validate_db_name "$DB"
validate_server

OUT=""
cleanup() {
  dropdb --if-exists -- "$DB" >/dev/null 2>&1 || true
  [[ -n "$OUT" ]] && rm -f "$OUT" 2>/dev/null || true
}
trap cleanup EXIT

dropdb --if-exists -- "$DB"
createdb -- "$DB"

run() {
  echo "── $1"
  psql -v ON_ERROR_STOP=1 -d "$DB" -f "${REPO_ROOT}/$1"
}

run supabase/tests/local/00-shim-auth.sql
run supabase/migrations/20251204000001_cero_01_extensions_enums.sql
run supabase/migrations/20251204000002_cero_02_functions_tables_views.sql
run supabase/migrations/20251204000003_cero_03_constraints_indexes.sql
run supabase/migrations/20251204000004_cero_04_triggers_fks.sql

# ETL fase 1 (T02): aserciones tempranas de estructura, justo después de cero_04 y antes de cualquier
# seed ni migración posterior: categories.default_role_key (columna + check + FK, una sola vez),
# clients (tax_id sin unicidad, atributos nuevos nullable, 7 checks, FK padre) e industries.status.
run supabase/tests/local/verify-etl-f1-structure.sql

run supabase/migrations/20251204000005_cero_05_rls_policies.sql
run supabase/migrations/20251204000006_cero_06_grants.sql

# Catálogo RBAC (authorization_roles/permissions/role_permissions): dato real de producción,
# copiado verbatim de la migración histórica 20260724010000_authz_fase2_seed.sql (23 roles/84
# permisos/737 concesiones) — ninguna migración _cero_* lo siembra (es dato, no esquema) y el
# seed de Fase 4 del plan tampoco lo cubre todavía (hallazgo documentado en
# docs/migraciones/legado-consolidacion.md). Varias suites de aserciones dependen de
# has_permission()/has_firmwide_assignment_visibility(), que leen este catálogo — sin él, esas
# suites no pueden ejercitar nada real. Se aplica una sola vez, fuera de la transacción de cada
# suite, para que todas lo compartan sin re-sembrarlo. Debe cargarse ANTES de cualquier
# migración incremental que inserte en authorization_role_permissions (0817-180 más abajo): esa
# tabla tiene FK a authorization_permissions, que este fixture es quien siembra en el harness —
# en producción esa fila ya existe de antes (hallazgo real de CI, 2026-08-27).
run supabase/tests/local/40-fixture-rbac-catalog.sql

# ETL fase 1 (T08): cero_15 ya no siembra feriados. public.seed_initial_holidays(uuid) se define en cero_02
# y sus permisos (sin EXECUTE para PUBLIC/anon/authenticated/service_role) cierran cero_06, así que ya
# existe aquí; cero_15 es un paso sin cambios que se aplica igual, para ensayar el set completo.
# B5 y etl-f1-contracts.sql verifican los privilegios efectivos de esa función con el estado final.
run supabase/migrations/20251204001006_cero_15_seed_holidays.sql

run supabase/migrations/20260826162100_0817-180_enforce_engagement_profile_scope.sql
run supabase/migrations/20260826221706_0817-180_grant_hr_engagement_work_order.sql

# 0825-183: primera migración incremental posterior al set consolidado —
# endurece enforce_worksheet_cell_practice_scope/batch_upsert_worksheet_cells.
# El paso de limpieza de históricos es un no-op aquí (no hay datos aún en este
# punto del bootstrap); lo que importa para el harness es el CREATE OR REPLACE
# de ambas funciones, ejercitado por rpc-worksheet-activity-practice-scope.sql.
run supabase/migrations/20260825120000_0825-183_worksheet_activity_practice_scope.sql

# 0828-186: RPC list_loggable_engagements() -- selectores de carga de horas (Hoja de
# Tiempo/Tracker/Carga Manual) muestran todos los encargos elegibles sin filtrar por
# asignación. Ejercitado por rls-0828-186-loggable-engagements-rpc.sql.
run supabase/migrations/20260831013000_0828-186_list_loggable_engagements_rpc.sql

# 0828-186 (review Iteración 4): RPC list_own_timer_engagement_labels() -- respaldo de
# Tracker History (useTimerEntries) cuando el embed normal `engagement:engagements(...)` cae
# a null por RLS de asignación, incluyendo encargos que dejaron de ser cargables después de
# registrada la hora. Ejercitado por rls-0828-186-own-timer-engagement-labels.sql.
run supabase/migrations/20260831020000_0828-186_list_own_timer_engagement_labels_rpc.sql

# 0817-179: retiro del estado 9 Congelado -- backfill 9 -> NULL, CHECK de
# engagement_state_override narrowed a 1..8, y CREATE OR REPLACE de
# authorize_engagement_state_override() / engagement_accepts_assignment_writes() sin el 9.
# Ejercitado por schema-convergence-assertions.sql (verifica que un override 9 sea rechazado
# con check_violation) y por rls-0828-186-loggable-engagements-rpc.sql.
run supabase/migrations/20260902120000_0817-179_retire_frozen_engagement_state.sql

# 0828-185: RPC list_portfolio_engagements() -- Encargos/EngagementEdit/ClientEngagementsTable
# muestran solo lo creado por el usuario (mas los buckets firm/own_society/own_management por
# role_key), en vez de cualquier encargo donde figure como partner/manager/sqr/encargado.
# Ejercitado por rpc-0828-185-engagement-portfolio.sql.
run supabase/migrations/20260902163000_0828-185_engagement_portfolio_visibility_rpc.sql

# 0828-185: society_id NOT NULL + indice, CHECK manager_id <> especialista, y
# ROLE_KEY_TO_GROUPS multi-valor (get_engagement_team_candidates/enforce_engagement_creator_team).
# Ejercitado por rpc-0828-185-engagement-portfolio.sql, rpc-engagement-team-candidates.sql,
# trigger-engagement-creator-team.sql y schema-convergence-assertions.sql.
run supabase/migrations/20260902163500_0828-185_engagement_team_and_society_integrity.sql

# 0820-182: categories.default_role_key (rol que una categoría SUGIERE), su CHECK anti-admin,
# la firma nueva de create/update_category_for_practice, y el RPC SECURITY DEFINER
# sync_user_role_from_category. Ejercitado por rpc-0820-182-sync-user-role-from-category.sql.
run supabase/migrations/20260825000000_category_default_role_key.sql

# 0820-182: restaura authorization_roles.legacy_app_role (la consolidación dejó el UPDATE
# fuera del seed, y sin el espejo admin_set_user_role_key devuelve ROLE_NOT_MAPPED para TODO
# rol) + el backfill de categories.default_role_key, que depende de ese mapeo. Va DESPUÉS de
# 20260825000000 por timestamp, igual que en producción.
# Ejercitado por rpc-0820-182-sync-user-role-from-category.sql.
run supabase/migrations/20260825000100_authz_restore_legacy_app_role_mapping.sql

# 0722-156 (Fase 1): tabla exchange_rate_history + seed EXCHANGE_RATE_API_URL. Sin
# pg_cron/pg_net (scheduling diferido a un cron externo en Railway — ver plan_v2.md
# Amendment 2026-09-04 parte 2). Ejercitado por rls-exchange-rate-history.sql.
run supabase/migrations/20260905070913_0722-156_add_exchange_rate_history.sql

# 0722-156b (Fase 2): TC fijo/variable por cuota en el plan de pagos de OT --
# wo_payment_plan.exchange_rate_mode + wo_payment_installments.invoice_exchange_rate/
# payment_exchange_rate, con freeze por trigger basado en status/approval_status
# persistidos (BEFORE INSERT OR UPDATE, incl. el guard de transición legal de status) +
# sync_wo_payment_installments() (delete de huérfanos + upsert del batch de cuotas en una
# sola transacción, con validación de que las cuotas recibidas pertenezcan al plan_id
# declarado). Consolidado en un solo archivo (revisiones posteriores de la misma Fase 2 se
# editan aquí mismo, no en migraciones nuevas, mientras nada de esto se haya aplicado a un
# Supabase real). Ejercitado por trigger-0722-156b-payment-exchange-rates.sql.
run supabase/migrations/20260905172820_0722-156b_add_payment_exchange_rates.sql

# 0722-156b (review iteración 6 #1 / iteración 8 #2 / iteración 9 #3 / iteración 12 #2 /
# iteración 13 / iteración 14 #1): además del modelo de autorización del TC inicial
# (solo el gerente del encargo o admin, con el token EXCHANGE_RATE_FORBIDDEN), agrega
# trg_wo_payment_plan_sync_fixed_installments (AFTER UPDATE) -- cambiar el TC del plan
# en modo Fijo no forzaba que las cuotas Pending ya guardadas lo siguieran; ahora se
# re-sincronizan en cascada, en la misma transacción, sin depender de una 2da llamada
# separada desde el frontend.
# trg_wo_payment_plan_guard_exchange_rate solo corría BEFORE UPDATE -- un INSERT directo
# podía crear un plan de pagos nuevo con TC/modo arbitrario para una OT ya aprobada o en
# revisión, sin pasar por ninguna validación. Consolidada acá también la corrección de
# sync_wo_payment_installments (validaba que un installment_id existente perteneciera a
# p_plan_id, pero nunca que p_plan_id perteneciera realmente a p_wo_id -- RLS autoriza por
# plan_id, no por la columna wo_id de la fila) -- vivía en un archivo aparte
# (20260908160000) hasta que se fusionó acá el 2026-09-08 porque ninguna de las 2 se había
# aplicado nunca a un Supabase real. También agrega el branch TG_OP = 'DELETE' (faltaba
# por completo -- un DELETE directo del plan, con todas sus cuotas todavía Pending,
# borraba en cascada el plan de una OT ya Aprobada sin ningún chequeo) y el trigger pasa
# a BEFORE INSERT OR UPDATE OR DELETE. Ejercitado por
# trigger-0722-156b-payment-exchange-rates.sql (secciones agregadas al final).
run supabase/migrations/20260908150000_0722-156b_plan_insert_guard.sql

# 0722-156b (review iteración 12 #1 / iteración 13 / iteración 14 #2): en modo fijo, el
# chequeo de coincidencia con el TC del plan solo se evaluaba en UPDATE, nunca en un
# INSERT real de cuota -- corregido. También agrega el rol collections_analyst/admin
# exigido para capturar TC por cuota en modo Variable (token EXCHANGE_RATE_FORBIDDEN).
# Ejercitado por trigger-0722-156b-payment-exchange-rates.sql (secciones agregadas al
# final).
run supabase/migrations/20260910090000_0722-156b_fixed_mode_rate_guard.sql

# 0722-156b (review iteración 15/16, greptile + codex): senior_partner/partner nunca
# debieron tener work_order.create -- el seed cero_13 ya se corrigió para una
# instalación nueva, pero un ambiente donde ese seed ya corrió antes de la corrección
# conserva esas 2 filas. DELETE forward-only, no depende de un paso manual por ambiente.
run supabase/migrations/20260910100000_0722-156b_revoke_wo_create_partner_senior_partner.sql

# Notificaciones: un archivo por CAPA, y en este orden.
#   01 catalogo     tablas, notify_staff() como porton unico, los contadores,
#                   get_my_notifications(), la bandeja de salida de correos, el drenaje,
#                   la vista legacy con seen_at, RLS y grants.
#   02 seed         archivo generado desde la matriz de notificaciones. Va segundo por la FK
#                   a notification_types (y a authorization_roles, de cero_13).
#   03 disparadores los emisores de los modulos con triggers: Fondos, Ordenes de Trabajo,
#                   Encargos, Tiempos (timesheets/aprobaciones/tracker), Cuentas/Auth
#                   (cuentas, personal y competencias), Clientes y Hojas de Trabajo, mas los
#                   recordatorios periodicos. Sin los tipos sembrados, notify_staff los
#                   descarta en silencio, asi que va despues del seed.
# Ejercitado por rpc-notificaciones-fase1.sql y rpc-notificaciones-correos.sql.
run supabase/migrations/20260911100000_notificaciones_01_catalogo.sql
run supabase/migrations/20260911100100_notificaciones_02_seed.sql
run supabase/migrations/20260911100200_notificaciones_03_disparadores.sql

# Fix del numerador de solicitudes de fondos (lpad truncando). NO es de notificaciones: se
# encontro probando ese flujo y vive aparte para poder revertirse por separado.
run supabase/migrations/20260911100500_fund_request_number_lpad.sql

# Fecha local en get_week_statuses/get_my_pending_hours. Tampoco es de notificaciones: CURRENT_DATE
# se evaluaba en UTC y adelantaba el dia a partir de las 20:00 en Bolivia. Recrea las dos funciones
# de cero_02 con CREATE OR REPLACE, asi que tiene que correr DESPUES de el.
run supabase/migrations/20260911100600_fecha_local_current_date.sql

# Throttle de los correos de cuenta. Desde que los correos de cuenta salen por Microsoft
# Graph, GoTrue ya no cuenta ninguno, y este es el freno que lo reemplaza para el formulario
# publico de "olvide mi contrasena".
run supabase/migrations/20260911110000_0601-130_throttle_correo_auth.sql

# dash_socio: prerrequisito de TC (wo_payment_plan.exchange_rate NOT NULL DEFAULT
# latest_exchange_rate(), con backfill y CHECK > 0), permiso dashboard.partner.read (6
# concesiones: senior_partner/admin/partner/director/sqr/risk_partner -- comentario
# corregido en review.md iteracion 2/SF-03, admin y risk_partner ya estaban incluidos en
# el SQL desde las correcciones del operador del 2026-09-16, este comentario habia quedado
# desactualizado), effective_engagement_state() (espejo SQL de src/lib/engagementStatus.ts)
# y los RPC partner_overview()/partner_overview_engagements() del tablero Socio. Ejercitado
# por rpc-dash-socio-partner-overview.sql.
run supabase/migrations/20260915130000_dash_socio_partner_overview.sql

# dash_cartera: rediseño de la pestaña Cartera -- tabla portfolio_events (bitácora
# append-only de partner_id/manager_id, sin backfill), trigger log_engagement_assignment_
# change() y el RPC portfolio_overview() (5 KPI + 5 filas de bloques, un round-trip).
# Dependencia dura: usa effective_engagement_state()/latest_exchange_rate() de la migración
# dash_socio de arriba -- por eso corre inmediatamente después. Ejercitado por
# rpc-dash-cartera-portfolio-overview.sql.
run supabase/migrations/20260917160000_dash_cartera_portfolio_overview.sql

# dash_encargo: rediseño de la pestaña Encargo -- can_read_engagement_dashboard() (única
# materialización del alcance por rol de decisiones.md §2), list_dashboard_engagements()
# (selector, filtrado a funcion=1/Cliente) y engagement_overview() (payload completo: 4 KPI,
# consumo de presupuesto, desglose Categoría->Actividad, equipo responsable, staffing con 9
# semanas precargadas, gastos normalizados a BOB, cola de aprobación por persona).
# Dependencia dura: usa latest_exchange_rate() de la migración dash_socio de arriba.
# Ejercitado por rpc-dash-encargo-engagement-overview.sql.
run supabase/migrations/20260918120000_dash_encargo_engagement_overview.sql

# dash_personal: rediseño de la pestaña Personal -- un único RPC personal_overview() (payload
# operativo e histórico: semana actual + 3 siguientes, carga por encargo/función, 12 semanas
# de cumplimiento de timesheets, fondos/gastos separados por moneda de fuente, próximos
# vencimientos). No agrega ningún permiso nuevo (dashboard.personal.read ya está concedido a
# los 22 role_key reales desde cero_13) ni ninguna policy de RLS -- filtra explícitamente por
# staff_id = get_my_staff_id() en cada CTE. Ejercitado por rpc-dash-personal-overview.sql.
run supabase/migrations/20260921140000_dash_personal_overview.sql

# 0722-160: las dos sociedades reales deben existir antes de aplicar la migración (sus reglas
# administrativas se validan contra este catálogo). ETL fase 1: la migración YA NO siembra los dos
# clientes internos (los carga la fase 2), así que el harness los crea como fixture ficticio justo
# después, para las suites administrativas.
#
# Los UUID llevan el sufijo 0160 a propósito: ...0001 ya lo ocupa 'D5 Test Society', que
# rls-engagement-assignments-d5.sql inserta dentro de su propia transacción. Como este seed
# corre antes y fuera de ella, el UUID compartido reventaba esa suite —y con ella el harness
# entero— con `duplicate key value violates unique constraint "society_pkey"`. La migración
# empareja cliente y sociedad por NOMBRE, así que el UUID es libre.
psql -v ON_ERROR_STOP=1 -d "$DB" -c "
INSERT INTO public.society (society_id, name) VALUES
  ('50c00000-0000-4000-8000-000000000160', 'Ruizmier Pelaez S.R.L.'),
  ('50c00000-0000-4000-8000-000000000161', 'Ruizmier Jauregui S.R.L.')
ON CONFLICT DO NOTHING;
"
run supabase/migrations/20260922120000_0722_160_administrative_engagements.sql

# Clientes internos FICTICIOS del harness (identidad canónica: NIT + nombre igual al de la sociedad).
# No son datos de instalación: una instalación real nace con cero clientes (verify-seed.sql preinit).
psql -v ON_ERROR_STOP=1 -d "$DB" -c "
INSERT INTO public.clients (client_id, client_legal_name, tax_id, is_active) VALUES
  ('c1000000-0000-4000-8000-000000000160', 'Ruizmier Pelaez S.R.L.',   '1006979026', true),
  ('c1000000-0000-4000-8000-000000000161', 'Ruizmier Jauregui S.R.L.', '184046021',  true)
ON CONFLICT DO NOTHING;
"

# 0922-190: policy aditiva ea_select_own sobre engagement_assignments (staff_id =
# get_my_staff_id()) -- autovisibilidad para la pantalla "Mis asignaciones". No reemplaza
# ninguna de las 4 policies SELECT existentes. También agrega list_my_assignments() (review
# 2026-09-25, MUST FIX): RPC SECURITY DEFINER que resuelve encargo/cliente/categoría con su
# propio gate, sin depender de engagement.read/client.read. Ambas ejercitadas por
# rls-0922-190-my-assignments-visibility.sql.
run supabase/migrations/20260924120000_0922-190_ea_select_own_policy.sql

# 0923-209: solicitar la reversión de boletas de horas aprobadas -- tabla
# timesheet_reversal_requests + 3 RPC (request/execute/reject_timesheet_reversal) + 3 tipos
# de notificación nuevos (approval.reversal_*). Ejercitado por
# rpc-0923-209-timesheet-reversal.sql.
run supabase/migrations/20260929160000_0923-209_timesheet_reversal_requests.sql

# Carril B del barrido RLS (B1): valida al llamador en submit_timesheet_safe /
# sync_worksheet_to_wo_budget / update_timesheet_minmax_settings y ajusta la matriz de permisos
# (timesheet.self_approve, lectura de OT para risk_partner/risk_supervisor). Va DESPUES de todas las
# migraciones que recrean funciones o siembran permisos porque reemplaza cuerpos completos con
# CREATE OR REPLACE. Se aplica DOS veces a proposito: el archivo declara ser idempotente (se corre
# a mano en Dev 2.0 y luego otra vez con db push) y esta es la unica prueba de que lo es.
# Ejercitado por rls-carril-b-b1-callers.sql.
run supabase/migrations/20261009120000_rls_carril_b.sql
run supabase/migrations/20261009120000_rls_carril_b.sql

# Carril B del barrido RLS (B2): RLS de lectura de public.user_roles (cada uno ve su fila; admin y
# user_role.read ven todas). Va despues de B1 y de todas las migraciones que recrean funciones que
# leen user_roles: la suite comprueba que ninguna quede como INVOKER. Tambien se aplica DOS veces
# (idempotencia: se corre a mano en Dev 2.0 y luego con db push).
# Ejercitado por rls-carril-b-b2-user-roles.sql.
run supabase/migrations/20261012120000_rls_carril_b2_user_roles.sql
run supabase/migrations/20261012120000_rls_carril_b2_user_roles.sql

# Carril B del barrido RLS (B3a): RLS en los cuatro catalogos de configuracion (activity_codes,
# categories, expense_types, industries). La lectura no cambia (USING true); la escritura pasa a exigir
# el permiso. Tambien se aplica DOS veces (idempotencia: a mano en Dev 2.0 y luego con db push).
# Ejercitado por rls-carril-b-b3a-catalogos.sql.
run supabase/migrations/20261012130000_rls_carril_b3a_catalogos.sql
run supabase/migrations/20261012130000_rls_carril_b3a_catalogos.sql

# Carril B del barrido RLS (B3p): permisos de lectura de OT, encargo y cliente para cobranza y
# contabilidad (decision del operador, 12/10/2026). Solo siembra filas de authorization_role_permissions.
# Tambien se aplica DOS veces (idempotencia). Ejercitado por rls-carril-b-b3p-permisos.sql.
run supabase/migrations/20261012140000_rls_carril_b3p_permisos_cobranza_contabilidad.sql
run supabase/migrations/20261012140000_rls_carril_b3p_permisos_cobranza_contabilidad.sql

# Carril B del barrido RLS (B3b): RLS en los presupuestos de OT (wo_budget_lines, wo_expense_budget,
# activity_worksheet_cells). Va DESPUES de B3p porque la visibilidad de cobranza y contabilidad sobre las
# lineas de presupuesto sale de work_order.read, que B3p les concede. Tambien se aplica DOS veces
# (idempotencia). Ejercitado por rls-carril-b-b3b-presupuestos.sql.
run supabase/migrations/20261012150000_rls_carril_b3b_presupuestos.sql
run supabase/migrations/20261012150000_rls_carril_b3b_presupuestos.sql

# Carril B del barrido RLS (B3c): RLS en clients y engagements, directorio de clientes (solo nombre y estado)
# y fin de la escritura por las vistas del dueño. Va DESPUES de B3p (client.read/engagement.read de cobranza y
# contabilidad) y de las migraciones que crean engagement_wo_state y fund_request_selectable_work_orders.
# Tambien se aplica DOS veces (idempotencia: DROP VIEW + CREATE VIEW, REVOKE y ENABLE RLS repetibles).
# ATENCION: activa RLS en engagements para TODAS las suites que siguen. Ejercitado por
# rls-carril-b-b3c-clientes-encargos.sql y por el check 17 de schema-convergence-assertions.sql.
run supabase/migrations/20261012160000_rls_carril_b3c_clientes_encargos.sql
run supabase/migrations/20261012160000_rls_carril_b3c_clientes_encargos.sql

# Carril B del barrido RLS (B3c-2): list_own_engagement_labels(uuid[]), la etiqueta (código y nombre) de un encargo
# para quien tiene registros propios sobre él pero no puede leerlo desde que B3c activó RLS en engagements
# (asistente, senior, semisenior). Va DESPUES de B3c. Tambien se aplica DOS veces (idempotencia: DROP + CREATE).
# Ejercitado por rls-carril-b-b3c2-etiquetas-encargo.sql.
run supabase/migrations/20261012170000_rls_carril_b3c2_etiquetas_encargo.sql
run supabase/migrations/20261012170000_rls_carril_b3c2_etiquetas_encargo.sql

# Carril B del barrido RLS (B3c-3): hr_manager y hr_analyst ven y administran TODOS los encargos Administrativa,
# Capacitacion y Calidad (funcion <> 1): dos politicas nuevas en engagements y un bucket en list_portfolio_engagements
# (DROP + CREATE de la funcion, copiada verbatim de 20260902163000). Va DESPUES de B3c. Tambien se aplica DOS veces
# (idempotencia). Ejercitado por rls-carril-b-b3c3-hr-administrativos.sql y por rpc-0828-185-engagement-portfolio.sql.
run supabase/migrations/20261012180000_rls_carril_b3c3_hr_encargos_administrativos.sql
run supabase/migrations/20261012180000_rls_carril_b3c3_hr_encargos_administrativos.sql

# Carril B del barrido RLS (B3d): RLS en las horas y sus aprobaciones (time_entries, timer_entries, timesheet_periods,
# timesheet_line_approvals). Tres helpers SECURITY DEFINER (is_firm_hours_reader, is_in_charge_of_engagement,
# is_in_charge_of_period), cuatro politicas de lectura nuevas o reescritas y ENABLE RLS. Va DESPUES de B3c-3 (usa get_my_staff_id y
# engagements.encargado_id). Tambien se aplica DOS veces (idempotencia: CREATE OR REPLACE, DROP POLICY IF EXISTS + CREATE, ENABLE RLS
# repetible). ATENCION: activa RLS en esas 4 tablas para TODAS las suites que siguen; las demas suites las siembran como dueno y
# solo las leen a traves de funciones SECURITY DEFINER (revisado a mano). Ejercitado por rls-carril-b-b3d-horas.sql y por el check 12.
run supabase/migrations/20261012190000_rls_carril_b3d_horas.sql
run supabase/migrations/20261012190000_rls_carril_b3d_horas.sql

# Carril B del barrido RLS (B3e): RLS en staff (se quita la politica de «mi propia fila»; la lectura no cambia) y, en un archivo
# aparte (B3e-2), el trigger wo_guard_partner_signature que reserva la firma del socio en work_orders a quien puede aprobar.
# Cada archivo se aplica DOS veces (idempotencia: DROP POLICY IF EXISTS, ENABLE RLS repetible, CREATE OR REPLACE, DROP TRIGGER IF
# EXISTS + CREATE). Va DESPUES de B3d. ATENCION: activa RLS en staff para TODAS las suites que siguen; las demas suites siembran
# staff como dueno (antes de suplantar roles) y lo leen con la politica `true` (revisado a mano), y las que actualizan la firma de
# work_orders lo hacen como admin, sin claim o con triggers en replica. Ejercitado por rls-carril-b-b3e-staff.sql y por el check 12.
run supabase/migrations/20261013120000_rls_carril_b3e_staff.sql
run supabase/migrations/20261013120000_rls_carril_b3e_staff.sql
run supabase/migrations/20261013130000_rls_carril_b3e2_firma_ot.sql
run supabase/migrations/20261013130000_rls_carril_b3e2_firma_ot.sql

# Carril B del barrido RLS (B4 y B4b): lectura de las vistas del dueño y las dos tablas que quedaban sin RLS. B4: my_visible_engagement_ids()
# (el predicado de las 4 politicas SELECT de engagements como conjunto), engagement_wo_state filtrada por ese conjunto y con security_barrier,
# staff_directory como security_invoker y privilegios de las vistas (authenticated solo SELECT, anon nada). B4b: ENABLE RLS sin politicas en
# migration_run_log y en el respaldo de user_roles. Cada archivo se aplica DOS veces (idempotencia: CREATE OR REPLACE, DROP VIEW IF EXISTS +
# CREATE, ALTER VIEW, REVOKE/GRANT y ENABLE RLS repetibles). Va DESPUES de B3e (usa las politicas de engagements de B3c y B3c-3). Ejercitado por
# rls-carril-b-b4-vistas.sql y por los checks 12 (lista de excepciones vacia) y 18 de schema-convergence-assertions.sql.
run supabase/migrations/20261013140000_rls_carril_b4_vistas.sql
run supabase/migrations/20261013140000_rls_carril_b4_vistas.sql
run supabase/migrations/20261013150000_rls_carril_b4b_sueltas.sql
run supabase/migrations/20261013150000_rls_carril_b4b_sueltas.sql

# Carril B del barrido RLS (B5): privilegios de tablas y funciones de public. anon sin nada (salvo SELECT de global_settings), authenticated sin
# TRUNCATE/REFERENCES/TRIGGER/MAINTAIN, funciones sin EXECUTE para PUBLIC ni anon (authenticated y service_role conservan EXACTAMENTE lo que ya
# ejecutaban), search_path fijo en toda funcion y privilegios por defecto del dueño. Se aplica DOS veces (idempotencia). Va DESPUES de B4b y es la
# ULTIMA migracion: toda funcion o tabla creada despues nace sin esos privilegios (los privilegios por defecto del shim se ajustan aqui).
# Ejercitado por rls-carril-b-b5-privilegios.sql y por el check 19 de schema-convergence-assertions.sql.
run supabase/migrations/20261013160000_rls_carril_b5_privilegios.sql
run supabase/migrations/20261013160000_rls_carril_b5_privilegios.sql

# Carril B del barrido RLS (B6): indice UNIQUE parcial sobre staff.auth_user_id (una ficha ACTIVA por usuario de auth). Se aplica DOS veces
# (idempotencia). Solo crea un indice: no depende de los privilegios por defecto de B5. Ejercitado por rls-carril-b-b6-staff-unique.sql y por el
# check 20 de schema-convergence-assertions.sql.
run supabase/migrations/20261013170000_rls_carril_b6_staff_auth_user_unique.sql
run supabase/migrations/20261013170000_rls_carril_b6_staff_auth_user_unique.sql

# D1 (campaña k6 en xcdc): las politicas RLS de LECTURA pasan de llamar funciones SECURITY DEFINER fila por fila a consultar conjuntos
# (15 funciones my_*) y se reescriben con la regla de oro «mismas filas visibles para cada cuenta». Va DESPUES de B6 porque reescribe politicas
# de B3b/B3c/B3d/B3e y recrea las politicas de engagement_assignments y timesheet_*. Tambien se aplica DOS veces (idempotencia: CREATE OR
# REPLACE, DROP POLICY IF EXISTS + CREATE). La equivalencia la ejercen las suites de abajo que ya afirman visibilidad por rol (B3b, B3c, B3d,
# B3e, B4, D5, 0922-190, cartera): corren sobre las politicas NUEVAS, asi que cualquier fila que aparezca o desaparezca las hace fallar.
run supabase/migrations/20261020000000_rls_d1_lecturas_por_conjunto.sql
run supabase/migrations/20261020000000_rls_d1_lecturas_por_conjunto.sql

# 1125-242 (Seguimiento de horas): permiso dashboard.hours_tracking.read + 10 concesiones, dos auxiliares internos y el RPC hours_tracking_overview().
# Va despues de D1 (ultima migracion con orden propio). Tambien dos veces: INSERT ... ON CONFLICT y CREATE OR REPLACE tienen que ser idempotentes.
run supabase/migrations/20261125121050_1125-242_dash_hours_tracking_overview.sql
run supabase/migrations/20261125121050_1125-242_dash_hours_tracking_overview.sql

# notif (bugs/notif-ot/plan_v2.md): reestructuracion de avisos y correos (copias, catalogo de 23 tipos con correo, resumen diario,
# cuotas, fondos). Va despues de todas las migraciones que redefinen funciones de notificaciones. Tambien dos veces: idempotencia.
# Una base con libro de migraciones ya tenia registrados el seed y el 03_disparadores ANTES de sus ediciones en sitio: no trae el helper
# `notif_engagement_managers_all` (nace en esta migracion, con los privilegios por defecto de Supabase: review R3/M1) ni el tipo `client.rejected`
# (M2). Se simulan quitandolos antes de aplicar la migracion; rpc-notif-reestructuracion.sql (casos 21.1 y 21.2) verifica el resultado.
psql -v ON_ERROR_STOP=1 -d "$DB" -c "DROP FUNCTION public.notif_engagement_managers_all(uuid); DELETE FROM public.notification_role_types WHERE type_key = 'client.rejected'; DELETE FROM public.notification_types WHERE type_key = 'client.rejected';"
run supabase/migrations/20261209090000_notif_reestructuracion_avisos.sql
run supabase/migrations/20261209090000_notif_reestructuracion_avisos.sql

# 261215-horas_usadas (bugs/EMS_implementado/dashboard/261215-horas_usadas/plan_v2.md §6): una sola definicion de horas ejecutadas para el Dashboard.
# Esquema dashboard_internal con las vistas v_exec_category_map / v_partner_budget_category / v_execution_hours, can_read_engagement_dashboard() con el
# acceso de especialistas por Gerente o Encargado (D43/D52), list_dashboard_engagements(boolean), engagement_overview() y engagement_hours_detail() nuevas,
# y los cuerpos nuevos de portfolio_overview(), partner_overview() y partner_overview_engagements(). Va DESPUES de todas las migraciones que definen esas
# funciones (dash_socio, dash_cartera, dash_encargo, B3d horas, D1) y antes de assert-b5-default-privileges. Tambien DOS veces: repetible (CREATE OR
# REPLACE, DROP FUNCTION IF EXISTS, REVOKE/GRANT). Ejercitado por rpc-261215-horas-usadas.sql y por las suites rpc-dash-* de Encargo, Cartera y Socio.
run supabase/migrations/20261215120000_261215-horas_usadas_ejecucion_horas.sql
run supabase/migrations/20261215120000_261215-horas_usadas_ejecucion_horas.sql

# senior_partner (bugs/EMS/horas/senior_partner/plan_v2.md §6, §19 y §20): el rol no es obligado a registrar horas ni puede ENVIARLAS (Enmienda 1: entra a Hoja y
# Cronometro como el admin y carga borradores). La migracion revoca 1 permiso (timesheet.create), endurece 1 politica (lineas propias aprobadas), agrega un trigger
# en timesheet_periods (sin envio directo ni cambio de titular), guards OWN_HOURS_NOT_ALLOWED en 3 RPC (submit, unsubmit, reversion week/line), veta la linea propia en
# can_approve_timesheet_line y ajusta concesiones, agregador, resumen diario y baja. Va despues de todas las migraciones que definen esas funciones (B1, 0923-209,
# notif_reestructuracion) y antes de assert-b5-default-privileges. Tambien DOS veces: CREATE OR REPLACE, DROP POLICY/TRIGGER IF EXISTS + CREATE y DELETE acotado tienen
# que ser idempotentes. Ejercitada por rpc-senior-partner-horas-propias.sql.
run supabase/migrations/20261221120000_senior_partner_excluir_horas_propias.sql
run supabase/migrations/20261221120000_senior_partner_excluir_horas_propias.sql

# Reporte 14: edición y eliminación de encargos (campos congelados fuera de Pendiente/Rechazado, asignaciones en
# cualquier estado, delete_engagement y delete_client con motivo). Dos pasadas: la migración es idempotente.
run supabase/migrations/20261223120000_14_encargo_no_edicion.sql
run supabase/migrations/20261223120000_14_encargo_no_edicion.sql

# dash_personal (bugs/EMS/dashboard/personal/plan_v2.md): RPC de la pestaña Personal (panel v2, histórico y contadores de aprobación). Dos pasadas:
# la migración es idempotente.
run supabase/migrations/20261227120000_dash_personal_horas_fondos_historico.sql
run supabase/migrations/20261227120000_dash_personal_horas_fondos_historico.sql


# B5 dejo el privilegio POR DEFECTO de funciones del dueño sin EXECUTE para PUBLIC (lo que cree `postgres` nace cerrado). Se verifica AQUI, con el
# estado de produccion, y despues se restaura SOLO para lo que creen las suites: ellas definen auxiliares en pg_temp (impersonate, try_as...) como
# `postgres` y los llaman estando en el rol authenticated o anon; sin EXECUTE para PUBLIC darian "permission denied for function impersonate" (fallo
# del 13/10/2026 en rls-engagement-assignments-d5.sql). Las migraciones ya corrieron, asi que ninguna se ve afectada, y en produccion no hay pg_temp.
run supabase/tests/local/assert-b5-default-privileges.sql
psql -v ON_ERROR_STOP=1 -d "$DB" -c "ALTER DEFAULT PRIVILEGES FOR ROLE postgres GRANT EXECUTE ON FUNCTIONS TO PUBLIC"

# society/practicas(code=1): staff.society_id/practica_id y categories.practica_id son NOT NULL
# reales; varias suites (rpc-engagement-team-candidates.sql explícitamente lo exige con su
# propio guard) asumen que el catálogo mínimo de práctica/sociedad ya existe, como pasaría en
# un ambiente con el seed real de Fase 4 aplicado. Sembrado una sola vez, fuera de la
# transacción de cada suite (cada una hace BEGIN/ROLLBACK y perdería filas insertadas dentro).
psql -v ON_ERROR_STOP=1 -d "$DB" -c "
INSERT INTO public.society (society_id, name) VALUES
  ('50c00000-0000-4000-8000-000000000000', 'Harness Test Society')
ON CONFLICT DO NOTHING;
INSERT INTO public.practicas (practica_id, name, code, abbreviation) VALUES
  ('5e000000-0000-4000-8000-000000000000', 'Harness Test Practice (Auditoria)', 1, 'AUD')
ON CONFLICT (code) DO NOTHING;
"

echo "── set consolidado + catálogo RBAC + práctica/sociedad base aplicados; corriendo suites de aserciones"

assert_suite() {
  local file="$1" marker="$2"
  rm -f "$OUT"
  OUT="$(mktemp)"
  psql -v ON_ERROR_STOP=1 -d "$DB" -f "${REPO_ROOT}/${file}" 2>&1 | tee "${OUT}"
  grep -q "$marker" "${OUT}" || {
    echo "FAIL: ${file} did not reach its final PASS marker ('${marker}')" >&2
    exit 1
  }
}

assert_suite supabase/tests/rls-engagement-assignments-d5.sql 'D5 RLS: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-timesheet-authorization-phase5.sql 'P5 TIMESHEET AUTHZ: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-wo-staffing-requirements.sql 'WO STAFFING RLS: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-engagement-team-candidates.sql 'ENGAGEMENT_TEAM_CANDIDATES RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-save-engagement-assignments.sql 'SAVE_ENGAGEMENT_ASSIGNMENTS RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-save-wo-staffing.sql 'SAVE_WO_STAFFING RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-worksheet-activity-practice-scope.sql 'WORKSHEET ACTIVITY PRACTICE SCOPE: ALL CHECKS PASSED'
assert_suite supabase/tests/schema-convergence-assertions.sql 'SCHEMA CONVERGENCE: ALL CHECKS PASSED'
assert_suite supabase/tests/trigger-engagement-creator-team.sql 'TRIGGER ENGAGEMENT CREATOR TEAM: ALL CHECKS PASSED'
assert_suite supabase/tests/trigger-engagement-profile-scope.sql 'PROFILE SCOPE: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-0828-186-loggable-engagements-rpc.sql 'LOGGABLE ENGAGEMENTS RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-0828-186-own-timer-engagement-labels.sql 'OWN TIMER ENGAGEMENT LABELS RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-0828-185-engagement-portfolio.sql 'PORTFOLIO ENGAGEMENTS RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-0820-182-sync-user-role-from-category.sql 'SYNC USER ROLE FROM CATEGORY: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-exchange-rate-history.sql 'EXCHANGE RATE HISTORY RLS: ALL CHECKS PASSED'
assert_suite supabase/tests/trigger-0722-156b-payment-exchange-rates.sql 'PAYMENT EXCHANGE RATES TRIGGERS: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-notificaciones-fase1.sql 'NOTIFICACIONES FASE 1: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-notificaciones-correos.sql 'NOTIFICACIONES CORREOS: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-notif-reestructuracion.sql 'NOTIF REESTRUCTURACION: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-throttle-correo-auth.sql 'THROTTLE CORREO AUTH: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-fecha-local.sql 'FECHA LOCAL: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-dash-socio-partner-overview.sql 'PARTNER OVERVIEW RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-dash-cartera-portfolio-overview.sql 'CARTERA OVERVIEW RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-dash-encargo-engagement-overview.sql 'ENGAGEMENT OVERVIEW RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-261215-horas-usadas.sql '261215 HORAS USADAS: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-dash-personal-overview.sql 'PERSONAL OVERVIEW RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-dash-personal-overview-v2.sql 'PERSONAL OVERVIEW V2 RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-dash-personal-historico-aprobaciones.sql 'PERSONAL HISTORY AND APPROVALS RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-dash-seguimiento-horas-overview.sql 'HOURS TRACKING OVERVIEW RPC: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-senior-partner-horas-propias.sql 'SENIOR PARTNER HORAS PROPIAS: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-check-pending-hours-termination.sql 'CHECK PENDING HOURS TERMINATION: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-0722-160-administrative-engagements.sql 'ADMINISTRATIVE ENGAGEMENTS: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-0922-190-my-assignments-visibility.sql '0922-190 MY ASSIGNMENTS VISIBILITY: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-0923-209-timesheet-reversal.sql '0923-209 REVERSAL: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b1-callers.sql 'B1 CALLERS: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b2-user-roles.sql 'B2 USER_ROLES: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b3a-catalogos.sql 'B3a CATALOGOS: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b3p-permisos.sql 'B3p PERMISOS: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b3b-presupuestos.sql 'B3b PRESUPUESTOS: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b3c-clientes-encargos.sql 'B3c CLIENTES ENCARGOS: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b3c2-etiquetas-encargo.sql 'B3c-2 ETIQUETAS DE ENCARGO: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b3c3-hr-administrativos.sql 'B3c-3 HR ADMINISTRATIVOS: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b3d-horas.sql 'B3d HORAS: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b3e-staff.sql 'B3e STAFF Y FIRMA DE OT: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b4-vistas.sql 'B4 VISTAS Y SUELTAS: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b5-privilegios.sql 'B5 PRIVILEGIOS: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-carril-b-b6-staff-unique.sql 'B6 STAFF UNIQUE: ALL CHECKS PASSED'
assert_suite supabase/tests/trigger-signup-role-from-category.sql 'SIGNUP ROLE FROM CATEGORY: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-fund-accounting-parity.sql 'FUND ACCOUNTING PARITY RLS: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-cobranzas-fase1.sql 'COBRANZAS FASES 1 A 7: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-cobranzas-fase8.sql 'COBRANZAS FASES 8 Y 9: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-collections-report.sql 'COLLECTIONS REPORT: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-solicitud-facturacion.sql 'SOLICITUD FACTURACION: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-facturar-sin-solicitud.sql 'FACTURAR SIN SOLICITUD: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-fund-request-events.sql 'FUND REQUEST EVENTS: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-fund-expense-calendar.sql 'FUND EXPENSE CALENDAR: ALL CHECKS PASSED'
assert_suite supabase/tests/rpc-fund-expenses-by-work-order.sql 'FUND EXPENSES BY WORK ORDER: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-accounting-society-scope.sql 'SOCIETY SCOPE: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-0923-202-fund-request-work-orders.sql '0923-202 FUND REQUEST WO: ALL CHECKS PASSED'
assert_suite supabase/tests/trigger-1028-217-horas-encargo-finalizado.sql 'HORAS ENCARGO FINALIZADO: ALL CHECKS PASSED'
# Administrativos por sociedad (2026-11-20): solo se cargan horas en los de la propia sociedad (salvo asignación, Gerente/Socio/creador, admin y TH).
assert_suite supabase/tests/trigger-administrativos-sociedad-horas.sql 'ADMINISTRATIVOS SOCIEDAD HORAS: ALL CHECKS PASSED'
# BUG 0817-178: encargo 7 Finalizado de solo lectura (OT, presupuesto, staffing, matriz, plan de pagos, Aprobar OT en fondos).
assert_suite supabase/tests/trigger-0817-178-finalized-engagement-write-lock.sql 'FINALIZED WRITE LOCK 0817-178: ALL CHECKS PASSED'
assert_suite supabase/tests/trigger-1028-216-worksheet-status-sync.sql 'WORKSHEET STATUS SYNC 1028-216: ALL CHECKS PASSED'
assert_suite supabase/tests/trigger-0923-198-engagement-start-date-floor.sql 'START DATE FLOOR 0923-198: ALL CHECKS PASSED'
# 1028-213: modulo /risks (funciones de Riesgos) y alcance de la OT (solo socio y gerente del encargo).
assert_suite supabase/tests/rpc-1028-213-risks.sql 'RISKS RPC 1028-213: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-1028-213-work-order-scope.sql 'WO SCOPE 1028-213: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-1028-211-client-activation.sql 'CLIENT ACTIVATION 1028-211: ALL CHECKS PASSED'
# 1116-237: cliente relacionado (par, ciclos, permisos) y contactos (retirar, reactivar, rollback) desde la ficha.
assert_suite supabase/tests/rpc-1116-237-client-relations.sql 'CLIENT RELATIONS 1116-237: ALL CHECKS PASSED'
# Nombre corto del cliente (docs/plan-nombre-corto-cliente.md): columna, RPC de la ficha, vista clients_directory y ACL.
assert_suite supabase/tests/rpc-client-short-name.sql 'CLIENT SHORT NAME: ALL CHECKS PASSED'

# NIT (salvo 99001) y razon social de clientes sin repetir.
assert_suite supabase/tests/rpc-client-unique-identity.sql 'CLIENT UNIQUE IDENTITY: ALL CHECKS PASSED'
# Eliminar clientes (docs/plan-eliminar-cliente-consolidado.md): matriz admin/creador, cascada de encargos en borrador,
# cancelados y rechazados sin historial, vista previa, registro, avisos, atomicidad y ACL.
assert_suite supabase/tests/rls-client-deletion.sql 'CLIENT DELETION: ALL CHECKS PASSED'
# Eliminar OT (docs/plan-eliminar-ot-consolidado.md): quién (admin y gerente; no Cliente solo admin), Draft/Rejected sin
# firmas vigentes (también tras Retirar de Aprobación), fondos, cobranza, motivo, huella, cascada con matrices conservadas,
# registro, avisos, atomicidad, DELETE directo cerrado y la creación desde la matriz en una sola transacción.
assert_suite supabase/tests/rls-work-order-deletion.sql 'WORK ORDER DELETION: ALL CHECKS PASSED'
assert_suite supabase/tests/rls-engagement-edit-and-deletion.sql 'ENGAGEMENT EDIT AND DELETION: ALL CHECKS PASSED'
# Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md): quién rechaza, motivo, avisos y correos, protección de
# las columnas, reenvío del creador, admin y eliminación del Rechazado.
assert_suite supabase/tests/rls-client-rejection.sql 'CLIENT REJECTION: ALL CHECKS PASSED'
# 1113-235: en encargos de cliente de Auditoría la actividad depende del rol del dueño de la hora (time_entries y
# timer_entries); históricos editables, admin todas, otras prácticas sin cambio.
assert_suite supabase/tests/rpc-1113-235-audit-activity-role.sql '1113-235 AUDIT ACTIVITY ROLE: ALL CHECKS PASSED'
# 1110-220 (plan_v3): solo Talento Humano y Sistemas crean y escriben lo administrativo; Contabilidad, Riesgos y Jefe de
# Secretaría son candidatos a Gerente y solo aprueban y miran. Va después de D1 (estado definitivo).
assert_suite supabase/tests/rls-1110-220-role-permissions.sql '1110-220 ROLES: ALL CHECKS PASSED'
# 1110-220 (D10): el recordatorio semanal de aprobaciones incluye las líneas de horas por aprobar (contador por_aprobar).
assert_suite supabase/tests/rpc-1110-220-recordatorio-semanal.sql '1110-220 RECORDATORIO SEMANAL: ALL CHECKS PASSED'

# ETL fase 1 (T03/T04/T08): modelo de clientes, carga inicial vs guardado operativo, privilegios y
# comportamiento de seed_initial_holidays, directorio de clientes y B6. Va al final: verifica los
# privilegios con el estado definitivo (después de B5/B6/D1).
assert_suite supabase/tests/etl-f1-contracts.sql 'ETL F1 CONTRACTS: ALL CHECKS PASSED'
assert_suite supabase/tests/etl-f2-contracts.sql 'ETL F2 CONTRACTS: ALL CHECKS PASSED'
assert_suite supabase/tests/etl-f3-contracts.sql 'ETL F3 CONTRACTS: ALL CHECKS PASSED'
# ETL F3 · D41 Parte I (horas históricas aprobadas dentro de EMS): función de importación, privilegios, atomicidad, bloqueos existentes conservados y sin avisos.
assert_suite supabase/tests/etl-f3-d41-history.sql 'ETL F3 D41 HISTORY: ALL CHECKS PASSED'
# ETL asignaciones (bugs/ETL/asignaciones/plan_v2.md §9): el SQL real de apply/restore de la consola scripts/etl/asignaciones.mjs
# (lote todo o nada, avisos suprimidos y restaurados, fallo inyectado, lo ajeno intacto). Todo en una transacción con ROLLBACK;
# va antes de la prueba de humo del adaptador, que debe seguir siendo la última.
assert_suite supabase/tests/etl-asignaciones-contracts.sql 'ETL ASIGNACIONES CONTRACTS: ALL CHECKS PASSED'
# ETL ajuste contractual de las 71 OT de Pelaez (pasos 60 a 85): el SQL que genera el aplicador, sobre una fixture sintética de seis OT (ensayo con ROLLBACK, COMMIT,
# repetición sin cambios, preimagen divergente, trigger ya desactivado, actor vacío, notas, reprogramación y cero avisos). Aplica y limpia su propia fixture con COMMIT.
assert_suite supabase/tests/etl-ajuste-contractual.sql 'ETL AJUSTE CONTRACTUAL: ALL CHECKS PASSED'
# Dos aplicadores concurrentes sobre esa misma fixture (dos conexiones reales: el segundo espera el candado y no cambia nada). Necesita node, npx y las dependencias del
# repositorio: si faltan, la suite FALLA (P-10 c); antes se saltaba en silencio y una instalación sin node daba un verde que no probaba los candados. Tampoco se acepta que
# vitest la omita: el resumen debe decir que la prueba pasó.
command -v node >/dev/null 2>&1 || { echo "FAIL: falta node en el PATH: no se pueden ejecutar las pruebas de concurrencia del ajuste contractual (ya no se omiten en silencio)" >&2; exit 1; }
command -v npx >/dev/null 2>&1 || { echo "FAIL: falta npx en el PATH: no se pueden ejecutar las pruebas de concurrencia del ajuste contractual (ya no se omiten en silencio)" >&2; exit 1; }
[[ -d "${REPO_ROOT}/node_modules" ]] || { echo "FAIL: falta ${REPO_ROOT}/node_modules (npm ci): no se pueden ejecutar las pruebas de concurrencia del ajuste contractual (ya no se omiten en silencio)" >&2; exit 1; }
AJUSTE_CONCURRENCY_OUT="$(cd "${REPO_ROOT}" && NO_COLOR=1 ETL_AJUSTE_TEST_DB="$DB" npx vitest run scripts/etl/__tests__/ajuste-contractual-db.test.ts 2>&1)" || { echo "$AJUSTE_CONCURRENCY_OUT"; echo "FAIL: dos aplicadores concurrentes del ajuste contractual" >&2; exit 1; }
echo "$AJUSTE_CONCURRENCY_OUT"
# Con CI=true (GitHub Actions) vitest pinta el resumen con códigos ANSI («Tests», dos espacios, «1 passed» con escapes entre medias) y el grep no lo encontraba aunque la prueba pasó (CI, 23/11):
# NO_COLOR=1 arriba lo evita y aquí además se quitan los escapes por si otra herramienta los reinyecta (FORCE_COLOR).
AJUSTE_CONCURRENCY_PLAIN="$(sed -E 's/\x1b\[[0-9;]*[A-Za-z]//g' <<<"$AJUSTE_CONCURRENCY_OUT")"
if ! grep -Eq 'Tests +[0-9]+ passed' <<<"$AJUSTE_CONCURRENCY_PLAIN" || grep -Eq 'Tests .*skipped' <<<"$AJUSTE_CONCURRENCY_PLAIN"; then echo "FAIL: la prueba de concurrencia del ajuste contractual no corrió (omitida o sin resultados)" >&2; exit 1; fi
# Prueba de humo del adaptador SQL de la consola. Confirma su fixture (COMMIT) para que Node lo vea, por eso va al final.
assert_suite supabase/tests/etl-f3-d41-adapter.sql 'ETL F3 D41 ADAPTER: ALL CHECKS PASSED'

# Primero se completan las suites de regresión. Esta suite confirma su propio fixture y la
# baja sintética en la base desechable para probar el reintento tras un COMMIT.
assert_suite supabase/tests/runbook-90-baja-jauregui.sql 'RUNBOOK 90 JAUREGUI: ALL CHECKS PASSED'

echo "OK: set consolidado (cero_01..cero_06) + migraciones incrementales, 0722-160 y notificaciones/correos aplicadas sobre base scratch; las suites de RLS/RPC/schema-convergence/trigger y la contractual ETL fase 1 pasaron"
