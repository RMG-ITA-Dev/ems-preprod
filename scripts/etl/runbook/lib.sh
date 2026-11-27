#!/usr/bin/env bash
# Biblioteca común del runbook ETL F1 → F3 (bugs/ETL/carga/fase4/plan_v1.md §6). Se carga con `source`.
#
# Un mismo juego de pasos sirve para tres destinos y ninguno más:
#   --env local        ensayo E1 en el stack local de Supabase (Docker); credenciales de `supabase status`.
#   --env test         Supabase Test (ref fijo en este archivo); credenciales SOLO por prompt sin eco.
#   --env production   Supabase de producción (ref fijo en este archivo). Mismos pasos y mismos comandos que Test; la diferencia es la
#                      habilitación: cada paso que escribe pide la frase «PRODUCCION <ref> <AAAA-MM-DD> <run-id>» y solo entonces exporta
#                      ETL_PRODUCTION_ENABLE, sin la cual las consolas F1/F2/F3 se niegan a conectar (fase1-db.mjs, productionEnableProblems).
#                      Sin esa frase, el ref de producción sigue vetado.
#
# Reglas (lecciones de la sesión de deploy del 28/10): usar Git Bash (el `bash` de PowerShell puede ser el de
# WSL), una sola terminal para toda la sesión, ninguna credencial en argv, en archivos ni en el chat, y
# `psql` siempre en sesión por el pooler (puerto 5432).
set -euo pipefail

RB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$RB_DIR/../../.." && pwd)"
cd "$REPO_ROOT"

TEST_REF="slkqdcwwvmjtcbakajib"                       # = KNOWN_REFS.test en scripts/etl/fase1-db.mjs
PROD_REF="xcdcxtduotwgwmhxvsiz"                       # = KNOWN_REFS.production en scripts/etl/fase1-db.mjs
LOVABLE_REF="ugqxfnrxvksiltwxzist"                    # proyecto Lovable: fuera de uso en cualquier destino
VETOED_REFS=("$PROD_REF" "$LOVABLE_REF")              # vetados en --env test (producción y Lovable)
PROD_VETOED_REFS=("$TEST_REF" "$LOVABLE_REF")         # vetados en --env production (Test y Lovable)
EXPECTED_MIGRATIONS=61
# ENV_NAME y RUN_ID NO se heredan de la terminal (un valor exportado por otra corrida cambiaría el destino sin que nadie lo pida): salen de --env y --run-id.
ENV_NAME="test"
RUN_ID="0001"
# Producción solo se carga con los snapshots aprobados (F2 y F3). La config base de F3 debe ser la del contrato vigente (18 columnas, práctica/función de las administrativas).
PROD_SNAPSHOT_F2="TimeControlDB_20261106_1600_d41"
PROD_SNAPSHOT_F3="TimeControlDB_20261106_1600_d41_legacy_total_v2"
DRY_RUN="${DRY_RUN:-0}"
ASSUME_LOCAL_YES="${ASSUME_LOCAL_YES:-0}"             # solo local: acepta bloques sin pausa (ensayo E1)
RB_NEED_AUTH="${RB_NEED_AUTH:-1}"                     # 0 en pasos de solo lectura: no pide service_role ni la contraseña del admin

rb_info() { printf '\n── %s\n' "$*" >&2; }
rb_pass() { printf 'PASS — %s\n' "$*" >&2; }
rb_warn() { printf 'AVISO — %s\n' "$*" >&2; }
rb_die()  { printf 'FATAL: %s\n' "$*" >&2; exit 1; }

rb_parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --env) ENV_NAME="$2"; shift 2 ;;
      --run-id) RUN_ID="$2"; shift 2 ;;
      --dry-run) DRY_RUN=1; shift ;;
      --yes-local) ASSUME_LOCAL_YES=1; shift ;;
      --env=*|--run-id=*) rb_die "use «${1%%=*} <valor>» con espacio, no con signo igual: «$1» se ignoraría y la corrida iría a Test" ;;
      *) RB_EXTRA_ARGS+=("$1"); shift ;;
    esac
  done
  [[ "$ENV_NAME" == "local" || "$ENV_NAME" == "test" || "$ENV_NAME" == "production" ]] || rb_die "--env debe ser local, test o production"
  [[ "$RUN_ID" =~ ^[A-Za-z0-9]{2,12}$ ]] || rb_die "--run-id inválido (2 a 12 caracteres alfanuméricos)"
  [[ "$ASSUME_LOCAL_YES" == "0" || "$ENV_NAME" == "local" ]] || rb_die "--yes-local solo existe para el ensayo local: en Test y producción cada bloque lo acepta Marcelo"
}
RB_EXTRA_ARGS=()

rb_require_tools() {
  [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* || "$(uname -s)" == Linux* || "$(uname -s)" == Darwin* ]] || rb_die "shell no reconocida"
  if [[ "$(uname -r)" == *[Mm]icrosoft* ]]; then rb_die "esto es WSL: abra Git Bash (C:\\Program Files\\Git\\bin\\bash.exe)"; fi
  command -v node >/dev/null || rb_die "falta node en el PATH"
  command -v psql >/dev/null || rb_die "falta psql en el PATH (scoop: C:\\Users\\<usuario>\\scoop\\apps\\postgresql\\current\\bin)"
  command -v supabase >/dev/null || rb_die "falta la CLI de Supabase en el PATH"
}

rb_win_path() { if command -v cygpath >/dev/null 2>&1; then cygpath -w "$1"; else printf '%s' "$1"; fi; }

# Ejecuta una orden que ESCRIBE. Con --dry-run solo la muestra.
rb_mut() {
  if [[ "$DRY_RUN" == "1" ]]; then
    local shown=() a
    for a in "$@"; do
      case "$a" in *PASSWORD=*|*KEY=*|*SECRET=*|*_URL=*) shown+=("${a%%=*}=<oculto>") ;; *) shown+=("$a") ;; esac
    done
    printf 'DRY-RUN: %q ' "${shown[@]}" >&2; printf '\n' >&2; return 0
  fi
  "$@"
}

# Confirmación con frase exacta: nunca se salta en Test.
rb_confirm() {
  local phrase="$1" prompt="$2" answer
  if [[ "$ENV_NAME" == "local" && "$ASSUME_LOCAL_YES" == "1" ]]; then return 0; fi
  printf '%s\n  Escriba exactamente: %s\n> ' "$prompt" "$phrase" >&2
  read -r answer
  [[ "$answer" == "$phrase" ]] || rb_die "confirmación distinta de «$phrase»: no se hizo nada"
}

rb_prompt_secret() {
  local name="$1" label="$2" value="${!1:-}"
  if [[ -z "$value" ]]; then
    read -r -s -p "${label}: " value; echo "" >&2
    [[ -n "$value" ]] || rb_die "${name} vacío"
    export "$name=$value"
  fi
}

# --- Claves públicas del destino ---------------------------------------------------------------
# Lee la anon key del archivo .env del destino SIN dejar que un valor heredado de esta terminal (p. ej. el SUPABASE_ANON_KEY de una corrida
# anterior contra Test) tape el del archivo: antes de cargarlo se borran los nombres canónicos y sus alias, como hace reset-desde-cero.sh.
# Va en un subshell sin `set -e` y no imprime nada más que la clave en la salida estándar (se captura con $(…), nunca se muestra).
rb_read_public_key() {
  (
    set +e
    unset SUPABASE_ANON_KEY ANON_KEY SUPABASE_PUBLISHABLE_KEY VITE_SUPABASE_PUBLISHABLE_KEY
    set -a
    # shellcheck disable=SC1090
    . "$1" >/dev/null 2>&1
    printf '%s' "${SUPABASE_ANON_KEY:-${ANON_KEY:-${SUPABASE_PUBLISHABLE_KEY:-${VITE_SUPABASE_PUBLISHABLE_KEY:-}}}}"
  )
}

