#!/usr/bin/env bash
# Paso 55 — Asignaciones iniciales de los encargos de cliente (consola scripts/etl/asignaciones.mjs). Va después de la conciliación (50) y
# antes del ajuste contractual: el equipo y las horas ya están cargados y este paso solo toca engagement_assignments.
#   bash scripts/etl/runbook/55-asignaciones.sh --env test|local|production [--run-id 0001] [--resoluciones <archivo>] [--apply] [--dry-run] [--yes-local]
#
# SIN --apply (solo lectura sobre el destino; escribe plan.json y el journal en el directorio de estado, fuera del repo):
#   plan → preflight, e imprime el resumen y el SHA-256 del plan. Es repetible: re-planear genera un SHA nuevo.
#   --resoluciones <archivo>  decisiones de las excepciones de elegibilidad (préstamo entre prácticas); por defecto se usa el de la instalación si existe.
# CON --apply (ESCRIBE, una transacción): NO re-planea. Exige el plan congelado y validado por el paso anterior, muestra el resumen y pide la frase
#   «APRUEBO asignaciones <12 hex del SHA del plan>»; luego apply (con respaldo previo) y verify. Si un apply quedó a medias (RESPALDADO o
#   RECONCILIACION_REQUERIDA) lo retoma sin tomar otro respaldo. Si ya está APLICADO/VERIFICADO solo repite verify.
# Compuertas: la ventana del ambiente (Test «VENTANA <ref>»; producción «PRODUCCION <ref> <AAAA-MM-DD> <run-id>» y la guarda de código del runbook; local ninguna)
#   y los crones notif-% pausados. La consola suprime los avisos del lote; los crones pausados protegen el resto. restore NO está aquí: es una decisión aparte (ver README).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
RB_NEED_AUTH=0
rb_init "$@"
APPLY=0; RESOLUCIONES=""
i=0; while [[ $i -lt ${#RB_EXTRA_ARGS[@]} ]]; do
  case "${RB_EXTRA_ARGS[$i]}" in
    --apply) APPLY=1; i=$((i+1)) ;;
    --resoluciones) RESOLUCIONES="${RB_EXTRA_ARGS[$((i+1))]:-}"; [[ -n "$RESOLUCIONES" ]] || rb_die "falta el valor de --resoluciones"; i=$((i+2)) ;;
    *) rb_die "argumento desconocido: ${RB_EXTRA_ARGS[$i]}" ;;
  esac
done
[[ -z "$RESOLUCIONES" || -f "$RESOLUCIONES" ]] || rb_die "no existe el archivo de resoluciones: $RESOLUCIONES"
[[ -z "$RESOLUCIONES" || "$APPLY" == "0" ]] || rb_die "--resoluciones se usa al planear (sin --apply): con --apply el plan ya está congelado"

rb_confirm_window
export ETL_ASIG_WINDOW_CONFIRMED="$PROJECT_REF"   # la consola lo exige fuera de local para apply y restore; solo existe después de la frase de ventana
rb_require_crons_paused

CFG="$(rb_config_path 3)"
[[ -f "$CFG" ]] || rb_die "falta la configuración F3 de esta corrida ($CFG): ejecute antes el paso 40"
INSTALLATION_ID="$(node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).installationId))' "$(rb_win_path "$CFG")")"
[[ "$INSTALLATION_ID" =~ ^f3-[A-Za-z0-9-]+$ ]] || rb_die "installationId inválido en $CFG"
F3_DIR="$STATE_BASE_POSIX/f3"
PLAN_FILE="$F3_DIR/asignaciones-${INSTALLATION_ID}.plan.json"
JOURNAL_FILE="$F3_DIR/asignaciones-${INSTALLATION_ID}.journal.json"

json_field() {   # json_field <archivo> <expresión JS sobre j>
  node -e 'const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const v = (new Function("j", "return " + process.argv[2]))(j); process.stdout.write(v === undefined || v === null ? "" : String(v));' "$(rb_win_path "$1")" "$2"
}
journal_state() { if [[ -f "$JOURNAL_FILE" ]]; then json_field "$JOURNAL_FILE" "j.state"; else printf 'PENDIENTE'; fi; }

asig() {   # asig <orden> [argumentos…]: lo mismo que rb_etl pero para la consola de asignaciones
  local cmd="$1"; shift
  local log="$LOG_DIR/asignaciones-${cmd}-$(date +%Y%m%d-%H%M%S).log" code=0
  rb_info "asignaciones ${cmd} $*"
  set +e
  node scripts/etl/asignaciones.mjs "$cmd" --config "$(rb_win_path "$CFG")" "$@" 2>&1 | tee "$log"
  code="${PIPESTATUS[0]}"
  set -e
  case "$code" in
    0) rb_pass "asignaciones ${cmd}" ;;
    2) rb_die "asignaciones ${cmd}: BLOQUEADO (exit 2). Revise ${log}; no se reintenta a ciegas." ;;
    3) rb_die "asignaciones ${cmd}: RECONCILIACION_REQUERIDA (exit 3). Revise ${log}; repita con --apply para conciliar, sin re-planear." ;;
    *) rb_die "asignaciones ${cmd}: error (exit ${code}). Revise ${log}." ;;
  esac
}
# asig_mut: solo lo que cambia el estado de la corrida (plan: re-congela el SHA y borra aplicado/verificado; apply; y el verify que sigue a un apply). Con --dry-run se omite.
# preflight y el verify del atajo APLICADO/VERIFICADO son lecturas del destino y usan `asig`: corren también en --dry-run (contrato del README).
asig_mut() { if [[ "$DRY_RUN" == "1" ]]; then rb_info "DRY-RUN asignaciones $1 ${*:2}"; else asig "$@"; fi; }

