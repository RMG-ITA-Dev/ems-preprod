--
-- NOTIFICACIONES 01 — catálogo, lectura y contadores.
--
-- Espejo deliberado del catálogo de autorización (cero_13): la matriz de negocio se mantiene
-- fuera del código y se convierte en el seed (archivo 02), y una sola función-portón decide
-- quién recibe qué. Igual que nadie
-- escribe `role IN (...)` en una policy porque existe has_permission(), nadie debe decidir
-- destinatarios a mano en un trigger: para eso está notify_staff().
--
--   authorization_roles            -> (se reutiliza tal cual, FK)
--   authorization_permissions      -> notification_types
--   authorization_role_permissions -> notification_role_types
--   (sin equivalente)              -> notifications   <- instancias de evento
--
-- DOS FORMAS DE ENTREGA:
--   'event'     una fila por suceso, con leído/no leído. Avisa la TRANSICIÓN.
--   'aggregate' no se persiste: se calcula al vuelo. Mide el BACKLOG.
--   'email'     reservado para la fase de Microsoft Graph; hoy nada lo consume.
-- Un mismo hecho puede tener las dos formas cuando puede apilarse: el evento avisa que pasó,
-- el contador recuerda que sigue sin resolverse. En el panel nunca aparecen juntos.
--
-- ALCANCE (`scope_key`): describe QUÉ registros disparan la notificación para ese rol
-- (`own`, `assigned`, `practice`, `department`, `society`, `firm`). notify_staff() NO lo
-- evalúa — sólo verifica elegibilidad rol×tipo. Quien calcula los destinatarios concretos es
-- el disparador de cada módulo (archivo 03 y siguientes), y `scope_key` es su especificación.
--
-- Orden: este archivo primero, el seed (02) después — el seed tiene FK a notification_types.
-- Idempotente de punta a punta: re-pegable en el SQL Editor tras una aplicación parcial.
--

-- =====================================================================
-- A) Catálogo de tipos
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.notification_types (
    type_key      text PRIMARY KEY,
    module_key    text NOT NULL,
    label_key     text NOT NULL,
    delivery      text NOT NULL,
    display_order integer NOT NULL DEFAULT 0,
    is_active     boolean NOT NULL DEFAULT true,
    -- Segundo eje, independiente de `delivery` (D-44): si el tipo ademas sale por correo. La
    -- bandeja de salida y la compuerta viven en la migracion 04; la columna vive aca porque el
    -- seed la escribe, y el seed corre antes.
    email_enabled boolean NOT NULL DEFAULT false,
    created_at    timestamp with time zone NOT NULL DEFAULT now(),
    updated_at    timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT notification_types_delivery_check
      CHECK (delivery IN ('event', 'aggregate', 'email')),
    CONSTRAINT notification_types_key_not_empty
      CHECK (btrim(type_key) <> '')
);

-- `CREATE TABLE IF NOT EXISTS` no agrega columnas a una tabla que ya existe: este ALTER es
-- lo que pone `email_enabled` en los ambientes donde este archivo ya se aplico antes de la
-- fase de correos. Desde cero es un no-op.
ALTER TABLE public.notification_types
  ADD COLUMN IF NOT EXISTS email_enabled boolean NOT NULL DEFAULT false;

COMMENT ON TABLE public.notification_types IS
  'Catálogo de tipos de notificación. Las filas las siembra la migración 02, que es un archivo generado: no editarlas a mano.';
COMMENT ON COLUMN public.notification_types.delivery IS
  'event = una fila por suceso en public.notifications; aggregate = contador calculado al vuelo, nunca se persiste; email = solo correo, sin fila en la campana (los recordatorios periodicos).';
COMMENT ON COLUMN public.notification_types.email_enabled IS
  'Si el tipo ademas sale por correo (D-44). Independiente de delivery: un event puede mandar los dos, y un email solo correo.';
COMMENT ON COLUMN public.notification_types.label_key IS
  'Clave i18n: notifications.types.<type_key>, en src/locales/{es,en}.json.';

-- =====================================================================
-- B) Matriz rol × tipo
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.notification_role_types (
    role_key   text NOT NULL REFERENCES public.authorization_roles(role_key) ON DELETE CASCADE,
    type_key   text NOT NULL REFERENCES public.notification_types(type_key) ON DELETE CASCADE,
    scope_key  text NOT NULL,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY (role_key, type_key),
    CONSTRAINT notification_role_types_scope_check
      CHECK (scope_key IN ('own', 'assigned', 'practice', 'department', 'society', 'firm'))
);

CREATE INDEX IF NOT EXISTS idx_notification_role_types_type
  ON public.notification_role_types (type_key);

COMMENT ON TABLE public.notification_role_types IS
  'Matriz rol x tipo de notificación (una fila = una concesión). Las siembra la migración 02, que es un archivo generado: no editarlas a mano.';
COMMENT ON COLUMN public.notification_role_types.scope_key IS
  'Qué registros disparan la notificación para ese rol. Lo consume el disparador de cada módulo; notify_staff() no lo evalúa.';

-- =====================================================================
-- C) Instancias de evento
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.notifications (
    notification_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    recipient_staff_id uuid NOT NULL REFERENCES public.staff(staff_id) ON DELETE CASCADE,
    type_key           text NOT NULL REFERENCES public.notification_types(type_key) ON DELETE CASCADE,
    entity_id          text,
    payload            jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at         timestamp with time zone NOT NULL DEFAULT now(),
    read_at            timestamp with time zone,
    -- Descarte: la "x" de cada fila. La razón por la que NO es un DELETE está en H.2 — esta
    -- fila es también el registro de que el aviso ya se emitió, y los emisores del cron lo
    -- consultan para no repetirlo. Borrándola, descartar un aviso lo hacía volver al día
    -- siguiente, con un correo nuevo detrás.
    dismissed_at       timestamp with time zone
);

-- El CREATE la declara para el replay desde cero; el ALTER la agrega donde la tabla ya existe.
--
-- VA ACA, pegado al CREATE TABLE, y no mas abajo: los dos indices parciales de abajo la usan en
-- su WHERE, y el COMMENT ON COLUMN la nombra. Con el ALTER despues de ellos, re-pegar el archivo
-- sobre una base que ya tenia la tabla SIN la columna moria con
-- `ERROR: 42703: column "dismissed_at" does not exist` antes de llegar a agregarla — o sea que
-- la parte del archivo que existe para arreglar esa base era justamente la que no se alcanzaba.
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS dismissed_at timestamp with time zone;

-- La bandeja del usuario, que es lo descartado. Todas las lecturas del panel filtran
-- `dismissed_at IS NULL`, así que el índice lo hace también: lo descartado se queda en la tabla
-- como registro de emisión, no como algo que alguien vaya a leer.
DROP INDEX IF EXISTS public.idx_notifications_inbox;
CREATE INDEX IF NOT EXISTS idx_notifications_inbox
  ON public.notifications (recipient_staff_id, created_at DESC)
  WHERE dismissed_at IS NULL;
-- Contador de no leídas: parcial, para que no crezca con el histórico ya leído ni con lo
-- descartado.
DROP INDEX IF EXISTS public.idx_notifications_unread;
CREATE INDEX IF NOT EXISTS idx_notifications_unread
  ON public.notifications (recipient_staff_id)
  WHERE read_at IS NULL AND dismissed_at IS NULL;
-- El patrón de los emisores del cron: "¿ya avisé de esto?". Va por tipo + entidad e incluye lo
-- descartado a propósito — es justamente lo que tiene que seguir encontrando.
CREATE INDEX IF NOT EXISTS idx_notifications_emitidas
  ON public.notifications (type_key, entity_id, recipient_staff_id);

COMMENT ON TABLE public.notifications IS
  'Instancias de notificación de tipo event. Se escriben ÚNICAMENTE vía notify_staff(); no hay policy de INSERT para authenticated. Una fila descartada (dismissed_at) NO se borra: es el registro de que el aviso ya salió, y sin ella los emisores del cron lo repiten.';
COMMENT ON COLUMN public.notifications.dismissed_at IS
  'Cuando el usuario apreto la "x". La fila deja de verse pero sobrevive como registro de emision, para que el cron no vuelva a avisar lo mismo. La borra el cron de retencion.';

-- =====================================================================
-- C.2) La bandeja de salida de correos
-- =====================================================================
---------------------------------------------------------------------
--
-- Por qué una tabla y no llamar a la función de correo desde el trigger: el envío no puede vivir
-- dentro de la transacción de negocio. Si Graph tarda 20 s, la aprobación de la OT tarda 20 s; y si
-- el envío falla, no puede tumbar el INSERT del hecho. La bandeja desacopla las dos cosas y deja
-- rastro de qué se mandó, a quién y con qué error.

CREATE TABLE IF NOT EXISTS public.notification_emails (
    email_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- La idempotencia. Para lo derivado de un suceso es el notification_id; para un recordatorio,
    -- `type_key|staff_id|ventana`. Un cron que corre dos veces manda un correo, no dos.
    dedupe_key         text NOT NULL UNIQUE,
    notification_id    uuid REFERENCES public.notifications(notification_id) ON DELETE SET NULL,
    recipient_staff_id uuid NOT NULL REFERENCES public.staff(staff_id) ON DELETE CASCADE,
    to_email           text NOT NULL,
    -- El nombre se congela al encolar y no se resuelve al enviar: el correo saluda a quien era
    -- destinatario cuando ocurrio el hecho, y una baja o un cambio de apellido en el medio no
    -- deberia cambiar un mensaje ya generado.
    to_name            text,
    type_key           text NOT NULL REFERENCES public.notification_types(type_key) ON DELETE CASCADE,
    entity_id          text,
    payload            jsonb NOT NULL DEFAULT '{}'::jsonb,
    status             text NOT NULL DEFAULT 'pending',
    attempts           integer NOT NULL DEFAULT 0,
    last_error         text,
    created_at         timestamp with time zone NOT NULL DEFAULT now(),
    sent_at            timestamp with time zone,
    -- Cuando el drenaje se llevo esta fila. Es lo que convierte `sending` en un ARRIENDO con
    -- vencimiento en vez de un estado del que no se vuelve: sin esta columna, una invocacion
    -- que muere despues de reclamar y antes de cerrar deja la fila en `sending` para siempre,
    -- porque el claim siguiente solo mira `pending`. Con 50 envios en serie contra Graph,
    -- una corrida cortada por el limite de la edge function sepultaba el resto del lote.
    claimed_at         timestamp with time zone,
    CONSTRAINT notification_emails_status_check
      CHECK (status IN ('pending', 'sending', 'failed', 'sent'))
);

-- Igual que `email_enabled`: el CREATE las declara para el replay desde cero, y el ALTER las
-- agrega donde la tabla ya existe. Tambien pegadas al CREATE TABLE, por la misma razon que
-- `dismissed_at` arriba: el COMMENT ON COLUMN de `claimed_at` la nombra, y cualquier indice que
-- se agregue despues las tendria disponibles sin pensarlo.
ALTER TABLE public.notification_emails
  ADD COLUMN IF NOT EXISTS to_name text;
ALTER TABLE public.notification_emails
  ADD COLUMN IF NOT EXISTS claimed_at timestamp with time zone;

-- El único patrón de lectura del drenaje: lo reclamable, más viejo primero. Incluye `sending`
-- porque el claim también recoge los arriendos vencidos, y un índice sólo sobre `pending` dejaba
-- ese segundo brazo en seq scan.
DROP INDEX IF EXISTS public.idx_notification_emails_pendientes;
CREATE INDEX IF NOT EXISTS idx_notification_emails_reclamables
  ON public.notification_emails (created_at)
  WHERE status IN ('pending', 'sending');

COMMENT ON TABLE public.notification_emails IS
  'Bandeja de salida de correos. Se escribe UNICAMENTE via notify_staff(); la drena la edge function send-notification-emails. Sin policies: no se lee desde el cliente.';
COMMENT ON COLUMN public.notification_emails.dedupe_key IS
  'Clave de idempotencia. Derivado de un suceso: el notification_id. Recordatorio: type_key|staff_id|ventana.';
COMMENT ON COLUMN public.notification_emails.claimed_at IS
  'Cuando el drenaje reclamo la fila. Vence a los 15 minutos: un sending mas viejo que eso es una invocacion que murio sin cerrar, y el claim siguiente lo vuelve a tomar. NULL cuando la fila no esta en manos de nadie.';
COMMENT ON COLUMN public.notification_emails.notification_id IS
  'La fila de la campana que lo origino, si la hay. NULL en los recordatorios (delivery=email) y cuando la notificacion se descarta: el correo ya mandado sigue siendo un hecho.';

ALTER TABLE public.notification_emails ENABLE ROW LEVEL SECURITY;

-- Sin policies a propósito: sólo `service_role` toca esta tabla, y `service_role` no evalúa RLS.
REVOKE ALL ON TABLE public.notification_emails FROM PUBLIC;
REVOKE ALL ON TABLE public.notification_emails FROM anon, authenticated;
GRANT ALL ON TABLE public.notification_emails TO service_role;


-- =====================================================================
-- C.3) De dónde vino un cambio de rol
-- =====================================================================
--
-- `auth.role.changed` manda correo (D-44), y el texto dice una cosa distinta según el cambio haya
-- sido directo o derivado de la categoría — el rol se deriva de ella (`sync_user_role_from_category`,
-- 0820-182), así que cambiar la categoría de alguien también dispara el aviso.
--
-- El trigger está sobre `user_roles` y ve el resultado, no la causa. La causa la anota quien la
-- conoce, en una variable de sesión local a la transacción (ver FASE 3.j en el archivo 03), y el
-- trigger la copia al payload. Determinístico, en vez de adivinar mirando si la categoría cambió
-- cerca en el tiempo.

CREATE OR REPLACE FUNCTION public.notif_origen_cambio_rol() RETURNS text
    LANGUAGE sql STABLE
    AS $BODY$
  SELECT COALESCE(NULLIF(current_setting('ems.role_change_source', true), ''), 'direct');
$BODY$;

COMMENT ON FUNCTION public.notif_origen_cambio_rol() IS
  'De donde vino el cambio de rol en curso: category si lo escribio sync_user_role_from_category, direct en cualquier otro caso. Lo consume el payload de auth.role.changed para elegir el texto del correo.';

-- =====================================================================
-- D) notify_staff() — el portón único
-- =====================================================================
--
-- No se llama `notify` a propósito: NOTIFY es una sentencia de PostgreSQL (LISTEN/NOTIFY) y
-- el choque de nombres confunde más de lo que ahorra.
--
-- Devuelve NULL —sin error— cuando el destinatario no corresponde. Eso es deliberado: un
-- disparador puede llamar a notify_staff() para todos los candidatos y dejar que la matriz
-- filtre, sin envolver cada llamada en un IF.
--
-- ---------------------------------------------------------------------
-- D.1) Qué permiso exige la pantalla a la que lleva un aviso
-- ---------------------------------------------------------------------
--
-- Espejo de `MODULE_ROUTE_PERMISSION` / `TYPE_ROUTE_PERMISSION` (src/lib/notifications.ts).
--
-- Por qué vive en la base y no en las plantillas: el panel chequea el permiso con `can()`, que
-- lee la sesión del navegador. El correo no tiene sesión — lo arma un cron, horas después y para
-- otra persona—, así que el único momento en que se sabe quién es el destinatario es el enqueue.
-- Ahí `notify_staff` ya tiene su `role_key`, y la matriz está a un JOIN.
--
-- Sin esto, `rutas.ts` mandaba a todos a la misma pantalla y quien no podía abrirla recibía un
-- botón que lleva a "Sin acceso": risk_partner y risk_supervisor en los avisos de riesgo, senior
-- y collections_analyst en los de plan de pagos. La excepción a mano de `engagement.sqr_assigned`
-- era un parche de este mismo agujero, y tapaba dos tipos de los muchos.
--
-- NULL = esa pantalla no exige permiso, o el módulo todavía no rutea a ninguna.
--
-- Un recordatorio que resume colas de PANTALLAS DISTINTAS no tiene un permiso por tipo: tiene
-- uno por contador, igual que ya tenía un destino por contador. Por eso entra el payload.
DROP FUNCTION IF EXISTS public.notif_contador(jsonb, text);

