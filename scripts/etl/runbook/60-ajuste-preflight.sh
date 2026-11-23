#!/usr/bin/env bash
# Paso 60 — Ajuste contractual de las 71 OT de Pelaez: preflight (SOLO LECTURA de la base; bugs/plan_pagos/plan_v2.md §4).
#   bash scripts/etl/runbook/60-ajuste-preflight.sh --env test|local|production [--run-id 0001] [--dry-run] [--yes-local]
# Los pasos 60 a 85 están reservados al ajuste contractual (E-24): la consola de asignaciones iniciales usa otro número y corre DESPUÉS del 85.
# Fuera de local, ANTES de pedir credenciales exige las mismas guardas de código que el paso 00 (E-22): rama, árbol sin cambios, sin archivos nuevos sin versionar, HEAD == origin.
# Requiere la instalación cargada y conciliada (pasos 00 a 50) y el config privado de F3 de esta corrida. Hace, en este orden:
#   0. L9 (E-21): la huella de L9 del destino debe ser IDÉNTICA a la línea base legacy (ETL_BASELINE_FINGERPRINT), SIN cambios permitidos (salvo, fuera de local, la deriva estrecha de E-51: períodos nuevos y el correo pending de asignaciones): la misma maquinaria del paso 85
#      (`fase3 fingerprint` + `fingerprint-diff --strict`). Si el destino cambió desde la carga, se detiene y NO toma la preimagen. Solo se hace al tomar la preimagen:
#      después de los lotes la huella cambia por diseño.
#   1. `snapshot`: preimagen de las 71 OT (antes.json, UNA sola vez por instalación: si ya existe se conserva y se sigue).
#   2. `preflight`: fuentes y SHA, manifiesto, F3 aceptada, 71 COT, IVA 16 %, triggers nombrados, administrador técnico, crones, gerente 098…
#   3. `expected --f3-config`: esperado_completo.csv y <lote>/esperado.csv de los 16 lotes (65-A, 65-B2, 65-B3, 65-B4 … 80-B4: por nivel de criticidad, E-19), sin tocar la base.
# Ninguna escritura de negocio. Escribe solo el estado privado ${ETL_STATE_BASE}/<env>-<run-id>/ajuste/. Fuera de local la consola se conecta por el pooler y, en
# producción, se niega a hacerlo sin la habilitación del runbook (ETL_PRODUCTION_ENABLE): por eso producción pide aquí la misma frase de ventana (y su guarda de código)
# aunque este paso no escriba en la base. Test y local no piden frase.
# Con --dry-run solo muestra las órdenes de la consola (todas escriben estado privado).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
RB_NEED_AUTH=0
rb_init_ajuste "$@"
[[ ${#RB_EXTRA_ARGS[@]} -eq 0 ]] || rb_die "argumento desconocido: ${RB_EXTRA_ARGS[0]}"
if [[ "$ENV_NAME" == "production" ]]; then rb_confirm_window; fi
rb_require_crons_paused
F3_CONFIG="$(rb_config_path 3)"
[[ -f "$F3_CONFIG" ]] || rb_die "falta la configuración F3 de esta corrida ($(basename "$F3_CONFIG")): ejecute antes el paso 40"
AJUSTE_DIR="$(rb_ajuste_dir)"

rb_info "0. L9: el destino no cambió desde la carga (línea base legacy, sin cambios permitidos)"
FP_DEFAULT="$REPO_ROOT/bugs/ETL/carga/fase4/fingerprint-baseline.json"
if [[ "$ENV_NAME" != "local" ]]; then
  [[ -n "${ETL_BASELINE_FINGERPRINT:-}" ]] || rb_die "ETL_BASELINE_FINGERPRINT es obligatoria fuera de local: es la línea base LEGACY (L9) contra la que se verifica que el destino no cambió desde la carga"
fi
FP_LEGACY="${ETL_BASELINE_FINGERPRINT:-$FP_DEFAULT}"
if [[ -f "$AJUSTE_DIR/antes.json" ]]; then
  rb_pass "antes.json ya existe: L9 se comprobó al tomar la preimagen y no se repite (después de los lotes la huella cambia por diseño; el paso 85 la compara declarando las 71 OT)"
elif [[ "$DRY_RUN" == "1" ]]; then
  rb_info "DRY-RUN fase3 fingerprint + ajuste fingerprint-diff --strict --a <línea base legacy> --b <huella del destino>"
elif [[ -f "$FP_LEGACY" ]]; then
  # La consola de F3 exige ETL_F3_WINDOW_CONFIRMED=<ref> aun para la huella (solo lectura); en Test los pasos 60 y 85 no piden la frase de ventana (E-17), así que se declara aquí, solo para esta orden.
  ETL_F3_WINDOW_CONFIRMED="$PROJECT_REF" rb_etl 3 fingerprint
  FP_NOW="$STATE_BASE_POSIX/f3/fase3-f3-${ENV_NAME}-${RUN_ID}.fingerprint.json"
  [[ -f "$FP_NOW" ]] || rb_die "falta la huella L9 del destino ($(basename "$FP_NOW")): la consola de F3 no la escribió"
  rb_ajuste_l9_diff "$FP_LEGACY" "$FP_NOW" strict
else
  [[ "$ENV_NAME" == "local" ]] || rb_die "falta la línea base legacy ($(basename "$FP_LEGACY")) indicada en ETL_BASELINE_FINGERPRINT"
  rb_warn "L9 NO SE COMPARÓ: no existe la línea base ${FP_LEGACY}. En local queda pendiente, no aprobada (indique la ruta con ETL_BASELINE_FINGERPRINT); fuera de local sería un bloqueo"
fi

rb_info "1. Preimagen de las 71 OT (antes.json, una sola vez)"
if [[ -f "$AJUSTE_DIR/antes.json" ]]; then rb_pass "antes.json ya existe: es la preimagen de esta instalación y se conserva (no se sobrescribe)"; else rb_ajuste_mut snapshot; fi

rb_info "2. Preflight del ajuste"
rb_ajuste_mut preflight

rb_info "3. Esperado por lote"
rb_ajuste_mut expected --f3-config "$(rb_win_path "$F3_CONFIG")"

if [[ "$DRY_RUN" != "1" ]]; then
  rb_info "Resumen por lote (OT, filas y escrituras previstas)"
  for phase in 65 70 75 80; do
    for letter in A B2 B3 B4; do
      lot="${phase}-${letter}"
      [[ -f "$AJUSTE_DIR/$lot/esperado.csv" ]] || rb_die "falta ${lot}/esperado.csv: «expected» no lo generó"
      printf '  %s: %s · sha256 %s\n' "$lot" "$(rb_ajuste_j "$lot" '(l => l ? (l.rows === 0 ? "sin filas (ninguna OT de ese nivel: no se aplica)" : l.ots + " OT, " + l.rows + " filas, " + l.writes + " escrituras") : "sin datos")(j.expected?.lots?.[lot])')" "$(sha256sum "$AJUSTE_DIR/$lot/esperado.csv" | cut -c1-12)" >&2
    done
  done
fi
if [[ "$ENV_NAME" != "local" ]]; then
  cat >&2 <<EOF

   Confirmaciones humanas del ajuste (no verificables desde el repositorio):
   [ ] Frontend con plazo en días calendario (Bloque 1) desplegado en ${ENV_NAME}.
   [ ] Ventana exclusiva y crones notif-% pausados mientras dure el ajuste (pasos 60 a 85).
   [ ] Referencia contractual aprobada por Marcelo disponible para el paso 85 (E-33, E-36 y E-37).
EOF
fi
rb_pass "PREFLIGHT 60 completo en ${ENV_NAME}. Revise cada <lote>/esperado.csv en $(rb_win_path "$AJUSTE_DIR") antes de aprobarlo: cada paso 65/70/75/80 pide «APRUEBO <lote> <12 primeros hex del SHA>» y no escribe sin esa frase"
