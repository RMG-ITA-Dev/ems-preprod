#!/usr/bin/env bash
# Paso manual. No se encadena desde run.sh. Va DESPUÉS del paso 90 (baja de Jauregui).
# Corrige el presupuesto de horas por categoría de las 71 OT de Auditoría de Pelaez para que coincida con las 10 casillas del legacy (mapeo legacy_casillas_v1, opción D:
# las líneas que se quedan sin horas se conservan con 0 h y su tarifa). No toca honorarios, monedas, ajuste ni plan de pagos. Una sola transacción; reversa exacta con --mode revert.
#   --mode preflight   solo lectura: inventario + informe + aprobación (APRUEBO horas95 <md5>)
#   --mode rehearse    toda la transacción y ROLLBACK
#   --mode apply       toda la transacción y COMMIT (+ huella L9 antes/después)
#   --mode revert      reversa exacta a la preimagen (ensayo y luego COMMIT)
# --run-id es el de la corrida de CARGA y AJUSTE de ese ambiente (allí están la configuración F3 y el journal para la huella L9).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
RB_NEED_AUTH=0

target="" run_id="" mode=""
while [[ $# -gt 0 ]]; do
  [[ $# -ge 2 && "$2" != --* ]] || rb_die "falta valor para $1"
  case "$1" in
    --env) [[ -z "$target" ]] || rb_die "--env repetido"; target="$2" ;;
    --run-id) [[ -z "$run_id" ]] || rb_die "--run-id repetido"; run_id="$2" ;;
    --mode) [[ -z "$mode" ]] || rb_die "--mode repetido"; mode="$2" ;;
    *) rb_die "argumento no admitido: $1" ;;
  esac
  shift 2
done
case "$target" in local|test|production) ;; *) rb_die "entorno no admitido: $target" ;; esac
case "$mode" in preflight|rehearse|apply|revert) ;; *) rb_die "use --mode preflight, rehearse, apply o revert" ;; esac
[[ "$run_id" =~ ^[A-Za-z0-9]{2,12}$ ]] || rb_die "--run-id inválido (2 a 12 caracteres alfanuméricos)"
[[ "$DRY_RUN" == "0" && "$ASSUME_LOCAL_YES" == "0" ]] || rb_die "use el modo explícito y las confirmaciones del paso 95"

# psql interpreta mal las barras invertidas en \i: se le pasan rutas con barras normales (C:/...), que Windows y Git Bash entienden.
mixed_path() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

manifest_file="$REPO_ROOT/scripts/etl/manifests/horas_categoria_v1.json"
cli="$(rb_win_path "$REPO_ROOT/scripts/etl/horas-categoria.mjs")"
[[ -f "$manifest_file" ]] || rb_die "falta el manifiesto cerrado: $manifest_file"
manifest_win="$(rb_win_path "$manifest_file")"
verify_out="$(node "$cli" verify-manifest --manifest "$manifest_win")" || rb_die "el manifiesto o el código que congela (D35, snapshots) cambió: regenere el manifiesto con revisión"
manifest_sha="${verify_out##* }"
scope_json="$(node -e 'console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).cots))' "$manifest_win")"
preflight_sql="$RB_DIR/95-horas-categoria-preflight.sql"
apply_sql="$RB_DIR/95-horas-categoria.sql"
revert_sql="$RB_DIR/95-horas-categoria-revert.sql"
# Los hashes se calculan sin los retornos de carro (tr -d '\r'): el mismo código da el mismo hash en un checkout con CRLF (Windows, core.autocrlf) y en uno con LF.
sql_sha="$(cat "$preflight_sql" "$apply_sql" "$revert_sql" | tr -d '\r' | sha256sum | cut -d' ' -f1)"
# code_sha cubre TODO el código ejecutable del paso (este envoltorio, la biblioteca, el CLI, el mapeo y el planificador): si cambia entre el preflight, el ensayo y el apply
# (por ejemplo un git pull), el token ya no coincide y hay que repetir desde el preflight. El ensayo solo vale para el mismo código.
code_sha="$(cat "$RB_DIR/95-horas-categoria.sh" "$RB_DIR/lib.sh" "$REPO_ROOT/scripts/etl/horas-categoria.mjs" "$REPO_ROOT/scripts/etl/horas-categoria-plan.mjs" "$REPO_ROOT/scripts/etl/legacy-casillas-v1.mjs" | tr -d '\r' | sha256sum | cut -d' ' -f1)"
sql_sha12="${sql_sha:0:12}"