STATE="$(journal_state)"
rb_info "estado del journal de asignaciones (${INSTALLATION_ID}): ${STATE}"

# Un lote ya aplicado solo se verifica, con o sin --apply.
if [[ "$STATE" == "APLICADO" || "$STATE" == "VERIFICADO" ]]; then
  [[ -f "$PLAN_FILE" ]] || rb_die "el journal está en ${STATE} pero falta ${PLAN_FILE}"
  asig verify --intent "$(rb_win_path "$PLAN_FILE")"
  rb_pass "las asignaciones ya estaban aplicadas en ${ENV_NAME}; verify repetido. Respaldo en ${F3_DIR}/asignaciones-${INSTALLATION_ID}.respaldo.json"
  exit 0
fi

if [[ "$APPLY" == "0" ]]; then
  case "$STATE" in RESPALDADO|RECONCILIACION_REQUERIDA) rb_die "el journal está en ${STATE} (un apply quedó a medias): no se re-planea; repita con --apply para conciliar o retomar" ;; esac
  plan_args=(); [[ -z "$RESOLUCIONES" ]] || plan_args=(--resoluciones "$(rb_win_path "$RESOLUCIONES")")
  asig_mut plan ${plan_args[@]+"${plan_args[@]}"}
  if [[ "$DRY_RUN" == "1" && ! -f "$PLAN_FILE" ]]; then rb_info "DRY-RUN: no hay plan que validar (lo crearía plan); preflight no se ejecuta"
  else asig preflight --intent "$(rb_win_path "$PLAN_FILE")"; fi
  if [[ "$DRY_RUN" != "1" ]]; then
    SHA="$(json_field "$PLAN_FILE" "j.sha256")"
    rb_pass "plan y preflight listos en ${ENV_NAME}. SHA-256: ${SHA}"
    rb_info "Revise el resumen y, para escribir, repita con: bash scripts/etl/runbook/55-asignaciones.sh --env ${ENV_NAME} --run-id ${RUN_ID} --apply"
  fi
  exit 0
fi

# --apply: el plan ya está congelado y validado. Se retoma un apply a medias o se parte de PREFLIGHT_VALIDADO; todo lo demás se rechaza.
case "$STATE" in
  PREFLIGHT_VALIDADO|RESPALDADO|RECONCILIACION_REQUERIDA) ;;
  *) rb_die "--apply exige el plan congelado y validado (estado actual ${STATE}): ejecute antes este paso sin --apply" ;;
esac
[[ -f "$PLAN_FILE" ]] || rb_die "falta ${PLAN_FILE}"
SHA="$(json_field "$PLAN_FILE" "j.sha256")"
[[ "$SHA" =~ ^[a-f0-9]{64}$ ]] || rb_die "el plan no trae un SHA-256 válido"
[[ "$(json_field "$JOURNAL_FILE" "j.planSha256")" == "$SHA" ]] || rb_die "el plan en disco no es el congelado en el journal: repita el paso sin --apply"
# Aquí solo se retoma o se revalida: el SHA del plan sale del journal y la consola lo compara; nada se recalcula.
if [[ "$STATE" == "PREFLIGHT_VALIDADO" ]]; then asig preflight --intent "$(rb_win_path "$PLAN_FILE")"; fi
SUMMARY="$(json_field "$PLAN_FILE" '[j.summary.people + " personas", j.universe.count + " encargos", j.targets.length + " asignaciones", j.summary.inserts + " insertar", j.summary.updates + " actualizar", j.summary.deletes + " borrar", j.summary.existingRows + " existentes en el universo"].join(" · ")')"
EXISTING="$(json_field "$PLAN_FILE" "j.summary.existingRows")"
if [[ "$ENV_NAME" == "production" && "$EXISTING" != "0" ]]; then
  rb_warn "producción: el plan parte de ${EXISTING} asignaciones existentes en los encargos del universo (se esperaba ninguna). Si no tiene la explicación, detenga el paso aquí"
fi
if [[ "$DRY_RUN" == "1" ]]; then rb_info "DRY-RUN: aprobación y apply del plan ${SHA:0:12} (${SUMMARY})"; else
  rb_confirm "APRUEBO asignaciones ${SHA:0:12}" "Aprobación del plan de asignaciones (SHA ${SHA:0:12}…): ${SUMMARY}."
fi
asig_mut apply --intent "$(rb_win_path "$PLAN_FILE")" --approve "$SHA" --write
asig_mut verify --intent "$(rb_win_path "$PLAN_FILE")"
if [[ "$DRY_RUN" != "1" ]]; then
  BACKUP_SHA="$(json_field "$JOURNAL_FILE" "j.backupSha256")"
  rb_pass "ASIGNACIONES aplicadas y verificadas en ${ENV_NAME}. Respaldo: ${F3_DIR}/asignaciones-${INSTALLATION_ID}.respaldo.json (SHA-256 ${BACKUP_SHA}; restore lo aprueba con ese valor)"
fi