# Defensa adicional: una anon key en formato JWT trae el ref del proyecto en su claim «ref». Si no coincide con el destino, la clave es de otro
# proyecto (típicamente un valor heredado de otra terminal) y se aborta ANTES de cualquier escritura. Las claves que no son JWT (formato
# sb_publishable_…) o sin claim «ref» no se pueden comprobar así y se aceptan. La clave viaja por el entorno del proceso, nunca por argv.
rb_check_key_ref() {
  local label="$1" rc=0
  KEY="$2" REF="$PROJECT_REF" node -e '
    const parts = String(process.env.KEY).split("."); if (parts.length !== 3) process.exit(0);
    let payload; try { payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")); } catch { process.exit(0); }
    if (payload && typeof payload.ref === "string" && payload.ref !== process.env.REF) process.exit(3);
  ' || rc=$?
  [[ "$rc" != "3" ]] || rb_die "la ${label} no pertenece al proyecto ${PROJECT_REF} (su claim ref es de otro proyecto): ¿valor heredado de otra terminal o archivo de claves equivocado?"
}
rb_check_anon_key_ref() { rb_check_key_ref "anon key pública" "$SUPABASE_ANON_KEY"; }

# La anon key en formato nuevo (sb_publishable_…) no es un JWT: no trae el ref y rb_check_key_ref no puede comprobarla (review de Codex, PR #428). Una clave de OTRO proyecto en el archivo
# de claves solo se descubriría en el login de F1, DESPUÉS de crear el staff y la cuenta de Auth. Por eso, en producción se prueba contra el endpoint público de Auth del propio proyecto
# (GET /auth/v1/settings con la cabecera apikey): 200 = el proyecto la acepta; 401/403 = es de otro proyecto o no vale; cualquier otra cosa (sin red, 5xx) = no se pudo verificar y no se
# continúa (falla cerrada). Solo lectura, sin datos, y la clave viaja por el entorno del proceso (nunca por argv ni en pantalla).
# NO usar process.exit() dentro del then: en Windows con Node 24, contra la red real, el proceso termina con la aserción de libuv (UV_HANDLE_CLOSING, exit 3221226505) DESPUÉS de recibir la respuesta,
# y el pre-vuelo fallaba cerrado aunque la clave fuera válida (diagnóstico del 19/11 contra xcdc: 6/6 fallos con process.exit, 3/3 aciertos con process.exitCode). Contra un servidor local no se reproduce.
# Se fija process.exitCode y se deja que el proceso termine solo (el cuerpo se cancela sin leerlo).
rb_verify_public_key() {   # rb_verify_public_key <url del proyecto> <clave pública>
  local rc=0
  BASE_URL="$1" KEY="$2" node -e '
    const base = String(process.env.BASE_URL).replace(/\/$/, "");
    fetch(base + "/auth/v1/settings", { headers: { apikey: process.env.KEY }, signal: AbortSignal.timeout(15000) })
      .then(async (r) => { await r.body?.cancel().catch(() => {}); process.exitCode = r.status === 200 ? 0 : (r.status === 401 || r.status === 403) ? 3 : 4; })
      .catch(() => { process.exitCode = 4; });
  ' || rc=$?
  case "$rc" in
    0) rb_pass "anon key pública aceptada por el endpoint de Auth de ${PROJECT_REF}" ;;
    3) rb_die "la anon key pública NO es válida para ${PROJECT_REF}: el endpoint de Auth del proyecto la rechazó (¿es la clave de otro proyecto en ${ETL_TARGET_ENV_FILE:-el archivo de claves}?)" ;;
    *) rb_die "no se pudo verificar la anon key pública contra el endpoint de Auth de ${PROJECT_REF} (sin respuesta válida): no se continúa" ;;
  esac
}

# La service_role en formato nuevo (sb_secret_…) tampoco es un JWT: rb_check_key_ref no la puede asociar a un proyecto y la etiqueta ETL_SERVICE_KEY_TARGET solo dice qué ref escribió quien la cargó
# (review de Codex, PR #428). Una clave secreta de Test pegada en el prompt de producción se aceptaría y se etiquetaría sin haberse usado; F1 crearía la ficha antes de que ensureAuth la ejerza.
# Se prueba contra la Admin API del propio proyecto con las mismas cabeceras que usa supabase-js (apikey y Authorization): GET /auth/v1/admin/users/<uuid inexistente>. 404 (o 200) = la acepta como
# service_role; 401/403 = es de otro proyecto, no es service_role o no vale; cualquier otra cosa (sin red, 5xx) = no se pudo verificar y no se continúa. Es solo lectura, NO devuelve datos de nadie
# (el uuid no existe) y el cuerpo de la respuesta ni siquiera se lee. La clave viaja por el entorno del proceso, nunca por argv ni en pantalla.
# NO usar process.exit() dentro del then: en Windows con Node 24, contra la red real, el proceso termina con la aserción de libuv (UV_HANDLE_CLOSING, exit 3221226505) DESPUÉS de recibir la respuesta,
# y el pre-vuelo fallaba cerrado aunque la clave fuera válida (diagnóstico del 19/11 contra xcdc: 6/6 fallos con process.exit, 3/3 aciertos con process.exitCode). Contra un servidor local no se reproduce.
# Se fija process.exitCode y se deja que el proceso termine solo (el cuerpo se cancela sin leerlo).
rb_verify_service_key() {   # rb_verify_service_key <url del proyecto> <service_role key>
  local rc=0
  BASE_URL="$1" KEY="$2" node -e '
    const base = String(process.env.BASE_URL).replace(/\/$/, "");
    fetch(base + "/auth/v1/admin/users/00000000-0000-0000-0000-000000000000", { headers: { apikey: process.env.KEY, Authorization: "Bearer " + process.env.KEY }, signal: AbortSignal.timeout(15000) })
      .then(async (r) => { await r.body?.cancel().catch(() => {}); process.exitCode = (r.status === 404 || r.status === 200) ? 0 : (r.status === 401 || r.status === 403) ? 3 : 4; })
      .catch(() => { process.exitCode = 4; });
  ' || rc=$?
  case "$rc" in
    0) rb_pass "service_role key aceptada por la Admin API de ${PROJECT_REF}" ;;
    3) rb_die "la service_role key NO es válida para ${PROJECT_REF}: la Admin API del proyecto la rechazó (¿es la clave secreta de otro proyecto, o no es la service_role?)" ;;
    *) rb_die "no se pudo verificar la service_role key contra la Admin API de ${PROJECT_REF} (sin respuesta válida): no se continúa" ;;
  esac
}

# La service_role es la credencial más peligrosa y NO se puede comprobar contra el destino cuando es del formato nuevo (sb_secret_…, no JWT).
# Por eso una clave heredada de la terminal solo se reutiliza si quien la cargó la etiquetó para ESTE proyecto (ETL_SERVICE_KEY_TARGET=<ref>,
# que escribe este runbook al aceptarla y el helper cargar_secretos al pedirla). Sin etiqueta o con la de otro proyecto:
#   · producción la descarta y pide la de producción (falla cerrado);
#   · Test conserva el comportamiento de siempre solo si NO hay etiqueta (clave exportada a mano); con la etiqueta de otro proyecto también la descarta.
rb_scope_service_key() {
  [[ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ]] || return 0
  local tag="${ETL_SERVICE_KEY_TARGET:-}"
  [[ "$tag" == "$PROJECT_REF" ]] && return 0
  if [[ -z "$tag" && "$ENV_NAME" != "production" ]]; then return 0; fi
  rb_warn "la SUPABASE_SERVICE_ROLE_KEY heredada de la terminal no está etiquetada para ${PROJECT_REF} (etiqueta: ${tag:-ninguna}): se descarta y se pide la de este destino"
  unset SUPABASE_SERVICE_ROLE_KEY
}

# La contraseña temporal del admin se hereda entre pasos de la misma terminal, pero no entre proyectos: producción la descarta si no está etiquetada para este destino
# (ETL_ADMIN_PASSWORD_TARGET=<ref>, que escribe este runbook al aceptarla y el helper cargar_secretos al pedirla) y cualquier ambiente descarta la de otro proyecto.
rb_scope_admin_password() {
  [[ -n "${ADMIN_TEMP_PASSWORD:-}" ]] || return 0
  local tag="${ETL_ADMIN_PASSWORD_TARGET:-}"
  [[ "$tag" == "$PROJECT_REF" ]] && return 0
  if [[ -z "$tag" && "$ENV_NAME" != "production" ]]; then return 0; fi
  rb_warn "la ADMIN_TEMP_PASSWORD heredada de la terminal no está etiquetada para ${PROJECT_REF} (etiqueta: ${tag:-ninguna}): se descarta y se pide la de este destino"
  unset ADMIN_TEMP_PASSWORD
}

