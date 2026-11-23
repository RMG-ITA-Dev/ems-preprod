#!/usr/bin/env bash
# Paso 85 — Ajuste contractual: cierre (SOLO LECTURA de la base; bugs/plan_pagos/plan_v2.md §4).
#   bash scripts/etl/runbook/85-ajuste-cierre.sh --env test|local|production [--run-id 0001] [--record-contractual-baseline] [--dry-run] [--yes-local]
#  1. `close`: relee las 71 OT, cruza los criterios de aceptación y deja cierre.json (exige TODOS los lotes no vacíos aplicados y conciliados: aprobados, con COMMIT, relectura conciliada y repetición sin cambios).
#  2. `fase3 fingerprint`: huella L9 de la instalación ajustada (como el paso 50).
#  3. `fingerprint-diff`: compara la línea base LEGACY (ETL_BASELINE_FINGERPRINT, obligatoria fuera de local) contra la huella contractual; solo pueden cambiar las 71 OT.
#  4. E-33 (E-25): `fingerprint-diff --strict` entre la REFERENCIA CONTRACTUAL APROBADA (ETL_AJUSTE_CONTRACTUAL_BASELINE) y la huella de esta instalación: deben ser IDÉNTICAS.
#     Obligatoria en Test y producción (sin ella, o si no existe o no coincide, el paso FALLA). En local es opcional: si se indica, se compara; si no, se avisa. La referencia NO la
#     registra este agente ni el runbook por su cuenta: la registra Marcelo al cierre del ensayo local con --record-contractual-baseline.
# La línea base legacy NUNCA se sobrescribe: este paso no escribe en esa ruta ni en el baseline por defecto.
# --record-contractual-baseline (SOLO --env local): guarda la huella contractual como referencia NUEVA, solo si el cierre y la comparación pasaron. Exige
# ETL_AJUSTE_BASELINE_OUT con una ruta explícita y nueva (nunca la legacy, ni el baseline por defecto, ni un archivo existente; se copia con `cp -n`).
# En Test y producción el cierre no registra ninguna línea base. Fuera de local la consola se conecta por el pooler y, en producción, se niega a hacerlo sin la habilitación del runbook
# (ETL_PRODUCTION_ENABLE): por eso producción pide aquí la frase de ventana (y su guarda de código) aunque este paso no escriba en la base. Test y local no piden frase.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
RB_NEED_AUTH=0
rb_init_ajuste "$@"
RECORD=0
for a in "${RB_EXTRA_ARGS[@]}"; do
  case "$a" in
    --record-contractual-baseline) RECORD=1 ;;
    *) rb_die "argumento desconocido: $a" ;;
  esac
done
[[ "$RECORD" != "1" || "$ENV_NAME" == "local" ]] || rb_die "--record-contractual-baseline solo se admite con --env local: la referencia contractual la produce el ensayo local y Test o producción no registran ninguna línea base"

# Protección de la línea base legacy (mismo criterio que el paso 50, que la usa para L9): se valida ANTES de cualquier trabajo.
FP_DEFAULT="$REPO_ROOT/bugs/ETL/carga/fase4/fingerprint-baseline.json"
if [[ "$ENV_NAME" != "local" ]]; then
  [[ -n "${ETL_BASELINE_FINGERPRINT:-}" ]] || rb_die "ETL_BASELINE_FINGERPRINT es obligatoria fuera de local: es la línea base LEGACY (L9) contra la que se compara el cierre"
fi
FP_LEGACY="${ETL_BASELINE_FINGERPRINT:-$FP_DEFAULT}"
canon() {   # ruta POSIX canónica en minúsculas (Windows no distingue mayúsculas): para detectar la misma ruta escrita de otra forma
  local p="$1" d
  if command -v cygpath >/dev/null 2>&1; then p="$(cygpath -u "$p")"; fi
  d="$(cd "$(dirname "$p")" 2>/dev/null && pwd -P)" || d="$(dirname "$p")"
  printf '%s' "${d,,}/$(basename "$p" | tr '[:upper:]' '[:lower:]')"
}
if [[ "$RECORD" == "1" ]]; then
  OUT="${ETL_AJUSTE_BASELINE_OUT:-}"
  [[ -n "$OUT" ]] || rb_die "--record-contractual-baseline exige una ruta explícita y nueva en ETL_AJUSTE_BASELINE_OUT (por ejemplo .../fingerprint-baseline-ajuste-pelaez-v1.json): nunca escribe sobre la línea base legacy"
  [[ ! -e "$OUT" ]] || rb_die "la línea base contractual destino ya existe ($(basename "$OUT")): no se sobrescribe; elija una ruta nueva o archive el existente a mano"
  [[ "$(canon "$OUT")" != "$(canon "$FP_DEFAULT")" ]] || rb_die "ETL_AJUSTE_BASELINE_OUT apunta al baseline por defecto: elija una ruta nueva"
  [[ "$(canon "$OUT")" != "$(canon "$FP_LEGACY")" ]] || rb_die "ETL_AJUSTE_BASELINE_OUT apunta a la línea base LEGACY (ETL_BASELINE_FINGERPRINT): nunca se sobrescribe"
  [[ -f "$FP_LEGACY" ]] || rb_die "no se registra una referencia contractual sin compararla antes contra la línea base legacy: falta $(basename "$FP_LEGACY")"
