#!/usr/bin/env bash
# Paso 00 — Pre-vuelo (SOLO LECTURA): no escribe en ninguna base. Es la compuerta E3 del plan de Fase 4.
#   bash scripts/etl/runbook/00-preflight.sh --env test|local|production [--run-id 0001] [--record-baseline]
# --record-baseline guarda los SHA-256 de los CSV (ensayo local); en Test se comparan contra ese baseline.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
RB_NEED_AUTH=0          # solo lectura: no hacen falta service_role ni la contraseña del administrador
rb_init "$@"
BASELINE="${INPUTS_BASELINE:-$REPO_ROOT/bugs/ETL/carga/fase4/inputs.sha256}"     # INPUTS_BASELINE: huellas de otra versión de CSV (v3: inputs-v3.sha256); bugs/ está en .gitignore: nunca se versiona
fail=0

rb_info "1. Repositorio"
branch="$(git rev-parse --abbrev-ref HEAD)"
# Rama de referencia de producción. La política del repositorio (docs/operations.md) dice «main is production; development reaching main is a separate, deliberate promotion step»,
# así que por defecto es main. Mientras main esté protegido y no se pueda promover desde development, el operador declara la EXCEPCIÓN de forma explícita con
# ETL_PRODUCTION_BASE_BRANCH=development (nunca implícita; se avisa en cada pre-vuelo y debe estar aprobada por el responsable del repositorio). Cualquier otro valor se rechaza.
PROD_BASE="${ETL_PRODUCTION_BASE_BRANCH:-main}"
if [[ "$ENV_NAME" == "production" ]]; then
  [[ "$PROD_BASE" == "main" || "$PROD_BASE" == "development" ]] || { rb_warn "ETL_PRODUCTION_BASE_BRANCH debe ser main o development (valor actual: ${PROD_BASE})"; fail=1; }
  [[ "$PROD_BASE" == "main" ]] || rb_warn "EXCEPCIÓN DECLARADA: producción se compara con ${PROD_BASE} y no con main (docs/operations.md: main es producción). Debe estar aprobada por el responsable del repositorio."
fi
# Local y Test corren desde feat/ETL. Producción admite además la rama de referencia (main por defecto). Cualquier otra rama se rechaza.
if [[ "$branch" == "feat/ETL" || ( "$ENV_NAME" == "production" && "$branch" == "$PROD_BASE" ) ]]; then rb_pass "rama ${branch}"; else rb_warn "rama actual: $branch (se esperaba feat/ETL$( [[ "$ENV_NAME" == "production" ]] && printf ' o %s' "$PROD_BASE"))"; fail=1; fi
# Las comparaciones con origin deben hacerse contra el estado ACTUAL del remoto: una referencia origin/<rama> vieja haría pasar el «HEAD == origin»
# con código desactualizado (review de Codex, PR #428). Se actualiza antes de comparar; si no se puede, no se puede verificar y es un hallazgo.
if [[ "$ENV_NAME" != "local" ]]; then
  if git fetch -q origin "$branch" 2>/dev/null; then rb_pass "origin/${branch} actualizado (git fetch)"; else rb_warn "no se pudo actualizar origin/${branch} (git fetch falló): no se puede verificar HEAD == origin"; fail=1; fi
  if [[ "$ENV_NAME" == "production" && "$branch" != "$PROD_BASE" ]]; then git fetch -q origin "$PROD_BASE" 2>/dev/null || { rb_warn "no se pudo actualizar origin/${PROD_BASE} (git fetch falló)"; fail=1; }; fi
