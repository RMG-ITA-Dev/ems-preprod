# Runbook ETL F1 → F3 (Test y ensayo local)

**Administrativos sin OT, decisión vigente 16/11/2026:** los 107 ya aprobados en legacy se importan aprobados, sin OT y sin fabricar firma/fecha EMS; sus líneas de horas conservan aprobación por el responsable asignado. Nuevos encargos EMS sin OT siguen requiriendo aprobación del encargo. Se agrega L1c y L9 v2; con D41 + `legacy-agreed-total-v1` son 31 controles, y **32 desde el 18/11/2026** con L1d (conteo de las administrativas por práctica/función, que ahora salen del CSV). `lt01` y su sello se conservan. Preflight exige esquema actualizado; los issues paralelos de responsables aún deben integrarse antes de declarar ejecutable F3. Detalles, pruebas y comandos pendientes: [administrativos-sin-ot.md](administrativos-sin-ot.md). Los apartados históricos de abajo que presuponen aprobación automática sin procedencia o hablan de 28 controles no describen este contrato nuevo.

**Actualización de roles 16/11/2026:** Karina Linares (`legacy:13`) se prepara con `secretariat_head` (Jefe de secretaría), espejo `manager`, sin cambiar categoría Gerente ni práctica/sociedad/programabilidad. Nueva base F2 privada: `scripts/etl/fase2.local-v5-secretaria.config.json`; entradas: `bugs/ETL/carga/fase4/inputs-v3-d41-secretaria.sha256`. F3 mantiene `scripts/etl/fase3.local-v6-total-legacy.config.json`. Usar un run-id nuevo; no reanudar `lt01`, no sobrescribir su L9 ni esperar la misma huella de personal. No se ejecutó ninguna carga con este rol. Los issues aplazados y la incompatibilidad técnica de las restricciones nuevas están detallados en `bugs/ETL/carga/fase4/decisiones_20261116.md`.

**Vigencia:** la decisión financiera del 15/11/2026 al final de este documento sustituye las decisiones anteriores sobre el total migrado y sus tolerancias. Los apartados anteriores se conservan como historial de los contratos previos.

**Paridad monetaria:** la revisión detectó 62 cuotas pendientes de 50 OT afectadas antes de la corrección (42 por redondeo previo del total, 5 por redondeo individual y 15 por residuo; otras 9 compensaban efectos). Cuatro pertenecen a planes con facturadas; las 27 facturadas conservaban su importe. La corrección comparte la aritmética de centavos entre pantalla y ETL, redondea el total hacia arriba, asigna el residuo a una pendiente y conserva los importes no pendientes. La apertura conserva importes guardados. Si una cuota congelada no coincide con su porcentaje del nuevo total, el recálculo se bloquea: no se traslada una diferencia histórica al residuo. La simulación sobre los 155 totales y 414 cuotas coincide con el ETL; requiere validación en un ensayo completo antes de su aceptación.

Las 80 OT BOB fuera de BOB 1 presentan discrepancia entre los totales originales BOB y USD × TC; 65 también difieren entre el total USD y la fórmula con gastos. Las 29 USD difieren entre su total original y esa fórmula. En los 109 casos pendientes no hay aporte del redondeo de conversiones de presupuesto y gastos; el redondeo final del ETL afecta 88. Son componentes aritméticos, no prueba de la causa interna legacy ni aceptación. Se necesita revisión de fuente y decisión para las excepciones, sin tolerancia USD inventada.

**Corrección de paridad, revisión adicional (13/11/2026):** las cuotas no pendientes se comparan en su propia moneda con el TC del plan; no se convierte el importe guardado de vuelta para decidir su validez. Si no hay pendientes se verifica también el residuo asignado a la última cuota, y un cambio de presupuesto incompatible se bloquea antes de las mutaciones. Se conservan exactamente los importes congelados. Pruebas aisladas de monedas mixtas, tasa cero, residuo y guardado; simulación con instantánea de solo lectura: 155 totales y 414 cuotas coinciden con el ETL, incluidas 27 facturadas conservadas. No es una carga completa ni resuelve las 80 excepciones BOB y 29 USD. No se modificó v3b ni se registró L9.

**Residuo en cuota ya facturada:** cuando la última cuota conserva el residuo exacto que habría asignado el ETL, el recálculo lo reconoce en su moneda y conserva su importe; el saldo restante se distribuye entre pendientes. Si la cuota no contiene ese residuo, se verifica su cálculo individual y el residuo va a la última pendiente. No se introduce una tolerancia para diferencias históricas. Pruebas aisladas y simulación repetida: 155 totales y 414 cuotas coinciden, con 27 facturadas conservadas. Falta validación en una carga completa y decisión sobre las 80 excepciones BOB y 29 USD.

**Verificación del respaldo local:** `tipoCambio`, `honorariosSus`, `honorariosBs` y `presupuestoHoras` son `float(53)` en `OrdenTrabajoCliente`. En los 155 COT, tipo de cambio y ambos totales del CSV coinciden con sus valores fuente al convertirlos a `float`; el TC exportado coincide con dos decimales efectivos en los tres CSV. El almacenamiento binario no justifica por sí mismo las diferencias materiales entre los totales. Se mantiene la investigación y las excepciones siguen pendientes.

**Decisión vigente:** comentarios y observaciones de cabecera, delegaciones y observaciones históricas de aprobación quedan en legacy. No se cargan en `work_orders.notes`. Las notas del plan de pagos se conservan en `wo_installment_notes`. El contrato experimental de notas fue retirado; se mantiene el contrato financiero de gastos y la configuración v5.