fi
if [[ "$ENV_NAME" != "local" ]]; then [[ -f "$FP_LEGACY" ]] || rb_die "falta la línea base legacy ($(basename "$FP_LEGACY")) indicada en ETL_BASELINE_FINGERPRINT"; fi
# Referencia contractual aprobada (E-25, E-33): obligatoria en Test y producción; se valida ANTES de cualquier trabajo, igual que la legacy.
FP_CONTRACTUAL="${ETL_AJUSTE_CONTRACTUAL_BASELINE:-}"
if [[ "$ENV_NAME" != "local" ]]; then
  [[ -n "$FP_CONTRACTUAL" ]] || rb_die "ETL_AJUSTE_CONTRACTUAL_BASELINE es obligatoria fuera de local: es la huella L9 contractual (post-ajuste) que Marcelo aprobó al cierre del ensayo local (E-25, E-33); sin ella el cierre no puede darse por bueno"
fi
if [[ -n "$FP_CONTRACTUAL" ]]; then
  [[ "$RECORD" != "1" ]] || rb_die "ETL_AJUSTE_CONTRACTUAL_BASELINE no se combina con --record-contractual-baseline: el registro crea la referencia y no hay otra contra la que compararla"
  [[ -f "$FP_CONTRACTUAL" ]] || rb_die "falta la referencia contractual ($(basename "$FP_CONTRACTUAL")) indicada en ETL_AJUSTE_CONTRACTUAL_BASELINE"
  [[ "$(canon "$FP_CONTRACTUAL")" != "$(canon "$FP_LEGACY")" ]] || rb_die "ETL_AJUSTE_CONTRACTUAL_BASELINE apunta a la línea base LEGACY (ETL_BASELINE_FINGERPRINT): la referencia contractual es la huella posterior al ajuste"
  [[ "$(canon "$FP_CONTRACTUAL")" != "$(canon "$FP_DEFAULT")" ]] || rb_die "ETL_AJUSTE_CONTRACTUAL_BASELINE apunta al baseline por defecto del repositorio, que es legacy: indique la referencia contractual aprobada"
  [[ ! -f "$FP_LEGACY" ]] || ! cmp -s "$FP_CONTRACTUAL" "$FP_LEGACY" || rb_die "la referencia contractual es idéntica a la línea base legacy: no puede ser la huella posterior al ajuste"
fi
[[ -f "$(rb_config_path 3)" ]] || rb_die "falta la configuración F3 de esta corrida: ejecute antes el paso 40"
if [[ "$ENV_NAME" == "production" ]]; then rb_confirm_window; fi

rb_info "1. Cierre del ajuste (relectura de las 71 OT y criterios de aceptación)"
rb_ajuste_mut close

rb_info "2. Huella L9 de la instalación ajustada"
# La consola de F3 exige ETL_F3_WINDOW_CONFIRMED=<ref> aun para la huella (solo lectura); en Test el paso 85 no pide la frase de ventana (E-17), así que se declara aquí, solo para esta orden.
ETL_F3_WINDOW_CONFIRMED="$PROJECT_REF" rb_etl_mut 3 fingerprint
FP_NOW="$STATE_BASE_POSIX/f3/fase3-f3-${ENV_NAME}-${RUN_ID}.fingerprint.json"

rb_info "3. L9 legacy ↔ contractual (solo pueden cambiar las 71 OT)"
if [[ "$DRY_RUN" == "1" ]]; then
  rb_info "DRY-RUN ajuste fingerprint-diff --a <legacy> --b <contractual>"
elif [[ -f "$FP_LEGACY" ]]; then
  [[ -f "$FP_NOW" ]] || rb_die "falta la huella contractual de esta corrida ($(basename "$FP_NOW"))"
  rb_ajuste_l9_diff "$FP_LEGACY" "$FP_NOW" declared
else
  rb_warn "L9 legacy↔contractual NO SE COMPARÓ: no existe la línea base ${FP_LEGACY}. Queda pendiente, no aprobada (indique la ruta con ETL_BASELINE_FINGERPRINT)"
fi

rb_info "4. L9 referencia contractual aprobada ↔ esta instalación (estricto: idénticas)"
if [[ -z "$FP_CONTRACTUAL" ]]; then
  # Solo local (fuera de local la variable ya se exigió arriba). Con --record-contractual-baseline la referencia se está creando aquí; sin él, queda pendiente.
  if [[ "$RECORD" == "1" ]]; then rb_info "se registrará la referencia contractual en esta corrida (no hay otra contra la que compararla)"; else rb_warn "L9 contra la referencia contractual NO SE COMPARÓ: no hay ETL_AJUSTE_CONTRACTUAL_BASELINE. En local queda pendiente hasta que Marcelo registre y apruebe la referencia; en Test y producción sería un bloqueo (E-33)"; fi
elif [[ "$DRY_RUN" == "1" ]]; then
  rb_info "DRY-RUN ajuste fingerprint-diff --strict --a <referencia contractual aprobada> --b <contractual>"
else
  [[ -f "$FP_NOW" ]] || rb_die "falta la huella contractual de esta corrida ($(basename "$FP_NOW"))"
  rb_ajuste_l9_diff "$FP_CONTRACTUAL" "$FP_NOW" contractual
fi

if [[ "$RECORD" == "1" && "$DRY_RUN" != "1" ]]; then
  mkdir -p "$(dirname "$OUT")"
  [[ ! -e "$OUT" ]] || rb_die "la línea base contractual destino apareció durante la corrida: no se sobrescribe"
  cp -n "$FP_NOW" "$OUT"
  cmp -s "$FP_NOW" "$OUT" || rb_die "no se pudo registrar la línea base contractual en $(basename "$OUT")"
  rb_pass "línea base contractual guardada en $(basename "$OUT") (la legacy no se tocó)"
fi
rb_pass "CIERRE 85 completo en ${ENV_NAME}. Reporte: $(rb_win_path "$(rb_ajuste_dir)")/cierre.json"