CREATE FUNCTION public.notif_contador(p_payload jsonb, p_clave text) RETURNS integer
    LANGUAGE sql IMMUTABLE
    AS $$
  -- Espejo de `conteoDeConcepto` en
  -- supabase/functions/_shared/plantillas/constants/recordatorios.ts: un bucket es
  -- `{"count": n}`, y lo que no sea un número cuenta como cero. El `trunc` y el `GREATEST`
  -- están para que un payload raro no haga fallar un INSERT de notificación.
  SELECT CASE
    WHEN jsonb_typeof(COALESCE(p_payload, '{}'::jsonb) -> p_clave -> 'count')
           IS DISTINCT FROM 'number'
      THEN 0
    ELSE GREATEST(trunc((p_payload -> p_clave ->> 'count')::numeric)::integer, 0)
  END;
$$;

COMMENT ON FUNCTION public.notif_contador(jsonb, text) IS
  'Lee el contador de un bucket de recordatorio (`{"count": n}`) del payload. Cero si el bucket falta o no trae numero. Espejo de conteoDeConcepto en plantillas/constants/recordatorios.ts.';

DROP FUNCTION IF EXISTS public.notif_permiso_de_ruta(text, text);
DROP FUNCTION IF EXISTS public.notif_permiso_de_ruta(text, text, jsonb);

CREATE FUNCTION public.notif_permiso_de_ruta(p_type_key text, p_module_key text, p_payload jsonb)
    RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT CASE
    -- Los dos avisos de envío AJENO van al detalle de aprobación, no a la hoja propia.
    WHEN p_type_key IN ('timesheet.weekly_submitted', 'timesheet.team_submitted_for_approval')
      THEN 'timesheet_approval.read'
    -- El recordatorio de aprobaciones resume CUATRO colas (1110-220: + por_aprobar) en pantallas distintas, y el
    -- botón apunta a la del primer contador con número (`DESTINOS_POR_CONCEPTO`, en
    -- supabase/functions/_shared/plantillas/constants/recordatorios.ts). El permiso tiene que
    -- salir del MISMO contador: gatear el tipo entero por el permiso de su módulo mandaba a
    -- todos a `timesheet.read`, y `hr_manager` —que por la matriz sólo recibe el bucket de
    -- capacitación— no lo tiene. Perdía el botón a `/timesheet/approvals`, que SÍ puede
    -- abrir: tiene `timesheet_approval.read` con alcance `assigned_engagements` desde 0817-180.
    --
    -- El orden de los WHEN es el orden de prioridad de allá, y tiene que seguir siéndolo: si
    -- divergen, el correo gatea por una pantalla y linkea a otra.
    WHEN p_type_key = 'approval.reminder.weekly' THEN
      CASE
        -- 1110-220 (D10): las líneas de horas que el destinatario aprueba van primero, a la bandeja.
        WHEN public.notif_contador(p_payload, 'por_aprobar')  > 0 THEN 'timesheet_approval.read'
        WHEN public.notif_contador(p_payload, 'capacitacion') > 0 THEN 'timesheet_approval.read'
        WHEN public.notif_contador(p_payload, 'encargos')     > 0 THEN 'engagement.read'
        WHEN public.notif_contador(p_payload, 'lineas')       > 0 THEN 'timesheet.read'
        -- Sin ningún contador poblado el destino cae a `RUTAS_RECORDATORIO`, que para este tipo
        -- es `/timesheet/approvals`. `notif_emit_approval_reminder_weekly` no emite con total 0,
        -- así que esto es una red, no un caso esperado.
        ELSE 'timesheet_approval.read'
      END
    -- El recordatorio semanal de fondos NO va a la lista de solicitudes: sus cuatro contadores
    -- son colas de Contabilidad y viven en /fund-requests/disbursements, que exige su propio
    -- permiso. `accounting_analyst` recibe el recordatorio y NO lo tiene, asi que sin esta
    -- excepcion el correo le ofrecia un boton a "Sin acceso".
    WHEN p_type_key = 'fund.reminder.weekly' THEN 'fund_disbursement.read'
    -- Calendario de gastos (Fase 3): el recordatorio de revisión no es de una solicitud sino de
    -- la bandeja de Contabilidad.
    WHEN p_type_key = 'fund.expense.review_reminder' THEN 'fund_disbursement.read'
    WHEN p_module_key = 'fund_request'       THEN 'fund_request.read'
    WHEN p_module_key = 'work_order'         THEN 'work_order.read'
    WHEN p_module_key = 'engagement'         THEN 'engagement.read'
    -- `worksheet.sent_to_quality` es campana pura (email_enabled = false), asi que este
    -- WHEN no apaga ningun boton hoy: esta para que el espejo con
    -- MODULE_ROUTE_PERMISSION no quede cojo si el tipo pasa a mandar correo.
    WHEN p_module_key = 'worksheet'          THEN 'worksheet.read'
    -- El destino de estos tres es la pantalla PROPIA (su hoja, su cronómetro), no una bandeja
    -- de otros: por eso `timesheet.read` / `time_entry.read`, que sí tienen los 17 roles que
    -- reportan horas, con alcance `own`.
    --
    -- `timesheet_approval` cae acá sólo para lo que queda del módulo después de las dos
    -- excepciones de arriba: hoy, nada que se encole. Sus tipos son `approval.reminder.weekly`
    -- (resuelto por contador) y `approval.training_pending`, que es `aggregate` y nunca llega a
    -- `notify_staff`. Se deja porque el default correcto para una bandeja de aprobación de UN
    -- tipo nuevo no es obvio, y fallar hacia el permiso más común avisa sin enlace en vez de
    -- linkear a "Sin acceso".
    WHEN p_module_key = 'timesheet'          THEN 'timesheet.read'
    WHEN p_module_key = 'timesheet_approval' THEN 'timesheet.read'
    WHEN p_module_key = 'tracker'            THEN 'time_entry.read'
    WHEN p_module_key = 'client'             THEN 'client.read'
    -- El módulo `auth` cubre cuentas Y personal, y las dos mitades terminan en la ficha de staff.
    WHEN p_module_key = 'auth'               THEN 'staff.read'
    ELSE NULL
  END;
$$;

COMMENT ON FUNCTION public.notif_permiso_de_ruta(text, text, jsonb) IS
  'Permiso que exige la pantalla destino de un aviso, espejo de MODULE_ROUTE_PERMISSION/TYPE_ROUTE_PERMISSION en src/lib/notifications.ts. NULL si esa pantalla no exige ninguno. Para approval.reminder.weekly sale del contador poblado del payload, igual que su ruta (DESTINOS_POR_CONCEPTO). Lo usa notify_staff() para apagar el enlace del correo cuando el destinatario no puede abrirla.';

CREATE OR REPLACE FUNCTION public.notify_staff(
    p_type_key           text,
    p_recipient_staff_id uuid,
    p_entity_id          text  DEFAULT NULL,
    p_payload            jsonb DEFAULT '{}'::jsonb
) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_delivery        text;
  v_email_enabled   boolean;
  v_module_key      text;
  v_permiso         text;
  v_payload         jsonb := COALESCE(p_payload, '{}'::jsonb);
  v_role_key        text;
  v_scope_key       text;
  v_notification_id uuid;
  v_email           text;
  v_nombre          text;
  v_dedupe          text;
BEGIN
  IF p_type_key IS NULL OR p_recipient_staff_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- El tipo debe existir y estar activo. Un type_key con typo no crea filas huérfanas.
  SELECT nt.delivery, nt.email_enabled, nt.module_key
    INTO v_delivery, v_email_enabled, v_module_key
    FROM public.notification_types nt
   WHERE nt.type_key = p_type_key
     AND nt.is_active;

  -- Los `aggregate` se calculan al vuelo: no se persisten ni se mandan.
  IF v_delivery IS NULL OR v_delivery = 'aggregate' THEN
    RETURN NULL;
  END IF;

  -- Rol del DESTINATARIO (no del que dispara). Sin cuenta vinculada o sin rol, no hay aviso.
  -- El correo se trae acá mismo: es la misma fila.
  SELECT ur.role_key, s.email,
         btrim(COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, ''))
    INTO v_role_key, v_email, v_nombre
    FROM public.staff s
    JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
   WHERE s.staff_id = p_recipient_staff_id
     AND s.is_active
     AND s.deleted_at IS NULL;

  IF v_role_key IS NULL THEN
    RETURN NULL;
  END IF;

  -- El portón: la matriz decide, y de paso dice con qué alcance.
  SELECT nrt.scope_key INTO v_scope_key
    FROM public.notification_role_types nrt
   WHERE nrt.role_key = v_role_key
     AND nrt.type_key = p_type_key;

  IF v_scope_key IS NULL THEN
    RETURN NULL;
  END IF;

  -- El enlace se apaga ACÁ y no al renderizar: el correo no tiene sesión contra la cual chequear
  -- permisos, así que la única oportunidad de saber si el destinatario puede abrir la pantalla es
  -- este momento, donde ya está resuelto su rol. `rutas.ts` sólo obedece la marca.
  --
  -- Marcarlo, y no omitir el aviso: que no pueda abrir la pantalla no significa que el hecho no
  -- le importe. El correo sale igual, con su resumen, y el botón lleva al inicio de EMS.
  --
  -- 1028-213 (D-17, AC-32): los avisos de Riesgos de la OT (submitted_risk, risk.resubmitted, emergency.step1_done y emergency.deadline_passed) llevan a /risks/:woId para los roles que
  -- tienen work_order.risk.read (risk_partner, risk_supervisor, admin). Se marca con payload.ruta = 'risks'
  -- (lo lee rutas.ts) y NO se marca sin_ruta: risk_supervisor ya no tiene work_order.read, que es el
  -- permiso del destino /work-orders. Para cualquier otro rol sigue la lógica de siempre.
  IF p_type_key IN ('wo.submitted_risk', 'wo.risk.resubmitted', 'wo.emergency.step1_done', 'wo.emergency.deadline_passed')
     AND EXISTS (
       SELECT 1 FROM public.authorization_role_permissions arp
        WHERE arp.role_key = v_role_key
          AND arp.permission_key = 'work_order.risk.read'
     ) THEN
    v_payload := v_payload || jsonb_build_object('ruta', 'risks');
  ELSE
    v_permiso := public.notif_permiso_de_ruta(p_type_key, v_module_key, v_payload);
    IF v_permiso IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.authorization_role_permissions arp
          WHERE arp.role_key = v_role_key
            AND arp.permission_key = v_permiso
       ) THEN
      v_payload := v_payload || jsonb_build_object('sin_ruta', true);
    END IF;
  END IF;

  -- La campana, sólo para los tipos que viven ahí.
  IF v_delivery = 'event' THEN
    INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id, payload)
    VALUES (p_recipient_staff_id, p_type_key, p_entity_id, v_payload)
    RETURNING notification_id INTO v_notification_id;
  END IF;

  -- El correo. Tres condiciones, y las tres tienen que darse:
  --
  --   * el tipo está marcado en la matriz (D-44),
  --   * el destinatario tiene correo cargado — sin `staff.email` no hay a dónde mandarlo, y
  --   * el alcance no es `firm`, SALVO que sea un recordatorio.
  --
  -- Lo último es la regla que reemplaza a marcar 419 celdas: `firm` significa "ve toda la firma".
  -- Por campana eso es una lista; por correo POR SUCESO sería un mensaje por cada hecho de la
  -- empresa. La excepción es el recordatorio (`delivery = 'email'`), que es justamente el formato
  -- que le sirve a ese destinatario: un resumen por semana en vez de cien avisos sueltos.
  -- Excluirlo de los dos lo dejaría sin ninguna vía de correo, que no es lo que se decidió.
  IF v_email_enabled
     AND v_email IS NOT NULL
     AND btrim(v_email) <> ''
     AND (v_scope_key <> 'firm' OR v_delivery = 'email') THEN

    -- Para un evento alcanza el notification_id. Un recordatorio (delivery='email') no tiene, y
    -- su unicidad la define quien llama: pasa la ventana en el payload (`dedupe`), y si no la
    -- pasa cae a la fecha, que es la cadencia más fina que tiene sentido para un recordatorio.
    v_dedupe := COALESCE(
      v_notification_id::text,
      p_type_key || '|' || p_recipient_staff_id::text || '|' ||
        COALESCE(v_payload->>'dedupe', to_char(now(), 'YYYY-MM-DD')));

    INSERT INTO public.notification_emails
      (dedupe_key, notification_id, recipient_staff_id, to_email, to_name, type_key,
       entity_id, payload)
    VALUES
      (v_dedupe, v_notification_id, p_recipient_staff_id, btrim(v_email),
       NULLIF(v_nombre, ''), p_type_key, p_entity_id, v_payload)
    ON CONFLICT (dedupe_key) DO NOTHING;
  END IF;

  RETURN v_notification_id;
END;
$$;

COMMENT ON FUNCTION public.notify_staff(text, uuid, text, jsonb) IS
  'Porton unico de escritura. Inserta en la campana si delivery=event, y encola correo si el tipo tiene email_enabled, el destinatario tiene staff.email y su alcance no es firm (D-44). Marca el payload con sin_ruta=true cuando el rol del destinatario no tiene el permiso que exige la pantalla destino (notif_permiso_de_ruta), para que el correo no le ofrezca un boton a "Sin acceso". Devuelve el notification_id, o NULL si no corresponde (tambien cuando solo se encolo correo).';

-- Sin GRANT a `authenticated` a propósito: nadie notifica a mano desde el cliente. Los
-- disparadores de Fase 3+ deben ser SECURITY DEFINER (propiedad del owner) para poder
-- llamarla — un trigger sin SECURITY DEFINER corre como el usuario que hizo el INSERT y
-- se topa con "permission denied for function notify_staff". Es el comportamiento buscado.
REVOKE ALL ON FUNCTION public.notify_staff(text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.notify_staff(text, uuid, text, jsonb) TO service_role;

-- =====================================================================
-- E) Vista legacy de la campana: expone `seen_at`
-- =====================================================================
--
-- `vw_staffing_alerts` (cero_02) alimenta el feed histórico de la campana. El mecanismo de
-- "visto" estaba construido a medias: existen la tabla `staff_alert_seen`, el hook que la
-- escribe y el frontend que evalúa `!a.seen_at`, pero la vista NUNCA devolvió esa columna.
-- Consecuencia: el panel marcaba todo como visto en cada apertura, nadie leía el resultado, y
-- el contador no bajaba nunca. Se agrega la columna que faltaba y nada más — el fan-out de
-- destinatarios sigue como estaba, y la vista entera se reemplaza por este catálogo cuando
-- sus 4 tipos migren a `notification_types`.
--
-- La vista es `security_invoker` y `staff_alert_seen` tiene RLS de sólo-lo-propio, así que el
-- LEFT JOIN no puede filtrar el "visto" de otro: si su fila no es visible, da NULL y la
-- alerta aparece como no vista. Correcto.
--
-- Se reemplaza con CREATE OR REPLACE y no con DROP + CREATE porque así preserva permisos y
-- dependencias. La lista de columnas crece al final, que es lo único que CREATE OR REPLACE
-- permite.
--

