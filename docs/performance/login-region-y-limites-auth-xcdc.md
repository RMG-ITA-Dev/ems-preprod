# Login en producción (xcdc) con datos reales: región de las funciones, límites de Auth y escalón de 1 a 150 usuarios

**Estado:** BORRADOR DE TRABAJO, 19/11/2026. La región ya está activa en Railway y medida en Chrome contra el dominio desplegado (§5.3). Faltan pasos que dependen de personas (§10): decidir el límite de Auth permanente, borrar las sesiones de las pruebas y seguir observando la memoria.
**Para quién:** el equipo técnico y quien decida el cómputo y la configuración de Auth antes de abrir a los usuarios.
**Para qué sirve:**
1. Dejar escrito qué se cambió en el login y por qué (§2).
2. Registrar las mediciones del escalón de login sobre los datos reales cargados el 19/11 (§4–§5).
3. Explicar el límite de Auth que apareció y la configuración con la que se probó (§6).
4. Listar lo que falta y cómo repetir la prueba (§9–§10).

**Marcas:**
- **VERIFICADO:** medido, leído en código, en una consola de k6 o en una captura del panel de Supabase.
- **INFERIDO:** deducido, no medido.
- **NO CONFIRMADO:** dato que falta.

**Evidencia cruda:** `bugs/tests/k6/produccion/evidencia/` (consolas `loginflujo_*` y `navegador_*`) y los scripts en `bugs/tests/k6/produccion/fix/medicion_login/`. Esa carpeta no se versiona; se cita por nombre.
**Documentos hermanos:** `docs/performance/small-capacidad-y-limites.md` (capacidad de la Small), `docs/performance/plan-optimizacion-cuellos-de-botella.md` (O-2 es la región de este documento) y `docs/operations.md` (sección de `VITE_EDGE_REGION`).

---

## 1. Resumen

**Veredicto (VERIFICADO):** con los datos reales cargados, el login de `xcdc` aguantó **150 usuarios distintos en una ventana de 15 s sin un solo error de Auth**, siempre que se cumplan **dos condiciones**:

1. **Las Edge Functions se sirven desde `us-west-2`**, la región de la base. Con región, el panel tardó **5,3 s (p50) con 150 logins** y **3,0 s con 100**. Sin región, con 150 logins el p50 fue de **13,4 s**.
2. **Los límites de Auth de Supabase están subidos.** Con los valores de fábrica, **solo 44 de 100 logins** completaron en 15 s; el resto recibió `Request rate limit reached`.

**Lo que NO se pudo concluir:**
- Si el límite de Auth cuenta por la IP del usuario o por la IP de salida de la Edge Function (§6.3). Si es la segunda, el límite sería compartido por **todos** los usuarios de `xcdc`.
- Si la memoria de la base se recupera tras la carga. El *memory commitment* subió de 1,5 a **2,34 GB** (límite 2,89 GB) y 19 min después de la última corrida seguía en 2,21 GB (§7). Está en observación.
- Cómo se ve en el navegador real desplegado en Railway (§10).

---

## 2. Qué se cambió en el login

| Cambio | Dónde | Por qué |
|---|---|---|
| **Región fija de las Edge Functions** (`VITE_EDGE_REGION`) | `src/lib/edgeRegion.ts` (+ test); lo usan `supabase.functions.invoke(..., { region })` | Sin región, Supabase sirvió las funciones desde `sa-east-1` y cada salto interno hasta la base (`us-west-*`) costó ≈ 0,46 s. `secure-signin` hace 3 saltos. |
| **`x-region` en el CORS** de `secure-signin`, `assign-user-role`, `scheduler-data`, `scheduler-gaps` | `supabase/functions/*/index.ts` | Sin esa cabecera en `Access-Control-Allow-Headers`, el navegador falla el *preflight* y el login se rompe si la variable está activa. **Las funciones deben desplegarse antes que el frontend con la variable.** |
| **`assign-user-role` fuera del camino crítico del login** | `src/lib/assignUserRole.ts` (nuevo), `src/hooks/useAuth.tsx`, `src/hooks/useUserRole.ts` | Esperarla añadía ≈ 1,1–1,5 s. El rol lo asigna el *trigger* `handle_new_user` al crear la cuenta; la llamada queda como **red de seguridad**, solo si no hay fila de rol. |
| `preconnect` a la URL de Supabase | `index.html` (`%VITE_SUPABASE_URL%`) | Abre la conexión TLS mientras carga el JS. |
| `dashboard-data` se **conserva** | `supabase/functions/dashboard-data/index.ts` | Se había borrado sin documentar la auditoría de llamadores; se restauró hasta cerrarla (`docs/plans/LATE_STAGE_S-09_AND_S-11_PLAN.md`, S-11). Sin llamador en el frontend y **no desplegada** en `xcdc`. |
| `.env.example`: región por ambiente | `.env.example`, `docs/operations.md` | `xcdc`: `us-west-2`. Test: `us-west-1`. Dev/local: vacío. |

