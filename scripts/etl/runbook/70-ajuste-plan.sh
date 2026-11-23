#!/usr/bin/env bash
# Paso 70 — Ajuste contractual: Plan de pagos (payment_days, exchange_rate_mode, exchange_rate, estructura, moneda efectiva, porcentajes, importes y fechas acordadas de las cuotas fee). ESCRIBE (bugs/plan_pagos/plan_v2.md §4).
#   bash scripts/etl/runbook/70-ajuste-plan.sh --env test|local|production [--run-id 0001] [--lot A|B2|B3|B4|all] [--stop-after rollback] [--resolve] [--dry-run] [--yes-local]
# Compuertas: la ventana del ambiente (Test «VENTANA <ref>»; producción «PRODUCCION <ref> <AAAA-MM-DD> <run-id>»; local ninguna), los crones notif-% pausados, y por lote
# «APRUEBO <lote> <12 hex del SHA del esperado.csv>» y «COMMIT <lote> <12 hex del SHA del ajuste.sql>» (en local, --yes-local las acepta sin pausa).
# Lotes 70-A, 70-B2, 70-B3 y 70-B4 (por nivel de criticidad, E-19; --lot all = en ese orden; un lote sin OT no se aplica): aprobación, SQL, ensayo con ROLLBACK, COMMIT (la consola concilia la relectura) y repetición sin cambios. Exige cerrados
# los lotes de los pasos anteriores. --stop-after rollback se detiene tras el primer ensayo con ROLLBACK. --resolve decide un COMMIT incierto del lote indicado. Reanudable.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
RB_NEED_AUTH=0
rb_init_ajuste "$@"
rb_ajuste_phase_args "${RB_EXTRA_ARGS[@]}"
rb_confirm_window
export ETL_AJUSTE_WINDOW_CONFIRMED="$PROJECT_REF"   # la consola lo exige fuera de local para apply commit|repeat; solo existe después de la frase de ventana
rb_require_crons_paused
rb_ajuste_phase 70