rb_init --env "$target" --run-id "$run_id"
if [[ "$ENV_NAME" == "production" ]]; then
  # rb_confirm_window también ejecuta rb_production_code_gate (rama feat/ETL o la de referencia; scripts/etl idéntico a origin/<referencia>).
  # Hasta que main se pueda promover, la referencia declarada es development: export ETL_PRODUCTION_BASE_BRANCH=development (excepción aprobada por el responsable del repositorio).
  rb_confirm_window
  if [[ -z "${ETL_PROD_DUMP:-}" ]]; then printf 'Ruta del pg_dump de producción (formato custom, incluye auth): ' >&2; read -r ETL_PROD_DUMP; fi
  rb_require_prod_dump
  pg_restore --list "$(rb_win_path "$ETL_PROD_DUMP")" | grep -E ' SCHEMA - auth ' >/dev/null || rb_die "el respaldo debe incluir el esquema auth"
  rb_require_crons_paused
elif [[ "$ENV_NAME" == "test" && "$mode" != "preflight" ]]; then
  export ETL_PRODUCTION_BASE_BRANCH="${ETL_PRODUCTION_BASE_BRANCH:-development}"
  rb_production_code_gate
  rb_confirm "VENTANA ${PROJECT_REF}" "Ventana exclusiva en Test, registro público cerrado y MAIL_ENABLED=false. Se recomienda un respaldo restaurable."
fi

umask 077
state="$STATE_BASE_POSIX/horas95"
applied="$state/applied"
mkdir -p "$state" "$state/out" "$applied"
[[ "$state" != *" "* && "$state" != *"'"* ]] || rb_die "la ruta de estado no puede tener espacios ni comillas (psql \\i): $state"
review="$state/inventory.review"; receipt="$state/rehearsed.review"

inv_md5_of() { node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).inventory_md5)' "$(rb_win_path "$1")"; }
req_p90=1; paso90_flag=()
if [[ "$ENV_NAME" == "local" ]]; then req_p90=0; paso90_flag=(--paso90 omitir); rb_warn "local: no se exige el paso 90 (la base local no es un clon de producción). Test y producción sí lo exigen"; fi
run_report() { node "$cli" report --manifest "$manifest_win" --inventory "$(rb_win_path "$1")" "${paso90_flag[@]}" ${2:+--out-dir "$(rb_win_path "$2")"}; }
take_inventory() { rb_psql -q -v "h95_scope=$scope_json" -f "$(mixed_path "$preflight_sql")" > "$1"; }
# El token de aprobación cubre también los archivos generados que alimentan el SQL (objetivo, preimagen y conteos esperados): si alguien los edita después del preflight,
# el rehearse y el apply se niegan y hay que repetirlo.
out_sha() { cat "$state/out/target.sql" "$state/out/pre.sql" "$state/out/report.json" | sha256sum | cut -d' ' -f1; }
review_token() { printf '%s\n' "$PROJECT_REF:$manifest_sha:$sql_sha:$code_sha:$1:$2"; }

