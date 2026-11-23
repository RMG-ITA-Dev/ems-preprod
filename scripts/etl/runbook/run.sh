#!/usr/bin/env bash
# Orquestador del runbook ETL F1 → F3: encadena los pasos, con una pausa escrita entre cada uno.
#   bash scripts/etl/runbook/run.sh --env test|local|production [--run-id 0001] [--from 00] [--to 50|85] [--dry-run] [--yes-local]
#
#   00 pre-vuelo (solo lectura)     10 reset desde cero (DESTRUCTIVO)     11 recuperación §6.1 (solo si el 10 cayó)
#   20 fase 1                       30 fase 2                              35 paso manual de las 8 bajas
#   15 pausa verificada de crones notif-% (D24, justo después del 10)
#   40 fase 3 por bloques           50 conciliación legacy + segunda pasada
#   Ajuste contractual de las 71 OT de Pelaez (posterior al 50; NO forma parte de la corrida por defecto, que termina en 50):
#   60 preflight del ajuste (solo lectura)   65 honorarios   70 plan de pagos   75 cobranza   80 reprogramación   85 cierre (solo lectura)
#   Corren solo con `--to 85` o con `--from 60` (sin --to, desde 60 llega hasta 85). Cada paso 65–80 pide su ventana y las frases «APRUEBO …» y «COMMIT …»; ver README.md.
#
# Cada paso se puede ejecutar solo (`bash scripts/etl/runbook/30-f2.sh --env test`). Credenciales: cada paso las
# pide sin eco si no están ya exportadas en ESTA terminal; exporte una vez (SUPABASE_DB_URL, SUPABASE_SERVICE_ROLE_KEY,
# ADMIN_TEMP_PASSWORD) para no repetirlas. Nunca por el chat ni en archivos.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_NAME="test"; FROM="00"; TO="50"; TO_GIVEN=0; PASS_ARGS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --env) ENV_NAME="$2"; PASS_ARGS+=("$1" "$2"); shift 2 ;;
    --from) FROM="$2"; shift 2 ;;
    --to) TO="$2"; TO_GIVEN=1; shift 2 ;;
    *) PASS_ARGS+=("$1"); shift ;;
  esac
done
[[ "$ENV_NAME" == "test" || "$ENV_NAME" == "local" || "$ENV_NAME" == "production" ]] || { echo "FATAL: --env debe ser local, test o production" >&2; exit 1; }
# Sin --to la corrida termina en 50; si se parte de un paso posterior al 50 (--from 60), sin --to llega hasta 85.
if [[ "$TO_GIVEN" == "0" && "$FROM" > "50" ]]; then TO="85"; fi
steps=(00-preflight 10-reset 15-crones 20-f1 30-f2 35-bajas 40-f3 50-reconcile 60-ajuste-preflight 65-ajuste-honorarios 70-ajuste-plan 75-ajuste-cobranza 80-ajuste-reprogramacion 85-ajuste-cierre)
for step in "${steps[@]}"; do
  n="${step%%-*}"
  [[ "$n" < "$FROM" || "$n" > "$TO" ]] && continue
  echo "" >&2; echo "════════ PASO ${step} (${ENV_NAME}) ════════" >&2
  if [[ "$ENV_NAME" != "local" && "$n" != "00" ]]; then
    printf 'Escriba SIGUE para ejecutar el paso %s (cualquier otra cosa detiene la corrida)\n> ' "$step" >&2
    read -r ok; [[ "$ok" == "SIGUE" ]] || { echo "Corrida detenida antes del paso ${step}." >&2; exit 1; }
  fi
  bash "$HERE/${step}.sh" "${PASS_ARGS[@]}" || { echo "FATAL: el paso ${step} falló; la corrida se detiene (los pasos son reanudables: corrija y repita desde --from ${n})." >&2; exit 1; }
done
echo "" >&2; echo "RUNBOOK completo (${FROM}..${TO}) en ${ENV_NAME}." >&2