**Contrato financiero con gastos (13/11/2026, ensayo nuevo pendiente):** el manifiesto `TimeControlDB_20261106_1600_d41_gastos_v1` conserva el respaldo de origen y D41 Parte I, y declara el contrato financiero nuevo. La base de cuotas es `(honorario ajustado + gastos presupuestados) / 0,84`; la división del ETL redondea hacia arriba al centavo y el residuo de las cuotas va a la última. El CSV de pagos sigue anclando su campo anterior, calculado sin gastos; los originales independientes son `legacy_fee_bob` y `legacy_fee_usd` del CSV de encargos. L6g compara la vista y L6h informa las diferencias frente al original: BOB > 1 y cualquier diferencia USD quedan pendientes. Una cuota facturada con gastos bloquea la preparación para revisión histórica. Los contratos, journals y huellas anteriores no se reinterpretan; L9 incluye las tarifas del presupuesto bajo el nuevo contrato. **No ejecutar pagos ni registrar L9 sobre v3b.**

La simulación de v3b encontró 79 OT y 178 cuotas con gastos; ninguna de las 27 cuotas facturadas está entre ellas. Hay 80 OT BOB con diferencia mayor a 1 frente al original; no se aceptaron. En `2026.11.159`, base 253.420,56 BOB, división exacta 301.691,142857 y total ETL hacia arriba 301.691,15 frente a 301.689 original. El original USD 43.346,5 × 6,96 da 301.691,64, distinto del original BOB; la causa no está resuelta. La simulación y pruebas aisladas no equivalen a una carga completa.

Tras decisión de Marcelo sobre las excepciones y orden explícita para otro ensayo local, usar run-id nuevo, `BASE_F2_CONFIG=scripts/etl/fase2.local-v4.config.json`, `BASE_F3_CONFIG=scripts/etl/fase3.local-v5-gastos.config.json` e `INPUTS_BASELINE=bugs/ETL/carga/fase4/inputs-v3-d41.sha256`. No reutilizar los journals de v3b. Preparar el preflight y el runbook conforme a esta guía, sin registrar baseline L9 hasta nueva orden. El control L6h bloqueará la conciliación mientras existan diferencias pendientes.

**D41 (12/11/2026), Parte I implementada (13/11/2026, sin ejecutar aún sobre un ensayo completo):** las horas se importan como historia nativa aprobada: un `timesheet_periods` cerrado por persona y lunes (`is_period_locked`, `submitted_at` técnico = instante de importación, `import_batch`/`imported_at` solo ahí), las entradas con `period_id` y una línea `timesheet_line_approvals` `approved` por período+encargo+actividad con el aprobador y la fecha reales del legacy (archivo lateral `202611061600_horas_aprobaciones.csv`; NULL si no hay evidencia). La carga la hace `public.import_historic_timesheets` (solo la sesión propietaria, atómica, sin avisos ni correos). **Origen, manifiesto y contrato son tres cosas distintas:** el origen sigue siendo `TimeControlDB_20261106_1600`; el manifiesto variante es `scripts/etl/snapshots/TimeControlDB_20261106_1600_d41.json` (contrato `D41`, lote `legacy:TimeControlDB_20261106_1600:d41`); no es otra base del legacy. Para correr con D41 se usan los configs `fase{2,3}.local-v4.config.json`, `INPUTS_BASELINE=inputs-v3-d41.sha256` y un run-id nuevo (los journals de `v3a` guardan el SHA del manifiesto anterior y NO se reanudan con el variante). `reconcile-legacy` exige 28 controles con D41 (L8a–L8h) y 25 con el contrato anterior; la huella L9 incorpora períodos y líneas por clave natural y solo compara baselines del mismo contrato. Guía de ensayo: `bugs/ETL/carga/fase4/planes/d41_horas_aprobadas_ems.md`.

**Alcance vigente:** Parte I = migración aprobada/cerrada con procedencia persistente en BD (implementada, ver arriba). Parte II = protección permanente, restricciones de reversión/desbloqueo y corte de registro/envío; NO se implementa aquí y el operador la gestiona directamente.

Scripts que encadenan las tres consolas (`fase1.mjs`, `fase2.mjs`, `fase3.mjs`) con el reset, el paso manual
de bajas, las verificaciones y la conciliación contra el legacy. Plan: `bugs/ETL/carga/fase4/plan_v1.md`.
Destinos: `--env local` (ensayo E1), `--env test` (ref fijo `slkqdcwwvmjtcbakajib`) y, desde el 18/11/2026,
`--env production` (ref fijo `xcdcxtduotwgwmhxvsiz`). **Producción usa los mismos pasos y los mismos comandos que Test**
(`run.sh --env production --run-id <id>`); lo único distinto es la habilitación: cada paso que escribe pide la frase
`PRODUCCION <ref> <AAAA-MM-DD> <run-id>` (ref completo, fecha de hoy y corrida) y solo entonces exporta
`ETL_PRODUCTION_ENABLE`, sin la cual F1, F2 y F3 se niegan a conectar aunque haya `ETL_F*_WINDOW_CONFIRMED` sueltos
(`fase1-db.mjs`, `productionEnableProblems`). Además, `10-reset.sh` pide `RESET PRODUCCION <ref>` y `11-recover-reset.sh` la
frase `DROP fund_request_number_seq <ref>`. Las claves públicas salen de `ETL_PROD_ENV_FILE` (por defecto
`.env.production.local`), que no puede contener el ref de Test; el preflight de producción exige además que
`supabase/migrations` sea idéntico a la rama de referencia de producción: `origin/main` por defecto, porque `docs/operations.md` dice que «main is production» y que llevar development a main es una promoción deliberada. Mientras main esté protegido y no se pueda promover, el operador declara la EXCEPCIÓN de forma explícita con `ETL_PRODUCTION_BASE_BRANCH=development` (el pre-vuelo la avisa en cada corrida; debe estar aprobada por el responsable del repositorio); cualquier otro valor se rechaza. Producción corre desde `feat/ETL` o desde la rama de referencia. La protección es contra el uso accidental (otra terminal, otra corrida,
otro día), no contra un operador que fabrique la variable a propósito. Lovable sigue vetado en todos los destinos.

Además, en producción (revisión adversarial del 18/11/2026):