CREATE OR REPLACE VIEW public.vw_staffing_alerts WITH (security_invoker='true') AS
WITH base AS (
 SELECT 'timesheet_pending_approval'::text AS alert_type,
    c.category_name,
    (((((s_sub.first_name)::text || ' '::text) || (s_sub.last_name)::text) || ' — '::text) || (e.engagement_name)::text) AS description,
    tla.created_at AS detected_at,
    e.engagement_id,
    e.engagement_name,
    e.engagement_code,
    (tla.approval_id)::text AS entity_id,
        CASE
            WHEN (tla.created_at < (now() - '3 days'::interval)) THEN 'high'::text
            ELSE 'medium'::text
        END AS priority_level,
    apr.staff_id,
    (((s_apr.first_name)::text || ' '::text) || (s_apr.last_name)::text) AS staff_name,
    (1)::numeric AS required_count,
    tp.week_start_date AS start_date,
    (tp.week_start_date + 6) AS end_date
   FROM (((((public.timesheet_line_approvals tla
     JOIN public.timesheet_periods tp ON ((tp.period_id = tla.period_id)))
     JOIN public.engagements e ON ((e.engagement_id = tla.engagement_id)))
     JOIN public.staff s_sub ON ((s_sub.staff_id = tp.staff_id)))
     JOIN public.categories c ON ((c.category_id = s_sub.category_id)))
     -- 1110-220 (plan_v5): el aprobador ASIGNADO, no approved_by (registra a quien decidio; el envio lo deja NULL, asi que
     -- esta alerta nunca salia). No-Cliente: el Aprobador de horas (si el encargo requiere aprobacion). Cliente: Gerente
     -- y Socio.
     CROSS JOIN LATERAL (
       SELECT e.manager_id AS staff_id WHERE COALESCE(e.funcion, 1) <> 1 AND e.approval_required
       UNION
       SELECT x.staff_id FROM unnest(ARRAY[e.manager_id, e.partner_id]) AS x(staff_id) WHERE COALESCE(e.funcion, 1) = 1
     ) apr
     JOIN public.staff s_apr ON ((s_apr.staff_id = apr.staff_id)))
  -- `tp.submitted_at IS NOT NULL` no estaba, y sin eso la fila sobrevive al RETIRO de la boleta:
  -- `unsubmit_timesheet_safe` pone submitted_at en NULL y solo borra las lineas `approved` —y solo
  -- si el periodo estaba completo—, asi que las `pending` quedan ahi y el aprobador se queda con
  -- un alerta permanente sobre una boleta que ya nadie envio.
  --
  -- El contador nuevo del catalogo ya se protegia de esto: `notif_agg_timesheet_pending_approval`
  -- exige el periodo enviado por el MISMO motivo, y lo dice en su comentario. La vista legacy no
  -- lo aplicaba, y eso se volvio visible cuando el panel dejo de descartar esta fila.
  WHERE (((tla.status)::text = 'pending'::text)
         AND (tp.submitted_at IS NOT NULL)
         -- Solo quien PUEDE aprobar la línea: la misma regla que usa Aprobaciones
         -- (get_approvable_pairs -> can_approve_timesheet_line -> is_hours_approver_of). Sin esto, en
         -- encargos Cliente la alerta le llegaba también al Socio, y partner/director/risk_partner no
         -- tienen `timesheet_approval.approve` (el Socio no decide horas por ser Socio): veían en la
         -- campana líneas que Aprobaciones les lista en cero y que no podían descartar (2026-12-02).
         -- Se usa la función SECURITY DEFINER y no un join a authorization_role_permissions porque
         -- esa tabla solo la lee el admin y la vista es security_invoker.
         AND public.can_approve_timesheet_line(s_apr.auth_user_id, tla.period_id, tla.engagement_id))
UNION ALL
 SELECT 'work_order_pending_approval'::text AS alert_type,
    NULL::character varying AS category_name,
    ('WO pendiente de aprobación — '::text || (e.engagement_name)::text) AS description,
    wo.created_at AS detected_at,
    e.engagement_id,
    e.engagement_name,
    e.engagement_code,
    (wo.wo_id)::text AS entity_id,
    'medium'::text AS priority_level,
    e.partner_id AS staff_id,
    (((s_partner.first_name)::text || ' '::text) || (s_partner.last_name)::text) AS staff_name,
    (1)::numeric AS required_count,
    e.start_date,
    e.end_date
   FROM ((public.work_orders wo
     JOIN public.engagements e ON ((e.engagement_id = wo.engagement_id)))
     JOIN public.staff s_partner ON ((s_partner.staff_id = e.partner_id)))
  WHERE (((wo.approval_status)::text = 'Pending_Approval'::text) AND (e.partner_id IS NOT NULL))
UNION ALL
 SELECT 'engagement_created'::text AS alert_type,
    NULL::character varying AS category_name,
    cl.client_legal_name AS description,
    e.created_at AS detected_at,
    e.engagement_id,
    e.engagement_name,
    e.engagement_code,
    (e.engagement_id)::text AS entity_id,
    'medium'::text AS priority_level,
    e.partner_id AS staff_id,
    (((s.first_name)::text || ' '::text) || (s.last_name)::text) AS staff_name,
    (1)::numeric AS required_count,
    e.start_date,
    e.end_date
   FROM ((public.engagements e
     JOIN public.clients cl ON ((cl.client_id = e.client_id)))
     JOIN public.staff s ON ((s.staff_id = e.partner_id)))
  WHERE ((e.partner_id IS NOT NULL) AND (e.created_at >= (now() - '7 days'::interval)))
UNION ALL
 SELECT 'engagement_created'::text AS alert_type,
    NULL::character varying AS category_name,
    cl.client_legal_name AS description,
    e.created_at AS detected_at,
    e.engagement_id,
    e.engagement_name,
    e.engagement_code,
    (e.engagement_id)::text AS entity_id,
    'medium'::text AS priority_level,
    e.manager_id AS staff_id,
    (((s.first_name)::text || ' '::text) || (s.last_name)::text) AS staff_name,
    (1)::numeric AS required_count,
    e.start_date,
    e.end_date
   FROM ((public.engagements e
     JOIN public.clients cl ON ((cl.client_id = e.client_id)))
     JOIN public.staff s ON ((s.staff_id = e.manager_id)))
  WHERE ((e.manager_id IS NOT NULL) AND (e.manager_id IS DISTINCT FROM e.partner_id) AND (e.created_at >= (now() - '7 days'::interval)))
UNION ALL
 SELECT 'new_user_registered'::text AS alert_type,
    c.category_name,
    (((s_new.first_name)::text || ' '::text) || (s_new.last_name)::text) AS description,
    s_new.created_at AS detected_at,
    NULL::uuid AS engagement_id,
    NULL::character varying AS engagement_name,
    NULL::character varying AS engagement_code,
    (s_new.staff_id)::text AS entity_id,
    'medium'::text AS priority_level,
    s_admin.staff_id,
    (((s_admin.first_name)::text || ' '::text) || (s_admin.last_name)::text) AS staff_name,
    (1)::numeric AS required_count,
    NULL::date AS start_date,
    NULL::date AS end_date
   FROM ((public.staff s_new
     JOIN public.categories c ON ((c.category_id = s_new.category_id)))
     CROSS JOIN ( SELECT s.staff_id,
            s.first_name,
            s.last_name
           FROM (public.staff s
             JOIN public.user_roles ur ON ((ur.user_id = s.auth_user_id)))
          WHERE ((ur.role = 'admin'::public.app_role) AND (s.is_active = true) AND (s.auth_user_id IS NOT NULL))) s_admin)
  WHERE ((s_new.is_active = true) AND (s_new.created_at >= (now() - '30 days'::interval)) AND (s_new.staff_id <> s_admin.staff_id))
)
 SELECT b.alert_type,
    b.category_name,
    b.description,
    b.detected_at,
    b.engagement_id,
    b.engagement_name,
    b.engagement_code,
    b.entity_id,
    b.priority_level,
    b.staff_id,
    b.staff_name,
    b.required_count,
    b.start_date,
    b.end_date,
    -- La columna que faltaba. NULL = no vista.
    sas.seen_at
   FROM base b
     LEFT JOIN public.staff_alert_seen sas
            ON ((sas.staff_id = b.staff_id)
            AND (sas.entity_id = b.entity_id)
            AND (sas.alert_type = b.alert_type));

COMMENT ON VIEW public.vw_staffing_alerts IS
  'Feed legacy de alertas de la campana. `seen_at` viene de staff_alert_seen (LEFT JOIN): NULL = no vista. Se reemplaza por el catálogo de notificaciones (notification_types/notifications) en la Fase 3.';

-- =====================================================================
-- F) Ajustes de la ventana de alarmas
-- =====================================================================
--
-- Independientes de `TS_EMPLOYEE_RETRO_DAYS`, que gobierna la EDICIÓN de semanas pasadas:
-- acoplarlas obligaría a restringir la edición para bajar el ruido de notificaciones, que es
-- una regresión funcional. Son dos preocupaciones distintas.
--
INSERT INTO public.global_settings (setting_key, setting_value, description) VALUES
  ('TS_ALERT_WINDOW_WEEKS', '4',
   'Semanas hacia atrás que miran las alarmas de timesheet de la campana (vencidos, revertidos, aprobaciones pendientes). Independiente de TS_EMPLOYEE_RETRO_DAYS, que gobierna la EDICIÓN. Rango aceptado 1-52; fuera de rango o no numérico cae a 4.'),
  ('TS_TRACKING_START_DATE', '',
   'Fecha (YYYY-MM-DD) desde la que la firma carga horas en EMS 2.0. Las semanas anteriores no generan alarmas de timesheet: nunca van a tener datos. Si no cae lunes se adelanta al lunes siguiente, porque las alarmas se calculan por semana entera y una semana parcial reclamaría horas anteriores al arranque. Vacío = sin recorte. Hoy sólo afecta notificaciones.')
ON CONFLICT (setting_key) DO NOTHING;

-- =====================================================================
-- G) Contadores (delivery = 'aggregate')
-- =====================================================================
--
-- Cada contador es una función suelta y el despachador sólo los ensambla: con 10 módulos por
-- delante, reescribir get_my_notification_aggregates() entera cada vez que se agrega uno no
-- escala.
--

DROP FUNCTION IF EXISTS public.engagement_approval_bucket(uuid, text);

CREATE FUNCTION public.engagement_approval_bucket(p_staff_id uuid, p_status text)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object(
           'count', COUNT(*),
           'items', COALESCE(jsonb_agg(jsonb_build_object(
                      'engagement_id',   e.engagement_id,
                      'engagement_code', e.engagement_code,
                      'engagement_name', e.engagement_name)
                    ORDER BY e.engagement_code), '[]'::jsonb))
    FROM public.engagements e
    LEFT JOIN public.work_orders wo ON wo.engagement_id = e.engagement_id
   WHERE e.created_by_staff_id = p_staff_id
     AND (wo.approval_status = p_status
          -- 1110-220 (plan_v5): un no-Cliente SIN OT espera (o fue rechazado por) el Socio sobre el encargo mismo.
          OR (wo.wo_id IS NULL
              AND COALESCE(e.funcion, 1) <> 1
              AND NOT e.work_order_required
              AND e.partner_approval_status = CASE p_status WHEN 'Pending_Approval' THEN 'pending'
                                                            WHEN 'Rejected' THEN 'rejected' END))
     AND (e.engagement_state_override IS NULL
          OR e.engagement_state_override NOT IN (6, 7));
$$;

COMMENT ON FUNCTION public.engagement_approval_bucket(uuid, text) IS
  'Helper de get_my_notification_aggregates(): encargos creados por p_staff_id cuya OT está en p_status (o, 1110-220, no-Cliente sin OT con la firma del Socio pendiente/rechazada), excluyendo Cancelado (6) y Finalizado (7).';

DROP FUNCTION IF EXISTS public.notif_agg_fund_disbursement_pending();
DROP FUNCTION IF EXISTS public.notif_agg_fund_disbursement_pending(uuid);
CREATE FUNCTION public.notif_agg_fund_disbursement_pending(p_society_id uuid DEFAULT NULL) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
    AS $$
  -- Aprobadas por el gerente y todavía sin desembolsar.
  -- Alcance por sociedad (2026-10-28): p_society_id NULL = toda la firma; con valor, solo solicitudes cuyas OT son
  -- TODAS de esa sociedad (una mixta no cuenta para nadie con alcance por sociedad, igual que en la RLS).
  SELECT jsonb_build_object('count', COUNT(*), 'items', '[]'::jsonb)
    FROM public.fund_requests fr
   WHERE fr.status = 'aprobado_gerente' AND fr.disbursed_at IS NULL
     AND (p_society_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM public.fund_request_work_orders frwo
             JOIN public.work_orders wo ON wo.wo_id = frwo.wo_id
             JOIN public.engagements eng ON eng.engagement_id = wo.engagement_id
            WHERE frwo.fund_request_id = fr.fund_request_id
              AND eng.society_id IS DISTINCT FROM p_society_id));
$$;

DROP FUNCTION IF EXISTS public.notif_agg_fund_settlement_pending();
DROP FUNCTION IF EXISTS public.notif_agg_fund_settlement_pending(uuid);
CREATE FUNCTION public.notif_agg_fund_settlement_pending(p_society_id uuid DEFAULT NULL) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
    AS $$
  -- Solicitudes listas para liquidar: fondos entregados, ningún gasto en curso ni esperando
  -- revisión, y con gastos o con la fecha fin ya pasada (una solicitud sin gastos al vencer se
  -- liquida igual: devolución total). Mismo criterio que expensePhase() 'ready' en la bandeja
  -- de Desembolsos y que fund_request_settle (plan-contabilidad-gastos Fases 3 y 4). Antes
  -- contaba `en_liquidacion` sin settled_at, que desde las RPC contables no existe.
  SELECT jsonb_build_object('count', COUNT(*), 'items', '[]'::jsonb)
    FROM public.fund_requests fr
   WHERE fr.status = 'fondos_entregados'
     -- Alcance por sociedad (2026-10-28): ver notif_agg_fund_disbursement_pending.
     AND (p_society_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM public.fund_request_work_orders frwo
             JOIN public.work_orders wo ON wo.wo_id = frwo.wo_id
             JOIN public.engagements eng ON eng.engagement_id = wo.engagement_id
            WHERE frwo.fund_request_id = fr.fund_request_id
              AND eng.society_id IS DISTINCT FROM p_society_id))
     AND (EXISTS (SELECT 1 FROM public.fund_request_expenses e
                   WHERE e.fund_request_id = fr.fund_request_id)
          OR public.fund_today() > public.fund_request_deadline(fr.expense_period_month))
     AND NOT EXISTS (
       SELECT 1 FROM public.fund_request_expenses e
        WHERE e.fund_request_id = fr.fund_request_id
          AND (e.status IN ('borrador', 'pendiente_aprobacion', 'aprobado_gerente', 'observado')
               OR (e.status = 'rechazado'
                   AND public.fund_today() <= public.fund_request_deadline(fr.expense_period_month))));