# --- Entorno ----------------------------------------------------------------------------------
rb_setup_env() {
  rb_require_tools
  # libpq da prioridad al servicio (PGSERVICE) y a PGHOSTADDR sobre PGHOST/PGUSER: una terminal con ellos de otro proyecto haría que psql conecte a otro lado aunque la guarda pase.
  unset PGSERVICE PGSERVICEFILE PGHOSTADDR
  # Ajuste contractual (pasos 60–85): la ventana la declara cada paso que ESCRIBE después de rb_confirm_window (nunca se hereda de otra terminal) y la consola usa los refs fijos de
  # este archivo (los ETL_AJUSTE_REF_* existen solo para las pruebas de la consola: un valor heredado cambiaría el destino esperado).
  unset ETL_AJUSTE_WINDOW_CONFIRMED ETL_AJUSTE_REF_TEST ETL_AJUSTE_REF_PRODUCTION
  STATE_BASE_POSIX="${ETL_STATE_BASE:-/c/ems-etl-state}/${ENV_NAME}-${RUN_ID}"
  mkdir -p "$STATE_BASE_POSIX"/{f1,f2,f3,logs,ajuste}
  local resolved; resolved="$(cd "$STATE_BASE_POSIX" && pwd -P)"
  case "$resolved" in "$REPO_ROOT"*) rb_die "el directorio de estado no puede estar dentro del repositorio" ;; esac
  export ETL_F1_STATE_DIR="$(rb_win_path "$STATE_BASE_POSIX/f1")" ETL_F2_STATE_DIR="$(rb_win_path "$STATE_BASE_POSIX/f2")" ETL_F3_STATE_DIR="$(rb_win_path "$STATE_BASE_POSIX/f3")"
  export ETL_AJUSTE_STATE_DIR="$(rb_win_path "$STATE_BASE_POSIX/ajuste")" ETL_AJUSTE_ENV="$ENV_NAME" ETL_AJUSTE_RUN_ID="$RUN_ID"
  LOG_DIR="$STATE_BASE_POSIX/logs"
  export PGCLIENTENCODING=UTF8 PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-15}"

  if [[ "$ENV_NAME" == "local" ]]; then
    PROJECT_REF="local"
    local status; status="$(supabase status -o env 2>/dev/null || true)"
    [[ -n "$status" ]] || rb_die "el stack local no está levantado (supabase start)"
    # shellcheck disable=SC1090
    eval "$status"
    # El contenedor Kong de este stack publica la API en 55321, no en el 54321 que anuncia el status.
    SUPABASE_URL="${LOCAL_API_URL:-$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync("scripts/etl/fase1.local.config.json","utf8")).supabaseUrl)}catch{console.log("http://127.0.0.1:55321")}')}"
    export SUPABASE_URL SUPABASE_ANON_KEY="$ANON_KEY" SUPABASE_SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY" DB_URL
    # LOCAL_PGPORT (opcional): apunta el ensayo local a otra base en 127.0.0.1, p. ej. un clon del respaldo de producción (baja Jauregui). Por defecto, el stack de Supabase.
    [[ "${LOCAL_PGPORT:-54322}" =~ ^[0-9]{4,5}$ ]] || rb_die "LOCAL_PGPORT debe ser un puerto numérico"
    export PGHOST=127.0.0.1 PGPORT="${LOCAL_PGPORT:-54322}" PGUSER=postgres PGPASSWORD=postgres PGDATABASE=postgres
    export ETL_F1_SIGNUP_CLOSED=1 ETL_F1_WINDOW_CONFIRMED=local ETL_F2_WINDOW_CONFIRMED=local ETL_F3_WINDOW_CONFIRMED=local
  else
    local envfile other_ref label vetoed_list
    if [[ "$ENV_NAME" == "production" ]]; then
      PROJECT_REF="$PROD_REF"; label="PRODUCCIÓN"; other_ref="$TEST_REF"; vetoed_list=("${PROD_VETOED_REFS[@]}")
      envfile="${ETL_PROD_ENV_FILE:-$REPO_ROOT/.env.production.local}"
    else
      PROJECT_REF="$TEST_REF"; label="Test"; other_ref="$PROD_REF"; vetoed_list=("${VETOED_REFS[@]}")
      envfile="${ETL_TEST_ENV_FILE:-$REPO_ROOT/.env.test.local}"
    fi
    for vetoed in "${vetoed_list[@]}"; do [[ "$PROJECT_REF" != "$vetoed" ]] || rb_die "ref vetado: $vetoed"; done
    export SUPABASE_URL="https://${PROJECT_REF}.supabase.co"
    # Claves PÚBLICAS (las que el front ya expone): se leen del .env del destino sin imprimirlas.
    [[ -f "$envfile" ]] || rb_die "falta $envfile (URL y anon key públicas de ${label})"
    # Un archivo de claves que nombra el ref del OTRO ambiente apunta a otro proyecto: en producción no se admite (en Test se conserva el comportamiento de siempre).
    if [[ "$ENV_NAME" == "production" ]] && grep -q "$other_ref" "$envfile"; then rb_die "el archivo de claves de producción contiene el ref de Test (${other_ref}): ¿es el .env de otro proyecto?"; fi
    SUPABASE_ANON_KEY="$(rb_read_public_key "$envfile")"
    [[ -n "$SUPABASE_ANON_KEY" ]] || rb_die "no se encontró la anon key pública en $envfile"
    rb_check_anon_key_ref
    if [[ "$ENV_NAME" == "production" ]]; then rb_verify_public_key "$SUPABASE_URL" "$SUPABASE_ANON_KEY"; fi
    export SUPABASE_ANON_KEY ETL_TARGET_ENV_FILE="$envfile"
    [[ "$ENV_NAME" == "test" ]] && export ETL_TEST_ENV_FILE="$envfile"
    # Credenciales fuertes: SOLO por prompt sin eco (o ya exportadas en esta misma sesión).
    echo "Credenciales de ${label}: se piden sin eco y no se guardan en ningún archivo." >&2
    rb_prompt_secret SUPABASE_DB_URL "Connection string de Postgres (Session pooler, puerto 5432)"
    rb_parse_db_url
    export DB_URL="$SUPABASE_DB_URL"
    if [[ "$RB_NEED_AUTH" == "1" ]]; then
      rb_scope_service_key
      rb_prompt_secret SUPABASE_SERVICE_ROLE_KEY "service_role key de ${label}"
      rb_check_key_ref "service_role key" "$SUPABASE_SERVICE_ROLE_KEY"
      if [[ "$ENV_NAME" == "production" ]]; then rb_verify_service_key "$SUPABASE_URL" "$SUPABASE_SERVICE_ROLE_KEY"; fi
      export ETL_SERVICE_KEY_TARGET="$PROJECT_REF"
    fi
  fi
  if [[ "$RB_NEED_AUTH" == "1" ]]; then
    rb_scope_admin_password
    rb_prompt_secret ADMIN_TEMP_PASSWORD "Contraseña temporal del administrador (≥ 12 caracteres)"
    [[ "${#ADMIN_TEMP_PASSWORD}" -ge 12 ]] || rb_die "ADMIN_TEMP_PASSWORD debe tener al menos 12 caracteres"
    export ETL_ADMIN_PASSWORD_TARGET="$PROJECT_REF"
  fi
  export SUPABASE_DB_URL="${SUPABASE_DB_URL:-}"
}

# Deriva PG* de la connection string sin imprimir nada y valida host/usuario/puerto contra el ref de Test.
rb_parse_db_url() {
  local exports
  exports="$(node -e '
    const u = new URL(process.env.SUPABASE_DB_URL); const q = (s) => "\x27" + String(s).replace(/\x27/g, "\x27\\\x27\x27") + "\x27";
    process.stdout.write(`export PGHOST=${q(u.hostname)} PGPORT=${q(u.port || 5432)} PGUSER=${q(decodeURIComponent(u.username))} PGPASSWORD=${q(decodeURIComponent(u.password))} PGDATABASE=${q(u.pathname.replace(/^\//, "") || "postgres")}`);
  ' 2>/dev/null)" || rb_die "SUPABASE_DB_URL no es una URL de conexión válida"
  eval "$exports"
  [[ "$SUPABASE_DB_URL" == *"$PROJECT_REF"* ]] || rb_die "la connection string no contiene el ref de ${ENV_NAME} ($PROJECT_REF): ¿otro proyecto?"
  [[ "$PGUSER" == "postgres.${PROJECT_REF}" ]] || rb_die "PGUSER debe ser postgres.${PROJECT_REF}"
  [[ "$PGHOST" =~ ^[a-z0-9-]+\.pooler\.supabase\.com$ ]] || rb_die "PGHOST debe ser el pooler (*.pooler.supabase.com)"
  [[ "$PGPORT" == "5432" ]] || rb_die "use el Session pooler (puerto 5432): el modo transacción (6543) no sostiene los locks ni la sesión de las consolas"
}