fi
tracked_dirty="$(git status --porcelain --untracked-files=no | wc -l | tr -d ' ')"
if [[ "$tracked_dirty" == "0" ]]; then rb_pass "sin cambios sin commit en archivos versionados"; else rb_warn "$tracked_dirty archivos versionados con cambios sin commit"; [[ "$ENV_NAME" != "local" ]] && fail=1; fi
head="$(git rev-parse HEAD)"; remote="$(git rev-parse --verify -q "origin/${branch}" || true)"
if [[ -n "$remote" && "$remote" == "$head" ]]; then rb_pass "HEAD ${head:0:8} == origin/${branch}"; else rb_warn "HEAD ${head:0:8} no coincide con origin/${branch} (${ENV_NAME} ejecuta un commit subido y con CI en verde)"; [[ "$ENV_NAME" != "local" ]] && fail=1; fi
migs="$(ls supabase/migrations/*.sql | wc -l | tr -d ' ')"
if [[ "$migs" == "$EXPECTED_MIGRATIONS" ]]; then rb_pass "$migs migraciones en el árbol"; else rb_warn "$migs migraciones (se esperaban $EXPECTED_MIGRATIONS: la Fase 4 no crea archivos de migración nuevos; AVISE a Marcelo)"; fail=1; fi
untracked_mig="$(git ls-files --others --exclude-standard supabase/migrations | wc -l | tr -d ' ')"
[[ "$untracked_mig" == "0" ]] && rb_pass "ninguna migración sin versionar" || { rb_warn "$untracked_mig migraciones sin versionar"; fail=1; }
# Producción: la guarda de código de cada paso (rb_production_code_gate) también rechaza cualquier archivo sin versionar en scripts/etl o supabase/; el pre-vuelo debe decirlo antes del paso 10.
if [[ "$ENV_NAME" == "production" ]]; then
  untracked_code="$(git ls-files --others --exclude-standard -- scripts/etl supabase | wc -l | tr -d ' ')"
  [[ "$untracked_code" == "0" ]] && rb_pass "ningún archivo sin versionar en scripts/etl ni supabase/" || { rb_warn "$untracked_code archivos sin versionar en scripts/etl o supabase/: la guarda de producción los rechazaría"; fail=1; }
fi
if [[ "$ENV_NAME" == "production" ]]; then
  # Producción se despliega desde la rama de referencia (main; development solo como excepción declarada): las migraciones que se apliquen a xcdc deben ser las de esa rama.
  if git fetch -q origin "$PROD_BASE" 2>/dev/null && git rev-parse --verify -q "origin/${PROD_BASE}" >/dev/null; then
    if git diff --quiet origin/${PROD_BASE} -- supabase/migrations; then rb_pass "supabase/migrations idéntico a origin/${PROD_BASE}"; else rb_warn "supabase/migrations difiere de origin/${PROD_BASE}: producción debe cargarse con las migraciones de ${PROD_BASE} (¿falta el merge del PR a ${PROD_BASE}?)"; fail=1; fi
    # Reviews de Codex (PR #428): correr producción desde feat/ETL solo es seguro si TODO el código que ejecuta la corrida es el de la referencia (ni de más ni de menos).
    # Se comparan los dos árboles de los que depende: scripts/etl (consolas y runbook) y supabase/ completo (migraciones, reset-desde-cero.sh, verify-seed.sql, verify-auth-bootstrap.sh, seed y config). No es una lista de archivos: un helper nuevo queda cubierto solo.
    for dep in scripts/etl supabase package.json package-lock.json; do
      if git diff --quiet origin/${PROD_BASE} -- "$dep"; then rb_pass "$dep idéntico a origin/${PROD_BASE}"; else rb_warn "$dep difiere de origin/${PROD_BASE}: producción debe ejecutarse con el código de ${PROD_BASE} (¿falta el merge del PR, o ${PROD_BASE} tiene cambios que esta rama no trae?)"; fail=1; fi
    done
  else rb_warn "no se pudo comparar supabase/migrations con origin/${PROD_BASE} (git fetch falló)"; fail=1; fi
fi