$$;

DROP FUNCTION IF EXISTS public.notif_agg_fund_closure_pending();
DROP FUNCTION IF EXISTS public.notif_agg_fund_closure_pending(uuid);
CREATE FUNCTION public.notif_agg_fund_closure_pending(p_society_id uuid DEFAULT NULL) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
    AS $$
  -- Liquidada pero sin cerrar: el segundo paso manual pendiente.
  -- Alcance por sociedad (2026-10-28): p_society_id NULL = toda la firma; con valor, solo solicitudes cuyas OT son
  -- TODAS de esa sociedad (una mixta no cuenta para nadie con alcance por sociedad, igual que en la RLS).
  SELECT jsonb_build_object('count', COUNT(*), 'items', '[]'::jsonb)
    FROM public.fund_requests fr
   WHERE fr.settled_at IS NOT NULL AND fr.closed_at IS NULL AND fr.status <> 'cancelado'
     AND (p_society_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM public.fund_request_work_orders frwo
             JOIN public.work_orders wo ON wo.wo_id = frwo.wo_id
             JOIN public.engagements eng ON eng.engagement_id = wo.engagement_id
            WHERE frwo.fund_request_id = fr.fund_request_id
              AND eng.society_id IS DISTINCT FROM p_society_id));
$$;

DROP FUNCTION IF EXISTS public.notif_agg_fund_expense_review_pending();
DROP FUNCTION IF EXISTS public.notif_agg_fund_expense_review_pending(uuid);

CREATE FUNCTION public.notif_agg_fund_expense_review_pending(p_society_id uuid DEFAULT NULL) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  SELECT jsonb_build_object('count', COUNT(*), 'items', '[]'::jsonb)
    FROM public.fund_requests fr
   WHERE fr.status = 'fondos_entregados'
     -- Alcance por sociedad (2026-10-28): ver notif_agg_fund_disbursement_pending.
     AND (p_society_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM public.fund_request_work_orders frwo
             JOIN public.work_orders wo ON wo.wo_id = frwo.wo_id
             JOIN public.engagements eng ON eng.engagement_id = wo.engagement_id
            WHERE frwo.fund_request_id = fr.fund_request_id
              AND eng.society_id IS DISTINCT FROM p_society_id))
     AND EXISTS (
       SELECT 1 FROM public.fund_request_expenses e
        WHERE e.fund_request_id = fr.fund_request_id
          AND e.status = 'aprobado_gerente'
     );
$BODY$;

COMMENT ON FUNCTION public.notif_agg_fund_expense_review_pending(uuid) IS
  'Contador "Gastos por revisar": solicitudes en fondos_entregados con algun gasto en aprobado_gerente. Mismo predicado que el tab expenses_review de FundRequestDisbursements (tabOf + expensePhase).';

-- =====================================================================
-- G.2) Contadores de cuotas del plan de pagos (módulo Órdenes de Trabajo)
-- =====================================================================
--
-- Los dos miden la misma cola desde dos lados y NO se solapan a propósito: "por vencer esta
-- semana" cuenta de hoy al domingo, "vencida" cuenta lo anterior a hoy. Una cuota que venció
-- el lunes de esta misma semana es vencida, no por vencer.
--
-- La fecha se calcula en America/La_Paz y no con CURRENT_DATE: la sesión de Postgres corre en
-- UTC, que entre las 20:00 y la medianoche local ya es el día siguiente, y el contador
-- adelantaría un día los vencimientos. Mismo criterio que finalize_due_engagements().
--

DROP FUNCTION IF EXISTS public.notif_agg_wo_installment_due_this_week();
DROP FUNCTION IF EXISTS public.notif_agg_wo_installment_due_this_week(uuid);