**Versiones de `secure-signin` en `xcdc`:** v14 (18/10) hasta el 19/11 a las 20:27–20:30 UTC (16:27–16:30 hora local); desde entonces **v16**, con `x-region` en el CORS (documento de despliegue del frente de ETL, `bugs/ETL/carga/fase4/produccion/post_migracion_edge_functions_20261119.md`). **Las corridas UNO, R3, R5, R10 y el primer R100 corrieron contra la v14; el R30 y todo lo posterior, contra la v16.**

**Comprobación del CORS (VERIFICADO, 19/11):** una petición `OPTIONS` sin credenciales a las cuatro funciones, con `Access-Control-Request-Headers: ...,x-region`, devolvió 200 con `x-region` en `access-control-allow-headers` en las cuatro. `secure-signin` responde además `Access-Control-Allow-Origin: *`, de modo que el dominio de Railway no necesita estar en ninguna lista. Es lo que hace **seguro** activar `VITE_EDGE_REGION=us-west-2` desde el lado del servidor.

---

## 3. Cómo se midió

### 3.1 Herramientas

| Herramienta | Qué mide | Cuenta |
|---|---|---|
| `medir_navegador_xcdc_admin.mjs` (Playwright + Chrome real, servidor local en `:8080`) | Del clic en «Iniciar sesión» hasta el panel con datos. Cuenta con el navegador y sin JS cacheado. | Una sola (`admin`). |
| `lanzador_login_flujo.ps1` v2 + `login_flujo_prod.js` (k6) | Reproduce en el orden del frontend: `secure-signin` → `auth/v1/user` → `staff` → layout (3 en paralelo) → `get_my_authorization_context` → `personal_overview` + 4 llamadas de fondo. **No incluye descargar ni ejecutar el JS ni pintar.** | `-Cohorte reales`: N cuentas distintas elegidas por SQL de solo lectura (activas, con rol, correo confirmado, sin la cuenta admin, intercaladas por rol). |

Fases del lanzador: `UNO` (1 cuenta, 5 recorridos a solas), `R3`, `R5`, `R10`, `R30`, `R50`, `R100`, `R150` (N recorridos que salen **repartidos dentro de 15 s**, uno por cuenta; **no son simultáneos exactos**).

### 3.2 Resguardos (no se escribió nada más que lo propio de un login)

- Sin service role; sin reintentos; las contraseñas solo viajan en el proceso k6 y nunca se imprimen.
- Una **frase de aprobación por fase** (`loginflujo-<fase>-<sin|con>-region-aprobado`) escrita por el operador.
- Compuertas SQL de solo lectura antes y después: `auth.sessions`, `auth.refresh_tokens`, `auth_login_attempts`, `user_roles`, `staff`. Después de cada corrida **solo suben las sesiones y los tokens**; los otros tres no cambian (VERIFICADO en las 10 corridas que terminaron; una más, un R100 con región, se interrumpió a los 7 s y no llegó a su compuerta).
- Aborto ante el primer `INVALID_CREDENTIALS` / `ACCOUNT_LOCKED` o ante fallos de infraestructura. Espera de 6 min entre corridas de ≥ 10 logins.
- Las cuentas tenían una **contraseña común temporal** puesta por el operador para la prueba (se vuelve a randomizar al terminar).

### 3.3 Datos

`xcdc` con la carga ETL conciliada del 19/11: **168 cuentas** (167 sin la admin), 269 clientes, 262 encargos, 21.229 horas. Las cuentas usadas por fase: 1, 3, 5, 10, 30, 100 y 150 distintas, con todos los roles.

---

## 4. Resultados de Chrome (cuenta `admin`, app local contra `xcdc`, sin región)

| Tanda | Condiciones | Panel con datos (mediana) | `secure-signin` | `personal_overview` |
|---|---|---|---|---|
| 1 (5 recorridos) | Señal mala del operador (VERIFICADO: la sonda de latencia a Supabase llegó a 11 s de TLS) | **16,1 s** (8,6–23,4) | 5,5 s | 3,7 s |
| 2 (5 recorridos) | Señal algo mejor | **5,8 s** (5,3–11,4) | 2,1 s | 0,6 s |
| Referencia Test (Nano), 18/11 | | 2,4–5,4 s | 0,8–3,1 s | 0,3–0,5 s |

**Lectura:** el resultado de la tanda 1 no es del servidor: `authz` y `staff` salieron iguales que en Test mientras el resto se disparaba; fue jitter de red. En la tanda 2, `personal_overview` con datos reales tarda lo mismo que en Test (≈ 0,5 s). **El tramo que domina es `secure-signin`** (servido desde `sa-east-1`). Es una medición con una sola cuenta y mala red, indicativa.