- **El código se vuelve a comprobar en cada paso que escribe**, no solo en el 00: la frase de ventana (`rb_confirm_window`) ejecuta antes
  `rb_production_code_gate` (rama `feat/ETL` o la de referencia, árbol limpio, `HEAD == origin/<rama>` tras un fetch, y `scripts/etl` y `supabase/`
  idénticos a `origin/<referencia>`). Así `run.sh --from 10` o `10-reset.sh` suelto no pueden aplicar otro esquema.
- **El reset exige evidencia del respaldo**: `ETL_PROD_DUMP=<ruta del pg_dump>` (si no, la pregunta). Debe existir, pesar más de 1 MB, ser de las últimas
  48 h y ser legible (`pg_restore --list` o cabecera de pg_dump); se registra su tamaño y SHA-256. También rechaza un `.env` de producción que defina
  `SUPABASE_DB_URL`/`DB_URL`.
- **El vínculo de la CLI se restaura al salir** de `10-reset.sh` y `11-recover-reset.sh` (el reset vincula `supabase` a xcdc); si no se puede, avisa con la orden manual.
- `ENV_NAME` y `RUN_ID` no se leen del entorno; `--env=production` (con signo igual) se rechaza; `PGSERVICE`, `PGSERVICEFILE` y `PGHOSTADDR` heredados se borran.
- La contraseña temporal del admin sigue la misma regla que la service_role: producción la descarta si no está etiquetada (`ETL_ADMIN_PASSWORD_TARGET=<ref>`).
- Producción solo carga con los snapshots aprobados (`PROD_SNAPSHOT_F2` y `PROD_SNAPSHOT_F3` en `lib.sh`), y el paso 40 comprueba que
  `chk_engagements_legacy_approval` admita las funciones 0, 2 y 3 antes de escribir nada.

Se ejecutan en **Git Bash** (el `bash` de PowerShell puede ser el de WSL), en **una sola terminal** para toda la
corrida.

| Paso | Script | Qué hace | Escribe |
|---|---|---|---|
| 00 | `00-preflight.sh` | Rama, commit subido, 61 migraciones, coherencia del ref, estado actual, huellas de los CSV, `validate` offline de F2/F3 | no |
| 10 | `10-reset.sh` | Reset desde cero y verificación `preinit` (test: `reset-desde-cero.sh`; local: `supabase db reset --local`) | **borra todo** |
| 11 | `11-recover-reset.sh` | Solo Test, solo si el 10 cayó en el hallazgo §6.1: DROP de la secuencia suelta, `db push`, borrado de Auth, verificación | sí |
| 15 | `15-crones.sh` | **Pausa verificada** de los crones `notif-%` (D24): los pausa con la frase `PAUSAR CRONES`, verifica que ninguno quede activo y **no** los reactiva (los correos salen por Railway después de la migración) | sí |
| 20 | `20-f1.sh` | F1: `preflight`/`initialize`/`verify`, `verify-seed`, `verify-auth-bootstrap`, segunda `initialize` sin cambios | sí |
| 30 | `30-f2.sh` | F2: `validate`/`preflight`/`load`, **`contain-emails`** (D40: deja como no entregables los correos `auth.role.changed` que encolan los roles de F2 y exige 0 pendientes), `verify`/`report`, segunda `load` sin cambios, sondeos opcionales (`--probe legacy:N`) | sí |
| 35 | `35-bajas.sh` | Paso manual de las bajas (al 06/11: 151 activas / 16 inactivas, corte 2026-11-06), verificado por SQL contra el journal de F2; frase `APLICAR <n> BAJAS` | sí |
| 40 | `40-f3.sh` | F3 por bloques con acta de aceptación escrita por Marcelo (`ACEPTO <bloque>`); incluye las cuotas facturadas (`--operation invoices`, D19) y, con `--tracking-start <lunes>`, fija `TS_TRACKING_START_DATE` (D24) | sí |
| 50 | `50-reconcile.sh` | `reconcile-legacy` (contrato anterior: **25 controles**; contrato D41: **28** (31 con `legacy-agreed-total-v1`, 32 con L1d desde el 18/11/2026), con L8a–L8h de períodos, cierre/procedencia, líneas aprobadas, entradas vinculadas, sumas y ausencia de avisos), segunda pasada de F3 con huella md5 de las tablas del lote y L9 (huella por clave natural) contra un baseline del mismo snapshot, resumen sin PII | no (relecturas) |
| 55 | `55-asignaciones.sh` | Asignaciones iniciales de los 155 encargos de cliente (consola `asignaciones.mjs`). **Sin `--apply`**: `plan` + `preflight` (solo lectura sobre el destino) e imprime el SHA-256 del plan; `--resoluciones <archivo>` decide las excepciones de elegibilidad (préstamo entre prácticas). **Con `--apply`**: no re-planea; muestra el resumen, pide la frase `APRUEBO asignaciones <12 hex del SHA>` y ejecuta `apply` (respaldo previo, una transacción, avisos suprimidos) + `verify`; retoma un apply a medias y, si ya está aplicado, repite `verify`. Con `--dry-run` se omiten solo `plan`, `apply` y el `verify` posterior a un apply omitido (re-planear re-congelaría el SHA); `preflight` y el `verify` de un lote ya aplicado siguen leyendo el destino real y pueden dar `BLOQUEADO`. `restore` queda fuera del paso (decisión aparte, con el SHA del respaldo). Exige los crones `notif-%` pausados y, en producción, la frase de ventana y la guarda de código | sí (con `--apply`) |
| 60 | `60-ajuste-preflight.sh` | Ajuste contractual de las 71 OT de Pelaez (ver abajo): L9 estricto contra la línea base (E-21), `snapshot` (preimagen única), `preflight` y `expected` (`esperado.csv` de los 16 lotes: 65-A, 65-B2, 65-B3, 65-B4 … 80-B4) | no (solo estado privado) |
| 65 | `65-ajuste-honorarios.sh` | Lotes 65-A, 65-B2, 65-B3 y 65-B4: gerente de la 098, moneda, tarifas, gastos presupuestados y `adjustment_amount` | sí |
| 70 | `70-ajuste-plan.sh` | Lotes 70-A, 70-B2, 70-B3 y 70-B4: plazo, modo y TC, estructura, porcentajes, importes y fechas de las cuotas `fee` | sí |
| 75 | `75-ajuste-cobranza.sh` | Lotes 75-A, 75-B2, 75-B3 y 75-B4: transiciones faltantes a `Invoiced`/`Completed` y notas aprobadas | sí |
| 80 | `80-ajuste-reprogramacion.sh` | Lotes 80-A, 80-B2, 80-B3 y 80-B4: filas R-22 verificadas (`current_*`; `agreed_*` intactos) | sí |
| 85 | `85-ajuste-cierre.sh` | `close` (criterios de aceptación), huella L9 contractual, `fingerprint-diff` contra la línea base legacy y, en Test y producción, contra la referencia contractual aprobada (E-33) | no (solo estado privado) |
| — | `run.sh` | Encadena los pasos con una pausa `SIGUE` entre cada uno. El fin predeterminado es **50**: el 55 (asignaciones) corre con `--from 55` (sin `--to`, solo ese paso) y 60–85 solo con `--to 85` o `--from 60` (sin `--to`, llega hasta 85). **Asignaciones se aplica después del 85** cuando se hace el ajuste (E-24: el 65 cambia el gerente de la 098): `--apply` y `--resoluciones` solo se admiten con el 55 solo | según paso |