# Guarda de CÓDIGO de producción (revisión de Fable, 18/11/2026). El pre-vuelo (00) comprueba rama, árbol y comparación con la referencia, pero 10–50 se pueden ejecutar sueltos
# (run.sh --from 10, 10-reset.sh): sin esta guarda, el reset aplicaría las migraciones de cualquier rama o árbol sucio. Se ejecuta dentro de rb_confirm_window, es decir, en cada paso que
# escribe, ANTES de pedir la frase. Mismas reglas que el pre-vuelo: rama feat/ETL o la de referencia, árbol limpio, HEAD == origin/<rama> (tras un fetch) y scripts/etl + supabase/
# idénticos a origin/<referencia> (migraciones, reset-desde-cero.sh, verify-seed.sql, verify-auth-bootstrap.sh, seed y config).
rb_production_code_gate() {
  local base="${ETL_PRODUCTION_BASE_BRANCH:-main}" branch head remote dep
  [[ "$base" == "main" || "$base" == "development" ]] || rb_die "ETL_PRODUCTION_BASE_BRANCH debe ser main o development (valor actual: ${base})"
  git rev-parse --git-dir >/dev/null 2>&1 || rb_die "esto no es un repositorio git: no se puede verificar el código de producción"
  branch="$(git rev-parse --abbrev-ref HEAD)"
  [[ "$branch" == "feat/ETL" || "$branch" == "$base" ]] || rb_die "producción solo se ejecuta desde feat/ETL o ${base} (rama actual: ${branch})"
  git fetch -q origin "$branch" "$base" 2>/dev/null || rb_die "no se pudo actualizar origin/${branch} y origin/${base} (git fetch falló): no se puede verificar el código"
  [[ -z "$(git status --porcelain --untracked-files=no)" ]] || rb_die "hay archivos versionados con cambios sin commit: producción ejecuta un commit subido y con CI en verde"
  # git status --untracked-files=no y git diff ignoran lo que no está versionado: una migración nueva en supabase/migrations/ la aplicaría db reset --linked aunque no esté en la rama de referencia (review de Codex, PR #428).
  [[ -z "$(git ls-files --others --exclude-standard -- scripts/etl supabase)" ]] || rb_die "hay archivos sin versionar en scripts/etl o supabase/ (p. ej. una migración nueva): el reset los aplicaría y no están en la rama de referencia"
  head="$(git rev-parse HEAD)"; remote="$(git rev-parse --verify -q "origin/${branch}" || true)"
  [[ -n "$remote" && "$remote" == "$head" ]] || rb_die "HEAD ${head:0:8} no coincide con origin/${branch}: suba el commit y espere el CI"
  # Además del código, las dependencias con las que corre (fase1.mjs importa @supabase/supabase-js): package.json y package-lock.json (review de Codex, PR #428).
  for dep in scripts/etl supabase package.json package-lock.json; do
    git diff --quiet "origin/${base}" -- "$dep" || rb_die "${dep} difiere de origin/${base}: producción debe ejecutarse con el código de ${base} (¿falta el merge del PR?)"
  done
}

# Guardas de CÓDIGO compartidas: las usa el pre-vuelo (00) y, fuera de local, cada paso del ajuste contractual (60 a 85; E-22, revisión independiente P-03). Dejan RB_GUARD_FAIL=1 ante cualquier hallazgo.
# Rama de referencia de producción: la política del repositorio (docs/operations.md) dice «main is production; development reaching main is a separate, deliberate promotion step»,
# así que por defecto es main. Mientras main esté protegido y no se pueda promover desde development, el operador declara la EXCEPCIÓN de forma explícita con
# ETL_PRODUCTION_BASE_BRANCH=development (nunca implícita; se avisa siempre y debe estar aprobada por el responsable del repositorio). Cualquier otro valor se rechaza.
rb_repo_guards() {
  RB_GUARD_FAIL=0
  local branch head remote tracked_dirty
  PROD_BASE="${ETL_PRODUCTION_BASE_BRANCH:-main}"
  if [[ "$ENV_NAME" == "production" ]]; then
    [[ "$PROD_BASE" == "main" || "$PROD_BASE" == "development" ]] || { rb_warn "ETL_PRODUCTION_BASE_BRANCH debe ser main o development (valor actual: ${PROD_BASE})"; RB_GUARD_FAIL=1; }
    [[ "$PROD_BASE" == "main" ]] || rb_warn "EXCEPCIÓN DECLARADA: producción se compara con ${PROD_BASE} y no con main (docs/operations.md: main es producción). Debe estar aprobada por el responsable del repositorio."
  fi
  branch="$(git rev-parse --abbrev-ref HEAD)"
  # Local y Test corren desde feat/ETL. Producción admite además la rama de referencia (main por defecto). Cualquier otra rama se rechaza.
  if [[ "$branch" == "feat/ETL" || ( "$ENV_NAME" == "production" && "$branch" == "$PROD_BASE" ) ]]; then rb_pass "rama ${branch}"; else rb_warn "rama actual: $branch (se esperaba feat/ETL$( [[ "$ENV_NAME" == "production" ]] && printf ' o %s' "$PROD_BASE"))"; RB_GUARD_FAIL=1; fi
  # Las comparaciones con origin deben hacerse contra el estado ACTUAL del remoto: una referencia origin/<rama> vieja haría pasar el «HEAD == origin»
  # con código desactualizado (review de Codex, PR #428). Se actualiza antes de comparar; si no se puede, no se puede verificar y es un hallazgo.
  if [[ "$ENV_NAME" != "local" ]]; then
    if git fetch -q origin "$branch" 2>/dev/null; then rb_pass "origin/${branch} actualizado (git fetch)"; else rb_warn "no se pudo actualizar origin/${branch} (git fetch falló): no se puede verificar HEAD == origin"; RB_GUARD_FAIL=1; fi
    if [[ "$ENV_NAME" == "production" && "$branch" != "$PROD_BASE" ]]; then git fetch -q origin "$PROD_BASE" 2>/dev/null || { rb_warn "no se pudo actualizar origin/${PROD_BASE} (git fetch falló)"; RB_GUARD_FAIL=1; }; fi
  fi
  tracked_dirty="$(git status --porcelain --untracked-files=no | wc -l | tr -d ' ')"
  if [[ "$tracked_dirty" == "0" ]]; then rb_pass "sin cambios sin commit en archivos versionados"; else rb_warn "$tracked_dirty archivos versionados con cambios sin commit"; [[ "$ENV_NAME" != "local" ]] && RB_GUARD_FAIL=1; fi
  head="$(git rev-parse HEAD)"; remote="$(git rev-parse --verify -q "origin/${branch}" || true)"
  if [[ -n "$remote" && "$remote" == "$head" ]]; then rb_pass "HEAD ${head:0:8} == origin/${branch}"; else rb_warn "HEAD ${head:0:8} no coincide con origin/${branch} (${ENV_NAME} ejecuta un commit subido y con CI en verde)"; [[ "$ENV_NAME" != "local" ]] && RB_GUARD_FAIL=1; fi
  return 0
}
# Archivos nuevos sin versionar en scripts/etl o supabase/ (una migración o un helper nuevos que ninguna rama tiene): producción los rechaza en cada paso y el ajuste fuera de local también.
rb_untracked_code_guard() {
  RB_GUARD_FAIL=0
  local untracked_code
  untracked_code="$(git ls-files --others --exclude-standard -- scripts/etl supabase | wc -l | tr -d ' ')"
  if [[ "$untracked_code" == "0" ]]; then rb_pass "ningún archivo sin versionar en scripts/etl ni supabase/"; else rb_warn "$untracked_code archivos sin versionar en scripts/etl o supabase/: la guarda de producción los rechazaría"; RB_GUARD_FAIL=1; fi
  return 0
}
# Guarda de código de los pasos 60 a 85 (E-22): fuera de local exige lo mismo que el 00 (rama, árbol sin cambios, sin archivos nuevos sin versionar en scripts/etl y supabase, HEAD == origin/<rama>)
# ANTES de pedir credenciales o ventana. En local no hace nada (el ensayo local sigue como antes). La consola del ajuste repite la comprobación de «+sin-commit» al abrir el journal.
rb_ajuste_code_gate() {
  [[ "$ENV_NAME" == "local" ]] && return 0
  local failed=0
  rb_info "Guardas de código del ajuste en ${ENV_NAME} (las mismas del paso 00)"
  git rev-parse --git-dir >/dev/null 2>&1 || rb_die "esto no es un repositorio git: no se puede verificar el código del ajuste"
  rb_repo_guards; [[ "$RB_GUARD_FAIL" == "0" ]] || failed=1
  rb_untracked_code_guard; [[ "$RB_GUARD_FAIL" == "0" ]] || failed=1
  [[ "$failed" == "0" ]] || rb_die "guardas de código del ajuste con hallazgos: ${ENV_NAME} solo se opera desde la rama integrada, sin cambios sin commit, con HEAD == origin y sin archivos nuevos sin versionar (suba el commit y espere el CI)"
  rb_pass "código verificado para operar en ${ENV_NAME}"
}