En Test (Nano), antes de `xcdc`, se habían medido: panel 5,3 s → 4,0 s con región → 3,7 s además sin `assign-user-role`. No es extrapolable a la Small.

---

## 5. Resultados del escalón de login con k6 (`xcdc`, cuentas reales)

Todas las filas: 0 credenciales inválidas, 0 fallos de infraestructura, 0 pasos posteriores fallidos y compuertas OK. «Panel listo» = del login hasta que termina `personal_overview` (p50 / p95).

| Fase | `secure-signin` | Región | Límite Auth | Completos | `auth429` | Panel listo | `secure-signin` |
|---|---|---|---|---|---|---|---|
| UNO | v14 | sin | 150 | 5 de 5 | 0 | 3,7 / 5,3 s | 1,8 / 3,2 s |
| R3 | v14 | sin | 150 | 3 de 3 | 0 | 4,2 / 5,0 s | 2,4 / 3,0 s |
| R5 | v14 | sin | 150 | 5 de 5 | 0 | 3,7 / 4,5 s | 1,9 / 2,4 s |
| R10 | v14 | sin | 150 | 10 de 10 | 0 | 3,2 / 3,9 s | 1,5 / 2,1 s |
| **R100** | v14 | sin | **150** | **44 de 100** | **56** | 4,2 / 5,2 s (solo los que pasaron) | 1,1 / 2,6 s |
| R30 | v16 | sin | 150 | 30 de 30 | 0 | **6,0 / 9,7 s** | 1,7 / 4,1 s |
| R30 | v16 | **con** | 150 | 30 de 30 | 0 | **2,4 / 3,3 s** | 0,69 / 1,5 s |
| R100 | v16 | con | **3.000** | **100 de 100** | 0 | 3,0 / 5,1 s | 0,96 / 2,6 s |
| R100 (control, 19:25) | v16 | con | 3.000 | 100 de 100 | 0 | **2,1 / 3,0 s** (máx. 3,7) | 0,55 / 1,3 s |
| R150 | v16 | sin | 3.000 | 147 de 150\* | 0 | **13,4 / 22,0 s** (máx. 25,7) | 4,9 / 8,9 s |
| R150 | v16 | **con** | 3.000 | **150 de 150** | 0 | **5,3 / 7,5 s** (máx. 9,4) | 2,5 / 3,9 s |

\* En el R150 sin región, k6 descartó 13 iteraciones y 3 recorridos nunca salieron (`dropped_iterations`, exit 99). Es una limitación del generador de carga (la PC del operador) bajo respuestas lentas, no un fallo del servidor.

### 5.1 Pasos posteriores al login (p50 / p95)

| Fase | `setsession` | `staff_activo` | layout | `authz` | `personal_overview` |
|---|---|---|---|---|---|
| R10, sin región | 0,29 / 0,33 | 0,28 / 0,30 | 0,32 / 0,46 | 0,29 / 0,31 | 0,36 / 0,53 |
| R30, sin región | 0,31 / **2,7** | 0,28 / 0,72 | 0,34 / **1,1** | 0,29 / **2,8** | 0,52 / **2,8** |
| R30, con región | 0,29 / 0,36 | 0,28 / 0,34 | 0,31 / 0,39 | 0,28 / 0,32 | 0,35 / 0,44 |
| R100, con región | 0,30 / 0,40 | 0,32 / 0,60 | 0,39 / 0,89 | 0,33 / 0,71 | 0,42 / 1,03 |
| R150, sin región | 0,32 / 3,8 | 0,67 / 5,0 | 0,97 / 7,4 | 0,62 / 4,8 | 0,75 / 7,8 |
| R150, con región | 0,35 / 0,55 | 0,52 / 0,95 | 0,61 / 1,2 | 0,49 / 1,2 | 0,59 / 1,1 |

### 5.2 Lecturas (VERIFICADAS salvo que se indique)

1. **La región es la mejora más grande.** Con carga, 150 logins pasan de p50 13,4 s a 5,3 s; 30 logins, de 6,0 s a 2,4 s; `secure-signin` baja de 1,7 a 0,69 s con 30 logins.
2. **La base se mantiene.** Con región, `authz` y `personal_overview` quedan en ≈ 0,3–0,6 s (p50) y ≤ 1,2 s (p95) incluso con 150 logins. **El paso que crece es `secure-signin`** (0,69 s con 30, 0,96 s con 100 y 2,5 s con 150).
3. **El R30 sin región tuvo un parón compartido.** Los recorridos 7 a 20 de la ráfaga se frenaron al mismo tiempo (`setsession` ≈ 2,7 s en tres recorridos distintos, `authz` ≈ 3,6 s en dos), en Auth, RPC y REST a la vez. Es el patrón de una cola común, no de una consulta lenta. **INFERIDO:** el camino de las funciones desde `sa-east-1`. Con región desapareció, pero es **una sola corrida por brazo**; no se repitió el control.
4. **Hay sesgo de la PC del operador.** Es una IP y una conexión; su red afecta la medición (ver la tanda 1 de Chrome).
5. **Ruido entre corridas de la misma configuración (VERIFICADO):** el R100 con región dio panel p50 de **3,0 s** (17:16) y de **2,1 s** (19:25), ambos 100 de 100, con la misma configuración y las mismas cuentas. En la segunda, la sonda de latencia a Supabase daba ≈ 0,22 s (red tranquila). **Una diferencia de ≈ 1 s entre dos corridas sueltas está dentro del ruido**; hay que leer las comparaciones entre brazos (sin y con región) con esa cautela, y fiarse más de la dirección repetida en varios escalones que de la cifra de uno solo.