```bash
# Ensayo local (E1): sin pausas de aceptación; usa las credenciales de `supabase status`
export ADMIN_TEMP_PASSWORD='<≥ 12 caracteres, solo de ensayo>'
bash scripts/etl/runbook/run.sh --env local --run-id e1 --yes-local --from 00 --to 50

# Test: cada paso pide sin eco lo que necesita; nada se guarda ni se imprime
bash scripts/etl/runbook/00-preflight.sh --env test --run-id 0001
bash scripts/etl/runbook/run.sh --env test --run-id 0001 --from 10 --to 50
```

## Ajuste contractual de las 71 OT de Pelaez (pasos 60–85)

Posterior a `50-reconcile` y **fuera de la corrida por defecto** (plan: `bugs/plan_pagos/plan_v2.md` §4). La lógica vive en la consola `scripts/etl/ajuste-contractual.mjs`; estos pasos solo
orquestan, piden las compuertas y no reintentan. `lib.sh` exporta `ETL_AJUSTE_STATE_DIR`, `ETL_AJUSTE_ENV` y `ETL_AJUSTE_RUN_ID`; `ETL_AJUSTE_WINDOW_CONFIRMED=<ref>` solo se exporta
**después** de la frase de ventana de los pasos 65–80 (y se borra al preparar el destino: lo heredado de otra terminal no cuenta).

**Numeración y orden con la consola de asignaciones iniciales (E-24):** los pasos **60 a 85 están reservados al ajuste contractual**. La consola de asignaciones iniciales de `feat/ETL` **usará otro número
de paso** (no el 60) y se ejecuta **DESPUÉS del 85**: el lote 65-B4 cambia el gerente de la 098 y el plan de asignaciones congela el gerente del encargo en su hash (`stateHash`), así que un plan de
asignaciones hecho antes del 65 quedaría desfasado. Al integrar `feat/ETL`, cualquier paso nuevo entre el 60 y el 85 se considera un choque de numeración.

- **Estado privado** (fuera del repositorio): `${ETL_STATE_BASE}/<env>-<run-id>/ajuste/` — `journal.json` (se escribe atómicamente), `antes.json` (preimagen, **una sola vez**), `preflight.json`,
  `esperado_completo.csv`, `cierre.json`, `journal.lock` (un solo aplicador a la vez) y, por lote, `<lote>/esperado.csv`, `ajuste.sql`, `rollback.json`, `deriva.json` (comparación previa al COMMIT),
  `commit.json`, `conciliacion.json` y `noop.json`.
- **Lotes por nivel de criticidad (E-19), en orden creciente:** `A` (niveles 0 y 1), `B2` (nivel 2), `B3` (nivel 3) y `B4` (nivel 4); por fase y en este orden: `65-A, 65-B2, 65-B3, 65-B4, 70-A, … 80-B4`
  (16 lotes). Con la base real ninguna OT es de nivel 0 o 1 (niveles 2: 11, 3: 6, 4: 54), así que `A` queda **sin filas** y **no se aplica**: el paso lo omite sin pedir aprobación. Cada lote tiene su
  `esperado.csv`, su SQL con SHA y sus frases `APRUEBO <lote> <12 hex>` y `COMMIT <lote> <12 hex>` (el formato no cambia). Cada lote recorre *preparado → aprobado → SQL generado → rollback conciliado →
  commit → relectura conciliada → repetición sin cambios*; un lote con OT pero **sin escrituras** (**vacío**) se aprueba y queda verificado, sin SQL. Un lote no empieza hasta que los anteriores estén
  cerrados (la consola lo exige) y un fallo detiene la fase. **El cierre (85) exige que todos los lotes con escrituras estén aprobados con el esperado vigente, aplicados, conciliados y repetidos sin cambios.**
- **Guardas de código en 60–85 (E-22):** fuera de local, cada paso exige **antes de pedir credenciales o ventana** lo mismo que el paso 00 (funciones `rb_repo_guards` y `rb_untracked_code_guard` de
  `lib.sh`, compartidas con el 00): rama `feat/ETL` (en producción también la de referencia), árbol sin cambios en archivos versionados, **sin archivos nuevos sin versionar en `scripts/etl` ni `supabase/`**
  y `HEAD == origin/<rama>` tras un `git fetch`. La consola rechaza además un código cuya revisión termine en `+sin-commit` (o no se pueda leer) fuera de local; en local solo avisa y el journal registra la
  revisión. En local la guarda no hace nada. Mientras el ajuste viva solo en `feat/plan_pagos`, Test y producción lo rechazan: se opera desde la rama integrada y subida.