# Evidencia técnica del pg_dump antes del reset de producción (que es irreversible): la ruta sale de ETL_PROD_DUMP o se pregunta; debe existir, no estar vacío, ser de las últimas 48 h
# y ser legible (pg_restore --list para formato custom/directory; cabecera de pg_dump para SQL plano). Se muestra el tamaño y el SHA-256 para el acta.
rb_require_prod_dump() {
  local dump="${ETL_PROD_DUMP:-}" size entries detail
  if [[ -z "$dump" ]]; then printf 'Ruta del pg_dump de PRODUCCIÓN hecho para esta corrida (pg_dump -Fc): ' >&2; read -r dump; fi
  [[ "$dump" == [A-Za-z]:* ]] && command -v cygpath >/dev/null 2>&1 && dump="$(cygpath -u "$dump")"
  [[ -e "$dump" ]] || rb_die "no existe el respaldo de producción: ${dump:-(vacío)}"
  if [[ -d "$dump" ]]; then size="$(du -sk "$dump" | cut -f1)"; size=$((size * 1024)); else size="$(wc -c < "$dump" | tr -d ' ')"; fi
  [[ "$size" -gt 1048576 ]] || rb_die "el respaldo pesa ${size} bytes (menos de 1 MB): no es un pg_dump de producción"
  [[ -n "$(find "$dump" -maxdepth 0 -mmin -2880 2>/dev/null)" ]] || rb_die "el respaldo tiene más de 48 horas: haga uno nuevo justo antes del reset"
  # pg_restore --list solo lee el índice del archivo (en un respaldo custom está al principio): un archivo truncado en los datos lo pasaría. Por eso, además, pg_restore LEE EL ARCHIVO ENTERO (-f -
  # hacia la nada): si falta una parte, termina con error. Un SQL plano no tiene índice: se acepta solo con la cabecera Y la marca final que pg_dump escribe al terminar (un volcado cortado no la tiene).
  if command -v pg_restore >/dev/null 2>&1 && entries="$(pg_restore --list "$dump" 2>/dev/null | grep -c '^[0-9]' || true)" && [[ "${entries:-0}" -ge 10 ]]; then
    pg_restore -f - "$dump" >/dev/null 2>&1 || rb_die "pg_restore no pudo leer el respaldo completo (¿truncado o dañado?): no se continúa"
    detail="${entries} entradas, archivo leído completo"
  elif [[ -f "$dump" ]] && head -c 4096 "$dump" | grep -q "PostgreSQL database dump"; then
    tail -c 8192 "$dump" | grep -q "PostgreSQL database dump complete" || rb_die "el SQL plano no termina con «PostgreSQL database dump complete»: el respaldo parece truncado, no se continúa"
    detail="SQL plano completo (cabecera y marca final)"
  else rb_die "el respaldo no es legible (ni pg_restore ni cabecera de pg_dump): no se continúa"; fi
  if [[ -f "$dump" ]]; then rb_pass "respaldo de producción: $(basename "$dump") · ${size} bytes · ${detail} · sha256 $(sha256sum "$dump" | cut -c1-16)…"; else rb_pass "respaldo de producción (directorio): $(basename "$dump") · ${size} bytes · ${detail}"; fi
}

# El reset y la recuperación vinculan la CLI al proyecto que tocan (supabase link) y nadie lo deshace: el siguiente «supabase db push --linked» desde este árbol iría a producción.
rb_linked_ref() {
  if [[ -f supabase/.temp/project-ref ]]; then tr -d '[:space:]' < supabase/.temp/project-ref
  elif [[ -f supabase/.temp/linked-project.json ]]; then sed -n 's/.*"ref"[[:space:]]*:[[:space:]]*"\([a-z0-9]*\)".*/\1/p' supabase/.temp/linked-project.json; fi
}
rb_restore_link() {   # rb_restore_link <ref vinculado antes, o vacío>; se usa en un trap EXIT: nunca debe cambiar el código de salida
  [[ "$DRY_RUN" == "1" ]] && return 0
  local prev="$1" now; now="$(rb_linked_ref || true)"
  [[ "$now" != "$prev" ]] || return 0
  if [[ -n "$prev" ]]; then
    if supabase link --project-ref "$prev" >/dev/null 2>&1; then rb_pass "vínculo de la CLI restaurado a ${prev}"; else rb_warn "no se pudo restaurar el vínculo de la CLI a ${prev}: ejecute «supabase link --project-ref ${prev}» (o «supabase unlink») antes de cualquier otro comando --linked"; fi
  else
    if supabase unlink >/dev/null 2>&1; then rb_pass "vínculo de la CLI retirado (no había uno antes)"; else rb_warn "no se pudo retirar el vínculo de la CLI: ejecute «supabase unlink» antes de cualquier otro comando --linked"; fi
  fi
  return 0
}

# Declaraciones de ventana: fuera de local las hace Marcelo, escribiendo la frase. Lo que no sea local NUNCA retorna sin pedirla
# (se pregunta `local`, no `test`: un destino nuevo falla cerrado, no abierto).
#   test        VENTANA <ref>
#   production  PRODUCCION <ref> <AAAA-MM-DD> <run-id>   (el ref completo, la fecha de hoy y la corrida: no se puede copiar de otro día ni de otra corrida)
rb_confirm_window() {
  [[ "$ENV_NAME" == "local" ]] && return 0
  if [[ "$ENV_NAME" == "production" ]]; then
    rb_production_code_gate
    local today; today="$(date +%F)"
    rb_confirm "PRODUCCION ${PROJECT_REF} ${today} ${RUN_ID}" "PRODUCCIÓN (${PROJECT_REF}): ventana exclusiva (nadie más escribe), registro público cerrado, MAIL_ENABLED=false, crones notif-% pausados y pg_dump del destino hecho y verificado."
    export ETL_PRODUCTION_ENABLE="${PROJECT_REF}|${RUN_ID}|${today}"
  else
    rb_confirm "VENTANA ${PROJECT_REF}" "Ventana exclusiva en Test (nadie más escribe), registro público cerrado, MAIL_ENABLED=false y respaldo de Test restaurable confirmados."
  fi
  export ETL_F1_SIGNUP_CLOSED=1 ETL_F1_WINDOW_CONFIRMED="$PROJECT_REF" ETL_F2_WINDOW_CONFIRMED="$PROJECT_REF" ETL_F3_WINDOW_CONFIRMED="$PROJECT_REF"
}

# --- Configuraciones privadas (ignoradas por Git: scripts/etl/*.config.json) ---------------------
# Se generan desde las configuraciones locales de ensayo (que traen las rutas privadas de los CSV).
# F3 se genera más tarde (necesita el actor técnico, que existe solo tras F1).
rb_config_path() { printf '%s/scripts/etl/fase%s.%s-%s.config.json' "$REPO_ROOT" "$1" "$ENV_NAME" "$RUN_ID"; }

# --- Manifiesto del snapshot (scripts/etl/snapshots/<base>.json) -------------------------------
# Las cifras y fechas que dependen del respaldo legacy (corte de bajas, activas/inactivas, conteos de F3, fecha límite) salen del manifiesto
# del snapshot de la configuración base, no de constantes del runbook. rb_manifest <ruta.con.puntos> imprime el valor; null/ausente → vacío.
# rb_manifest_required exige un valor fuera de local (un control sin declarar bloquea en Test y producción).
rb_manifest_in() {   # rb_manifest_in <configuración base> <ruta.con.puntos>
  BASE="$1" KEYPATH="$2" node -e '
    const fs = require("fs"); const e = process.env;
    const snapshot = JSON.parse(fs.readFileSync(e.BASE, "utf8")).snapshot;
    if (!/^[A-Za-z0-9_]+$/.test(snapshot ?? "")) { console.error("snapshot inválido en la configuración base"); process.exit(1); }
    let value = JSON.parse(fs.readFileSync("scripts/etl/snapshots/" + snapshot + ".json", "utf8"));
    for (const part of e.KEYPATH.split(".")) value = value?.[part];
    process.stdout.write(value === null || value === undefined ? "" : (typeof value === "object" ? JSON.stringify(value) : String(value)));
  ' || rb_die "no se pudo leer $2 del manifiesto del snapshot (¿existe scripts/etl/snapshots/<base>.json?)"
}
rb_manifest() { rb_manifest_in "${BASE_F2_CONFIG:-scripts/etl/fase2.local.config.json}" "$1"; }
# Del snapshot de la configuración base de F3, que puede ser OTRO que el de F2 (en producción F2 usa …_d41 y F3 …_d41_legacy_total_v2): lo que declara solo el manifiesto de F3 se lee de aquí.
rb_manifest_f3() { rb_manifest_in "${BASE_F3_CONFIG:-scripts/etl/fase3.local.config.json}" "$1"; }
rb_manifest_required() { local v; v="$(rb_manifest "$1")"; [[ -n "$v" || "$ENV_NAME" == "local" ]] || rb_die "el manifiesto no declara $1 (obligatorio fuera de local)"; printf '%s' "$v"; }