### 5.3 Rampa en Chrome real contra el dominio desplegado (`ems.ruizmier.dev`, **sin región**)

VERIFICADO el 19/11 (18:05–18:15 hora local). Cada usuario es un contexto de Chrome nuevo (sin caché ni sesión) con una cuenta real distinta; todos pulsan «Iniciar sesión» a la vez. Se comprobó antes, leyendo el bundle público, que el build apunta solo a `xcdc`. `secure-signin` se sirvió desde `sa-east-1` en todos (sin región, como se declaró). Los 4 escalones: 0 fallos de red, 0 avisos de CORS, compuertas OK (+1, +3, +5 y +10 sesiones).

| Usuarios concurrentes | Login OK | Panel con datos p50 / p95 | `secure-signin` p50 / p95 | `authz` p50 | `personal_overview` p50 / p95 | Carga de `/auth` p50 |
|---|---|---|---|---|---|---|
| 1 | 1 de 1 | 6,8 s | 2,9 s | 0,70 s | 0,62 s | 5,0 s |
| 3 | 3 de 3 | 5,8 / 5,8 s | 1,4 / 2,4 s | 0,36 s | 0,39 s | 3,0 s |
| 5 | 5 de 5 | 4,9 / 5,6 s | 1,5 / 2,4 s | 0,42 s | 0,37 s | 4,1 s |
| 10 | 10 de 10 | 6,8 / 7,1 s | 2,3 / 2,9 s | 0,53 s | 0,55 / 1,4 s | 3,7 s |
| **30** | **29 de 30** | **15,8 / 21,6 s** (máx. 28,3); **28 de 30 paneles** | 2,9 / 12,5 s | 1,7 s (p95 4,5) | 0,86 / 1,8 s | 6,2 s (p95 9,5) |

**N=30, no salió limpio (VERIFICADO):** un usuario recibió `net::ERR_CONNECTION_CLOSED` en `secure-signin` (la conexión se cerró; no es un 429 y `auth_login_attempts` no cambió), y otro hizo login y cargó `staff` pero nunca pidió `authz`: el panel no llegó a mostrarse en 90 s. Los demás: `secure-signin` en 2,1–3,3 s salvo dos atípicos de 12,5 y 24,4 s. Compuertas OK (+29 sesiones y tokens). **No se puede atribuir al servidor:** con 30 contextos de Chrome en una sola PC y una sola conexión, el cuello es la PC (ver la lectura 5). El mismo N=30 en k6 sin región, que no ejecuta JS, completó 30 de 30 (panel p50 6,0 s).

**Lecturas:**
1. **En el navegador el panel tarda ≈ 5–7 s,** unos **2–3 s más que k6** con el mismo número de usuarios y sin región (3,2–4,2 s). Esa diferencia es lo que k6 no mide: bajar y ejecutar el JS de lo que se abre tras el login y pintar. **Es casi la mitad de la espera, y la región no la reduce.**
2. **La base no se degrada de 1 a 10 usuarios:** `authz` y `personal_overview` se mantienen en ≈ 0,4–0,6 s. El N=1 salió más lento que N=3 y N=5; con tan pocas muestras es ruido (INFERIDO: arranque en frío de la función).
3. **La carga de `/auth` desde Railway tarda 3–5 s** con el navegador sin caché (primera visita). Es el servidor del frontend y la red, no Supabase. En visitas repetidas el JS queda en caché; no se midió.
4. **Se esperaba que la región bajara solo el tramo de `secure-signin` (≈ 1–1,5 s)**, no el del navegador. Medido con región: ver la comparación de abajo.
5. **(Corregida tras medir N=30 con región.)** Con 30 usuarios en Chrome contribuyen **la PC y el servidor**. La PC aporta: con región el panel sigue 8,6 s frente a 2,4 s de k6 con 30 logins, o sea ≈ 6 s de navegador, contra ≈ 2,5 s con 10 usuarios. Pero la PC **no era el único factor**: con región los 30 terminaron todos. La lectura inicial («se mide la PC») era solo en parte cierta.

   *Texto original, antes de medir con región:* **Con 30 usuarios en Chrome se mide la PC, no solo el servidor.** El panel pasa de 6,8 s (10 usuarios) a 15,8 s (30), y la carga de `/auth` de 3,7 a 6,2 s, mientras `personal_overview` se queda por debajo de 2 s. Treinta contextos de Chrome ejecutando la app a la vez saturan la CPU y la red de una sola PC. **INFERIDO**, no medido: no se registró la CPU de la PC durante la corrida. El valor de esta fila es la **comparación con el mismo N=30 con región** (la PC aporta lo mismo en los dos brazos), no la cifra absoluta.