CREATE FUNCTION public.notif_agg_wo_installment_due_this_week(p_society_id uuid DEFAULT NULL) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  SELECT jsonb_build_object('count', COUNT(*), 'items', '[]'::jsonb)
    FROM public.wo_payment_installments i
   -- `Overdue` sale de acá, y no alcanza con el filtro de fechas para dejarlo afuera. Ese estado
   -- se marca A MANO y la guarda de transiciones no mira el calendario
   -- (`WHEN 'Invoiced' THEN NEW.status IN ('Completed', 'Overdue')`, migración 0722-156b), así
   -- que una cuota puede estar marcada vencida y tener su fecha de pago el viernes DE ESTA
   -- semana. Sin esta exclusión caía en los dos contadores a la vez —acá por la fecha, y en
   -- notif_agg_wo_installment_overdue() por el brazo `status = 'Overdue'`— y Contabilidad la
   -- veía dos veces, en la campana y en el correo del lunes.
   --
   -- Gana el estado más específico, mismo criterio que usa este módulo cuando
   -- `client.deactivated` le gana a `client.updated`: si ya está vencida, no está por vencer.
   --
   -- Cobranzas Fase 1 (issue #352, decision del operador Q4): el contador pasa de
   -- `agreed_payment_date` (la fecha PACTADA) a la fecha de vencimiento VIGENTE
   -- -- COALESCE(collection_payment_date, agreed_payment_date), o sea la fecha de
   -- facturacion REAL mas los dias habiles del plan. Una cuota facturada tarde vencia
   -- tarde, y contra la fecha pactada aparecia vencida antes de tiempo.
   --
   -- El filtro de estado pasa de "NOT IN (Completed, Overdue)" a "= Invoiced": una cuota
   -- todavia Pendiente no tiene vencimiento de PAGO, tiene fecha de FACTURACION. Su caso
   -- (no se facturo a tiempo) es "facturacion atrasada", con su propio aviso en la Fase 3,
   -- no "por vencer".
   WHERE i.status = 'Invoiced'
     -- Alcance por sociedad (2026-10-28): p_society_id NULL = toda la firma; con valor, solo cuotas de esa sociedad.
     AND (p_society_id IS NULL OR public.wo_society_id(i.wo_id) = p_society_id)
     AND COALESCE(i.collection_payment_date, i.agreed_payment_date) IS NOT NULL
     AND COALESCE(i.collection_payment_date, i.agreed_payment_date) >= public.fund_today()
     AND COALESCE(i.collection_payment_date, i.agreed_payment_date) <=
         (date_trunc('week', public.fund_today())::date + 6);
$BODY$;

COMMENT ON FUNCTION public.notif_agg_wo_installment_due_this_week(uuid) IS
  'Contador "Cuotas por vencer esta semana": cuotas FACTURADAS cuya fecha de vencimiento vigente (facturacion real + dias habiles) cae entre hoy y el domingo. Lo segundo mantiene los dos contadores disjuntos: Overdue se marca a mano sin mirar fechas, asi que una cuota vencida con fecha de pago esta semana entraba en los dos. Solo la matriz de Contabilidad lo recibe (alcance department), asi que no filtra por staff.';

DROP FUNCTION IF EXISTS public.notif_agg_wo_installment_overdue(uuid, text);
DROP FUNCTION IF EXISTS public.notif_agg_wo_installment_overdue(uuid, text, uuid);

CREATE FUNCTION public.notif_agg_wo_installment_overdue(p_staff_id uuid, p_scope text, p_society_id uuid DEFAULT NULL)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  -- Único contador del catálogo que la matriz reparte con DOS alcances: `assigned` para los
  -- gerentes (sus encargos) y `department` para Contabilidad y Cobranzas (todo). Por eso
  -- recibe el scope: sin él, un gerente vería la mora de toda la firma.
  --
  -- `items` sólo se llena en el caso `assigned`, que son pocas filas y se pintan como chips
  -- de COT en el panel. Para Contabilidad la lista puede ser de cientos y no aporta: el
  -- número manda a la pantalla, y la pantalla tiene los filtros.
  SELECT jsonb_build_object(
           'count', COUNT(*),
           'items', CASE WHEN p_scope = 'assigned'
                    THEN COALESCE(jsonb_agg(DISTINCT jsonb_build_object(
                           'engagement_id',   q.engagement_id,
                           'engagement_code', q.engagement_code)), '[]'::jsonb)
                    ELSE '[]'::jsonb END)
    FROM (
      SELECT e.engagement_id,
             COALESCE(e.engagement_code, '—') AS engagement_code
        FROM public.wo_payment_installments i
        JOIN public.work_orders w  ON w.wo_id = i.wo_id
        JOIN public.engagements e  ON e.engagement_id = w.engagement_id
       -- Cobranzas Fase 1 (issue #352): la mora deja de calcularse aqui y pasa a la regla
       -- unica wo_installment_calendar_state() -- el mismo criterio que usan la pantalla,
       -- el indicador de la pestana y los dashboards. Cambia respecto del criterio
       -- anterior en dos casos reales:
       --   * una cuota todavia Pendiente con la fecha de pago pactada ya pasada YA NO
       --     cuenta como mora (nunca se facturo: es facturacion atrasada, Fase 3);
       --   * una cuota facturada tarde se mide contra su vencimiento REAL
       --     (collection_payment_date), no contra el pactado.
       -- La mora MANUAL (status 'Overdue') la sigue contando la propia funcion.
       WHERE public.wo_installment_calendar_state(
               i.status, i.agreed_invoice_date, i.current_invoice_date,
               i.agreed_payment_date, i.collection_payment_date) = 'overdue'
         AND (p_scope <> 'assigned'
              -- 2026-11-27: solo el gerente general; los especialistas ITA/TAX ya no cuentan la mora del encargo.
              OR p_staff_id = e.manager_id)
         -- Alcance por sociedad (2026-10-28): p_society_id NULL = sin limite; con valor, solo esa sociedad.
         AND (p_society_id IS NULL OR e.society_id = p_society_id)
    ) q;
$BODY$;

COMMENT ON FUNCTION public.notif_agg_wo_installment_overdue(uuid, text, uuid) IS
  'Contador "Cuotas vencidas" (mora segun wo_installment_calendar_state: manual, o facturada y pasada su fecha de vencimiento vigente). Respeta el scope_key de la matriz: `assigned` limita a los encargos donde el staff es el gerente general (los especialistas ITA/TAX ya no cuentan, 2026-11-27); cualquier otro alcance cuenta toda la firma.';

-- =====================================================================
-- G.3) Contador de capacitación (módulo Aprobaciones de Timesheet)
-- =====================================================================
--
-- D-31: "entrenamiento" son las horas cargadas a un encargo de CAPACITACIÓN, y lo que los
-- identifica es `engagements.funcion = 2` (0 administrativa / 1 cliente / 2 capacitación /
-- 3 calidad, clasificación de 0827-184). Cierra la parte de negocio que el handoff dejó
-- abierta para `timesheet_admin_training_approval.manage` ("qué códigos/encargos las
-- identifican"); la mitad administrativa (`funcion = 0`) queda fuera porque la matriz no le
-- dio fila.
--
-- No filtra por persona: la matriz sólo lo concede con alcance `firm` (ADM) y `department`
-- (Talento Humano), que son justamente los que miran la cola completa. Exige el período
-- ENVIADO por el mismo motivo que `timesheet.pending_approval`: `unsubmit_timesheet_safe`
-- borra las líneas aprobadas pero deja las `pending`, así que una boleta retirada dejaría
-- filas pendientes que ya no esperan a nadie.
--

DROP FUNCTION IF EXISTS public.notif_agg_approval_training_pending();

CREATE FUNCTION public.notif_agg_approval_training_pending() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  SELECT jsonb_build_object('count', COUNT(*), 'items', '[]'::jsonb)
    FROM public.timesheet_line_approvals tla
    JOIN public.timesheet_periods tp ON tp.period_id = tla.period_id
    JOIN public.engagements e        ON e.engagement_id = tla.engagement_id
   WHERE tla.status = 'pending'
     AND tp.submitted_at IS NOT NULL
     AND e.funcion = 2;
$BODY$;

COMMENT ON FUNCTION public.notif_agg_approval_training_pending() IS
  'Contador "Solicitudes de aprobacion de entrenamiento pendientes" (D-31): lineas de timesheet en pending, de periodos ya enviados, sobre encargos de capacitacion (engagements.funcion = 2). Sin filtro por persona: la matriz lo concede solo con alcance firm/department.';


-- =====================================================================
-- G.4) Contador de cobertura (módulo Scheduler)
-- =====================================================================
--
-- D-40: "gap de cobertura" = POSICIONES COMPROMETIDAS SIN CUBRIR. La OT aprobada declara
-- cuánta gente de cada categoría necesita (`wo_staffing_requirements.staff_count`); el
-- Scheduler asigna personas a ese encargo (`engagement_assignments`). El gap es la resta,
-- por categoría, y sólo cuando falta: sobrar gente no es un gap negativo.
--
-- NO son los 4 gaps de la edge function `scheduler-gaps` (headcount/horas/competencias/
-- banca vs pipeline): ésos son un tablero analítico con ventana de fechas, viven en Deno y
-- son de liderazgo firmwide. Un contador de campana necesita ser un número, calculable en
-- SQL y con el alcance de CADA rol; por eso éste se define aparte y más chico.
--
-- Tres alcances, que es lo que la matriz reparte: `firm` (ADM, Senior Partner), `society`
-- (Socio) y `assigned` (SQR, Director, gerentes y Senior). El pareo requerimiento↔asignación
-- va por (encargo, categoría) y no por `engagement_assignments.requirement_id`: esa columna
-- es NULLABLE y el Scheduler no siempre la llena, así que confiar en ella contaría como
-- descubierta una posición que sí tiene gente.
--

DROP FUNCTION IF EXISTS public.notif_agg_scheduler_coverage_gap(uuid, text);

CREATE FUNCTION public.notif_agg_scheduler_coverage_gap(p_staff_id uuid, p_scope text)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
  WITH req AS (
    SELECT w.engagement_id,
           r.category_id,
           SUM(r.staff_count) AS required
      FROM public.wo_staffing_requirements r
      JOIN public.work_orders w ON w.wo_id = r.wo_id
      JOIN public.engagements e ON e.engagement_id = w.engagement_id
     WHERE w.approval_status = 'Approved'
       -- Encargo vivo: sin override, o en los dos estados que permiten trabajar (4 Aprobado,
       -- 5 Aprobado Emergencia). Cancelado/Finalizado/Rechazado no tienen cobertura que
       -- reclamar.
       AND (e.engagement_state_override IS NULL
            OR e.engagement_state_override IN (4, 5))
       AND (p_scope = 'firm'
            OR (p_scope = 'society'
                AND e.society_id = (SELECT s.society_id FROM public.staff s
                                     WHERE s.staff_id = p_staff_id))
            OR (p_scope NOT IN ('firm', 'society')
                AND p_staff_id IN (e.partner_id, e.manager_id, e.sqr_id, e.encargado_id,
                                   e.specialist_it_id, e.specialist_tax_id)))
     GROUP BY w.engagement_id, r.category_id
  ), asignados AS (
    SELECT a.engagement_id,
           a.category_id,
           COUNT(DISTINCT a.staff_id) AS cubiertas
      FROM public.engagement_assignments a
     WHERE a.deleted_at IS NULL
       AND a.status <> 'CANCELLED'
       -- Y con vida por delante. Hay una TERCERA forma de que una asignación deje de cubrir, y
       -- no deja marca: que llegue a su `end_date`. Nadie escribe 'COMPLETED' (el estado existe
       -- en el CHECK y ninguna vía lo asigna), así que una asignación vencida se queda en
       -- CONFIRMED con deleted_at NULL para siempre — y este contador la contaba como cobertura.
       -- Resultado: decía "0 gaps" sobre un encargo VIVO cuyo equipo ya se fue.
       --
       -- Es el mismo predicado que usa el Scheduler (scheduler-gaps/handler.ts: `.lte(start_date,
       -- endDate).gte(end_date, startDate)`), que es un SOLAPAMIENTO contra la ventana que el
       -- usuario elige en pantalla. Este contador no tiene ventana elegible: la suya es "de hoy
       -- en adelante", y solapar con [hoy, ∞) se reduce a esto.
       --
       -- NO se agrega `a.start_date <= hoy`. Eso cerraría la ventana a [hoy, hoy] —un punto, que
       -- el Scheduler no usa en ningún lado— y contradiría la definición del contador: segun D-40
       -- el gap son POSICIONES COMPROMETIDAS sin cubrir, y una asignación que arranca el mes que
       -- viene SÍ cubre una posición comprometida. Excluirla convertiría cada encargo por empezar
       -- en un gap completo aunque el equipo ya esté armado.
       AND a.end_date >= (now() AT TIME ZONE 'America/La_Paz')::date
     GROUP BY a.engagement_id, a.category_id
  ), gap AS (
    SELECT r.engagement_id,
           GREATEST(r.required - COALESCE(a.cubiertas, 0), 0) AS faltan
      FROM req r
      LEFT JOIN asignados a
             ON a.engagement_id = r.engagement_id
            AND a.category_id   = r.category_id
  )
  SELECT jsonb_build_object(
           'count', COALESCE(SUM(g.faltan), 0),
           -- `items` sólo en el alcance `assigned`, mismo criterio que wo.installment.overdue:
           -- son pocos encargos y se pintan como chips de COT. En `firm`/`society` la lista
           -- puede ser de cientos y el número ya manda a la pantalla, que tiene filtros.
           'items', CASE WHEN p_scope NOT IN ('firm', 'society')
                    THEN COALESCE(jsonb_agg(DISTINCT jsonb_build_object(
                           'engagement_id',   g.engagement_id,
                           'engagement_code', COALESCE(e.engagement_code, '—'))
                         ) FILTER (WHERE g.faltan > 0), '[]'::jsonb)
                    ELSE '[]'::jsonb END)
    FROM gap g
    JOIN public.engagements e ON e.engagement_id = g.engagement_id;
$BODY$;

COMMENT ON FUNCTION public.notif_agg_scheduler_coverage_gap(uuid, text) IS
  'Contador "Gap de cobertura" (D-40): posiciones que la OT aprobada pidio (wo_staffing_requirements.staff_count) y que el staffing no cubre, por encargo y categoria. Cuenta como cobertura la asignacion que todavia tiene vida por delante (end_date >= hoy), no la que ya vencio: vencer no deja marca de estado y esas filas hacian que el contador dijera 0 sobre un encargo vivo sin equipo. Una asignacion que arranca en el futuro SI cuenta, porque la posicion esta comprometida. Respeta el scope_key de la matriz: firm / society / assigned. No son los 4 gaps analiticos de la edge function scheduler-gaps.';


-- Los tres contadores de timesheet, extraidos del despachador (D-44). Estaban escritos en linea
-- adentro de get_my_notification_aggregates(), que resuelve al usuario con get_my_staff_id(); el
-- cron de recordatorios no tiene usuario actual y no podia reusarlos. Duplicar el SQL era la otra
-- salida, y termina con la campana diciendo 3 y el correo diciendo 5.
--
-- `overdue` y `reverted` reciben las semanas YA calculadas en vez del staff_id: get_week_statuses()
-- es la parte cara y los dos miran la misma lista. Asi se calcula una vez por persona, que es lo
-- que hacia el despachador antes de esto.

DROP FUNCTION IF EXISTS public.notif_timesheet_window_start();

CREATE FUNCTION public.notif_timesheet_window_start() RETURNS date
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $fn$
DECLARE
  v_raw    text;
  v_window integer := 4;
  v_start  date;
  v_from   date;
BEGIN
  -- Se valida con regex en vez de castear a ciegas: global_settings es texto libre y un valor
  -- mal tipeado por el admin no debe tumbar la campana entera.
  --
  -- El `{1,9}` no es cosmetico: '^[0-9]+$' aceptaba 20 digitos, y el cast a integer revienta
  -- ANTES de que el LEAST/GREATEST pueda acotar nada. Nueve digitos siempre entran en integer.
  SELECT setting_value INTO v_raw
    FROM public.global_settings WHERE setting_key = 'TS_ALERT_WINDOW_WEEKS';
  IF v_raw ~ '^[0-9]{1,9}$' THEN
    v_window := LEAST(GREATEST(v_raw::integer, 1), 52);
  END IF;

  SELECT setting_value INTO v_raw
    FROM public.global_settings WHERE setting_key = 'TS_TRACKING_START_DATE';
  -- El regex da la FORMA; el cast va en su propio bloque porque la forma no alcanza. '2026-02-31'
  -- pasa `\d{4}-\d{2}-\d{2}` y revienta al castear, y esta funcion no tiene manejo de excepcion:
  -- la de adentro subia hasta get_my_notifications() y dejaba la campana en blanco para todos, que
  -- es exactamente lo que el comentario de arriba dice que no puede pasar.
  IF btrim(COALESCE(v_raw, '')) ~ '^\d{4}-\d{2}-\d{2}$' THEN
    BEGIN
      v_start := btrim(v_raw)::date;
    EXCEPTION WHEN OTHERS THEN
      -- Cae al default documentado del ajuste: vacio = sin recorte.
      v_start := NULL;
    END;
  END IF;

  -- Hora local, no CURRENT_DATE (UTC): ver 20260911100600_fecha_local_current_date.sql.
  v_from := (now() AT TIME ZONE 'America/La_Paz')::date - (v_window * 7);

  IF v_start IS NOT NULL THEN
    -- La fecha de arranque tiene que caer LUNES para recortar de verdad. Quien consume esto es
    -- `get_week_statuses()`, que rebobina lo que reciba al lunes de esa semana y después sólo
    -- clampea contra hire/termination: con una fecha de arranque a mitad de semana, esa semana
    -- entra ENTERA y la alarma termina reclamando horas de los días anteriores a que la firma
    -- cargara en EMS — exactamente lo que este ajuste existe para evitar.
    --
    -- Se adelanta al lunes siguiente, o sea a la primera semana COMPLETA. Sí, así la semana
    -- parcial del arranque tampoco alarma, y es a propósito: `get_week_statuses()` calcula las
    -- horas esperadas sobre el lunes-viernes entero y no sabe arrancar a mitad, así que la única
    -- alternativa es reclamar horas de días que no existían. Alarmar de menos una semana en el
    -- cutover es el lado barato del error.
    IF EXTRACT(ISODOW FROM v_start)::integer <> 1 THEN
      v_start := v_start + (8 - EXTRACT(ISODOW FROM v_start)::integer);
    END IF;

    -- Y sólo puede ACORTAR la ventana, nunca alargarla.
    IF v_start > v_from THEN
      v_from := v_start;
    END IF;
  END IF;

  RETURN v_from;
END;
$fn$;

COMMENT ON FUNCTION public.notif_timesheet_window_start() IS
  'Inicio de la ventana de las alarmas de timesheet: TS_ALERT_WINDOW_WEEKS semanas atras, recortada por TS_TRACKING_START_DATE. La fecha de arranque se adelanta al lunes siguiente si no cae lunes, porque get_week_statuses() rebobina al lunes de esa semana y una semana parcial terminaria reclamando horas anteriores al arranque. Un valor mal tipeado cae al default de 4 semanas.';

DROP FUNCTION IF EXISTS public.notif_agg_timesheet_overdue(jsonb);

CREATE FUNCTION public.notif_agg_timesheet_overdue(p_weeks jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $fn$
  SELECT jsonb_build_object(
           'count', COUNT(*),
           'missing_hours', COALESCE(SUM((w->>'missing_hours')::numeric), 0),
           'items', COALESCE(jsonb_agg(jsonb_build_object(
                      'week_start',    w->>'week_start',
                      'missing_hours', (w->>'missing_hours')::numeric
                    ) ORDER BY w->>'week_start' DESC), '[]'::jsonb))
    FROM jsonb_array_elements(COALESCE(p_weeks, '[]'::jsonb)) w
   WHERE w->>'status' IN ('NOT_LOGGED', 'NOT_SUBMITTED', 'DRAFT');
$fn$;

COMMENT ON FUNCTION public.notif_agg_timesheet_overdue(jsonb) IS
  'Semanas sin cargar o sin enviar, sobre la salida de get_week_statuses(). Lo consumen el despachador de la campana y el recordatorio diario.';

DROP FUNCTION IF EXISTS public.notif_agg_timesheet_reverted(jsonb);

CREATE FUNCTION public.notif_agg_timesheet_reverted(p_weeks jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $fn$
  SELECT jsonb_build_object(
           'count', COUNT(*),
           'items', COALESCE(jsonb_agg(jsonb_build_object('week_start', w->>'week_start')
                      ORDER BY w->>'week_start' DESC), '[]'::jsonb))
    FROM jsonb_array_elements(COALESCE(p_weeks, '[]'::jsonb)) w
   WHERE w->>'status' = 'REJECTED';
$fn$;

COMMENT ON FUNCTION public.notif_agg_timesheet_reverted(jsonb) IS
  'Semanas devueltas al colaborador, sobre la salida de get_week_statuses().';

DROP FUNCTION IF EXISTS public.notif_agg_timesheet_pending_approval(uuid, date);

CREATE FUNCTION public.notif_agg_timesheet_pending_approval(p_staff_id uuid, p_from date)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $fn$
  -- DISTINCT obligatorio: timesheet_line_approvals es UNIQUE (period_id, engagement_id,
  -- activity_id), asi que sin el el COT se repetiria una vez por actividad.
  SELECT jsonb_build_object(
           'count', COUNT(*),
           'items', COALESCE(jsonb_agg(jsonb_build_object(
                      'week_start', week_start, 'cots', cots) ORDER BY week_start DESC),
                    '[]'::jsonb))
    FROM (
      SELECT tp.week_start_date AS week_start,
             COALESCE(jsonb_agg(DISTINCT e.engagement_code)
                      FILTER (WHERE e.engagement_code IS NOT NULL), '[]'::jsonb) AS cots
        FROM public.timesheet_periods tp
        JOIN public.timesheet_line_approvals tla ON tla.period_id = tp.period_id
        JOIN public.engagements e ON e.engagement_id = tla.engagement_id
       WHERE tp.staff_id = p_staff_id
         AND tp.submitted_at IS NOT NULL
         AND tla.status = 'pending'
         AND tp.week_start_date >= p_from
       GROUP BY tp.week_start_date
    ) q;
$fn$;

COMMENT ON FUNCTION public.notif_agg_timesheet_pending_approval(uuid, date) IS
  'Semanas enviadas por p_staff_id con lineas todavia en pending, desde p_from.';

-- 1110-220 (D10, corregido en plan_v5): lo que el APROBADOR tiene pendiente. El contador de arriba mira
-- las semanas que el destinatario ENVIO; este, las lineas que tiene que APROBAR: linea en pending de una
-- semana enviada, en un encargo cuyas horas decide p_staff_id HOY (is_hours_approver_of: el Aprobador de
-- horas en no-Cliente; Gerente/Socio con permiso en Cliente), recortado a la misma ventana (p_from).
-- NO usa approved_by: ese campo registra a quien DECIDIO, y el envio normal lo deja en NULL. Una
-- reasignacion mueve el pendiente a la persona nueva. Lo consume approval.reminder.weekly; quien no
-- aprueba nada da 0.
CREATE OR REPLACE FUNCTION public.notif_agg_timesheet_lines_to_approve(p_staff_id uuid, p_from date)
    RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $fn$
  SELECT jsonb_build_object(
           'count', COALESCE(SUM(lineas), 0),
           'items', COALESCE(jsonb_agg(jsonb_build_object(
                      'week_start', week_start, 'lineas', lineas, 'cots', cots) ORDER BY week_start DESC),
                    '[]'::jsonb))
    FROM (
      SELECT tp.week_start_date AS week_start,
             COUNT(*)           AS lineas,
             COALESCE(jsonb_agg(DISTINCT e.engagement_code)
                      FILTER (WHERE e.engagement_code IS NOT NULL), '[]'::jsonb) AS cots
        FROM public.timesheet_line_approvals tla
        JOIN public.timesheet_periods tp ON tp.period_id = tla.period_id
        JOIN public.engagements e ON e.engagement_id = tla.engagement_id
       WHERE tla.status = 'pending'
         AND tp.submitted_at IS NOT NULL
         AND tp.week_start_date >= p_from
         AND public.is_hours_approver_of(p_staff_id, tla.engagement_id)
       GROUP BY tp.week_start_date
    ) q;
$fn$;

COMMENT ON FUNCTION public.notif_agg_timesheet_lines_to_approve(uuid, date) IS
  '1110-220 (plan_v5): lineas en pending de semanas enviadas desde p_from, en encargos cuyas horas decide hoy p_staff_id (is_hours_approver_of). No usa approved_by (registra al decisor). Contador "por aprobar" del recordatorio semanal.';

-- =====================================================================
-- G.6) Quien puede llamar a los contadores
-- =====================================================================
--
-- NINGUNO de los helpers de arriba es para el cliente. Todos son SECURITY DEFINER —tienen que
-- serlo: un assistant no ve `engagements` por RLS y el contador igual tiene que poder contarlos—
-- y varios reciben el `staff_id` POR PARAMETRO en vez de derivarlo de la sesion.
--
-- Esa combinacion es la que obliga a este bloque. Postgres le da EXECUTE a PUBLIC a toda funcion
-- nueva, y PostgREST publica en /rest/v1/rpc/ todo lo que el rol pueda ejecutar. Sin REVOKE,
-- `engagement_approval_bucket` contestaba codigo y nombre de encargo a cualquiera que mandara un
-- staff_id ajeno con la anon key, salteando la RLS que el SECURITY DEFINER existe para saltear.
-- Mismo problema en `notif_agg_wo_installment_overdue(staff, 'department')` (la mora de toda la
-- firma) y en los demas que toman parametros.
--
-- El despachador NO se rompe: `get_my_notification_aggregates()` tambien es SECURITY DEFINER, o
-- sea que corre como el dueño, y el dueño conserva EXECUTE sobre todos estos.
--
-- La regla, para lo que se agregue despues: si la funcion recibe un staff_id, va en esta lista.
-- Solo salen a `authenticated` las cuatro que derivan el staff de `get_my_staff_id()`.

REVOKE ALL ON FUNCTION public.engagement_approval_bucket(uuid, text)            FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_fund_disbursement_pending(uuid)         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_fund_settlement_pending(uuid)           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_fund_closure_pending(uuid)              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_fund_expense_review_pending(uuid)       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_wo_installment_due_this_week(uuid)      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_wo_installment_overdue(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_approval_training_pending()             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_scheduler_coverage_gap(uuid, text)      FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_timesheet_window_start()                    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_timesheet_overdue(jsonb)                FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_timesheet_reverted(jsonb)               FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_timesheet_pending_approval(uuid, date)  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notif_agg_timesheet_lines_to_approve(uuid, date)  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.engagement_approval_bucket(uuid, text)           TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_fund_disbursement_pending(uuid)        TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_fund_settlement_pending(uuid)          TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_fund_closure_pending(uuid)             TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_fund_expense_review_pending(uuid)      TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_wo_installment_due_this_week(uuid)     TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_wo_installment_overdue(uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_approval_training_pending()            TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_scheduler_coverage_gap(uuid, text)     TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_timesheet_window_start()                   TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_timesheet_overdue(jsonb)               TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_timesheet_reverted(jsonb)              TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_timesheet_pending_approval(uuid, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.notif_agg_timesheet_lines_to_approve(uuid, date) TO service_role;


DROP FUNCTION IF EXISTS public.get_my_notification_aggregates();

CREATE FUNCTION public.get_my_notification_aggregates() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_staff    uuid := public.get_my_staff_id();
  v_role     text;
  v_types    text[];
  v_weeks    jsonb;
  v_out      jsonb := '{}'::jsonb;
  v_from     date;
  v_scope_overdue text;
  v_scope_gap     text;
  v_society       uuid;
BEGIN
  IF v_staff IS NULL THEN
    RETURN v_out;
  END IF;

  SELECT ur.role_key INTO v_role
    FROM public.staff s
    JOIN public.user_roles ur ON ur.user_id = s.auth_user_id
   WHERE s.staff_id = v_staff;

  IF v_role IS NULL THEN
    RETURN v_out;
  END IF;

  SELECT array_agg(nrt.type_key) INTO v_types
    FROM public.notification_role_types nrt
    JOIN public.notification_types nt ON nt.type_key = nrt.type_key
   WHERE nrt.role_key = v_role
     AND nt.is_active
     AND nt.delivery = 'aggregate';

  IF v_types IS NULL THEN
    RETURN v_out;
  END IF;

  -- ── Ventana de las alarmas de timesheet ──
  v_from := public.notif_timesheet_window_start();

  -- ── Timesheets ──
  IF v_types && ARRAY['timesheet.overdue','timesheet.reverted','timesheet.pending_approval'] THEN
    -- La fecha de corte va en hora local: CURRENT_DATE es UTC y a partir de las 20:00 en
    -- Bolivia ya es manana (ver 20260911100600_fecha_local_current_date.sql).
    v_weeks := public.get_week_statuses(v_staff, v_from, (now() AT TIME ZONE 'America/La_Paz')::date);
  END IF;

  IF 'timesheet.overdue' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('timesheet.overdue',
               public.notif_agg_timesheet_overdue(v_weeks));
  END IF;

  IF 'timesheet.reverted' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('timesheet.reverted',
               public.notif_agg_timesheet_reverted(v_weeks));
  END IF;

  IF 'timesheet.pending_approval' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('timesheet.pending_approval',
               public.notif_agg_timesheet_pending_approval(v_staff, v_from));
  END IF;

  -- ── Encargos generados: estado actual de la OT, no una ventana ──
  IF 'engagement.rejected_by_partner' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('engagement.rejected_by_partner',
                        public.engagement_approval_bucket(v_staff, 'Rejected'));
  END IF;
  IF 'engagement.pending_partner_approval' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('engagement.pending_partner_approval',
                        public.engagement_approval_bucket(v_staff, 'Pending_Approval'));
  END IF;

  -- ── Solicitudes de Fondos: cola de trabajo de Contabilidad ──
  -- Alcance por sociedad (2026-10-28): para Contabilidad y Cobranzas, solo su sociedad (NULL para el resto).
  v_society := public.staff_society_scope(v_staff);
  IF 'fund.disbursement.pending' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('fund.disbursement.pending',
                        public.notif_agg_fund_disbursement_pending(v_society));
  END IF;
  IF 'fund.expense.review_pending' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('fund.expense.review_pending',
                        public.notif_agg_fund_expense_review_pending(v_society));
  END IF;
  IF 'fund.settlement.pending' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('fund.settlement.pending',
                        public.notif_agg_fund_settlement_pending(v_society));
  END IF;
  IF 'fund.request.closure_pending' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('fund.request.closure_pending',
                        public.notif_agg_fund_closure_pending(v_society));
  END IF;

  -- ── Órdenes de Trabajo: cuotas del plan de pagos (FASE 3.b) ──
  IF 'wo.installment.due_this_week' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('wo.installment.due_this_week',
                        public.notif_agg_wo_installment_due_this_week(v_society));
  END IF;
  IF 'wo.installment.overdue' = ANY (v_types) THEN
    -- El scope viene de la matriz, no de una constante: el mismo contador vale `assigned`
    -- para un gerente y `department` para Contabilidad.
    SELECT nrt.scope_key INTO v_scope_overdue
      FROM public.notification_role_types nrt
     WHERE nrt.role_key = v_role
       AND nrt.type_key = 'wo.installment.overdue';

    v_out := v_out || jsonb_build_object('wo.installment.overdue',
                        public.notif_agg_wo_installment_overdue(v_staff, v_scope_overdue, v_society));
  END IF;

  -- ── Aprobaciones de Timesheet: capacitación (FASE 3.d) ──
  IF 'approval.training_pending' = ANY (v_types) THEN
    v_out := v_out || jsonb_build_object('approval.training_pending',
                        public.notif_agg_approval_training_pending());
  END IF;

  -- ── Scheduler: cobertura (FASE 3.h) ──
  -- Segundo contador que necesita el scope de la matriz, y el primero con TRES alcances
  -- distintos (firm / society / assigned).
  IF 'scheduler.coverage_gap' = ANY (v_types) THEN
    SELECT nrt.scope_key INTO v_scope_gap
      FROM public.notification_role_types nrt
     WHERE nrt.role_key = v_role
       AND nrt.type_key = 'scheduler.coverage_gap';

    v_out := v_out || jsonb_build_object('scheduler.coverage_gap',
                        public.notif_agg_scheduler_coverage_gap(v_staff, v_scope_gap));
  END IF;

  RETURN v_out;
END;
$BODY$;

COMMENT ON FUNCTION public.get_my_notification_aggregates() IS
  'Contadores (delivery=aggregate) del usuario actual, gateados por notification_role_types. Timesheet respeta TS_ALERT_WINDOW_WEEKS/TS_TRACKING_START_DATE; wo.installment.overdue respeta el scope_key de la matriz; approval.training_pending cuenta la cola de capacitacion (funcion=2); scheduler.coverage_gap respeta firm/society/assigned. Definido una sola vez: no hay una version anterior que pisar.';


-- =====================================================================
-- H) Lectura de la bandeja
-- =====================================================================

DROP FUNCTION IF EXISTS public.get_my_notifications(integer);

CREATE FUNCTION public.get_my_notifications(p_limit integer DEFAULT 50) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_staff  uuid := public.get_my_staff_id();
  v_limit  integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_events jsonb;
  v_unread integer;
BEGIN
  -- Fail-closed: una cuenta sin ficha de staff no ve nada, igual que
  -- get_my_authorization_context() con un usuario sin rol.
  IF v_staff IS NULL THEN
    RETURN jsonb_build_object('events', '[]'::jsonb,
                              'aggregates', '{}'::jsonb,
                              'unread_count', 0);
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'notification_id', n.notification_id,
           'type_key',        n.type_key,
           'module_key',      nt.module_key,
           'label_key',       nt.label_key,
           'entity_id',       n.entity_id,
           'payload',         n.payload,
           'created_at',      n.created_at,
           'read_at',         n.read_at) ORDER BY n.created_at DESC), '[]'::jsonb)
    INTO v_events
    FROM (
      SELECT * FROM public.notifications n0
       WHERE n0.recipient_staff_id = v_staff
         -- Lo descartado no vuelve a la bandeja. Sigue en la tabla, pero como registro de que
         -- el aviso ya salió (ver H.2), no como algo que el usuario tenga que volver a ver.
         AND n0.dismissed_at IS NULL
         -- El tipo desactivado se descarta ACÁ y no después del LIMIT: filtrar sobre el
         -- resultado del LIMIT devuelve menos de v_limit avisos aunque haya más activos.
         AND EXISTS (SELECT 1 FROM public.notification_types t
                      WHERE t.type_key = n0.type_key AND t.is_active)
       -- LO NO LEÍDO PRIMERO, y este orden es de SELECCIÓN, no de presentación: decide cuáles
       -- de todos los avisos entran en la ventana de v_limit. Ordenando sólo por fecha, un
       -- usuario con más de v_limit sin leer quedaba trancado: el panel recibía las 50 más
       -- nuevas, las marcaba leídas al cerrar, y la carga siguiente volvía a traer ESAS MISMAS
       -- —que siguen siendo las más nuevas, ahora leídas—. Las viejas sin leer nunca entraban,
       -- nunca se marcaban, y `unread_count` las seguía contando: badge que no baja hasta que
       -- la purga se lleve el historial nuevo, 90 días después.
       --
       -- Así cada apertura se lleva hasta v_limit pendientes y la cola drena sola.
       ORDER BY (n0.read_at IS NULL) DESC, n0.created_at DESC
       LIMIT v_limit
    ) n
    JOIN public.notification_types nt ON nt.type_key = n.type_key;

  -- El mismo predicado que los eventos, y no uno más flojo: un tipo desactivado no aparece en
  -- la bandeja, así que contarlo deja la campana con un número que el usuario no puede bajar —
  -- no hay fila que abrir ni que marcar leída.
  SELECT COUNT(*) INTO v_unread
    FROM public.notifications n
   WHERE n.recipient_staff_id = v_staff
     AND n.read_at IS NULL
     AND n.dismissed_at IS NULL
     AND EXISTS (SELECT 1 FROM public.notification_types t
                  WHERE t.type_key = n.type_key AND t.is_active);

  RETURN jsonb_build_object(
    'events',       v_events,
    'aggregates',   public.get_my_notification_aggregates(),
    'unread_count', v_unread);
END;
$$;

COMMENT ON FUNCTION public.get_my_notifications(integer) IS
  'Bandeja del usuario actual: eventos (public.notifications, sin lo descartado ni los tipos inactivos) + contadores (get_my_notification_aggregates) + no leidas, contadas con ese mismo filtro. La ventana de p_limit se llena priorizando lo no leido, para que una cola mayor que p_limit drene en vez de trancarse; la lista sale igual por fecha. Fail-closed sin ficha de staff.';

DROP FUNCTION IF EXISTS public.mark_notifications_read(uuid[]);

CREATE FUNCTION public.mark_notifications_read(p_ids uuid[]) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_staff uuid := public.get_my_staff_id();
  v_count integer;
BEGIN
  IF v_staff IS NULL OR p_ids IS NULL OR array_length(p_ids, 1) IS NULL THEN
    RETURN 0;
  END IF;

  -- El filtro por recipient_staff_id es lo que impide marcar como leída la notificación de
  -- otro pasando su uuid. No se re-marca lo ya leído (read_at IS NULL).
  UPDATE public.notifications
     SET read_at = now()
   WHERE notification_id = ANY (p_ids)
     AND recipient_staff_id = v_staff
     AND read_at IS NULL
     -- Una fila descartada ya no se ve, así que tampoco se "lee". El panel nunca manda su id,
     -- pero el filtro va igual: es el mismo criterio que el resto de las lecturas.
     AND dismissed_at IS NULL;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.mark_notifications_read(uuid[]) IS
  'Marca como leídas las notificaciones propias. Ignora ids ajenos: el UPDATE filtra por recipient_staff_id = get_my_staff_id().';

-- =====================================================================
-- H.2) Descarte manual — la "x" de cada fila
-- =====================================================================
--
-- Marca `dismissed_at`, y NO borra. Borrar era lo primero que se intentó, con el argumento de
-- que cada notificación tiene un solo destinatario y la fila es enteramente suya. El argumento
-- es cierto y aun así la conclusión estaba mal, porque la fila hace DOS trabajos:
--
--   1. es el aviso que el usuario ve, y
--   2. es el registro de que ese aviso YA SE EMITIÓ.
--
-- Los emisores del cron (migración 03) viven del segundo: antes de avisar preguntan
-- `NOT EXISTS (SELECT 1 FROM notifications WHERE type_key = ... AND entity_id = ...)`. Borrando
-- la fila, descartar un aviso borraba la prueba de que había salido, y a la mañana siguiente el
-- cron lo volvía a crear — con un correo nuevo detrás, porque `notification_emails.dedupe_key`
-- es el `notification_id` y el aviso recreado tiene uno nuevo. El usuario apretaba la "x" y el
-- aviso volvía al día siguiente, para siempre, mientras la condición siguiera dándose.
-- `wo.emergency.deadline_passed` es el caso claro: su condición (`deadline < hoy`) no se apaga
-- sola nunca.
--
-- El descarte SIGUE sirviendo para el tamaño de la tabla, sólo que por otra vía: la retención le
-- da a lo descartado la ventana MÁS CORTA de las tres (ver H.3), contada desde el descarte. Una
-- fila descartada vive 30 días en vez de 90, no cero — y ese plazo es lo que separa "el cron no
-- lo repite" de "la tabla crece sin fin".
--
DROP FUNCTION IF EXISTS public.dismiss_notifications(uuid[]);