- **60** (solo lectura; exige `rb_require_crons_paused` y el config de F3 del paso 40):
  0. **L9 estricto (E-21):** antes de tomar la preimagen, `fase3 fingerprint` y `ajuste fingerprint-diff --strict` contra `ETL_BASELINE_FINGERPRINT` (obligatoria fuera de local; en local, si falta, avisa):
     la huella del destino debe ser **idéntica** a la línea base legacy, sin cambios permitidos. Si el destino cambió desde la carga (exit 2) el paso se detiene y **no** toma la preimagen; exit 4 = línea base
     incompatible. Solo se comprueba al tomar la preimagen (después de los lotes la huella cambia por diseño; el 85 la compara declarando las 71 OT);
  1. `snapshot` (si `antes.json` ya existe se conserva y se sigue), 2. `preflight` (fuentes, F3 aceptada, 71 COT, **`work_orders.tax_rate = 0,16` en las 71 OT**, triggers, administrador técnico, crones, 098…
     y, fuera de local, código versionado) y 3. `expected`; imprime el resumen por lote (`sin filas` donde no hay OT de ese nivel) y, fuera de local, la lista de confirmaciones humanas (frontend con plazo
     en días calendario desplegado). Revise cada `<lote>/esperado.csv` **antes** de aprobar. Falla si el preflight o el esperado fallan.
- **65, 70, 75, 80** (escriben; `--lot A|B2|B3|B4|all` por defecto `all`; `--stop-after rollback` para el ensayo; `--resolve` con `--lot A|B2|B3|B4` decide un COMMIT incierto):
  1. ventana del ambiente — local ninguna; Test `VENTANA <ref>`; producción `PRODUCCION <ref> <AAAA-MM-DD> <run-id>` (con la guarda de código) — y crones `notif-%` pausados;
  2. aprobación del lote: `APRUEBO <lote> <12 primeros hex del SHA-256 del esperado.csv>` (`accept --by <usuario del SO>`);
  3. `sql`, ensayo `apply --mode rollback` (se muestra el reporte);
  4. `COMMIT <lote> <12 primeros hex del SHA-256 del ajuste.sql>`, `apply --mode commit` y `apply --mode repeat` (debe ser un no-op). **Antes de escribir (P-07)** la consola relee las 71 OT y las compara
     con la preimagen más lo esperado de los lotes ya aplicados; si el destino derivó, se detiene **sin enviar el SQL** y deja la causa en el journal y en `<lote>/deriva.json`. Al terminar el COMMIT concilia la relectura.
  En local, `--yes-local` acepta las frases de los puntos 2 y 4 sin pausa. **Un COMMIT con respuesta perdida (exit 3) no se reintenta**: el paso muestra `reconcile --lot <lote> --resolve`
  (se lanza con `--lot <lote> --resolve` en el mismo paso) y las siguientes ejecuciones se niegan mientras siga sin resolver. Un `journal.lock` existente (otro aplicador, o uno que terminó mal) detiene el paso y no se retira solo.
  El 65 suspende `tr_notify_work_order` y `trg_engagements_partner_approval_notify` (E-14) y el 70 el guard de TC por cuota (E-13); todo se restaura dentro de la misma transacción.
- **85** (solo lectura): `close`, `fase3 fingerprint` y `fingerprint-diff` entre la línea base **legacy** (`ETL_BASELINE_FINGERPRINT`, obligatoria fuera de local) y la huella contractual; solo pueden cambiar las 71 OT
  (exit 4 = línea base incompatible; la huella incluye `portfolio_events`: el cambio de gerente de la 098 deja **exactamente un** evento de cartera, P-14). La línea base legacy **nunca se sobrescribe**.
  `--record-contractual-baseline` (solo `--env local`, tras cierre y comparación en verde) copia con `cp -n` la huella a la ruta
  explícita y nueva de `ETL_AJUSTE_BASELINE_OUT` (nunca la legacy, el baseline por defecto ni un archivo existente). Test y producción no registran ninguna línea base (la huella contractual de referencia la
  aprueba Marcelo al cierre del local, E-25).
  **Referencia contractual aprobada (E-25, E-33):** en **Test y producción** el 85 compara además la huella de la instalación contra la referencia que Marcelo aprobó al cierre del local
  (`ETL_AJUSTE_CONTRACTUAL_BASELINE`, **obligatoria** fuera de local) con `fingerprint-diff --strict`: deben ser **idénticas**. Sin la variable, con un archivo inexistente, con la legacy (por ruta o por contenido)
  o si la huella no coincide, el paso **falla** (exit 4 = referencia incompatible). Se valida antes de cualquier orden. En local es opcional: si se indica, se compara; si no, avisa «NO SE COMPARÓ».
  Nadie la registra por el operador: la crea Marcelo en el cierre local con `--record-contractual-baseline` y la pasa a Test y producción.
- **Frase de ventana en producción para 60 y 85:** aunque no escriban en la base, la consola se niega a conectar a producción sin `ETL_PRODUCTION_ENABLE`, que solo exporta `rb_confirm_window`; por eso en producción
  (y solo ahí) también piden `PRODUCCION <ref> <AAAA-MM-DD> <run-id>`. Test y local no piden frase en 60 y 85.
- **Guarda del paso 50:** si `ajuste/journal.json` registra algún lote con `commit` (instalación ya ajustada) o un `commitIntent` sin `commit` (COMMIT sin resolver), `50-reconcile.sh` se detiene antes de conciliar
  (también con `--skip-second-pass`): hay que reiniciar desde el paso 00 con un `--run-id` nuevo. La línea base legacy se conserva.
- **Paquete congelado v4 (E-26):** `bugs/plan_pagos/extracto/reglas_por_ot_v4.csv` y `scripts/etl/snapshots/ajuste_contractual_pelaez_v4.json` (el vigente por defecto). Las 20 cuotas pendientes sin mes de
  proyección conservan la facturación acordada del Legacy y su pago acordado pasa a ser **facturación + plazo de la OT en días calendario** (columna `pending_without_month_dates`, bajo el SHA).
  `v1`, `v2` y `v3` se conservan sin tocar con sus SHA; el extracto de la BASE no cambió. v3 (E-20): las notas de retención dicen solo el importe retenido y los textos de las notas entran en el SHA (columna `notes`).