#### Comparación sin región / con región en Chrome (`ems.ruizmier.dev`)

VERIFICADO el 19/11. **Sin región:** 18:05–18:14, build `index-ANJwM1ms.js`. **Con región:** 18:39–18:52, build `index-CjTREt9M.js`, tras poner `VITE_EDGE_REGION=us-west-2` en Railway y redesplegar (el nuevo build apareció en ≈ 1–2 min). En los 4 escalones con región, `secure-signin` se sirvió desde `us-west-2`; 0 fallos de red, 0 avisos de CORS y compuertas OK (+1, +3, +5 y +10 sesiones). Una sola corrida por brazo y escalón. N=30 con región se midió aparte, a las 19:16.

| Usuarios | Panel con datos p50, sin → con | Panel p95, sin → con | `secure-signin` p50, sin → con | `personal_overview` p50 | Carga de `/auth` p50, sin → con |
|---|---|---|---|---|---|
| 1 | 6,8 → **5,7 s** (−1,1 s) | — | 2,9 → 1,9 s | 0,62 → 0,72 s | 5,0 → 4,2 s |
| 3 | 5,8 → **4,7 s** (−1,1 s) | 5,8 → 4,7 s | 1,4 → 1,1 s | 0,39 → 0,47 s | 3,0 → 3,0 s |
| 5 | 4,9 → **3,8 s** (−1,0 s) | 5,6 → 4,5 s | 1,5 → 1,0 s | 0,37 → 0,35 s | 4,1 → 2,9 s |
| 10 | 6,8 → **5,3 s** (−1,5 s) | 7,1 → 5,8 s | 2,3 → 1,9 s | 0,55 → 0,36 s | 3,7 → 3,9 s |
| **30** | 15,8 → **8,6 s** (−7,2 s) | 21,6 → 10,1 s (máx. 28,3 → 13,4) | 2,9 → 2,6 s (p95 12,5 → 4,2) | 0,86 → 0,59 s | 6,2 → 3,0 s |

**N=30 con región (VERIFICADO, 19:16):** **30 de 30 logins y 30 de 30 paneles**, 0 fallos de red, 0 avisos de CORS, `secure-signin` desde `us-west-2`, compuertas OK (+30 sesiones y tokens). Sin región el mismo N=30 había dado 29 de 30 logins y 28 de 30 paneles.

**Ojo con la comparación del N=30:** la carga de `/auth` (que ocurre **antes** del login y no depende de la región) fue de 6,2 s sin región y de 3,0 s con región, o sea que **la red o la PC no estaban igual en las dos corridas** (18:20 contra 19:16). Parte de los −7,2 s del panel puede ser esa diferencia y no la región. Lo que sí se puede afirmar: con región, 30 usuarios concurrentes en esta PC terminan todos; el fallo del N=30 sin región **no era solo de la PC** (ver la lectura 5).

**Lecturas:**
1. **Con región el panel baja ≈ 1,0–1,5 s en los cuatro escalones** (≈ 15–25 %). Es una mejora consistente, no un ruido de una sola fila.
2. **`secure-signin` baja ≈ 0,3–1,0 s**, menos de lo que mostró k6 (con 30 logins bajó de 1,7 a 0,69 s). En el navegador el tramo es más corto en absoluto y lo domina la ida y vuelta de tu red hasta `us-west-2`.
3. **El resto no cambia:** `authz`, `personal_overview` y la carga de `/auth` quedan igual dentro del ruido. **La mayor parte de la espera sigue siendo del navegador** (descargar y ejecutar el JS de la app y pintar): el panel con región sigue en 4–5 s con 10 usuarios, frente a ≈ 3 s de k6.
4. **Limitaciones:** una corrida por brazo, N pequeño, tu red y tu PC, y las dos mediciones están separadas por ≈ 30 min.

---

## 6. El límite de Auth

### 6.1 Qué pasó (VERIFICADO)

Con los valores de fábrica, el primer R100 (100 logins en 15 s): los **primeros ≈ 38 pasaron** (en unos 6 s) y después pasó **≈ 1 cada 2 s**. 44 completos y 56 con `Request rate limit reached`. `secure-signin` lo devuelve como HTTP 200 con `code: UNKNOWN_ERROR`; el script lo clasifica como `auth429`. **`auth_login_attempts` no aumentó** (el bloqueo de cuenta no se activó).

### 6.2 Qué campo era (INFERIDO)