CREATE FUNCTION public.dismiss_notifications(p_ids uuid[]) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_staff uuid := public.get_my_staff_id();
  v_count integer;
BEGIN
  IF v_staff IS NULL OR p_ids IS NULL OR array_length(p_ids, 1) IS NULL THEN
    RETURN 0;
  END IF;

  -- El filtro por recipient_staff_id es lo que impide descartar la notificación de otro
  -- pasando su uuid, igual que en mark_notifications_read().
  --
  -- `dismissed_at IS NULL` en el WHERE hace la operación idempotente: descartar dos veces la
  -- misma fila no mueve la marca, así que el plazo de retención se cuenta desde el PRIMER
  -- descarte y un doble click no lo estira.
  UPDATE public.notifications
     SET dismissed_at = now()
   WHERE notification_id = ANY (p_ids)
     AND recipient_staff_id = v_staff
     AND dismissed_at IS NULL;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.dismiss_notifications(uuid[]) IS
  'Descarta notificaciones propias marcando dismissed_at; NO borra la fila, que sigue siendo el registro de que el aviso ya salio (sin ella el cron lo repite al dia siguiente). Ignora ids ajenos: el UPDATE filtra por recipient_staff_id = get_my_staff_id(). No hay policy de UPDATE para authenticated — esta es la unica via.';

-- =====================================================================
-- H.2b) Descartar todas — 1112-227
-- =====================================================================
--
-- El panel carga a lo sumo 200 eventos (get_my_notifications), así que "descartar todas" no
-- puede ser el cliente mandando los ids que tiene: lo que quedó fuera de la ventana sobreviviría.
-- Un solo UPDATE en el servidor sobre TODAS las filas propias sin descartar.
--
-- Mismas reglas que dismiss_notifications(): marca y no borra (la fila es el registro de que el
-- aviso salió, ver H.2), filtra por get_my_staff_id() y no recibe parámetros con los que apuntar
-- a la bandeja de otro, también para un admin.
--
-- Incluye los tipos desactivados a propósito: no se ven ni cuentan hoy, pero si el tipo se
-- reactiva volverían a aparecer después de que el usuario pidió descartar TODO.
--
-- Los contadores (aggregates) y las alertas legacy no viven en `notifications`: siguen visibles,
-- porque son trabajo pendiente que baja cuando se resuelve, no avisos que se descartan.
DROP FUNCTION IF EXISTS public.dismiss_all_notifications();

