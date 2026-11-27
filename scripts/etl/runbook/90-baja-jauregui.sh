#!/usr/bin/env bash
# Paso manual. No se encadena desde run.sh.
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
case "$target" in
  local|test|production) ;;
  *) rb_die "entorno no admitido: $target" ;;
esac
case "$mode" in
  preflight|rehearse|apply) ;;
  *) rb_die "use --mode preflight, rehearse o apply" ;;
esac
[[ "$run_id" =~ ^[A-Za-z0-9]{2,12}$ ]] || rb_die "--run-id inválido (2 a 12 caracteres alfanuméricos)"
[[ "$DRY_RUN" == "0" && "$ASSUME_LOCAL_YES" == "0" ]] || rb_die "use el modo explícito y las confirmaciones del paso 90"

csv="$REPO_ROOT/bugs/jauregui/personas_baja.csv"
[[ -f "$csv" ]] || rb_die "falta la lista aprobada: $csv"
csv_data="$(JAU_CSV="$(rb_win_path "$csv")" node -e '
  const { readFileSync } = require("node:fs");
  const { createHash } = require("node:crypto");
  const bytes = readFileSync(process.env.JAU_CSV);
  const [header, ...lines] = bytes.toString("utf8").trimEnd().split(/\r?\n/);
  function fail(message) { console.error(message); process.exit(1); }
  if (header !== "short_name,accion,categoria_auditoria") fail("Cabecera CSV inválida");
  const drop = [], keep = [], categories = {}, seen = new Set();
  for (const [index, line] of lines.entries()) {
    const [name, action, category, ...extra] = line.split(",");
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(name) || seen.has(name) || extra.length) fail("Fila CSV inválida: " + (index + 2));
    seen.add(name);
    if (action === "eliminar" && category === "") drop.push(name);
    else if (action === "conservar" && ["Asistente", "Senior", "Gerente"].includes(category)) {
      keep.push(name);
      categories[name] = category;
    } else fail("Acción o categoría CSV inválida: " + (index + 2));
  }
  if (drop.length !== 33 || keep.length !== 8 || !drop.includes("cjauregui") || !keep.includes("marceloovando")) {
    fail("La lista debe contener 33 bajas, 8 conservaciones, la excepción D-7 y el operador");
  }
  console.log([createHash("sha256").update(bytes).digest("hex"), JSON.stringify(drop), JSON.stringify(keep), JSON.stringify(categories)].join("\n"));
')" || rb_die "lista de personas inválida"
mapfile -t csv_values <<< "$csv_data"
csv_sha="${csv_values[0]}"
csv_sha12="${csv_sha:0:12}"
psql_inputs=(-v "jau_del=${csv_values[1]}" -v "jau_keep=${csv_values[2]}" -v "jau_cat=${csv_values[3]}"
  -v jau_actor=marceloovando -v jau_no_hours=cjauregui
  -v 'jau_cross={"in_staff":["mcoimbra","kmayta","nyampassi"],"out_staff":"jbarrios","out_engagement":"2026.211.036"}')
# Test es una fotografía anterior de producción: sin la hora manual del 25/11 (medido el 27/11 con el preflight t1;
# todo lo demás de Jauregui coincide). Producción y local conservan las cifras por defecto del preflight.
[[ "$target" != "test" ]] || psql_inputs+=(-v 'jau_expected_override={"cross_in":9,"cross_rows":11,"cross_in_pending":0}')
preflight_sql="$RB_DIR/90-baja-jauregui-preflight.sql"
baja_sql="$RB_DIR/90-baja-jauregui.sql"
sql_sha="$(sha256sum "$baja_sql" | cut -d' ' -f1)"
preflight_sha="$(sha256sum "$preflight_sql" | cut -d' ' -f1)"