# --- preflight (solo lectura) -------------------------------------------------------------------------------------------------------------
if [[ "$mode" == "preflight" ]]; then
  tmp="$(mktemp "$state/.inventory.XXXXXXXX")"; trap 'rm -f -- "$tmp"' EXIT
  take_inventory "$tmp"
  inv_md5="$(inv_md5_of "$tmp")"
  rb_info "Inventario (md5 ${inv_md5:0:12} · manifiesto sha256 ${manifest_sha:0:12} · SQL ${sql_sha12})"
  rc=0; run_report "$tmp" "$state/out-preview" || rc=$?
  if [[ "$rc" == "10" ]]; then
    if [[ -f "$applied/pending" ]]; then
      # Un apply anterior dejó su registro «pendiente» y el COMMIT sí ocurrió (la respuesta se perdió): se completa el registro de reversa con el inventario actual.
      printf '%s\n' "$inv_md5" > "$applied/after.md5"; date -u +%FT%TZ > "$applied/applied.at"; rm -f -- "$applied/pending"
      rb_warn "Se CONFIRMÓ una aplicación cuyo resultado se perdió: el COMMIT sí se hizo. El registro de reversa quedó completo (--mode revert disponible)."
      rb_warn "FALTA la comprobación de la huella L9 posterior (la corrida se interrumpió antes): tómela con el paso 85 / fase3 fingerprint y compárela con $state/l9-antes.json."
    fi
    # Una reversa pendiente con las 71 todavía corregidas: el COMMIT de la reversa NO se hizo; se descarta solo el registro de la reversa y el de la aplicación sigue vigente.
    if [[ -f "$applied/pending-revert" ]]; then rm -f -- "$applied/pending-revert"; rb_info "Una reversa anterior quedó pendiente y NO llegó a confirmarse (la corrección sigue aplicada): se descarta el registro de la reversa"; fi
    rb_pass "Las 71 OT ya tienen el presupuesto corregido (clase b): no hay nada que aplicar"; exit 0
  fi
  # Con cualquier resultado que no sea «todo en verde» el registro pendiente se CONSERVA: un apply cuyo COMMIT se perdió puede haberse aplicado aunque otra comprobación falle ahora;
  # se descarta solo cuando el informe está en verde y confirma que la corrección NO se aplicó (clase a en las 71).
  [[ "$rc" == "0" ]] || rb_die "el informe no está en verde (código $rc): revise los problemas de arriba. No se aprueba nada (el registro de un apply pendiente, si existe, se conserva)"
  if [[ -f "$applied/pending" ]]; then rm -f -- "$applied/pending"; rb_info "Un apply anterior quedó pendiente y NO llegó a confirmarse (el estado sigue sin corregir): se descarta el registro pendiente"; fi
  # Una reversa pendiente con las 71 en el estado previo (clase a): el COMMIT de la reversa SÍ se hizo (la respuesta se perdió); se archiva el registro de la aplicación revertida.
  if [[ -f "$applied/pending-revert" ]]; then
    mv -- "$applied" "$state/applied.revertido.$(date +%Y%m%d-%H%M%S)"; mkdir -p "$applied"; rm -f -- "$receipt"
    rb_warn "Se CONFIRMÓ una reversa cuyo resultado se perdió: el COMMIT sí se hizo. El registro de la aplicación revertida se archivó y se puede volver a aplicar."
  fi
  rb_confirm "APRUEBO horas95 ${inv_md5:0:12}" "Revise el informe: 71 OT, líneas y celdas antes y después, honorario idéntico."
  rm -rf -- "$state/out"; mv -- "$state/out-preview" "$state/out"
  mv -- "$tmp" "$state/inventory.json"
  review_token "$inv_md5" "$(out_sha)" > "$review"; rm -f -- "$receipt"
  rb_pass "Inventariado y aprobado: $state/inventory.json"
  exit 0
fi