CREATE FUNCTION public.dismiss_all_notifications() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_staff uuid := public.get_my_staff_id();
  v_count integer;
BEGIN
  IF v_staff IS NULL THEN
    RETURN 0;
  END IF;

  -- `dismissed_at IS NULL`: lo ya descartado conserva su marca, así que el plazo de retención
  -- sigue contando desde el primer descarte (igual que en dismiss_notifications).
  UPDATE public.notifications
     SET dismissed_at = now()
   WHERE recipient_staff_id = v_staff
     AND dismissed_at IS NULL;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.dismiss_all_notifications() IS
  '1112-227: descarta TODAS las notificaciones propias (cargadas o no en el panel, incluidos tipos inactivos) marcando dismissed_at; NO borra filas, que siguen siendo el registro de emision para el cron. Sin parametros: el destinatario sale de get_my_staff_id(). No toca contadores ni alertas legacy.';

-- =====================================================================
-- H.3) Retención — el cron que acota la tabla
-- =====================================================================
--
-- El descarte manual no alcanza y nunca va a alcanzar: quien no abre la campana no descarta
-- nada, y las notificaciones de alguien que se fue de la firma no las descarta nadie.
--
-- TRES VENTANAS, porque no significan lo mismo. Una LEÍDA ya cumplió su propósito: 30 días es
-- historial de sobra para "¿qué pasó la semana pasada?". Una NO LEÍDA todavía tiene algo que
-- decir, así que aguanta 90 — pero no para siempre: un aviso de hace tres meses que nadie
-- miró no se va a mirar nunca, y a esa altura el hecho lo cuenta la pantalla del módulo.
--
-- Una DESCARTADA es la tercera, y la que tiene el plazo más corto: el usuario ya dijo que no le
-- interesa, así que no queda nada que mostrar. Lo único que queda es su valor como registro de
-- emisión para el cron (ver H.2), y para eso 30 días desde el descarte alcanzan de sobra — las
-- condiciones que emiten estos avisos se miden en días, no en meses. Se cuenta desde
-- `dismissed_at` y no desde `created_at` a propósito: descartar un aviso viejo tiene que
-- comprarle 30 días de silencio al cron, no cero.
--
-- Los dos plazos son configurables por `global_settings` con el mismo patrón que
-- TS_ALERT_WINDOW_WEEKS: se validan con regex antes de castear, porque es texto libre que
-- edita un admin y un valor mal tipeado no debe romper el cron ni —peor— borrar de más.
--
INSERT INTO public.global_settings (setting_key, setting_value, description) VALUES
  ('NOTIF_RETENTION_READ_DAYS', '30',
   'Dias que sobrevive una notificacion YA LEIDA antes de que la borre el cron de retencion. Rango aceptado 1-3650; fuera de rango o no numerico cae a 30.'),
  ('NOTIF_RETENTION_UNREAD_DAYS', '90',
   'Dias que sobrevive una notificacion SIN LEER antes de que la borre el cron de retencion. Siempre mayor o igual que NOTIF_RETENTION_READ_DAYS. Rango aceptado 1-3650; fuera de rango o no numerico cae a 90.')
ON CONFLICT (setting_key) DO NOTHING;

DROP FUNCTION IF EXISTS public.purge_old_notifications();

CREATE FUNCTION public.purge_old_notifications() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $BODY$
DECLARE
  v_raw    text;
  v_read   integer := 30;
  v_unread integer := 90;
  v_count  integer;
BEGIN
  SELECT setting_value INTO v_raw
    FROM public.global_settings WHERE setting_key = 'NOTIF_RETENTION_READ_DAYS';
  IF v_raw ~ '^[0-9]{1,9}$' THEN
    v_read := LEAST(GREATEST(v_raw::integer, 1), 3650);
  END IF;

  SELECT setting_value INTO v_raw
    FROM public.global_settings WHERE setting_key = 'NOTIF_RETENTION_UNREAD_DAYS';
  IF v_raw ~ '^[0-9]{1,9}$' THEN
    v_unread := LEAST(GREATEST(v_raw::integer, 1), 3650);
  END IF;

  -- Una no leída nunca vive MENOS que una leída: si el admin invierte los valores, gana el
  -- más conservador en vez de borrar avisos que nadie vio todavía.
  v_unread := GREATEST(v_unread, v_read);

  -- El descarte se evalúa PRIMERO y con su propia fecha base. Sin este brazo, una fila
  -- descartada caía en el de "no leída" —90 días contados desde que se creó— y una descartada
  -- que ya estaba leída, en el de 30: ninguno de los dos mide lo que importa acá, que es cuánto
  -- silencio le compró el descarte al cron.
  DELETE FROM public.notifications n
   WHERE ((n.dismissed_at IS NOT NULL AND n.dismissed_at < now() - make_interval(days => v_read))
       OR (n.dismissed_at IS NULL AND n.read_at IS NOT NULL
           AND n.created_at < now() - make_interval(days => v_read))
       OR (n.dismissed_at IS NULL AND n.read_at IS NULL
           AND n.created_at < now() - make_interval(days => v_unread)))
     -- ...SALVO que la fila todavía esté haciendo de registro de emisión.
     --
     -- Los emisores del cron deduplican con NOT EXISTS contra esta tabla: la fila es a la vez el
     -- aviso Y la constancia de que ya salió. Borrarla mientras el hecho sigue vigente devuelve
     -- el NOT EXISTS a verdadero y el cron reemite, con un correo nuevo detrás. Es exactamente
     -- lo que ya arregló `dismiss_notifications` marcando en vez de borrar (ver su comentario);
     -- la retención abría la misma puerta un poco más tarde.
     --
     -- Sin esto, la ventana de retención pasaba a gobernar la CADENCIA de una alarma:
     -- NOTIF_RETENTION_READ_DAYS acepta hasta 1, y con ese valor el aviso volvía todos los días.
     -- Ni siquiera hacía falta descartarlo; alcanzaba con leerlo.
     --
     -- NINGUNA de las dos exenciones es permanente. Las dos preguntan por el hecho, no por el
     -- type_key: cuando el hecho deja de ser cierto, la fila vuelve a envejecer con las reglas
     -- normales y se va. Por eso esto no hace crecer la tabla sin fin.
     --
     -- De los cuatro dedupes del cron, los otros dos (`wo.emergency.deadline_near` y
     -- `engagement.ending_soon`) no necesitan exención: llevan `days_left` en el payload, y esa
     -- condición es cierta dos días del calendario y nunca más. Ya vencidos, que se borre la
     -- fila no reabre nada.
     AND NOT (
       -- 1) El plazo de emergencia vencido. Es el que no perdona: mientras la OT siga en
       --    Emergency_Approved con el plazo pasado, la condición es cierta PARA SIEMPRE, así que
       --    con cualquier retención la alarma se repetía indefinidamente. Se apaga cuando el
       --    Gerente completa los datos de riesgo y `risk_status` vuelve a 'Pending'.
       n.type_key = 'wo.emergency.deadline_passed'
       AND EXISTS (
         SELECT 1 FROM public.work_orders w
          WHERE w.wo_id::text = n.entity_id
            AND w.risk_status = 'Emergency_Approved'
            AND w.emergency_deadline_at IS NOT NULL
            AND w.emergency_deadline_at < (now() AT TIME ZONE 'America/La_Paz')::date
       )
     )
     AND NOT (
       -- 2) La semana de facturación. Acá la condición SÍ muere sola —el domingo—, así que sólo
       --    se rompe con la retención por debajo de 7 días: la fila se purgaba el martes y el
       --    cron del miércoles volvía a avisar la misma cuota. Más angosto que el caso 1, misma
       --    causa, y el arreglo es el mismo.
       --
       --    El dedupe de este tipo va por `installment_id` del payload y no por entity_id: el
       --    entity_id es la OT, y una OT puede tener dos cuotas facturables en la misma semana.
       n.type_key = 'wo.client.billing_week'
       AND EXISTS (
         SELECT 1 FROM public.wo_payment_installments i
          WHERE i.installment_id::text = n.payload->>'installment_id'
            AND i.status = 'Pending'
            AND i.agreed_invoice_date IS NOT NULL
            AND i.agreed_invoice_date
                  >= date_trunc('week', (now() AT TIME ZONE 'America/La_Paz')::date)::date
            AND i.agreed_invoice_date
                  <= date_trunc('week', (now() AT TIME ZONE 'America/La_Paz')::date)::date + 6
       )
     );

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$BODY$;

COMMENT ON FUNCTION public.purge_old_notifications() IS
  'Retencion de public.notifications, tres ventanas: las DESCARTADAS mas de NOTIF_RETENTION_READ_DAYS (30) dias atras contados desde dismissed_at, las leidas mas viejas que ese mismo plazo desde created_at, y las no leidas mas viejas que NOTIF_RETENTION_UNREAD_DAYS (90). Una no leida nunca vive menos que una leida. EXCEPCION: no borra las filas que todavia sirven de dedupe a un emisor del cron cuyo hecho sigue vigente (wo.emergency.deadline_passed con la OT en Emergency_Approved y plazo vencido; wo.client.billing_week con la cuota Pending dentro de su semana), porque sin ellas la alarma se repetiria cada vez que vence la retencion. Las exenciones preguntan por el hecho, no por el type_key: al apagarse el hecho la fila caduca normal. Devuelve cuantas borro.';

REVOKE ALL ON FUNCTION public.purge_old_notifications() FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.purge_old_notifications() TO service_role;

-- Mismo guard de pg_cron que el resto. '30 5 * * *' UTC ≈ 01:30 America/La_Paz: de
-- madrugada, porque a diferencia de los crons de aviso a nadie le importa la hora y conviene
-- que el DELETE no compita con la jornada.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'notif-purge-daily') THEN
      PERFORM cron.unschedule('notif-purge-daily');
    END IF;
    PERFORM cron.schedule(
      'notif-purge-daily',
      '30 5 * * *',
      $cron$SELECT public.purge_old_notifications();$cron$
    );
  END IF;
END $$;

-- =====================================================================
-- H.4) El drenaje de correos
-- =====================================================================
---------------------------------------------------------------------
--
-- `FOR UPDATE SKIP LOCKED` es el control de concurrencia: dos drenajes simultáneos se reparten
-- las filas en vez de pelearse por las mismas. Es lo que hace que el cron pueda correr cada 5
-- minutos sin coordinar nada.
--
-- `sending` ES UN ARRIENDO, NO UN DESTINO. Entre reclamar y cerrar hay una llamada a Graph, y
-- esa llamada puede no volver: la edge function se queda sin reloj, la redeployan a mitad de
-- lote, se cae. Si `sending` fuera definitivo esas filas no las tomaba nadie más —el claim sólo
-- miraba `pending`— y con 50 envíos en serie una sola corrida cortada sepultaba el resto del
-- lote. Por eso cada claim estampa `claimed_at` y recoge lo que lleva demasiado tiempo ahí.
--
-- El arriendo dura 15 minutos: más que cualquier corrida VIVA posible —el tope de reloj de una
-- edge function son ~400 s— así que un arriendo vencido significa que la invocación murió, no
-- que va lenta. Retomarlo antes sí podría mandar el mismo correo dos veces.
--
-- ARRENDAR NO ES INTENTAR, y son dos contadores distintos aunque compartan la fila. El arriendo
-- lo toma el lote; el intento lo gasta cada envío, uno por uno
-- (`begin_notification_email_attempt`). Mezclarlos —cobrar el intento al reclamar— hace que una
-- corrida cortada a mitad de lote le gaste el presupuesto de reintentos a las filas que todavía
-- estaban esperando su turno.

DROP FUNCTION IF EXISTS public.claim_notification_emails(integer);

CREATE FUNCTION public.claim_notification_emails(p_limit integer DEFAULT 50)
RETURNS TABLE (
    email_id   uuid,
    to_email   text,
    to_name    text,
    type_key   text,
    entity_id  text,
    payload    jsonb,
    attempts   integer
)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  c_arriendo constant interval := interval '15 minutes';
BEGIN
  -- Primero los arriendos vencidos que ya gastaron los tres intentos. Van a `failed` y no
  -- vuelven a la cola: sin este barrido, una fila cuyo envío mata al proceso cada vez se
  -- reclamaría para siempre, porque el tope de intentos lo aplica
  -- mark_notification_email_result() y a esa fila nadie llega a marcarla nunca.
  UPDATE public.notification_emails e
     SET status     = 'failed',
         last_error = COALESCE(e.last_error,
                        'El drenaje no cerro el envio: arriendo vencido tras 3 intentos.')
   WHERE e.status = 'sending'
     -- COALESCE y no `claimed_at < ...` a secas: un `sending` SIN estampa daria NULL, o sea
     -- FALSE, y la fila quedaria enterrada — que es justo el bug que esto arregla.
     AND COALESCE(e.claimed_at, e.created_at) < now() - c_arriendo
     AND e.attempts >= 3;

  RETURN QUERY
  WITH tomadas AS (
    SELECT e.email_id
      FROM public.notification_emails e
     WHERE e.status = 'pending'
        OR (e.status = 'sending'
            AND COALESCE(e.claimed_at, e.created_at) < now() - c_arriendo)
     ORDER BY e.created_at
     LIMIT GREATEST(COALESCE(p_limit, 50), 0)
       FOR UPDATE SKIP LOCKED
  )
  -- Reclamar NO gasta intento. Un claim toma hasta 50 filas y el drenaje las manda de a una:
  -- cobrarle el intento al lote entero se lo cobra también a las que la invocación nunca llegó a
  -- tocar, y una corrida cortada a mitad de lote se las lleva puestas. Tres cortes y el barrido
  -- de arriba las manda a `failed` sin que Graph las haya visto nunca.
  --
  -- El intento lo gasta `begin_notification_email_attempt()`, fila por fila y justo antes de
  -- llamar a Graph. Eso conserva lo que el conteo en el claim protegía —una fila cuyo envío mata
  -- al proceso SÍ pasa por ahí, así que sigue gastando intentos y no da vueltas para siempre— y
  -- deja fuera a las que sólo estuvieron en la cola.
  UPDATE public.notification_emails e
     SET status = 'sending', claimed_at = now()
    FROM tomadas t
   WHERE e.email_id = t.email_id
  RETURNING e.email_id, e.to_email, e.to_name, e.type_key, e.entity_id, e.payload, e.attempts;
END;
$$;

COMMENT ON FUNCTION public.claim_notification_emails(integer) IS
  'Reclama hasta p_limit correos y los marca sending con claimed_at, SIN gastar intento (eso lo hace begin_notification_email_attempt() por fila). Toma lo pending y tambien lo sending con arriendo vencido (15 min), que es una invocacion que murio sin cerrar; con 3 intentos gastados eso pasa a failed. FOR UPDATE SKIP LOCKED: dos drenajes simultaneos no toman la misma fila.';