rb_init --env "$target" --run-id "$run_id"
if [[ "$ENV_NAME" == "production" ]]; then
  # rb_confirm_window also calls rb_production_code_gate. rb_init validates the pooler via rb_parse_db_url.
  rb_confirm_window
  if [[ -z "${ETL_PROD_DUMP:-}" ]]; then
    printf 'Ruta del pg_dump de producción (formato custom, incluye auth): ' >&2
    read -r ETL_PROD_DUMP
  fi
  rb_require_prod_dump
  pg_restore --list "$(rb_win_path "$ETL_PROD_DUMP")" |
    grep -E ' SCHEMA - auth ' >/dev/null || rb_die "el respaldo debe incluir el esquema auth"
  rb_require_crons_paused
elif [[ "$ENV_NAME" == "test" && "$mode" != "preflight" ]]; then
  rb_confirm "VENTANA ${PROJECT_REF}" "Ventana exclusiva en Test, registro público cerrado y MAIL_ENABLED=false. Se recomienda un respaldo restaurable."
fi

umask 077
state="$STATE_BASE_POSIX/jauregui"
mkdir -p "$state"
manifest="$state/manifest.json"
review="$state/manifest.review"
receipt="$state/rehearsed.review"

hash_manifest() {
  # Match the UTF-8 bytes of jsonb::text returned by psql, without its line ending.
  JAU_MANIFEST="$(rb_win_path "$1")" node -e '
    const raw = require("node:fs").readFileSync(process.env.JAU_MANIFEST, "utf8").trimEnd();
    JSON.parse(raw);
    console.log(require("node:crypto").createHash("sha256").update(raw, "utf8").digest("hex"));
  '
}

review_token() {
  printf '%s\n' "$PROJECT_REF:$csv_sha:$sql_sha:$preflight_sha:$1"
}

if [[ "$mode" == "preflight" ]]; then
  temp_manifest="$(mktemp "$state/.manifest.XXXXXXXX")"
  trap 'rm -f -- "$temp_manifest"' EXIT
  rb_psql -q "${psql_inputs[@]}" -f "$(rb_win_path "$preflight_sql")" > "$temp_manifest"
  manifest_sha="$(hash_manifest "$temp_manifest")"
  rb_info "Medidas (CSV sha256 $csv_sha12 · manifiesto sha256 ${manifest_sha:0:12})"
  JAU_MANIFEST="$(rb_win_path "$temp_manifest")" node -e '
    const m = JSON.parse(require("node:fs").readFileSync(process.env.JAU_MANIFEST, "utf8"));
    console.table(m.metrics);
    console.log("Roles conservados:", m.keep.map((s) => ({
      staff_id: s.staff_id, role_keys: (s.roles ?? []).map((r) => r.role_key),
    })));
    console.log("Periodos con descuadre previo:", m.mismatches.length);
  ' >&2
  rb_confirm "APRUEBO jauregui $csv_sha12" "Revise el CSV y las medidas del preflight."
  mv -- "$temp_manifest" "$manifest"
  review_token "$manifest_sha" > "$review"
  rb_pass "Inventariado: $manifest"
  exit 0
fi

[[ -f "$manifest" && -f "$review" ]] || rb_die "ejecute y revise primero el preflight de la misma corrida"
manifest_sha="$(hash_manifest "$manifest")"
token="$(review_token "$manifest_sha")"
[[ "$(cat "$review")" == "$token" ]] || rb_die "CSV, código o manifiesto cambió: repita el preflight"
rb_confirm "APRUEBO jauregui $csv_sha12" "Se usará el manifiesto ${manifest_sha:0:12} de la corrida $RUN_ID."
if [[ "$mode" == "apply" ]]; then
  [[ -f "$receipt" && "$(cat "$receipt")" == "$token" ]] || rb_die "falta un rehearse exitoso para este inventario"
  rb_confirm "COMMIT jauregui ${sql_sha:0:12}" "La transacción se confirmará en $ENV_NAME."
fi

rb_psql "${psql_inputs[@]}" -v "mode=$mode" -v "jau_manifest_sha=$manifest_sha" \
  -v "jau_csv_sha12=$csv_sha12" -f "$(rb_win_path "$baja_sql")"

if [[ "$mode" == "rehearse" ]]; then
  printf '%s\n' "$token" > "$receipt"
  rb_pass "Ensayado: la transacción terminó en ROLLBACK"
else
  rb_pass "Aplicado: la transacción terminó en COMMIT"
fi