rb_write_config() {
  local phase="$1" out; out="$(rb_config_path "$phase")"
  if [[ "$ENV_NAME" == "production" && ( "$phase" == "2" || "$phase" == "3" ) ]]; then
    local want base_file got
    if [[ "$phase" == "2" ]]; then want="$PROD_SNAPSHOT_F2"; base_file="${BASE_F2_CONFIG:-scripts/etl/fase2.local.config.json}"; else want="$PROD_SNAPSHOT_F3"; base_file="${BASE_F3_CONFIG:-scripts/etl/fase3.local.config.json}"; fi
    got="$(CFG="$base_file" node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.env.CFG, "utf8")).snapshot ?? ""))' 2>/dev/null || true)"
    [[ "$got" == "$want" ]] || rb_die "producción solo se carga con el snapshot ${want} en F${phase} (la configuración base declara «${got:-ninguno}»): revise BASE_F${phase}_CONFIG"
  fi
  BASE_F1="${BASE_F1_CONFIG:-scripts/etl/fase1.local.config.json}" BASE_F2="${BASE_F2_CONFIG:-scripts/etl/fase2.local.config.json}" BASE_F3="${BASE_F3_CONFIG:-scripts/etl/fase3.local.config.json}" \
  PHASE="$phase" OUT="$out" ENVN="$ENV_NAME" REF="$PROJECT_REF" URL="$SUPABASE_URL" RID="$RUN_ID" F2STATE="$ETL_F2_STATE_DIR" TECH_ADMIN="${TECH_ADMIN_ID:-}" node -e '
    const fs = require("fs"); const e = process.env;
    const base = JSON.parse(fs.readFileSync(e["BASE_F" + e.PHASE], "utf8"));
    base.environment = e.ENVN; base.expectedProjectRef = e.REF; base.supabaseUrl = e.URL; base.installationId = `f${e.PHASE}-${e.ENVN}-${e.RID}`;
    if (e.ENVN !== "local") delete base.expectations;                 // en Test las cifras esperadas no se pueden alterar
    if (e.PHASE === "3") { if (!/^[0-9a-f-]{36}$/i.test(e.TECH_ADMIN)) { console.error("actor técnico no resuelto"); process.exit(1); } base.technicalAdminId = e.TECH_ADMIN; base.f2StateDir = e.F2STATE; }
    fs.writeFileSync(e.OUT, JSON.stringify(base, null, 2) + "\n", "utf8");
  ' || rb_die "no se pudo generar $out (¿existe la configuración base local de la fase $phase?)"
  rb_pass "configuración F${phase} privada: $(basename "$out")"
}

# --- Ejecución de consolas y SQL --------------------------------------------------------------
# rb_etl <fase> <comando> [args…]  → node scripts/etl/faseN.mjs <comando> --config <privada> …  (con registro en logs/)
rb_etl() {
  local phase="$1" cmd="$2"; shift 2
  local log="$LOG_DIR/f${phase}-${cmd}-$(date +%Y%m%d-%H%M%S).log" code=0
  rb_info "fase${phase} ${cmd} $*"
  set +e
  node "scripts/etl/fase${phase}.mjs" "$cmd" --config "$(rb_config_path "$phase")" "$@" 2>&1 | tee "$log"
  code="${PIPESTATUS[0]}"
  set -e
  case "$code" in
    0) rb_pass "fase${phase} ${cmd}" ;;
    2) rb_die "fase${phase} ${cmd}: BLOQUEADO (exit 2). Revise ${log}; no se reintenta a ciegas." ;;
    3) rb_die "fase${phase} ${cmd}: RECONCILIACION_REQUERIDA (exit 3). Revise ${log} y use reconcile; nada se escribe sin resolver." ;;
    *) rb_die "fase${phase} ${cmd}: error (exit ${code}). Revise ${log}." ;;
  esac
}
rb_etl_mut() { if [[ "$DRY_RUN" == "1" ]]; then rb_info "DRY-RUN fase$1 $2 ${*:3}"; else rb_etl "$@"; fi; }

# --- Ajuste contractual de las 71 OT de Pelaez (pasos 60–85; bugs/plan_pagos/plan_v2.md §4) -----------
# La consola es scripts/etl/ajuste-contractual.mjs; su estado privado vive en ${STATE_BASE_POSIX}/ajuste (journal.json, antes.json, <lote>/…) y es de ESTA instalación (env + run-id).
# Códigos de salida de la consola: 0 ok · 2 BLOQUEADO/CONFIG · 3 RECONCILIACION_REQUERIDA o SQL_INCIERTO (COMMIT con respuesta perdida) · 1 otro error.
RB_AJUSTE_SEQ=0
RB_AJUSTE_LOG=""
rb_ajuste_dir() { printf '%s/ajuste' "$STATE_BASE_POSIX"; }

# Ejecuta una orden de la consola con registro en logs/ y DEVUELVE su código de salida sin abortar (el llamador decide: p. ej. el COMMIT con respuesta perdida no se reintenta).
rb_ajuste_run() {   # rb_ajuste_run <comando> [args…]
  local cmd="$1" code=0; shift
  RB_AJUSTE_SEQ=$((RB_AJUSTE_SEQ + 1))
  RB_AJUSTE_LOG="$LOG_DIR/ajuste-${cmd}-$(date +%Y%m%d-%H%M%S)-${RB_AJUSTE_SEQ}.log"
  rb_info "ajuste ${cmd} $*"
  set +e
  node scripts/etl/ajuste-contractual.mjs "$cmd" "$@" 2>&1 | tee "$RB_AJUSTE_LOG"
  code="${PIPESTATUS[0]}"
  set -e
  return "$code"
}
rb_ajuste_fail() {   # rb_ajuste_fail <comando> <código>: mismo mapeo de códigos que rb_etl
  case "$2" in
    2) rb_die "ajuste $1: BLOQUEADO (exit 2). Revise ${RB_AJUSTE_LOG}; no se reintenta a ciegas." ;;
    3) rb_die "ajuste $1: RECONCILIACION_REQUERIDA (exit 3). Revise ${RB_AJUSTE_LOG} y use reconcile; nada se escribe sin resolver." ;;
    *) rb_die "ajuste $1: error (exit $2). Revise ${RB_AJUSTE_LOG}." ;;
  esac
}
rb_ajuste() {   # rb_ajuste <comando> [args…]: aborta con rb_die si la consola no sale con 0
  local code=0
  rb_ajuste_run "$@" || code=$?
  [[ "$code" == "0" ]] || rb_ajuste_fail "$1" "$code"
  rb_pass "ajuste $1"
}
# Con --dry-run solo muestra la orden: toda orden de la consola escribe estado privado (journal, antes.json, cierre.json) y las de lote, además, la base.
rb_ajuste_mut() { if [[ "$DRY_RUN" == "1" ]]; then rb_info "DRY-RUN ajuste $*"; else rb_ajuste "$@"; fi; }

# Lectura del journal del ajuste con node (nunca con grep). La expresión recibe `j` (el journal) y `lot` (el lote, si se pasó).
rb_ajuste_mark() {   # rb_ajuste_mark <lote|""> '<expresión>' → 0 si es verdadera, 1 si es falsa o aún no hay journal
  local file rc=0; file="$(rb_ajuste_dir)/journal.json"
  [[ -f "$file" ]] || return 1
  JOURNAL="$(rb_win_path "$file")" LOT="$1" EXPR="$2" node -e '
    let ok = false;
    try { const j = JSON.parse(require("fs").readFileSync(process.env.JOURNAL, "utf8")); ok = Boolean(new Function("j", "lot", "return Boolean(" + process.env.EXPR + ")")(j, process.env.LOT)); }
    catch (error) { console.error("journal del ajuste ilegible: " + error.message); process.exit(2); }
    process.exitCode = ok ? 0 : 1;' || rc=$?
  case "$rc" in 0) return 0 ;; 1) return 1 ;; *) rb_die "no se pudo leer el journal del ajuste (${file})" ;; esac
}
rb_ajuste_j() {   # rb_ajuste_j <lote|""> '<expresión>' → imprime el valor (vacío si no hay journal o es null)
  local file; file="$(rb_ajuste_dir)/journal.json"
  [[ -f "$file" ]] || return 0
  JOURNAL="$(rb_win_path "$file")" LOT="$1" EXPR="$2" node -e '
    const j = JSON.parse(require("fs").readFileSync(process.env.JOURNAL, "utf8"));
    const v = new Function("j", "lot", "return (" + process.env.EXPR + ")")(j, process.env.LOT);
    process.stdout.write(v === undefined || v === null ? "" : (typeof v === "object" ? JSON.stringify(v) : String(v)));' || rb_die "no se pudo leer el journal del ajuste (${file})"
}
# L9 con la consola del ajuste: rb_ajuste_l9_diff <línea base legacy> <huella del destino> <strict|declared>. «strict» (paso 60, E-21): el destino debe ser IDÉNTICO a la línea base
# (sin cambios permitidos). «declared» (paso 85): solo pueden cambiar las 71 OT declaradas. La misma consola y los mismos códigos de salida en los dos pasos.
#   «contractual» (paso 85 en Test y producción, E-25/E-33): la huella de ESTA instalación debe ser IDÉNTICA a la referencia contractual (post-ajuste) que Marcelo aprobó al cierre del local; mismo --strict.
rb_ajuste_l9_diff() {
  local legacy="$1" now="$2" mode="$3" code=0 flag=""
  [[ "$mode" == "strict" ]] && flag="--strict"
  [[ "$mode" == "contractual" ]] && flag="--strict"
  # E-51: fuera de local se toleran SOLO períodos nuevos (inicios de sesión) y el correo pending `engagement.staffing.changed` de las asignaciones (paso 55); en local todo sigue estricto.
  [[ "$ENV_NAME" != "local" ]] && flag="$flag --allow-drift"
  rb_ajuste_run fingerprint-diff --a "$(rb_win_path "$legacy")" --b "$(rb_win_path "$now")" $flag || code=$?
  if [[ "$mode" == "contractual" ]]; then
    case "$code" in
      0) rb_pass "L9: la huella de esta instalación es idéntica a la referencia contractual aprobada ($(basename "$legacy"))" ;;
      4) rb_die "L9: la referencia contractual INCOMPATIBLE ($(basename "$legacy")): es de otra versión de los datos o no declara su snapshot. No se compara ni se omite; la referencia no se modifica" ;;
      2) rb_die "L9: la huella de esta instalación NO coincide con la referencia contractual aprobada ($(basename "$legacy")): el ajuste no dejó el mismo resultado que el ensayo local aprobado. Averigüe cada diferencia antes de dar por cerrado el ajuste. Revise ${RB_AJUSTE_LOG}" ;;
      *) rb_ajuste_fail fingerprint-diff "$code" ;;
    esac
    return 0
  fi
  case "$code" in
    0) if [[ "$mode" == "strict" ]]; then rb_pass "L9: el destino es idéntico a la línea base legacy (no cambió desde la carga)"; else rb_pass "L9: la huella contractual solo difiere de la legacy en las 71 OT declaradas"; fi ;;
    4) rb_die "L9: línea base legacy INCOMPATIBLE ($(basename "$legacy")): es de otra versión de los datos o no declara su snapshot. No se compara ni se omite; la línea base no se modifica" ;;
    2) if [[ "$mode" == "strict" ]]; then rb_die "L9: el destino CAMBIÓ desde la carga (su huella difiere de la línea base legacy $(basename "$legacy")): no se toma la preimagen. Averigüe qué cambió (una edición, un usuario o una recarga) y resuélvalo antes de continuar. Revise ${RB_AJUSTE_LOG}"; else rb_die "L9: la huella contractual difiere de la legacy fuera de las 71 OT declaradas: cada diferencia se explica o se corrige, no se acepta. Revise ${RB_AJUSTE_LOG}"; fi ;;
    *) rb_ajuste_fail fingerprint-diff "$code" ;;
  esac
}
rb_operator() { local who="${USERNAME:-${USER:-}}"; [[ -n "$who" ]] || who="$(id -un 2>/dev/null || true)"; printf '%s' "${who:-operador}"; }