## Reglas

- **Credenciales:** solo por prompt sin eco (o ya exportadas en la misma terminal): `SUPABASE_DB_URL` (Session
  pooler, puerto 5432), `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_TEMP_PASSWORD`. Nunca por el chat, argv ni archivos.
  `--dry-run` oculta cualquier valor con `PASSWORD`, `KEY`, `SECRET` o `_URL`.
- **`--dry-run` es limitado:** omite las escrituras (`rb_etl_mut`), pero los `verify`, `report` y `preflight` posteriores siguen
  leyendo el estado real y fallan (`BLOQUEADO`) si la carga anterior no existe. Sirve para ver qué ejecutaría un paso contra un
  destino ya cargado; **no** previsualiza una corrida completa sobre una base vacía. Las cargas reales no lo usan.
- **Declaraciones humanas en Test:** `VENTANA <ref>` (ventana exclusiva, registro público cerrado,
  `MAIL_ENABLED=false`, respaldo restaurable), `DROP fund_request_number_seq`, `APLICAR 8 BAJAS`,
  `ACEPTO <bloque>`. No hay opción para saltárselas en Test; `--yes-local` solo existe en local.
- **Configuraciones privadas:** se generan en `scripts/etl/fase<N>.<env>-<run>.config.json` (ignoradas por Git)
  desde las configuraciones locales de ensayo, que traen las rutas de los CSV. En Test las `expectations` de F2
  se eliminan (no se pueden alterar). La de F3 se genera tras F1, con el administrador bootstrap como actor técnico.
- **Estado y registros** fuera del repositorio: `C:\ems-etl-state\<env>-<run>\{f1,f2,f3,logs,ajuste}`. Use un `--run-id`
  nuevo para cada instalación nueva (un journal pertenece a un único proyecto e instalación).
- **Reanudación:** cada paso se puede repetir; las consolas retoman desde su journal. Un `BLOQUEADO` (exit 2) o
  `RECONCILIACION_REQUERIDA` (exit 3) detiene la corrida: no se reintenta a ciegas.
- **No crear migraciones:** si el pre-vuelo ve un número de migraciones distinto de 61, se detiene y se avisa a Marcelo.
- **Entradas con otra versión de los CSV (v3):** exporte en cada paso `BASE_F2_CONFIG` y `BASE_F3_CONFIG` (si faltan, el runbook lee el manifiesto del 23/10) e `INPUTS_BASELINE` (huellas de los CSV para el pre-vuelo); no use un `--run-id` que coincida con el nombre de una configuración base (`v3`).
- **F2 y F3 con el mismo respaldo de origen (R403-11):** `BASE_F2_CONFIG` y `BASE_F3_CONFIG` son independientes, pero el journal F2 registra `snapshotOrigin` y F3 lo compara con el origen de su manifiesto (`origin.database`, o el propio snapshot). Las variantes D41 del mismo respaldo pasan (p. ej. F2 `…_d41` + F3 `…_legacy_total_v1`); un F2 de otro respaldo bloquea con exit 2. Un journal F2 anterior a este campo solo se acepta en local; fuera de local se rehace F2 con este código.
- **L9 (paso 50):** el baseline por defecto (`bugs/ETL/carga/fase4/fingerprint-baseline.json`) es de una versión anterior y nunca se sobrescribe. Para comparar o registrar, indique el archivo con `ETL_BASELINE_FINGERPRINT`. `--record-fingerprint-baseline` exige esa ruta y rechaza un destino que ya existe. Un baseline de otro snapshot o sin snapshot declarado detiene el paso («baseline INCOMPATIBLE», exit 4 de `compare-fingerprints`); si el baseline no existe, local avisa «L9 NO SE COMPARÓ» y Test bloquea.
- **Correos de los encargos (contención anticipada):** los encargos encolan `engagement.created` y `*_assigned` desde su carga. `40-f3.sh` ejecuta SIEMPRE, antes de matrices y también al reanudar desde ese bloque, `fase3 load --block administrative-engagements --operation contain-engagement-emails`: marca `failed` (`ETL_F3_NO_DELIVERY`) los pendientes de los 262 encargos y exige 0 restantes y 0 enviados. No depende de ninguna marca del journal (relee la base), es repetible y deja su evidencia en `journal.earlyEmailContainment` (clave propia: `journal.evidence` lo reemplaza `validate()` y `units["work-orders"]` está vedado: si se creara sin `workOrderHash`, `loadWorkOrders` bloquearía). La contención de `work-orders` sigue después, para los correos de las etapas siguientes.
- **Crones pausados al reanudar:** `30-f2.sh` y `40-f3.sh` verifican, solo en lectura (`rb_require_crons_paused`), que no quede ningún cron `notif-%` activo antes de escribir; si hay alguno se detienen y piden el paso 15. No pausan ni reactivan nada. `fase2 contain-emails` valida destino y ventana y toma el bloqueo de la instalación como `load`.
- **Cambiar el manifiesto con un journal ya creado:** F2 y F3 guardan el SHA-256 del manifiesto y bloquean si cambia. Un journal sin efectos (solo `VALIDADO`) puede archivarse a mano; uno con efectos exige un `--run-id` nuevo.

## Hallazgos del código que el runbook compensa

- El `verify` de F2 devuelve siempre `PENDIENTE_CAMBIO_MANUAL`; no detecta `APLICADO` ni exporta `bajas.json`.
  El paso 35 verifica por SQL y toma las 8 fichas del journal. No se repite `fase2 load` después de ese paso.
- El `verify` de F3 solo inventaría períodos, aprobaciones y cola de correo; la conciliación de contenido es
  `reconcile-legacy` (paso 50).
- Los pagos se cargan en una sola transacción de 124 OT: mida su duración en el ensayo local antes de Test.
- La contención de correo es posterior a la creación y se invoca desde el paso 40 (idempotente).