REVOKE ALL ON FUNCTION public.claim_notification_emails(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_notification_emails(integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_emails(integer) TO service_role;

-- El intento se gasta acá: una fila por llamada, y el drenaje llama justo antes de entregarle el
-- correo a Graph. Es la frontera entre "estaba en la cola" y "se intentó mandar", y es lo que
-- decide si el barrido del claim tiene derecho a darla por perdida.
--
-- Refresca `claimed_at` de paso: el arriendo tiene que medirse desde el envío y no desde que se
-- tomó el lote, porque lo que puede quedar colgado es la llamada a Graph.
DROP FUNCTION IF EXISTS public.begin_notification_email_attempt(uuid);

CREATE FUNCTION public.begin_notification_email_attempt(p_email_id uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_intentos integer;
BEGIN
  IF p_email_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Sólo sobre un arriendo vigente. Si la fila ya no está en `sending` es que otra corrida la
  -- cerró o el barrido la dio por perdida, y sumarle un intento a eso no describe nada.
  UPDATE public.notification_emails
     SET attempts = attempts + 1, claimed_at = now()
   WHERE email_id = p_email_id
     AND status = 'sending'
  RETURNING attempts INTO v_intentos;

  RETURN v_intentos;
END;
$$;

COMMENT ON FUNCTION public.begin_notification_email_attempt(uuid) IS
  'Gasta un intento de esa fila y refresca su arriendo. La llama el drenaje justo antes de entregarle el correo a Graph, para que el intento cuente un envio de verdad y no una fila que solo estuvo en el lote. Devuelve el numero de intento, o NULL si la fila ya no esta en sending.';

REVOKE ALL ON FUNCTION public.begin_notification_email_attempt(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_notification_email_attempt(uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_notification_email_attempt(uuid) TO service_role;

-- Tope de intentos. Tres es suficiente para cubrir una caída de red o un 500 pasajero; más que
-- eso es un problema de configuración, y reintentarlo cada 5 minutos para siempre sólo esconde
-- el error en vez de mostrarlo.
DROP FUNCTION IF EXISTS public.mark_notification_email_result(uuid, boolean, text);

CREATE FUNCTION public.mark_notification_email_result(
    p_email_id uuid,
    p_ok       boolean,
    p_error    text DEFAULT NULL
) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_intentos integer;
BEGIN
  IF p_email_id IS NULL THEN
    RETURN false;
  END IF;

  IF p_ok THEN
    UPDATE public.notification_emails
       SET status = 'sent', sent_at = now(), last_error = NULL, claimed_at = NULL
     WHERE email_id = p_email_id;
    RETURN FOUND;
  END IF;

  SELECT attempts INTO v_intentos
    FROM public.notification_emails
   WHERE email_id = p_email_id;

  IF v_intentos IS NULL THEN
    RETURN false;
  END IF;

  -- Se suelta el arriendo al cerrar: la fila ya no está en manos de nadie, y dejar el
  -- `claimed_at` viejo haría que un `pending` pareciera un reclamo vencido.
  UPDATE public.notification_emails
     SET status     = CASE WHEN v_intentos >= 3 THEN 'failed' ELSE 'pending' END,
         last_error = p_error,
         claimed_at = NULL
   WHERE email_id = p_email_id;

  RETURN true;
END;
$$;

COMMENT ON FUNCTION public.mark_notification_email_result(uuid, boolean, text) IS
  'Cierra un correo reclamado y suelta el arriendo (claimed_at = NULL): sent si salio, de vuelta a pending para reintentar, o failed al tercer intento.';

REVOKE ALL ON FUNCTION public.mark_notification_email_result(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_notification_email_result(uuid, boolean, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_notification_email_result(uuid, boolean, text) TO service_role;


-- =====================================================================
-- H.4.b) Lo que dispara el drenaje (D-47)
-- =====================================================================
--
-- Sin esto, todo lo de arriba es una bandeja que nadie vacía: `notify_staff()` encola y las filas
-- se quedan en `pending` para siempre. La edge function `send-notification-emails` existe, pero
-- alguien la tiene que llamar, y el único que puede hacerlo desde la base es un cron.
--
-- NO CONTIENE NINGÚN SECRETO. La URL y el `x-cron-secret` se leen del vault POR NOMBRE, en cada
-- corrida del job. Los dos secretos se cargan una vez por proyecto y a mano
-- (`docs/plan-correos-notificaciones.md` §F4 paso 2):
--
--   select vault.create_secret('https://<ref>.supabase.co/functions/v1/send-notification-emails',
--                              'notif_email_drain_url', 'URL del drenaje de correos');
--   select vault.create_secret('<valor aleatorio>', 'notif_email_cron_secret',
--                              'Header x-cron-secret del drenaje de correos');
--
-- El mismo valor aleatorio va como secreto `CRON_SECRET` de la edge function. Es DISTINTO del
-- secret de Microsoft Graph y del del hook de auth.
--
-- Dos cosas de `pg_net` que conviene tener presentes al leer los logs:
--
--   * Es asíncrono. `net.http_post` devuelve un `request_id` y no espera la respuesta, así que el
--     job NO puede ver si el envío salió bien: un `succeeded` en `cron.job_run_details` sólo dice
--     que el disparo ocurrió. Lo que pasó se lee en los logs de la edge function y en la columna
--     `status` de la bandeja.
--   * Un fallo de red se pierde en silencio, y no importa: la fila sigue en `pending` y el
--     drenaje de cinco minutos después la vuelve a tomar. Es justamente la ventaja de la bandeja
--     sobre invocar la función dentro de la transacción que produjo el hecho.
--
-- Cada 5 minutos es el compromiso entre latencia y ruido: el lote es de 50 y los envíos a Graph
-- van en serie, así que una cadencia más fina se pisaría con la corrida anterior sin ganar nada
-- (el `FOR UPDATE SKIP LOCKED` del claim lo tolera, pero no lo acelera).
-- Primero se INSTALAN, porque un guard que se limita a mirar no alcanza. `pg_net` viene
-- disponible pero NO instalado en un proyecto Supabase nuevo, y ninguna otra migración lo
-- instala: sin esto, la primera pasada de `db push` sale por el `RETURN` de abajo, deja la
-- migración registrada en `supabase_migrations.schema_migrations`, y habilitar la extensión
-- después no sirve de nada — `db push` no reaplica lo ya registrado y el cron no queda nunca.
-- El resultado es una bandeja que no se drena y ni un correo del catálogo, en silencio.
--
-- Mismo patrón defensivo que `cero_01` usa para `pg_cron`: se mira `pg_available_extensions`
-- antes de intentar, y el intento va en su propio bloque porque en una base que no es la que
-- el proveedor designa, `CREATE EXTENSION` falla y no debe tumbar la migración.
DO $$
BEGIN
  FOR i IN 1..2 LOOP
    DECLARE
      v_ext text := (ARRAY['pg_net', 'supabase_vault'])[i];
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = v_ext)
         AND EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = v_ext) THEN
        EXECUTE format('CREATE EXTENSION IF NOT EXISTS %I', v_ext);
        RAISE NOTICE 'Extension % instalada para el drenaje de correos.', v_ext;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'No se pudo instalar % en esta base (%); se omite.', v_ext, SQLERRM;
    END;
  END LOOP;
END $$;

DO $$
DECLARE
  v_falta text[] := ARRAY[]::text[];
BEGIN
  -- Y después se verifica. Si alguna sigue faltando —base sin ese paquete disponible, o el
  -- harness SQL local— no se agenda y la migración no rompe, pero el aviso dice exactamente
  -- qué falta y qué se pierde.
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')        THEN v_falta := v_falta || 'pg_cron'::text; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')         THEN v_falta := v_falta || 'pg_net'::text; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault') THEN v_falta := v_falta || 'supabase_vault'::text; END IF;

  IF array_length(v_falta, 1) IS NOT NULL THEN
    RAISE WARNING
      'notif-email-drain NO agendado: falta(n) la(s) extension(es) %. Sin este cron la bandeja public.notification_emails no se drena y NO sale ningun correo del catalogo. Habilitarlas y volver a correr este archivo.',
      array_to_string(v_falta, ', ');
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'notif-email-drain') THEN
    PERFORM cron.unschedule('notif-email-drain');
  END IF;

  PERFORM cron.schedule('notif-email-drain', '*/5 * * * *', $cron$
    SELECT net.http_post(
      url     := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'notif_email_drain_url'),
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'notif_email_cron_secret')
      ),
      body    := '{}'::jsonb
    );
  $cron$);

  RAISE NOTICE 'notif-email-drain agendado cada 5 minutos';

  -- Los secretos no se validan con un guard que aborte: la migración puede correr antes de que
  -- el operador los cargue, y fallar acá dejaría el resto del `db push` sin aplicar. Pero el job
  -- sin secretos hace un POST a `url := NULL` que no llega a ninguna parte y no deja rastro en
  -- los logs de la edge function, así que el aviso tiene que ser imposible de pasar por alto.
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'notif_email_drain_url')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'notif_email_cron_secret') THEN
    RAISE WARNING
      'notif-email-drain quedo agendado pero le faltan secretos en el vault (notif_email_drain_url / notif_email_cron_secret): el job corre y no manda nada. Ver docs/plan-correos-notificaciones.md F4 paso 2.';
  END IF;
END $$;

-- Cómo confirmarlo desde el SQL Editor del proyecto:
--
--   SELECT jobname, schedule, active FROM cron.job WHERE jobname = 'notif-email-drain';
--   SELECT name, created_at FROM vault.decrypted_secrets
--    WHERE name IN ('notif_email_drain_url', 'notif_email_cron_secret');
--   SELECT status, start_time, return_message FROM cron.job_run_details
--    WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'notif-email-drain')
--    ORDER BY start_time DESC LIMIT 5;
--   SELECT id, status_code, LEFT(content, 200) AS respuesta, created
--     FROM net._http_response ORDER BY created DESC LIMIT 5;
--
-- Y la que realmente importa, porque es la única que no puede mentir:
--
--   SELECT status, COUNT(*), MIN(created_at) AS mas_vieja
--     FROM public.notification_emails GROUP BY status ORDER BY status;
--
-- `pending` con una `mas_vieja` de más de diez minutos significa que el drenaje no está
-- corriendo, sin importar lo que digan las consultas anteriores.


-- =====================================================================
-- H.5) Retención de correos
-- =====================================================================
---------------------------------------------------------------------
--
-- Las `sent` viejas no dicen nada: el hecho vive en su módulo y el correo ya llegó. Las `failed`
-- se conservan — son el registro de lo que NO llegó, y borrarlas es perder la única pista de que
-- alguien nunca se enteró de algo.

CREATE OR REPLACE FUNCTION public.purge_old_notification_emails()
RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_borrados integer;
BEGIN
  DELETE FROM public.notification_emails
   WHERE status = 'sent'
     AND COALESCE(sent_at, created_at) < now() - interval '30 days';
  GET DIAGNOSTICS v_borrados = ROW_COUNT;
  RETURN v_borrados;
END;
$$;

COMMENT ON FUNCTION public.purge_old_notification_emails() IS
  'Borra los correos enviados hace mas de 30 dias. Conserva los failed: son el registro de lo que no llego.';

REVOKE ALL ON FUNCTION public.purge_old_notification_emails() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_old_notification_emails() TO service_role;

-- Mismo horario y mismo guard que el resto de los crons del catálogo.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'notif-email-purge-daily') THEN
      PERFORM cron.unschedule('notif-email-purge-daily');
    END IF;
    PERFORM cron.schedule(
      'notif-email-purge-daily',
      '35 5 * * *',
      $cron$SELECT public.purge_old_notification_emails();$cron$
    );
  END IF;
END $$;


-- =====================================================================
-- I) RLS
-- =====================================================================

ALTER TABLE public.notification_types      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_role_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications           ENABLE ROW LEVEL SECURITY;

-- Los dos catálogos son de lectura pública para cualquier autenticado (mismo criterio que
-- authorization_permissions): el frontend necesita las etiquetas y el delivery para pintar el
-- panel. La escritura es exclusiva del seed, que corre como owner.
DROP POLICY IF EXISTS notification_types_read ON public.notification_types;
CREATE POLICY notification_types_read ON public.notification_types
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS notification_role_types_read ON public.notification_role_types;
CREATE POLICY notification_role_types_read ON public.notification_role_types
  FOR SELECT TO authenticated USING (true);

-- Cada quien ve sólo su bandeja. NO hay policy de INSERT ni de UPDATE a propósito: la única
-- vía de escritura es notify_staff() / mark_notifications_read(), ambas SECURITY DEFINER.
DROP POLICY IF EXISTS notifications_select_own ON public.notifications;
CREATE POLICY notifications_select_own ON public.notifications
  FOR SELECT TO authenticated
  -- `dismissed_at IS NULL` para que lo descartado no reaparezca por una consulta directa a la
  -- tabla. El panel lee por RPC y ahí ya está filtrado, pero desde que la fila sobrevive al
  -- descarte la policy tiene que decir lo mismo que la RPC: si no, lo que el usuario mandó a
  -- callar vuelve a estar a la vista para cualquiera que consulte la tabla con su sesión.
  USING (recipient_staff_id = public.get_my_staff_id() AND dismissed_at IS NULL);

-- =====================================================================
-- I.2) Realtime — la campana se entera sola
-- =====================================================================
--
-- Sin esto el panel depende del polling (5 min) y un aviso puede tardar eso en aparecer: el
-- usuario recarga la página para verlo, que es exactamente lo que se reportó probando.
--
-- SÓLO INSERT, y por eso no hace falta `REPLICA IDENTITY FULL`: lo que tiene que llegar solo
-- es la notificación NUEVA. El "leído" y el descarte los origina el propio usuario en su
-- pestaña, y ahí el hook ya invalida la query por su cuenta; escuchar DELETE obligaría a
-- publicar la fila vieja completa para poder filtrarla por destinatario.
--
-- Realtime respeta RLS: `notifications_select_own` ya limita cada bandeja a su dueño, así que
-- el filtro por `recipient_staff_id` del cliente es una optimización, no el control.
--
-- El guard existe porque la publicación `supabase_realtime` la crea la plataforma: en el
-- harness local (Postgres liso) no existe, y la migración no debe fallar por eso.
--
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename  = 'notifications'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
    END IF;
  END IF;
END $$;

-- =====================================================================
-- J) Grants de tabla
-- =====================================================================

GRANT SELECT ON public.notification_types      TO authenticated;
GRANT SELECT ON public.notification_role_types TO authenticated;
GRANT SELECT ON public.notifications           TO authenticated;

GRANT ALL ON public.notification_types      TO service_role;
GRANT ALL ON public.notification_role_types TO service_role;
GRANT ALL ON public.notifications           TO service_role;


-- =====================================================================
-- K) Grants de funcion — la superficie que SI ve el cliente
-- =====================================================================
--
-- Estas cinco son toda la API del panel, y son las unicas del modulo que `authenticated` puede
-- ejecutar. Lo que las hace seguras no es el grant sino que NINGUNA recibe un staff_id: las
-- cinco lo derivan de `get_my_staff_id()`, asi que no hay parametro con el que pedir la bandeja
-- de otro. Todo lo demas quedo revocado (ver G.6 y el bloque de resolutores en la migracion 03).
--
-- Se declara explicito en vez de apoyarse en el EXECUTE que Postgres le da a PUBLIC por defecto:
-- ese default fue justamente lo que dejo expuestos los helpers, y "no revocado" no es lo mismo
-- que "concedido a proposito". `anon` queda afuera — sin sesion no hay bandeja que leer.

REVOKE ALL ON FUNCTION public.get_my_notifications(integer)           FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_notification_aggregates()        FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mark_notifications_read(uuid[])         FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dismiss_notifications(uuid[])           FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dismiss_all_notifications()             FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_my_notifications(integer)        TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_notification_aggregates()     TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mark_notifications_read(uuid[])      TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dismiss_notifications(uuid[])        TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dismiss_all_notifications()          TO authenticated, service_role;