# --- reversa exacta -----------------------------------------------------------------------------------------------------------------------
if [[ "$mode" == "revert" ]]; then
  [[ -f "$applied/pre.sql" && -f "$applied/orig.md5" && -f "$applied/after.md5" ]] || rb_die "no hay una aplicación registrada de esta corrida: no hay preimagen que restaurar"
  [[ -f "$applied/pre.sha256" && "$(sha256sum "$applied/pre.sql" | cut -d' ' -f1)" == "$(cat "$applied/pre.sha256")" ]] || rb_die "la preimagen guardada (applied/pre.sql) no coincide con su SHA-256 registrado: no se revierte con un archivo alterado"
  orig_md5="$(cat "$applied/orig.md5")"; after_md5="$(cat "$applied/after.md5")"
  tmp="$(mktemp "$state/.inventory.XXXXXXXX")"; trap 'rm -f -- "$tmp"' EXIT
  take_inventory "$tmp"; cur_md5="$(inv_md5_of "$tmp")"
  [[ "$cur_md5" == "$after_md5" ]] || rb_die "el estado actual (${cur_md5:0:12}) no es el que dejó la corrección (${after_md5:0:12}): alguien cambió líneas o celdas (o una reversa anterior se confirmó y su resultado se perdió: ejecute --mode preflight, que lo resuelve). No se revierte"
  rb_confirm "REVIERTO horas95 ${orig_md5:0:12}" "Se restaurará la preimagen guardada (líneas y celdas de las 71 OT) en $ENV_NAME."
  revert_args=(-v "h95_scope=$scope_json" -v "h95_cur_md5=$cur_md5" -v "h95_orig_md5=$orig_md5" -v "h95_pre_sql=$(mixed_path "$applied/pre.sql")" -f "$(mixed_path "$revert_sql")")
  rb_psql -v mode=rehearse "${revert_args[@]}"
  rb_pass "Ensayo de la reversa en verde (ROLLBACK)"
  rb_confirm "COMMIT REVERT horas95 ${sql_sha12}" "La reversa se confirmará en $ENV_NAME."
  # Registro «reversa pendiente» ANTES de enviar el COMMIT: si se pierde la respuesta, el siguiente preflight lo resuelve (71×a = la reversa se hizo y archiva la aplicación; 71×b = no se hizo y descarta el registro).
  date -u +%FT%TZ > "$applied/pending-revert"
  rb_psql -v mode=apply "${revert_args[@]}"
  mv -- "$applied" "$state/applied.revertido.$(date +%Y%m%d-%H%M%S)"; rm -f -- "$receipt"
  rb_pass "Revertido: líneas y celdas de las 71 OT vuelven a la preimagen (inventario ${orig_md5:0:12})"
  exit 0
fi

# --- rehearse / apply ---------------------------------------------------------------------------------------------------------------------
[[ -f "$state/inventory.json" && -f "$review" && -f "$state/out/target.sql" && -f "$state/out/report.json" ]] || rb_die "ejecute y apruebe primero el preflight de la misma corrida"
[[ ! -f "$applied/after.md5" ]] || rb_die "esta corrida ya aplicó el paso 95; para deshacerlo use --mode revert"
inv_md5="$(inv_md5_of "$state/inventory.json")"
token="$(review_token "$inv_md5" "$(out_sha)")"
[[ "$(cat "$review")" == "$token" ]] || rb_die "el manifiesto, el SQL, el inventario o los archivos generados (objetivo, preimagen, conteos) cambiaron desde el preflight, o el código del paso (envoltorio, lib.sh, CLI, mapeo, planificador) ya no es el del ensayo: repita desde el preflight"
exp_json="$(node -e 'console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).totals))' "$(rb_win_path "$state/out/report.json")")"
rb_confirm "APRUEBO horas95 ${inv_md5:0:12}" "Se usará el inventario ${inv_md5:0:12} de la corrida $RUN_ID."
if [[ "$mode" == "apply" ]]; then
  [[ -f "$receipt" && "$(cat "$receipt")" == "$token" ]] || rb_die "falta un rehearse exitoso para este inventario"
  [[ -f "$(rb_config_path 3)" ]] || rb_die "falta la configuración F3 de esta corrida ($(basename "$(rb_config_path 3)")): sin ella no se puede tomar la huella L9 antes y después"
  rb_confirm "COMMIT horas95 ${sql_sha12}" "La transacción se confirmará en $ENV_NAME."
  rb_info "Huella L9 ANTES de la corrección"
  ETL_F3_WINDOW_CONFIRMED="$PROJECT_REF" rb_etl 3 fingerprint
  fp_now="$STATE_BASE_POSIX/f3/fase3-f3-${ENV_NAME}-${RUN_ID}.fingerprint.json"
  [[ -f "$fp_now" ]] || rb_die "falta la huella L9 de esta corrida ($(basename "$fp_now"))"
  cp -f -- "$fp_now" "$state/l9-antes.json"