## Medido en el ensayo E1 (31/10/2026, local)

- **Reanudación:** el paso 40 omite lo que el journal ya marca como completado. Repetir la creación de OT, las
  matrices o los pagos con la carga avanzada falla cerrado (la consola exige OT en `Draft`; «OT ambigua», «falta o
  cambió evidencia persistida», «precondición de ajuste») sin escribir nada. Un paso interrumpido sin marca sí se repite.
- **Segunda pasada (paso 50):** solo se repiten las operaciones medidas como no-op (clientes, administrativos,
  sincronización, gastos, riesgos, contención de correos y horas); la huella md5 de las tablas debe quedar idéntica.
- **Tiempos locales:** F1 ≈ 8 s · F2 ≈ 2 min · F3 ≈ 3 min (pagos ≈ 2 s en una sola transacción).
- Resultado completo y defectos corregidos: `bugs/ETL/carga/fase4/plan_v1.md`, «E1: resultado».

## Entradas v2 (03/11/2026)

Las configuraciones base locales (`scripts/etl/fase2.local.config.json` y `fase3.local.config.json`, ignoradas por Git) apuntan a
los CSV corregidos de `Docs/carga/v2/`: `legacy_worked_at` es el día trabajado (la fecha de registro viaja en
`legacy_registered_at`), el inicio del encargo es la menor fecha entre la creación y la primera hora trabajada y las horas en
feriado aplicable se cargan como excepción histórica. `bugs/ETL/carga/fase4/inputs.sha256` y `fingerprint-baseline.json` son los
de esa versión; los de la primera carga quedaron como `*-v1`.
# Decisión vigente: total acordado legacy (15/11/2026)

El contrato `legacy-agreed-total-v1` usa `legacy_fee_bob` para OT BOB y `legacy_fee_usd` para OT USD como total acordado. El ajuste inicial es `total × 0,84 − gastos − estándar`; el EMS sigue mostrando gastos separados. El ajuste debe ser exactamente representable en centavos y el redondeo compartido debe reproducir el total: de lo contrario se bloquea. L6d, L6g y L6h exigen igualdad exacta de cuotas, resumen y fuente, sin tolerancia. Esta decisión reemplaza la conservación de `presupuestoHoras` como honorario ajustado y la política anterior de tolerancias financieras para este contrato; los contratos viejos conservan su interpretación.

La simulación aislada de las entradas y el preparador reales cubrió 155 OT y 414 cuotas: cero diferencias frente al total original; los 155 ajustes son representables. Hay 317 cuotas distintas de la simulación anterior con gastos, incluidas 20 de 27 marcadas facturadas (en cinco COT); frente a los importes del ensayo v3b cambian 329. Sus importes en v3b fueron calculados por el ETL anterior, no son comprobantes de factura. Las 27 marcas proceden del texto de PlanPago; el extracto no contiene un importe individual acreditado. Obtener y revisar comprobantes si existen antes del ensayo; si revelan un conflicto, decidirlo antes de cambiar hechos históricos. No se alteraron los datos existentes.

Usar solo tras orden expresa para un nuevo ensayo la configuración local privada `fase3.local-v6-total-legacy.config.json`, con un `run-id` y journals nuevos, y el manifiesto `TimeControlDB_20261106_1600_d41_legacy_total_v1`. Mantener el origen `TimeControlDB_20261106_1600`, D41 Parte I, notas del plan, fechas y contratos anteriores. No ejecutar cargas ni L9 sobre v3b y no registrar baseline. Los resultados son simulación y pruebas aisladas, no validación de una carga completa.

## Paso 90 — Baja Jauregui

El paso se ejecuta a mano, fuera de `run.sh`. La secuencia es réplica local → Test → producción. Cada ambiente requiere orden explícita de Marcelo. La etapa 0 ya dejó un respaldo de archivo restaurado en un contenedor aparte y detenido.

Use Git Bash y el mismo `--env` y `--run-id` para los tres modos de la corrida autorizada.

~~~bash
bash scripts/etl/runbook/90-baja-jauregui.sh --env <local|test|production> --run-id <id> --mode preflight
bash scripts/etl/runbook/90-baja-jauregui.sh --env <local|test|production> --run-id <id> --mode rehearse
bash scripts/etl/runbook/90-baja-jauregui.sh --env <local|test|production> --run-id <id> --mode apply
~~~

1. **Preflight.** Lee el destino con una transacción de solo lectura, muestra medidas y pide `APRUEBO jauregui <12 hex del SHA-256 del CSV>`. Revise `bugs/jauregui/personas_baja.csv`, la lista local de 33 bajas y ocho personas que pasan a Auditoría/Pelaez. El manifiesto con UUID, huellas y medidas queda en `$STATE_BASE_POSIX/jauregui/manifest.json`, fuera de Git.
2. **Rehearse.** Vuelve a pedir la aprobación del CSV, congela el inventario bajo bloqueo, ejecuta la transacción y termina con `ROLLBACK`. Revise cualquier excepción. Un ensayo exitoso registra el SHA del inventario y del código de SQL.
3. **Apply.** Requiere el ensayo exitoso de la misma corrida con el mismo CSV, código e inventario, vuelve a pedir la aprobación del CSV y exige además `COMMIT jauregui <12 hex del SHA-256 de 90-baja-jauregui.sql>`. Ejecute el checklist de `bugs/jauregui/plan_v2.md §12` tras confirmar.

En **Test**, el destino debe coincidir con el project-ref de Test. El ensayo y apply requieren la frase de ventana `VENTANA <ref>`. Se recomienda un dump restaurable.

En **producción**, use el Session pooler de producción, el código promovido con CI verde, la frase `PRODUCCION <ref> <AAAA-MM-DD> <run-id>`, los crones `notif-%` pausados y un dump custom verificable de las últimas 48 h que incluya `auth`. El paso valida estos requisitos y usa la ruta del dump suministrada por el operador.