La forma observada (ráfaga de ≈ 30–38 más reposición de ≈ 0,5 por segundo) coincide con **`Rate limit for token refreshes` = 150 cada 5 min** (150/300 s = 0,5 por segundo), porque el login por contraseña pasa por el endpoint `/token`. La documentación de Supabase da por defecto 150 cada 5 min por IP para el *token* y **30 cada 5 min** para *sign-ups and sign-ins* ([Rate limits](https://supabase.com/docs/guides/auth/rate-limits)). Con el segundo habrían pasado ≈ 31, no 44, así que es el primero, o ambos a la vez.

### 6.3 Por IP: ¿del usuario o de la función? (NO CONFIRMADO)

`secure-signin` llama a Auth con `createClient(...).auth.signInWithPassword` (`supabase/functions/secure-signin/index.ts`, líneas 83–110) y, en lo leído, **no reenvía la IP del usuario**. Si Auth ve la IP de salida de la función, el límite «por IP» sería **compartido por todos los usuarios de `xcdc`**: 150 logins cada 5 min en total (0,5 por segundo) con los valores de fábrica, y no por oficina. **Hay que comprobarlo antes de dejar un valor permanente** (pendiente H-6-01 de la campaña).

### 6.4 Configuración usada en la prueba (VERIFICADO, capturas del panel)

Panel de Supabase de `xcdc`: **Authentication → Rate Limits**.

| Campo | Fábrica | Prueba (19/11) |
|---|---|---|
| Rate limit for token refreshes | 150 / 5 min | **3.000 / 5 min** |
| Rate limit for sign-ups and sign-ins | 30 / 5 min | **3.000 / 5 min** |
| Rate limit for token verifications | 30 / 5 min | 30 / 5 min (se subió por error y se devolvió) |
| Sending emails | **2 / h** | 2 / h (sin cambios) |
| Anonymous users, SMS, Web3 | 30 / h · 30 / h · 30 / 5 min | sin cambios |

**Capacidad en una ráfaga de 15 s ≈ 30 (ráfaga fija, INFERIDO) + 15 s × límite/300.** Con 3.000 cada 5 min (10 por segundo): ≈ 180, suficiente para 150 con margen. Con 1.500 (5 por segundo): ≈ 105, justo para 100.

**Decisión pendiente (§10):** qué valor dejar de forma permanente. Un límite alto reduce la protección contra fuerza bruta en Auth; queda como respaldo el bloqueo de cuenta de `check_login_allowed` dentro de `secure-signin`.

**Aparte:** *Sending emails* en 2 por hora es el valor del servicio de correo integrado de Supabase. Con 170 usuarios, el flujo de restablecer contraseña o confirmar cuenta se quedaría corto si pasa por ese límite. Depende de cómo esté configurado el correo (`auth-email-hook` y Graph), que no se revisó aquí.

---

## 7. Memoria y CPU de la base (capturas del panel, ventana 16:58–17:32, hora local)

| Métrica | Observación |
|---|---|
| Memoria total | 2,06 GB. Memoria usada + caché ≈ 1,8 GB; swap ≈ 200 MB, plano. |
| **Memory commitment** | Sube **escalonado** de ≈ 1,5 GB a ≈ 1,95 GB (≈ 17:12), ≈ 2,26 GB (≈ 17:17) y **2,34 GB** (17:31), con aviso *WARNING*, por encima de la línea amarilla (≈ 1,95 GB) y a **≈ 0,55 GB del límite de 2,89 GB**. No bajó entre corridas. |
| CPU (un punto por minuto) | Picos ≈ 8 % antes de las 17:15; ≈ 18 % hacia las 17:17 (R100 con región); ≈ 32 % hacia las 17:25 (R150 sin región); ≈ 29 % al final (R150 con región). |

**Cuidado con la CPU:** el gráfico es un promedio por minuto y las ráfagas duran 15–25 s. **Un 30 % promedio es compatible con picos mucho mayores**, así que este gráfico **no prueba** que la base no se saturó. La evidencia más sólida es otra: con región, `authz` y `personal_overview` se mantuvieron ≤ 1,2 s en p95 durante el R150; con una base ahogada habrían subido a varios segundos.

**Segunda captura, 17:19–17:49** (≈ 19 min después de la última corrida, las 17:30), VERIFICADO:

| Métrica | Observación |
|---|---|
| *Memory commitment* | **2,21 GB**, plano durante toda la ventana, con aviso *WARNING*. Bajó solo ≈ 0,13 GB desde el máximo de 2,34 GB y **no volvió a los ≈ 1,5 GB** de antes de las pruebas. Dos pequeños repuntes coinciden con los dos R150 (≈ 17:25 y ≈ 17:31). |
| Memoria usada + caché | **1,75 GB** de 2,04 GB (usada ≈ 1,0 GB, caché ≈ 0,75 GB); swap ≈ 200 MB, plano. |
| CPU | Picos de ≈ 33 % (≈ 17:25, R150 sin región) y ≈ 26 % (≈ 17:31, R150 con región); ahora **1,5 %**. Un repunte menor (≈ 6 %) hacia las 17:44 no corresponde a ninguna corrida mía: **sin explicar** (otra actividad en `xcdc`). |

**Lo que preocupa es la memoria, con un matiz:** el *commitment* no es la memoria realmente usada. La usada es ≈ 1,0 GB y la caché se libera si hace falta. Lo que sube y no baja es lo **comprometido** (reservas de procesos), que en una base Postgres suele venir de conexiones abiertas que no se cierran. Las conexiones se midieron después (ver abajo). El escalón de ≈ 0,7 GB que quedó tras las pruebas deja ≈ 0,7 GB hasta el límite de 2,89 GB. Concuerda con la campaña anterior (la Small llega justa de memoria; ver `small-capacidad-y-limites.md`).

**Tercera captura, 17:24–17:54** (≈ 24 min después de la última corrida), VERIFICADO: *memory commitment* **2,21 GB, plano y sin cambios**; usada + caché 1,73 GB; CPU 1,7 %.

**Conexiones a la base, ≈ 25 min después de la última corrida (`pg_stat_activity`, solo lectura), VERIFICADO:**

| Rol / aplicación | Estado | Conexiones |
|---|---|---|
| `authenticator` / PostgREST 14.5 | idle | **31** |
| `pgbouncer`, `pg_net`, `postgres_exporter`, `supabase_admin` (cada uno) | idle | 1 |
| `supabase_admin` / `pg_cron scheduler` | — | 1 |
| `postgres` / editor de consultas del panel (la propia consulta) | active | 1 |

**Total 43 de un máximo de 90 (≈ 48 %).** No hay conexiones `idle in transaction` ni consultas colgadas; la única activa es la consulta de diagnóstico. No aparecen conexiones propias de Auth.

**Lectura (INFERIDO, no medido):** el escalón de ≈ 0,7 GB comprometidos coincide con **las 31 conexiones de PostgREST** que quedaron abiertas tras la ráfaga (≈ 23 MB por conexión, del orden de lo que retiene un proceso de Postgres con sus cachés tras ejecutar RPC pesadas). Si es así: (a) **tiene techo**, porque el *pool* de PostgREST es de tamaño acotado y no crece con más usuarios; y (b) un reinicio lo bajaría, pero volvería a subir con la primera ráfaga. No se probó el reinicio.

**Veredicto de la observación (19–24 min sin carga):** **no fue transitorio dentro de ese plazo**; el nivel base de *commitment* quedó en ≈ 2,2 GB. **Pendiente de seguir observando** (por ejemplo al día siguiente, sin usuarios): si vuelve a ≈ 1,5 GB, fue por conexiones que se cierran con el tiempo; si se queda, es el nuevo nivel base y hay que mirar las conexiones activas (`pg_stat_activity` por estado, o el gráfico de conexiones del panel).

---

## 8. Lo que quedó en la base de `xcdc` por las pruebas

- **BORRADAS el 19/11 (tras las pruebas, a petición del operador):** las **767** sesiones de Auth creadas por las pruebas (149 usuarios distintos, ninguna anterior a las 19:00 UTC), con sus 767 refresh tokens (se borran en cascada). Se hizo en una sola transacción que **abortaba si el número no era exactamente 767** y acotada a la ventana 19:00–23:26 UTC (VERIFICADO: 0 sesiones y 0 refresh tokens restantes; `auth_login_attempts` 0, `user_roles` 168 y `staff` 168, sin cambios). **Queda pendiente la re-randomización de la contraseña común**, que es del operador. Lo que sigue describe lo que había antes del borrado.
- **Sesiones y tokens de Auth:** de las 11 de la línea base, el contador llegó a **≈ 570** (cada login deja una sesión y un refresh token vivos). **Rotar la contraseña no las cierra.** Hay que borrarlas por usuario y por fecha al terminar todas las pruebas, y **no** confiar en el contador de cada corrida: una corrida interrumpida a los 7 s dejó ≈ 47 sesiones que ningún resumen cuenta.
- **`last_sign_in_at`** de las cuentas usadas quedó con valor (antes vacío). **NO CONFIRMADO** que ningún flujo de primer ingreso de la app dependa de ese campo.
- **No se escribió** en `auth_login_attempts`, `user_roles`, `staff`, horas, períodos ni notificaciones.
- Alguien ajeno a las corridas vació 11 sesiones y `auth_login_attempts` entre dos corridas (aparece como un descenso del contador; no afecta a las compuertas, que miden diferencias).

---

## 9. Cómo repetir la prueba

Scripts en `bugs/tests/k6/produccion/fix/medicion_login/` (no versionados; hay que respaldarlos fuera de la PC).

```powershell
# 1) Plan: solo lectura, no envía tráfico a la API. Elige cuentas, verifica y muestra la frase.
.\lanzador_login_flujo.ps1 -Modo plan -Cohorte reales -Fase R100 -ConRegion

# 2) Corrida: exige la frase exacta; espera 6 min entre corridas de >= 10 logins.
.\lanzador_login_flujo.ps1 -Modo corrida -Cohorte reales -Fase R100 -ConRegion `
    -Aprobado 'loginflujo-r100-con-region-aprobado'
```

- `-Cohorte admin` usa solo la cuenta admin (un usuario repetido: sesgo optimista, no extrapolar).
- `assign-user-role` va omitido por defecto (el frontend ya no lo llama en el login); `-ConAssign` lo reactiva.
- Antes de una corrida con escrituras en `xcdc`: contraseña común puesta, red estable, y límites de Auth subidos si la fase es > 30 logins.
- Chrome con la cuenta admin (recorridos uno tras otro): `node medir_navegador_xcdc_admin.mjs --a <URL> --recorridos 5 --out <carpeta> --pw <carpeta con playwright-core>`, con la cuenta en la variable `NAV_CUENTAS_JSON`.
- **Chrome, rampa de usuarios concurrentes con cuentas reales distintas** (hasta 30; más allá se mide la PC, no el servidor):

```powershell
.\lanzador_navegador_xcdc.ps1 -Modo plan -N 10 -Region sin        # solo lectura; comprueba que el build apunta a xcdc
.\lanzador_navegador_xcdc.ps1 -Modo corrida -N 10 -Region sin `
    -Aprobado 'loginnavegador-n10-sin-region-aprobado'            # -Region declara cómo se desplegó la app; se contrasta con la región que sirvió secure-signin
```

---

## 10. Pendientes

| # | Qué | Quién |
|---|---|---|
| 1 | **Chrome contra el dominio desplegado: HECHO** sin región y con `VITE_EDGE_REGION=us-west-2` (§5.3, 1 a 10 usuarios; N=30 solo sin región, saturó la PC). La variable **ya está puesta en Railway** y el build vigente la contiene. Opcional: repetir una vez como control y medir N=30 con región para comparar con la fila que se saturó. | Agente, con orden |
| 2 | **Seguir observando el *memory commitment*** (24 min sin carga: 2,21 GB, no bajó a ≈ 1,5 GB; 43 de 90 conexiones, 31 de PostgREST en `idle`; ver §7). Mirarlo de nuevo al día siguiente sin usuarios. Opcional: reiniciar Postgres y repetir un R100 con región para confirmar que el *commitment* vuelve a ≈ 2,2 GB (techo del *pool*). | Operador |
| 3 | **Decidir el valor permanente** de *token refreshes* y *sign-ups and sign-ins*, y comprobar **de qué IP cuenta el límite** (§6.3). | Operador / seguridad |
| 4 | **Decidir si la Small alcanza** a la vista de la memoria (§7) o si conviene subir de plan antes de abrir. Es una decisión de costo. | Operador |
| 5 | **Sesiones y refresh tokens: BORRADOS** (767, §8). **Falta re-randomizar** la contraseña común de las cuentas. Cualquier prueba nueva dejará sesiones nuevas que habrá que borrar igual. | Operador |
| 6 | Confirmar que ningún flujo de la app depende de `last_sign_in_at` vacío. | Otro frente |
| 7 | **Flujo semanal de 100 ciclos** (login → timesheet → envío → aprobación): el script `flujo_semanal.js` aún limita la lista de planes a 10; hay que subir el guardia a 100. Los 100 empleados también hacen login: repartir el arranque (`K6_FS_VENTANA_S` ≥ 200 s) o tener los límites subidos. Requiere correos apagados, crones `notif-*` pausados y una frase por fase. | Agente, con orden |
| 8 | **Revisar el mensaje que ve el usuario** cuando `secure-signin` devuelve `Request rate limit reached`; si no dice «inténtalo en unos segundos», corregirlo. No se ha revisado. | Código |
| 9 | Repetir el R30 sin región como **control** (una sola corrida por brazo hoy). | Agente, con orden |
| 10 | *Sending emails* = 2 / h (§6.4): comprobar si afecta a los correos de Auth con 170 usuarios. | Otro frente |

---

## 11. Limitaciones

- Todas las cifras de k6 son **desde una sola IP y una sola PC**, con la red del operador. No incluyen JS ni pintado.
- Una corrida por configuración; los percentiles con N pequeño (3, 5, 10, 30) son poco finos.
- El primer R100 y los escalones previos usaron la **v14** de `secure-signin`; el resto, la **v16**. No se repitió el escalón bajo con la v16.
- Las horas de los gráficos del panel son aproximadas (±1 min).
- Estos resultados son de **`xcdc` Small con datos reales**. No son extrapolables a Test (Nano).