fi

if [[ "$mode" == "apply" ]]; then
  # La preimagen y un registro «pendiente» se guardan ANTES de enviar la transacción: si se pierde la conexión con el COMMIT en vuelo (resultado incierto), el
  # siguiente preflight lo resuelve (71×b = se aplicó, y completa el registro; 71×a = no se aplicó, y lo descarta) y --mode revert sigue disponible.
  # Un apply pendiente sin resolver bloquea: el preflight lo resuelve o lo descarta antes de que se pueda aplicar de nuevo (así nunca se mezclan la preimagen de un intento y el md5 de otro).
  [[ ! -f "$applied/pending" ]] || rb_die "hay un apply anterior pendiente sin resolver: ejecute --mode preflight para confirmarlo o descartarlo"
  # La preimagen se guarda SIEMPRE con la del inventario aprobado ahora (cp -f): como no hay aplicación registrada (after.md5 ausente, ya validado arriba) ni pendiente, los archivos viejos son de un intento fallido.
  cp -f -- "$state/out/pre.sql" "$applied/pre.sql"; cp -f -- "$state/inventory.json" "$applied/inventory.json"
  sha256sum "$applied/pre.sql" | cut -d' ' -f1 > "$applied/pre.sha256"   # la reversa verifica que la preimagen guardada no se alteró
  printf '%s\n' "$inv_md5" > "$applied/orig.md5"; date -u +%FT%TZ > "$applied/pending"
fi
result="$(rb_psql -v "mode=$mode" -v "h95_req_p90=$req_p90" -v "h95_scope=$scope_json" -v "h95_inv_md5=$inv_md5" -v "h95_target_sql=$(mixed_path "$state/out/target.sql")" -v "h95_exp=$exp_json" -f "$(mixed_path "$apply_sql")")"
after_md5="$(printf '%s\n' "$result" | sed -n 's/^HORAS95_AFTER_MD5=//p' | tail -1)"
[[ "$after_md5" =~ ^[0-9a-f]{32}$ ]] || rb_die "la transacción no devolvió el inventario posterior"

if [[ "$mode" == "rehearse" ]]; then
  printf '%s\n' "$token" > "$receipt"
  rb_pass "Ensayado: la transacción terminó en ROLLBACK con las aserciones G1–G14 en verde (nada quedó escrito)"
  exit 0
fi

# apply confirmado: se completa el registro de reversa (la preimagen ya se guardó antes de la transacción) y se verifica la huella L9.
printf '%s\n' "$after_md5" > "$applied/after.md5"; date -u +%FT%TZ > "$applied/applied.at"; rm -f -- "$applied/pending"
rb_pass "Aplicado: la transacción terminó en COMMIT (inventario ${inv_md5:0:12} → ${after_md5:0:12})"

rb_info "Huella L9 DESPUÉS de la corrección (solo pueden cambiar las 71 OT)"
ETL_F3_WINDOW_CONFIRMED="$PROJECT_REF" rb_etl 3 fingerprint
cp -f -- "$fp_now" "$state/l9-despues.json"
rb_ajuste_l9_diff "$state/l9-antes.json" "$state/l9-despues.json" declared
cp -n -- "$state/l9-despues.json" "$state/l9-linea-base-posterior-95.json"
rb_pass "PASO 95 completo en ${ENV_NAME}. Nueva línea base L9: $(rb_win_path "$state")/l9-linea-base-posterior-95.json (úsela como referencia contractual de esta instalación)."