D-25 cubre únicamente cuotas de honorarios de las OT de Jauregui, con 216 `Pending` y 27 `Invoiced` esperadas. El guard de borrado de cuotas y los otros tres triggers aprobados se rearman dentro de la misma transacción. Si falla otro guard, detenga la etapa y registre el error. Fondos, gastos, reembolsos, correos pendientes para destinatarios conservados y referencias de personal fuera del conjunto aprobado bloquean la corrida. El inventario informa contratos, enlaces de notificaciones, eventos de cartera y descuadres previos de horas.

Si se pierde la respuesta del `COMMIT`, ejecute nuevamente `preflight`. «Ya aplicado» indica que el destino observado quedó sin encargos ni personal de Jauregui y con sus catálogos inactivos. Si el preflight aún muestra los 148 encargos y el resto del inventario coincide, revise la evidencia antes de reintentar. Un estado intermedio exige revisión.

F3, la conciliación del paso 50 y las huellas históricas del ETL dejan de aplicar a Jauregui tras la baja. Para recuperar datos, use el procedimiento de restauración del ambiente con una orden explícita. Los objetos de Storage quedan fuera de la baja.

## Paso 95 — Presupuesto de horas por categoría (después del 90)

Corrige, en las 71 OT de Auditoría de Pelaez, la distribución por categoría del presupuesto de horas para que coincida con las 10 casillas del legacy (mapeo `legacy_casillas_v1`, `scripts/etl/legacy-casillas-v1.mjs`; D35 en `fase3-matrix.mjs` no se modifica). **Opción D:** toda línea que se queda sin horas se conserva con 0 h y su misma tarifa; la única línea nueva es SQR, con la tarifa de la línea Socio. No toca honorarios, monedas, ajuste contractual, plan de pagos, hojas de actividades ni horas ejecutadas. Es un paso manual, fuera de `run.sh`, y va **después del 90**.

Diseño y decisiones: `bugs/ETL/deploy/horas_categoria_plan.md` y `bugs/ETL/deploy/horas_categoria_prototipo/decisiones.md`. El manifiesto cerrado de las 71 COT (con SHA-256 y los SHA de D35 y de los snapshots que congela) es `scripts/etl/manifests/horas_categoria_v1.json`.

~~~bash
bash scripts/etl/runbook/95-horas-categoria.sh --env <local|test|production> --run-id <corrida de carga> --mode preflight
bash scripts/etl/runbook/95-horas-categoria.sh --env <local|test|production> --run-id <corrida de carga> --mode rehearse
bash scripts/etl/runbook/95-horas-categoria.sh --env <local|test|production> --run-id <corrida de carga> --mode apply
bash scripts/etl/runbook/95-horas-categoria.sh --env <local|test|production> --run-id <corrida de carga> --mode revert   # reversa exacta
~~~

`--run-id` es el de la corrida de **carga y ajuste** de ese ambiente (allí están la configuración F3 y el journal de la huella L9).

1. **Preflight** (solo lectura). Mide el inventario (líneas, celdas, OT, hojas, precondiciones, estado del paso 90), planifica cada OT (clase `a` = estado esperado, `b` = ya corregida, `c` = deriva) y muestra el informe: líneas y celdas antes/después, honorario idéntico por OT. Pide `APRUEBO horas95 <12 hex del md5 del inventario>`. Si las 71 ya son clase `b`, termina sin nada que hacer. Una mezcla o una deriva detiene todo.
2. **Rehearse.** Toda la transacción con sus aserciones (G1–G14) y `ROLLBACK`.
3. **Apply.** Exige el ensayo de la misma corrida con el mismo código, manifiesto e inventario, y la frase `COMMIT horas95 <12 hex del SHA-256 de los tres .sql>`. Toma la huella L9 antes y después y verifica que solo cambien las 71 OT; la huella posterior es la nueva línea base. Guarda la preimagen en `<estado>/horas95/applied/`.
4. **Revert.** Restaura la preimagen (mismos `wo_line_id` y `id` de celdas) y exige que el inventario resultante tenga el mismo md5 que el original. Pide `REVIERTO horas95 …` y `COMMIT REVERT horas95 …`.

En Test y producción el código debe estar integrado en `development` (`ETL_PRODUCTION_BASE_BRANCH=development`, excepción declarada) y sin cambios sin commit. Producción exige además la frase `PRODUCCION <ref> <AAAA-MM-DD> <run-id>`, el pg_dump de menos de 48 h y los crones `notif-%` pausados. La transacción bloquea escrituras en presupuesto, horas y personal durante unos segundos y no dispara notificaciones (no actualiza `work_orders` ni `activity_worksheets`).

**Encargos Finalizados (override 7).** No bloquean el paso 95. El cron `finalize-engagements` (04:30 UTC, 00:30 de Bolivia) pone en Finalizado cada noche los encargos Aprobados cuya `end_date` ya pasó, así que el conjunto de OT finalizadas dentro de las 71 crece solo. La corrección solo reparte las mismas horas y el mismo honorario entre categorías, y el script corre como `postgres` sin sesión de usuario (los triggers de solo lectura de Finalizado lo dejan pasar). El preflight las informa como `AVISO` (`report.finalized`, desde `checks.finalized_cots`). **El inventario trata NULL, 4 (Aprobado explícito) y 7 (Finalizado) como el mismo valor** (el cron pasa a 7 los encargos con override NULL o 4, que son los de estado efectivo Aprobado): lo mueve el cron en cualquier momento, también después del apply o entre un apply cuyo COMMIT se perdió y su recuperación, y así el md5 posterior sigue siendo reproducible y `--mode revert` sigue disponible aunque el cron finalice más OT. Cualquier otro override (por ejemplo 5 Emergencia, 6 Cancelado, 8 Rechazado o 9 Congelado) sí entra en el md5: si una OT cambia a uno de esos estados entre el preflight aprobado y el apply, el apply se niega. Evite lanzar el apply en los minutos alrededor de las 00:30 de Bolivia, cuando el cron actualiza `engagements`.