# Lotes por nivel de criticidad (E-19), en orden creciente: A (niveles 0 y 1), B2, B3 y B4. Un lote sin OT (hoy el A) no se aplica.
RB_AJUSTE_LOT_LETTERS=(A B2 B3 B4)
# Argumentos de los pasos 65/70/75/80: --lot A|B2|B3|B4|all (por defecto all = A, B2, B3 y B4 en ese orden), --stop-after rollback (ensayo) y --resolve (decide un COMMIT incierto de UN lote).
rb_ajuste_phase_args() {
  AJ_LOT="all"; AJ_STOP_AFTER=""; AJ_RESOLVE=0; AJ_STOP=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --lot) [[ $# -ge 2 ]] || rb_die "--lot exige A, B2, B3, B4 o all"; AJ_LOT="$2"; shift 2 ;;
      --stop-after) [[ $# -ge 2 ]] || rb_die "--stop-after exige rollback"; AJ_STOP_AFTER="$2"; shift 2 ;;
      --resolve) AJ_RESOLVE=1; shift ;;
      *) rb_die "argumento desconocido: $1" ;;
    esac
  done
  [[ "$AJ_LOT" == "A" || "$AJ_LOT" == "B2" || "$AJ_LOT" == "B3" || "$AJ_LOT" == "B4" || "$AJ_LOT" == "all" ]] || rb_die "--lot debe ser A, B2, B3, B4 o all (valor: ${AJ_LOT})"
  [[ -z "$AJ_STOP_AFTER" || "$AJ_STOP_AFTER" == "rollback" ]] || rb_die "--stop-after solo admite rollback (valor: ${AJ_STOP_AFTER})"
  [[ "$AJ_RESOLVE" == "0" || ( "$AJ_LOT" != "all" && -z "$AJ_STOP_AFTER" ) ]] || rb_die "--resolve exige --lot A, B2, B3 o B4 (un solo lote) y no se combina con --stop-after"
}

# Un lote <fase>-<A|B2|B3|B4>: aprobación → SQL → ROLLBACK → COMMIT (la consola concilia al terminar) → repetición sin cambios. Reanudable por las marcas del journal; cualquier fallo detiene la fase.
rb_ajuste_lot() {   # rb_ajuste_lot <lote>
  local lot="$1" dir sha sqlsha rc=0
  dir="$(rb_ajuste_dir)/$lot"
  rb_info "lote ${lot}"
  if [[ "$DRY_RUN" == "1" ]]; then
    rb_ajuste_mut accept --lot "$lot" --by "$(rb_operator)"
    rb_ajuste_mut sql --lot "$lot"
    rb_ajuste_mut apply --lot "$lot" --mode rollback
    if [[ "$AJ_STOP_AFTER" == "rollback" ]]; then AJ_STOP=1; return 0; fi
    rb_ajuste_mut apply --lot "$lot" --mode commit
    rb_ajuste_mut apply --lot "$lot" --mode repeat
    return 0
  fi
  if rb_ajuste_mark "$lot" 'j.lots?.[lot]?.steps?.repeticion_sin_cambios'; then rb_pass "lote ${lot} ya cerrado, se omite"; return 0; fi
  if rb_ajuste_mark "$lot" 'j.lots?.[lot]?.commitIntent && !j.lots?.[lot]?.steps?.commit'; then
    rb_die "el lote ${lot} tiene un COMMIT sin resolver (intención escrita sin confirmación): no se reintenta. Decida con --lot ${lot##*-} --resolve en este mismo paso (equivale a «reconcile --lot ${lot} --resolve»: todo aplicado, nada aplicado o mezcla)"
  fi

  # Un lote SIN filas (ninguna OT de ese nivel) no se aplica ni pide aprobación: la consola lo dejó verificado al generar el esperado.
  if rb_ajuste_mark "$lot" 'j.lots?.[lot]?.noRows === true && j.expected?.lots?.[lot]?.rows === 0'; then rb_pass "lote ${lot} sin filas (ninguna OT de ese nivel): no se aplica"; return 0; fi

  # 1. Aprobación del esperado.csv: la frase liga la aprobación de Marcelo al SHA exacto del archivo que revisó.
  [[ -f "$dir/esperado.csv" ]] || rb_die "falta ${lot}/esperado.csv: ejecute antes el paso 60 (expected)"
  sha="$(sha256sum "$dir/esperado.csv" | cut -d' ' -f1)"
  if rb_ajuste_mark "$lot" "j.lots?.[lot]?.approval?.csvSha256 === '${sha}'"; then
    rb_pass "lote ${lot} ya aprobado (esperado.csv ${sha:0:12}…)"
  else
    rb_info "$(rb_ajuste_j "$lot" '(l => l ? l.ots + " OT, " + l.rows + " filas, " + l.writes + " escrituras" : "sin datos del paso 60")(j.expected?.lots?.[lot])')"
    rb_confirm "APRUEBO ${lot} ${sha:0:12}" "Aprobación del esperado.csv del lote ${lot} (sha256 ${sha}): revisó $(rb_win_path "$dir/esperado.csv") y el resumen del paso 60."
    rb_ajuste accept --lot "$lot" --by "$(rb_operator)"
  fi
  # Un lote vacío (sin escrituras) queda verificado. Falla cerrado si la marca «empty» contradice al esperado vigente (no se omite un lote con escrituras).
  if rb_ajuste_mark "$lot" 'j.lots?.[lot]?.empty === true && (j.expected?.lots?.[lot]?.writes ?? 0) > 0'; then
    rb_die "inconsistencia del journal: el lote ${lot} figura como vacío pero el esperado vigente trae escrituras: no se omite; revise journal.json y regenere con «expected --replace-frozen» solo con orden de Marcelo"
  fi
  if rb_ajuste_mark "$lot" 'j.lots?.[lot]?.empty === true'; then rb_pass "lote ${lot} vacío: verificado, sin SQL ni escrituras"; return 0; fi

  # 2. SQL determinista y ensayo con ROLLBACK (la consola exige los lotes anteriores cerrados y el preflight en verde).
  if ! rb_ajuste_mark "$lot" 'j.lots?.[lot]?.steps?.commit'; then
    if ! rb_ajuste_mark "$lot" 'j.lots?.[lot]?.steps?.sql_generado'; then rb_ajuste sql --lot "$lot"; fi
    if rb_ajuste_mark "$lot" 'j.lots?.[lot]?.empty === true'; then rb_pass "lote ${lot} vacío: verificado, sin SQL ni escrituras"; return 0; fi
    [[ -f "$dir/ajuste.sql" ]] || rb_die "falta ${lot}/ajuste.sql: ejecute sql --lot ${lot}"
    sqlsha="$(sha256sum "$dir/ajuste.sql" | cut -d' ' -f1)"
    if rb_ajuste_mark "$lot" 'j.lots?.[lot]?.steps?.rollback_conciliado?.sqlSha256 && j.lots[lot].steps.rollback_conciliado.sqlSha256 === j.lots[lot].sql?.sha256'; then
      rb_pass "el ensayo con ROLLBACK de ${lot} ya está conciliado con este SQL (${dir}/rollback.json)"
    else
      rb_ajuste apply --lot "$lot" --mode rollback
    fi
    if [[ "$AJ_STOP_AFTER" == "rollback" ]]; then rb_pass "ensayo de ${lot} terminado en ROLLBACK (--stop-after rollback): no se aplicó nada"; AJ_STOP=1; return 0; fi

    # 3. COMMIT: la frase liga la orden al SHA exacto del SQL que se ensayó. Una respuesta perdida NO se reintenta.
    rb_confirm "COMMIT ${lot} ${sqlsha:0:12}" "Aplicación (COMMIT) del lote ${lot} sobre ${ENV_NAME} (${PROJECT_REF}): ajuste.sql sha256 ${sqlsha}, el mismo del ensayo con ROLLBACK de arriba."
    rb_ajuste_run apply --lot "$lot" --mode commit || rc=$?
    case "$rc" in
      0) rb_pass "ajuste apply ${lot} commit (relectura conciliada por la consola)" ;;
      3) rb_die "lote ${lot}: el COMMIT quedó INCIERTO o la relectura no concilia (exit 3). NO se reintenta. Decida con --lot ${lot##*-} --resolve en este mismo paso (equivale a «reconcile --lot ${lot} --resolve»). Revise ${RB_AJUSTE_LOG}" ;;
      *) rb_ajuste_fail "apply ${lot} commit" "$rc" ;;
    esac
  fi

  # 4. Relectura conciliada (si el COMMIT se hizo en una corrida anterior) y repetición sin cambios.
  if ! rb_ajuste_mark "$lot" 'j.lots?.[lot]?.steps?.relectura_conciliada'; then rb_ajuste reconcile --lot "$lot"; fi
  if ! rb_ajuste_mark "$lot" 'j.lots?.[lot]?.steps?.repeticion_sin_cambios'; then rb_ajuste apply --lot "$lot" --mode repeat; fi
  rb_pass "lote ${lot} cerrado (commit, relectura conciliada y repetición sin cambios)"
}