rb_info "2. Coherencia del destino"
if [[ "$ENV_NAME" != "local" ]]; then
  refs=()
  if [[ "$ENV_NAME" == "test" ]]; then
    # El vínculo de la CLI y test.config.json solo son del ambiente Test. En producción el vínculo se informa (reset-desde-cero lo apunta a xcdc), no se exige.
    if [[ -f supabase/.temp/project-ref ]]; then refs+=("$(tr -d '[:space:]' < supabase/.temp/project-ref)")
    elif [[ -f supabase/.temp/linked-project.json ]]; then refs+=("$(sed -n 's/.*"ref"[[:space:]]*:[[:space:]]*"\([a-z0-9]*\)".*/\1/p' supabase/.temp/linked-project.json)"); fi
    [[ -f scripts/etl/test.config.json ]] && refs+=("$(node -e 'console.log(JSON.parse(require("fs").readFileSync("scripts/etl/test.config.json","utf8")).expectedProjectRef)')")
  else
    linked_ref="$( [[ -f supabase/.temp/project-ref ]] && tr -d '[:space:]' < supabase/.temp/project-ref || echo "(sin vínculo)" )"
    rb_info "vínculo actual de la CLI en este árbol: ${linked_ref} (informativo; el reset de producción lo vincula a ${PROJECT_REF}: al terminar, vuelva a vincular Test o quite el vínculo)"
  fi
  refs+=("$(sed -n "s/.*${ENV_NAME}:[[:space:]]*\"\([a-z0-9]*\)\".*/\1/p" scripts/etl/fase1-db.mjs | head -1)")
  grep -q "$PROJECT_REF" "$ETL_TARGET_ENV_FILE" && refs+=("$PROJECT_REF")
  for r in "${refs[@]}"; do [[ "$r" == "$PROJECT_REF" ]] || { rb_warn "ref distinto del de ${ENV_NAME} en un archivo de configuración: $r"; fail=1; }; done
  [[ "$fail" == "0" ]] && rb_pass "el ref de ${ENV_NAME} coincide en ${#refs[@]} sitios"
  # El Session pooler autentica a `postgres.<ref>` (PGUSER) pero dentro de la base el rol efectivo es `postgres`.
  who="$(rb_scalar "select current_user")"
  if [[ "${PGUSER:-}" == "postgres.${PROJECT_REF}" && "$who" == "postgres" ]]; then rb_pass "conexión por el pooler como ${PGUSER} (rol efectivo ${who})"; else rb_warn "PGUSER=${PGUSER:-} current_user=${who} (se esperaba postgres.${PROJECT_REF} / postgres)"; fail=1; fi
else
  rb_pass "destino local (Docker): $(rb_scalar "select current_setting('server_version')")"
fi

rb_info "3. Estado actual del destino (solo lectura)"
ledger="$(rb_scalar "select count(*) from supabase_migrations.schema_migrations" 2>/dev/null || echo "n/d")"
echo "ledger de migraciones: ${ledger} (tras el reset debe ser ${EXPECTED_MIGRATIONS})" >&2
# Antes del reset de producción el esquema es el anterior y le faltan tablas: si la consulta única falla, se informa tabla por tabla (no es un hallazgo).
if counts_out="$(rb_counts 2>&1)"; then printf '%s\n' "$counts_out" >&2; else rb_warn "el esquema actual de ${ENV_NAME} no es el de development (faltan tablas): conteos tabla por tabla, solo lectura"; rb_counts_each; fi

rb_info "4. Entradas privadas (huellas SHA-256)"
pf_list="$(PF_F2="${BASE_F2_CONFIG:-scripts/etl/fase2.local.config.json}" PF_F3="${BASE_F3_CONFIG:-scripts/etl/fase3.local.config.json}" node -e '
  const fs = require("fs");
  const out = [];
  for (const f of [process.env.PF_F2, process.env.PF_F3]) { try { const c = JSON.parse(fs.readFileSync(f, "utf8")); out.push(...Object.values(c.inputs)); if (c.f2ServicesFile) out.push(c.f2ServicesFile); if (c.f2ClientsFile) out.push(c.f2ClientsFile); } catch (e) { console.error("falta " + f); process.exit(1); } }
  console.log([...new Set(out)].sort().join("\n"));
')" || rb_die "no se pudieron leer las configuraciones base locales (rutas de los CSV)"
mapfile -t files <<< "$pf_list"
current="$(mktemp)"; : > "$current"
for f in "${files[@]}"; do [[ -f "$f" ]] || { rb_warn "no existe $f"; fail=1; continue; }; printf '%s  %s\n' "$(sha256sum "$f" | cut -d' ' -f1)" "$(basename "$f")" >> "$current"; done
sort -o "$current" "$current"
if [[ " ${RB_EXTRA_ARGS[*]:-} " == *" --record-baseline "* && "$ENV_NAME" != "local" ]]; then rb_warn "--record-baseline solo se admite en local: en ${ENV_NAME} el baseline del ensayo es la referencia y no se sobrescribe (se compara)"; fail=1
elif [[ " ${RB_EXTRA_ARGS[*]:-} " == *" --record-baseline "* ]]; then mkdir -p "$(dirname "$BASELINE")"; cp "$current" "$BASELINE"; rb_pass "baseline de ${#files[@]} huellas guardado en $(basename "$BASELINE")"
elif [[ -f "$BASELINE" ]]; then if diff -q <(sort "$BASELINE") "$current" >/dev/null; then rb_pass "las ${#files[@]} huellas coinciden con el baseline del ensayo"; else rb_warn "las huellas difieren del baseline (cambió algún CSV)"; diff <(sort "$BASELINE") "$current" >&2 || true; fail=1; fi
else rb_warn "no hay baseline: ejecute primero el ensayo local con --record-baseline"; [[ "$ENV_NAME" != "local" ]] && fail=1; fi
rm -f "$current"