rb_ajuste_phase() {   # rb_ajuste_phase <65|70|75|80>: usa AJ_LOT, AJ_STOP_AFTER y AJ_RESOLVE de rb_ajuste_phase_args
  local phase="$1" aj lots=() l
  aj="$(rb_ajuste_dir)"
  if [[ "$AJ_LOT" == "all" ]]; then lots=("${RB_AJUSTE_LOT_LETTERS[@]}"); else lots=("$AJ_LOT"); fi
  if [[ "$DRY_RUN" != "1" ]]; then
    [[ -f "$aj/journal.json" ]] || rb_die "no existe el journal del ajuste (${aj}): ejecute antes el paso 60"
    # El candado de la consola (journal.lock) es de UN aplicador a la vez; el runbook no lo ignora ni lo retira: si ningún proceso sigue en curso, decide la persona.
    [[ ! -e "$aj/journal.lock" ]] || rb_die "hay otro aplicador del ajuste en curso o uno terminó mal ($(tr -d '\r\n' < "$aj/journal.lock")): no se inicia otro. Si ningún proceso sigue activo, revise el estado y retire ${aj}/journal.lock a mano"
  fi
  if [[ "$AJ_RESOLVE" == "1" ]]; then rb_ajuste_mut reconcile --lot "${phase}-${lots[0]}" --resolve; return 0; fi
  for l in "${lots[@]}"; do
    rb_ajuste_lot "${phase}-${l}"
    if [[ "$AJ_STOP" != "0" ]]; then break; fi
  done
  rb_pass "paso ${phase} del ajuste: lote(s) ${lots[*]} procesado(s)"
}

rb_psql() { psql -X -At -v ON_ERROR_STOP=1 "$@"; }
rb_scalar() { rb_psql -c "$1"; }

# R403-02: precondición de solo lectura para F2/F3 (también al reanudar con `--from` o al ejecutar el paso suelto): ningún cron
# `notif-%` activo. La pausa la hace 15-crones.sh; esto solo verifica y NO modifica nada. En local sin pg_cron o sin crones definidos
# avisa (no hay nada que pausar); en Test, su ausencia bloquea (igual que el paso 15).
rb_require_crons_paused() {
  local has_cron total active
  has_cron="$(rb_scalar "select count(*) from pg_extension where extname = 'pg_cron'")"
  if [[ "$has_cron" == "0" ]]; then
    [[ "$ENV_NAME" == "local" ]] || rb_die "pg_cron no está instalado en ${ENV_NAME}: no se puede verificar la pausa de los crones notif-%"
    rb_warn "pg_cron no está instalado en local: no hay crones notif-% que verificar"; return 0
  fi
  total="$(rb_scalar "select count(*) from cron.job where jobname like 'notif-%'")"
  active="$(rb_scalar "select count(*) from cron.job where jobname like 'notif-%' and active")"
  [[ "$total" =~ ^[0-9]+$ && "$active" =~ ^[0-9]+$ ]] || rb_die "no se pudo leer el estado de los crones notif-%"
  if [[ "$total" -eq 0 ]]; then
    [[ "$ENV_NAME" == "local" ]] || rb_die "no hay crones notif-% en ${ENV_NAME}: ¿se aplicaron las migraciones de notificaciones?"
    rb_warn "no hay crones notif-% definidos en local"; return 0
  fi
  [[ "$active" -eq 0 ]] || rb_die "quedan ${active} crones notif-% activos: ejecute el paso 15 (15-crones.sh) antes de cargar F2/F3"
  rb_pass "los ${total} crones notif-% están pausados en ${ENV_NAME}"
}

# Conteos tabla por tabla (solo lectura) para un destino cuyo esquema todavía NO es el de development: antes del reset de producción faltan tablas
# (p. ej. public.client_contacts) y la consulta única de rb_counts aborta. Aquí cada tabla se comprueba con to_regclass y, si no existe, se informa.
rb_counts_each() {
  local spec label tbl exists n
  for spec in clientes:public.clients contactos:public.client_contacts staff:public.staff auth.users:auth.users encargos:public.engagements matrices:public.activity_worksheets ordenes_trabajo:public.work_orders planes_pago:public.wo_payment_plan cuotas:public.wo_payment_installments gastos_presupuestados:public.wo_expense_budget time_entries:public.time_entries periodos:public.timesheet_periods aprobaciones_linea:public.timesheet_line_approvals correos_en_cola:public.notification_emails; do
    label="${spec%%:*}"; tbl="${spec#*:}"
    exists="$(rb_scalar "select to_regclass('${tbl}') is not null")"
    if [[ "$exists" == "t" ]]; then n="$(rb_scalar "select count(*) from ${tbl}")"; else n="(la tabla no existe)"; fi
    printf '%s | %s\n' "$label" "$n" >&2
  done
}

# Resumen de conteos sin datos personales.
rb_counts() {
  rb_psql -F ' | ' -c "select 'clientes', count(*) from public.clients union all select 'contactos', count(*) from public.client_contacts union all select 'staff', count(*) from public.staff union all select 'auth.users', count(*) from auth.users union all select 'encargos', count(*) from public.engagements union all select 'matrices', count(*) from public.activity_worksheets union all select 'ordenes_trabajo', count(*) from public.work_orders union all select 'planes_pago', count(*) from public.wo_payment_plan union all select 'cuotas', count(*) from public.wo_payment_installments union all select 'gastos_presupuestados', count(*) from public.wo_expense_budget union all select 'time_entries', count(*) from public.time_entries union all select 'periodos', count(*) from public.timesheet_periods union all select 'aprobaciones_linea', count(*) from public.timesheet_line_approvals union all select 'correos_pendientes', count(*) from public.notification_emails where status in ('pending','sending') union all select 'correos_enviados', count(*) from public.notification_emails where status='sent'" >&2
}

rb_init_banner() { rb_info "destino: ${ENV_NAME} (${PROJECT_REF}) · corrida ${RUN_ID} · estado en ${STATE_BASE_POSIX}"; [[ "$DRY_RUN" == "1" ]] && rb_warn "DRY-RUN: no se escribe nada" || true; }
rb_init() { rb_parse_args "$@"; rb_setup_env; rb_init_banner; }
# Inicio de los pasos 60 a 85: las guardas de código (fuera de local) van ANTES de preparar el destino, para no pedir credenciales a un código que no se puede operar.
rb_init_ajuste() { rb_parse_args "$@"; rb_ajuste_code_gate; rb_setup_env; rb_init_banner; }