rb_info "5. Validación offline de F2 y F3 (sin base de datos)"
rb_write_config 2
rb_etl 2 validate
# F3 exige el actor técnico real; para validar offline basta un UUID de marcador (no se escribe nada).
TECH_ADMIN_ID="00000000-0000-4000-8000-000000000001" rb_write_config 3
rb_etl 3 validate
rm -f "$(rb_config_path 3)"   # se regenera con el actor técnico verdadero en el paso 40

# Fecha límite de ejecución: la declara el manifiesto del snapshot (al 06/11/2026: 30/11/2026, fin de vigencia de las 45 OT terminadas).
DEADLINE_ISO="$(rb_manifest preflight.executionDeadline)"
if [[ "$DEADLINE_ISO" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
  DEADLINE_TXT="${DEADLINE_ISO:8:2}/${DEADLINE_ISO:5:2}/${DEADLINE_ISO:0:4}"
  if [[ "$(date +%F)" > "$DEADLINE_ISO" ]]; then
    if [[ "$ENV_NAME" == "local" ]]; then rb_warn "hoy supera la fecha límite del manifiesto (${DEADLINE_TXT}): en local no bloquea"; else { rb_warn "hoy supera la fecha límite de ejecución del manifiesto (${DEADLINE_TXT}): las OT con fin de vigencia en esa fecha quedarían bloqueadas"; fail=1; }; fi
  else rb_pass "fecha de ejecución dentro del límite del manifiesto (<= ${DEADLINE_TXT})"; fi
else
  DEADLINE_TXT="(sin declarar en el manifiesto)"
  [[ "$ENV_NAME" == "local" ]] && rb_warn "el manifiesto no declara preflight.executionDeadline" || { rb_warn "el manifiesto no declara preflight.executionDeadline (obligatorio fuera de local)"; fail=1; }
fi

rb_info "6. Confirmaciones humanas pendientes (no verificables desde el repositorio)"
if [[ "$ENV_NAME" == "production" ]]; then
  cat >&2 <<EOF
   [ ] pg_dump de producción hecho y verificado (pg_restore --list), y el del cierre de k6 en dos ubicaciones.
   [ ] MAIL_ENABLED=false en producción.         [ ] Registro público cerrado.
   [ ] Ventana exclusiva de altas (nadie usa producción).
   [ ] Fecha de ejecución <= ${DEADLINE_TXT} (manifiesto del snapshot; fin de vigencia de las OT terminadas).
   [ ] El front que se despliegue en producción trae tax_id.
   [ ] Crones de notificaciones pausados (paso 15) y correos por Railway solo DESPUÉS de la migración (D24).
   [ ] Línea base de pg_policies de producción anotada (consulta de solo lectura) para comparar con Test tras el reset.
EOF
else
  cat >&2 <<EOF
   [ ] Respaldo de Test restaurable.            [ ] MAIL_ENABLED=false en Test.
   [ ] Registro público cerrado.                [ ] Ventana exclusiva de altas.
   [ ] Fecha de ejecución <= ${DEADLINE_TXT} (manifiesto del snapshot; fin de vigencia de las OT terminadas).
   [ ] El front que se despliegue en Test trae tax_id.
   [ ] Crones de notificaciones pausados (paso 15) y correos por Railway solo DESPUÉS de la migración (D24).
EOF
fi
[[ "$fail" == "0" ]] && { rb_pass "PRE-VUELO COMPLETO: sin hallazgos"; exit 0; } || rb_die "PRE-VUELO CON HALLAZGOS: corríjalos antes de escribir en ${ENV_NAME}"
