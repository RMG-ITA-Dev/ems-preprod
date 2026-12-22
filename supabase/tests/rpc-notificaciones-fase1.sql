-- Tests transaccionales del catálogo de notificaciones — Fases 1 a 3.h (18 grupos)
-- (20260911100000_..._01_catalogo.sql + 20260911100100_..._02_seed.sql +
--  20260911100200_..._03_disparadores.sql).
--
-- Por qué existe esta suite: la propiedad central del diseño es que `notify_staff()` es el
-- ÚNICO portón de escritura y que la matriz sembrada decide sola quién recibe qué. Si ese
-- portón se abre de más, cada disparador de Fase 3+ hereda el agujero. Y la segunda
-- propiedad —que los contadores lleguen a roles SIN `engagement.read`— es justamente la
-- razón de que todo esto sea SECURITY DEFINER en vez de una vista: un refactor bienintencionado
-- a SECURITY INVOKER rompería la campana para senior/semisenior/assistant en silencio.
--
-- Se corre desde supabase/tests/local/run-rls-tests.sh, después de las 6 migraciones
-- consolidadas, el seed RBAC y las incrementales de notificaciones. Transacción única,
-- SIEMPRE hace ROLLBACK. Salida de éxito: una NOTICE por chequeo, terminando en
-- "NOTIFICACIONES FASE 1: ALL CHECKS PASSED (rolled back)".
--
-- Mundo de fixtures (ids con sufijo ...9f<n>):
--   U_ASSIST / S_ASSIST   assistant — reporta horas, NO tiene engagement.read
--   U_MGR    / S_MGR      manager   — recibe eventos de OT y contadores de encargo
--   U_ACCT   / S_ACCT     accounting_manager — NO reporta horas: sin contadores de timesheet
--   U_PARTNER/ S_PARTNER  partner   — recibe la pista del Socio y el plan de pagos (3.b)
--   U_RISK   / S_RISK     risk_supervisor — la cola de Riesgos (3.b)
--   U_RPART  / S_RPART    risk_partner — el UNICO destinatario de wo.emergency.step1_done
--   U_HR     / S_HR       hr_manager — el contador de capacitacion (3.d)
--   U_SENIOR / S_SENIOR   senior — Encargado del encargo y dueno de la boleta (3.c/3.d)
--   U_SPART  / S_SPART    senior_partner — el alcance `global` del modulo Clientes (3.f)
--   S_ORPHAN              staff sin auth_user_id — nadie puede notificarle
--   E_ONE                 encargo con COT '9F01' y dos actividades pendientes (dedup de COT)
--   E_TWO                 encargo con COT '9F02', con Socio Y Gerente — el mundo de la 3.b
--   E_FOUR..E_SEVEN       uno por grupo desde el 7: `work_orders` es UNIQUE por encargo, asi
--                         que dos grupos no pueden compartirlo
--
-- CON QUE SESION CORRE CADA COSA. El harness corre como DUENO de las tablas, y varios guards
-- del esquema exigen permisos en cuanto hay `auth.uid()` (fondos, pista de Riesgos, alta de
-- encargos). Por eso cada grupo declara su sesion: `pg_temp.impersonate(<sub>)` para actuar
-- como alguien, y `set_config('request.jwt.claims','',true)` para cargar fixtures "sin
-- sesion", que es como los escribe el seed (service_role). RLS, en cambio, NO se evalua para
-- el dueno: el unico chequeo que la necesita baja a `authenticated` a mano (Grupo 3).

BEGIN;

-- Solicitud de Facturacion (docs/plan-solicitud-facturacion.md): esta suite prueba facturar y cobrar, no la
-- solicitud. Sus cuotas nacen exentas, como las que ya se pidieron por Excel antes del despliegue (P9). El
-- trigger y su funcion viven solo en esta transaccion (ROLLBACK al final). zzz_: corre despues del guard.
-- La solicitud se prueba en rpc-solicitud-facturacion.sql, sin este atajo.
CREATE FUNCTION public.zzz_test_billing_request_exempt() RETURNS trigger LANGUAGE plpgsql AS $sf$
BEGIN NEW.billing_request_exempt := true; RETURN NEW; END $sf$;
CREATE TRIGGER zzz_test_billing_request_exempt BEFORE INSERT ON public.wo_payment_installments
  FOR EACH ROW EXECUTE FUNCTION public.zzz_test_billing_request_exempt();
-- ALWAYS: algunas suites cargan datos con session_replication_role = replica.
ALTER TABLE public.wo_payment_installments ENABLE ALWAYS TRIGGER zzz_test_billing_request_exempt;
UPDATE public.wo_payment_installments SET billing_request_exempt = true WHERE NOT billing_request_exempt;


-- ── Fixtures ────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            raw_app_meta_data, raw_user_meta_data)
    SELECT ('a9f00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
           '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           'notif-test-' || n || '@ruizmier.com', 'x', now(), now(), now(),
           '{}'::jsonb, '{}'::jsonb
      FROM generate_series(1, 6) n
    ON CONFLICT (id) DO NOTHING;

    -- Los dos actores que se sumaron con la FASE 3.d y con el Socio de Riesgos. Van con id
    -- explicito y fuera de la serie para no correr la numeracion de los seis de arriba, que
    -- esta cableada en las aserciones de todos los grupos.
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            raw_app_meta_data, raw_user_meta_data)
    VALUES ('a9f00000-0000-4000-8000-000000000008',
            '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            'notif-test-8@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
           ('a9f00000-0000-4000-8000-00000000000a',
            '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            'notif-test-a@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
           ('a9f00000-0000-4000-8000-00000000000b',
            '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            'notif-test-b@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
           ('a9f00000-0000-4000-8000-00000000000c',
            '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            'notif-test-c@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb),
           ('a9f00000-0000-4000-8000-00000000000f',
            '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            'notif-test-f@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb)
    ON CONFLICT (id) DO NOTHING;
  END IF;
END $$;

INSERT INTO public.user_roles (user_id, role, role_key) VALUES
  ('a9f00000-0000-4000-8000-000000000001', 'staff',   'assistant'),
  ('a9f00000-0000-4000-8000-000000000002', 'manager', 'manager'),
  ('a9f00000-0000-4000-8000-000000000003', 'manager', 'accounting_manager'),
  -- FASE 3.b. `role` es el enum legacy y `role_key` la autoridad: risk_supervisor no existe
  -- como valor del enum, y no hace falta que exista.
  ('a9f00000-0000-4000-8000-000000000004', 'partner', 'partner'),
  ('a9f00000-0000-4000-8000-000000000005', 'staff',   'risk_supervisor'),
  -- FASE 3.c. `role = 'admin'` ademas del role_key: los eventos de auditoria del modulo
  -- Encargos (borrado, cambio de responsables) van al alcance `firm` de ADM.
  ('a9f00000-0000-4000-8000-000000000006', 'admin',   'admin'),
  -- Socio de Riesgos: es el UNICO que la matriz pone en `wo.emergency.step1_done`, asi que
  -- sin el ese evento no tenia destinatario posible y la asercion no podia pasar.
  ('a9f00000-0000-4000-8000-000000000008', 'partner', 'risk_partner'),
  -- FASE 3.d: Talento Humano recibe el contador de capacitacion (alcance `department`).
  ('a9f00000-0000-4000-8000-00000000000a', 'staff',   'hr_manager'),
  -- Senior: es el rol que la matriz habilita como ENCARGADO del encargo
  -- (`engagement.encargado_assigned` no llega a un Asistente) y el que reporta horas en la
  -- FASE 3.d.
  ('a9f00000-0000-4000-8000-00000000000b', 'senior',  'senior'),
  -- Seguridad TI: es el UNICO destinatario de `auth.account.deleted` (al ADM la matriz no
  -- se lo da), y comparte con el ADM la auditoria de cambios de rol (D-17).
  ('a9f00000-0000-4000-8000-00000000000c', 'staff',   'it_security_manager'),
  -- Senior Partner: el alcance `global` del modulo Clientes (alta e inactivacion) es suyo.
  ('a9f00000-0000-4000-8000-00000000000f', 'partner', 'senior_partner')
ON CONFLICT DO NOTHING;

INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, is_active,
                          practica_id, society_id, weekly_capacity_hours, hire_date, city)
VALUES
  ('59f00000-0000-4000-8000-000000000001', 'a9f00000-0000-4000-8000-000000000001',
   'NOTIF', 'Assist', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz'),
  ('59f00000-0000-4000-8000-000000000002', 'a9f00000-0000-4000-8000-000000000002',
   'NOTIF', 'Manager', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz'),
  ('59f00000-0000-4000-8000-000000000003', 'a9f00000-0000-4000-8000-000000000003',
   'NOTIF', 'Acct', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz'),
  ('59f00000-0000-4000-8000-000000000004', 'a9f00000-0000-4000-8000-000000000004',
   'NOTIF', 'Partner', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz'),
  ('59f00000-0000-4000-8000-000000000006', 'a9f00000-0000-4000-8000-000000000006',
   'NOTIF', 'Admin', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz'),
  ('59f00000-0000-4000-8000-000000000005', 'a9f00000-0000-4000-8000-000000000005',
   'NOTIF', 'Risk', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz'),
  ('59f00000-0000-4000-8000-000000000008', 'a9f00000-0000-4000-8000-000000000008',
   'NOTIF', 'RiskPartner', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz'),
  ('59f00000-0000-4000-8000-00000000000a', 'a9f00000-0000-4000-8000-00000000000a',
   'NOTIF', 'HrManager', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz'),
  ('59f00000-0000-4000-8000-00000000000f', 'a9f00000-0000-4000-8000-00000000000f',
   'NOTIF', 'SeniorPartner', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz'),
  ('59f00000-0000-4000-8000-00000000000c', 'a9f00000-0000-4000-8000-00000000000c',
   'NOTIF', 'ItSec', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz'),
  ('59f00000-0000-4000-8000-00000000000b', 'a9f00000-0000-4000-8000-00000000000b',
   'NOTIF', 'Senior', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz'),
  -- S_ORPHAN: sin cuenta vinculada. Mismo criterio que get_engagement_team_candidates().
  ('59f00000-0000-4000-8000-000000000009', NULL,
   'NOTIF', 'Orphan', true,
   (SELECT practica_id FROM public.practicas WHERE code = 1),
   (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz');

INSERT INTO public.clients (client_id, client_legal_name, tax_id)
VALUES ('c9f00000-0000-4000-8000-000000000001', 'NOTIF Cliente SA', 'NOTIF-9F01');

-- Una categoria: `engagement_assignments.category_id` es NOT NULL y el harness arranca con
-- la tabla vacia (en un ambiente con el seed real ya existirian las 9). El Grupo 10 la
-- buscaba con `LIMIT 1` y se llevaba un NULL.
-- Una competencia: la FASE 3.e notifica altas y bajas de `staff_skills`, que apunta aca.
INSERT INTO public.skills (skill_id, name, category)
VALUES ('c9f00000-0000-4000-8000-0000000000b1', 'NOTIF Competencia', 'tool');

INSERT INTO public.categories (category_id, category_name, practica_id, display_order)
VALUES ('c9f00000-0000-4000-8000-0000000000c1', 'NOTIF Categoria',
        (SELECT practica_id FROM public.practicas WHERE code = 1), 1);

INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                manager_id, created_by_staff_id, fecha_cierre, society_id)
VALUES ('e9f00000-0000-4000-8000-000000000001', 'c9f00000-0000-4000-8000-000000000001',
        'NOTIF Encargo Uno', '9F01',
        '59f00000-0000-4000-8000-000000000002',
        '59f00000-0000-4000-8000-000000000002', '2026-12-31',
        (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

-- E_TWO: encargo aparte para la FASE 3.b, con Socio Y Gerente. No se le agrega partner_id a
-- E_ONE para no mover el piso de los grupos 3 y 5, que ya cuentan sobre ese encargo.
INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                partner_id, manager_id, created_by_staff_id, fecha_cierre,
                                society_id)
VALUES ('e9f00000-0000-4000-8000-000000000002', 'c9f00000-0000-4000-8000-000000000001',
        'NOTIF Encargo Dos', '9F02',
        '59f00000-0000-4000-8000-000000000004',
        '59f00000-0000-4000-8000-000000000002',
        '59f00000-0000-4000-8000-000000000002', '2026-12-31',
        (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

INSERT INTO public.activity_codes (activity_id, activity_code, description, is_system)
VALUES ('79f00000-0000-4000-8000-000000000001', '9F1', 'NOTIF Actividad Uno', true),
       ('79f00000-0000-4000-8000-000000000002', '9F2', 'NOTIF Actividad Dos', true);

-- Semana enviada con DOS líneas pendientes del MISMO encargo (una por actividad).
-- El UNIQUE (period_id, engagement_id, activity_id) hace que este caso sea normal, no raro:
-- sin DISTINCT, el COT '9F01' se contaría dos veces.
INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number, year,
                                      submitted_at)
VALUES ('79f00000-0000-4000-8000-0000000000f1', '59f00000-0000-4000-8000-000000000001',
        (date_trunc('week', CURRENT_DATE)::date - 14), 1, 2026, now());

INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status,
                                             approved_by)
VALUES ('79f00000-0000-4000-8000-0000000000f1', 'e9f00000-0000-4000-8000-000000000001',
        '79f00000-0000-4000-8000-000000000001', 'pending',
        '59f00000-0000-4000-8000-000000000002'),
       ('79f00000-0000-4000-8000-0000000000f1', 'e9f00000-0000-4000-8000-000000000001',
        '79f00000-0000-4000-8000-000000000002', 'pending',
        '59f00000-0000-4000-8000-000000000002');

-- Los fixtures de arriba YA disparan notificaciones: desde la FASE 3.c hay un trigger AFTER
-- INSERT en `engagements`, asi que E_ONE y E_TWO emiten `engagement.created` y compania al
-- crearse. Se limpian para que cada grupo cuente desde cero y las aserciones no dependan de
-- cuantos encargos tenga el fixture.
DELETE FROM public.notifications;

CREATE FUNCTION pg_temp.impersonate(p_sub text) RETURNS void
LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
                    json_build_object('sub', p_sub, 'role', 'authenticated')::text, true)
$$;

-- ── Grupo 0 — el seed converge a la matriz ──────────────────────────────────
DO $$
DECLARE v_types int; v_grants int; v_roles int; v_orphan int;
BEGIN
  SELECT COUNT(*) INTO v_types  FROM public.notification_types;
  SELECT COUNT(*) INTO v_grants FROM public.notification_role_types;
  SELECT COUNT(DISTINCT role_key) INTO v_roles FROM public.notification_role_types;

  -- 79 = los 71 originales + los 4 recordatorios periodicos de D-44 (delivery='email') + el aviso
  -- de asignacion a los gerentes especialistas (D-43) + los 3 de BUG 0923-209
  -- (approval.reversal_requested/executed/rejected, fuera del seed generado a proposito -- ver
  -- la cabecera de 20260929160000_0923-209_timesheet_reversal_requests.sql).
  -- + 7 del calendario de gastos (Fase 3 plan-contabilidad-gastos, 2026-10-09): recordatorios de
  -- plazo, aprobaciones automáticas, vencidos y rechazo de Contabilidad.
  -- + 1 de la Fase 4 (fund.settlement.confirmed).
  -- + 3 de Cobranzas Fase 3 (issue #352): confirmation_pending, billing_late y rescheduled.
  -- + 1 de la Fase 4: note_added.
  -- + 2 de la Fase 7: expense_row_created y expense_row_amount_changed.
  -- + 2 de 1028-211: client.pending_activation y client.activated.
  -- + 1 del rechazo de clientes: client.rejected.
  -- + 2 de 1110-220 plan_v5: engagement.partner_approval_requested y engagement.partner_approval_decided (firma del Socio
  --   de un no-Cliente sin OT: pedido al Socio y decisión al creador).
  IF v_types <> 112 THEN
    RAISE EXCEPTION 'TEST FAIL — % tipos sembrados, se esperaban 112 (100 del seed + 9 de notif + 3 de la solicitud de facturacion)', v_types;
  END IF;
  -- 492 = 464 + 28 concesiones nuevas de 0923-209 (1 admin/firm + 10 assigned + 17 own). El
  -- own de reversal_rejected creció de 11 a 17 en la review iteración 1 (hallazgo #3): cubre a
  -- todos los roles que timesheet.reverted ya notifica cuando el admin revierte su semana, no
  -- sólo a los 7 que reportan horas de base. + 3 de la paridad contable (2026-10-08): el
  -- Analista de Contabilidad recibe fund.disbursement/settlement/closure pending, igual que el
  -- Gerente (docs/matriz-notificaciones.md).
  -- + 58 de los 7 tipos del calendario de gastos.
  -- + 9 de fund.settlement.confirmed (los solicitantes de fund.request.decided).
  -- - 2 de Cobranzas Fase 2 (decisión del operador Q14/Q46): los cuatro avisos de CUOTAS
  --   pasan a los dos roles de cobranza. El Analista de Contabilidad sale de los cuatro
  --   (-4) y el Analista de Cobranzas entra en los dos que le faltaban (+2).
  -- + 12 de Cobranzas Fase 3: confirmation_pending (3 gerentes + los 2 de cobranza),
  --   billing_late (los 2 de cobranza) y rescheduled (3 socios + los 2 de cobranza).
  -- + 8 de la Fase 4: las dos partes del hilo de notas (3 gerentes + 3 socios + los 2 de cobranza).
  -- + 12 de la Fase 7: los 3 gerentes y los 3 socios, por cada uno de los 2 tipos.
  -- + 22 de hr_manager como Gerente de encargos (2026-10-27): avisos 'assigned' de encargo,
  --   fondos, envíos de horas y Socio en OT; sin Riesgos, cuotas/cobranza ni clientes.
  -- + 14 de 1028-211: client.pending_activation (admin + los 2 de alcance por sociedad) y client.activated
  --   (los mismos 3 + los 8 roles que crean clientes, con alcance own).
  -- + 9 del rechazo de clientes: client.rejected (admin + los 8 roles que crean clientes, con alcance own).
  -- - 2 de 1028-213 (D-22): el SQR deja de recibir wo.submitted_partner y wo.payment_plan.pending_approval.
  -- + 75 de 1110-220 (D9): avisos de gerente para accounting_manager (21 + 2 reversiones), risk_supervisor
  --   (23 + 2) y secretariat_head (23 + 2 avisos de cuenta + 2 reversiones).
  -- + 9 de 1110-220 plan_v5: engagement.partner_approval_requested a los 4 roles que pueden ser Socio; envío de horas a
  --   aprobar para ita_senior, tax_senior y hr_analyst (Aprobadores de horas posibles); y los 2 contadores de "esperando
  --   / rechazado por el Socio" para hr_analyst, que crea encargos.
  -- + 6 de 1110-220 plan_v5: engagement.partner_approval_decided (admin, hr_manager, hr_analyst) y los avisos de OT
  --   aprobada/rechazada/revertida para hr_analyst (los avisos de OT de un no-Cliente van al creador).
  -- + 60 de 1110-220 (review de Codex): los avisos de fondos que van al gerente de la OT (55) y la reversión ejecutada
  --   (senior, ita_senior, tax_senior, hr_analyst) y rechazada (hr_analyst) para los Aprobadores de horas posibles.
  -- + 11 de risk_partner como Aprobador de horas posible (2026-11-16): 10 avisos de fondos y el envío de horas a aprobar.
  -- - 2 de 2026-11-27: approval.training_pending sale de hr_manager y hr_analyst (solo admin). La capacitación la
  --   aprueba el Aprobador del encargo administrativo (1110-220); Talento Humano veía un número sin acción posible.
  -- - 4 de 2026-12-01 (seguimiento de horas): it_security_manager no carga horas; sale de timesheet.overdue,
  --   timesheet.reverted, timesheet.pending_approval y timesheet.reminder.daily, igual que admin.
  -- - 2 de 2026-11-27: senior pierde wo.submitted_partner y wo.payment_plan.pending_approval (los avisos de OT son del Socio y el Gerente).
  -- notif (plan_v2 §6.1, paso 3): el total sale de la migración 20261209090000: -dormidos (own_submit_confirmed, weekly_submitted,
  -- payment_plan.pending_approval y los 4 resumenes viejos), -4 recortes de Riesgos/especialistas, +digest.daily (24), +contadores
  -- (lines_to_approve, approval_pending, risk.review_pending), +cuotas y avisos agrupados. Medido sobre la base efimera.
  -- +24 (08/12/2026): los veredictos sobre horas propias (line_approved, line_rejected, revision_requested) pasan a los 15 roles que
  -- envian horas (antes 7): +8 roles x 3 tipos. 807 + 24 = 831.
  -- La reversión por fila (2026-12-09) siembra las mismas 8 concesiones approval.line_rejected en notificaciones_02_seed; la migración
  -- usa ON CONFLICT DO NOTHING, así que el total no cambia: sigue siendo 831 (la unión de ambos cambios es el mismo conjunto).
  -- +4 (10/12/2026, R16): senior, semisenior, ita_senior y tax_senior reciben engagement.owners.changed con alcance own
  -- (solo el aviso de SALIDA de un cargo). 831 + 4 = 835.
  -- +7 (22/12/2026, Solicitud de Facturacion): concesiones de los 3 tipos nuevos de la solicitud. 835 + 7 = 842.
  -- -6 (21/12/2026, senior_partner sin horas propias; bugs/EMS/horas/senior_partner/plan_v2.md §6 F): timesheet.overdue, timesheet.reverted,
  -- timesheet.pending_approval y los tres veredictos de horas propias salen de senior_partner. 842 - 6 = 836.
  IF v_grants <> 836 THEN
    RAISE EXCEPTION 'TEST FAIL — % concesiones, se esperaban 836', v_grants;
  END IF;
  -- 08/12/2026: un gerente al que le rechazan las horas se entera (el ita_manager no recibia nada); los roles que no envian horas siguen sin el aviso.
  IF (SELECT count(*) FROM public.notification_role_types
       WHERE type_key IN ('approval.line_approved', 'approval.line_rejected', 'approval.revision_requested')
         AND role_key IN ('ita_manager', 'tax_manager', 'manager', 'partner', 'director', 'sqr', 'risk_partner')) <> 21
     OR EXISTS (SELECT 1 FROM public.notification_role_types
                 WHERE role_key = 'senior_partner'
                   AND type_key IN ('timesheet.overdue', 'timesheet.reverted', 'timesheet.pending_approval',
                                    'approval.line_approved', 'approval.line_rejected', 'approval.revision_requested'))
     OR EXISTS (SELECT 1 FROM public.notification_role_types
                 WHERE type_key = 'approval.line_rejected' AND role_key IN ('admin', 'hr_manager', 'accounting_manager')) THEN
    RAISE EXCEPTION 'TEST FAIL — los veredictos de horas propias deben llegar a los 7 roles de gerencia que envian horas y a ningun rol que no las envia (senior_partner tampoco)';
  END IF;
  -- 1110-220: los tres Gerentes de encargos administrativos reciben el envío de horas a aprobar.
  IF (SELECT count(*) FROM public.notification_role_types
       WHERE type_key = 'timesheet.team_submitted_for_approval' AND scope_key = 'assigned'
         AND role_key IN ('accounting_manager', 'risk_supervisor', 'secretariat_head')) <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL — accounting_manager/risk_supervisor/secretariat_head deben recibir timesheet.team_submitted_for_approval';
  END IF;
  -- 1110-220: el Gerente de Contabilidad conserva el alcance department de sus avisos de fondos.
  IF (SELECT count(*) FROM public.notification_role_types
       WHERE role_key = 'accounting_manager' AND scope_key = 'department'
         AND type_key IN ('fund.expense.manager_auto_approved', 'fund.expense.review_auto_approved')) <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL — accounting_manager perdió el alcance department de sus avisos de fondos';
  END IF;
  -- 1110-220: Secretaría sin alta/baja de personal, capacitación ni semanas propias (no carga horas).
  IF EXISTS (SELECT 1 FROM public.notification_role_types
              WHERE role_key = 'secretariat_head'
                AND (type_key LIKE 'staff.%' OR type_key IN ('approval.training_pending', 'timesheet.pending_approval'))) THEN
    RAISE EXCEPTION 'TEST FAIL — secretariat_head no debe recibir avisos de personal, capacitación ni timesheet.pending_approval';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.notification_role_types
                  WHERE role_key = 'hr_manager' AND type_key = 'fund.request.submitted_for_approval'
                    AND scope_key = 'assigned') THEN
    RAISE EXCEPTION 'TEST FAIL — hr_manager, como Gerente, debe recibir fund.request.submitted_for_approval';
  END IF;
  IF EXISTS (SELECT 1 FROM public.notification_role_types
              WHERE role_key = 'hr_manager' AND (type_key LIKE 'wo.installment.%' OR type_key LIKE '%risk%')) THEN
    RAISE EXCEPTION 'TEST FAIL — hr_manager no debe recibir avisos de cuotas ni de Riesgos';
  END IF;
  IF v_roles <> 24 THEN
    RAISE EXCEPTION 'TEST FAIL — % roles con notificaciones, se esperaban los 24', v_roles;
  END IF;
  RAISE NOTICE 'PASS — seed + notif convergen a la matriz: 112 tipos, 836 concesiones, 24 roles';

  -- La FK a authorization_roles ya lo garantiza, pero un seed mal generado podría
  -- referenciar un role_key que exista y no corresponda: esto lo hace explícito.
  SELECT COUNT(*) INTO v_orphan
    FROM public.notification_role_types nrt
   WHERE NOT EXISTS (SELECT 1 FROM public.authorization_roles ar
                      WHERE ar.role_key = nrt.role_key);
  IF v_orphan > 0 THEN
    RAISE EXCEPTION 'TEST FAIL — % concesiones apuntan a un role_key inexistente', v_orphan;
  END IF;
  RAISE NOTICE 'PASS — ninguna concesión huérfana de rol';
END $$;

-- ── Grupo 0b — 1028-213: el SQR sale de los avisos de OT; los de Riesgos llevan a /risks ────────
-- D-22: el SQR deja de recibir wo.submitted_partner y wo.payment_plan.pending_approval, pero conserva los avisos de
-- encargo (engagement.sqr_assigned, que ya cubre el grupo 10.b) y el informativo de envío de horas. D-17 / AC-32: los
-- tres avisos de Riesgos de la OT marcan payload.ruta = 'risks' para los roles con work_order.risk.read.
DO $$
DECLARE
  v_ids uuid[];
  v_id  uuid;
  v_p   jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.notification_role_types
              WHERE role_key = 'sqr'
                AND type_key IN ('wo.submitted_partner', 'wo.payment_plan.pending_approval')) THEN
    RAISE EXCEPTION 'TEST FAIL — el rol sqr conserva wo.submitted_partner o wo.payment_plan.pending_approval';
  END IF;
  -- Contraparte: el socio y el director siguen recibiéndolos (la fila no se borró por error de más).
  -- notif (D-32, CA-05): wo.payment_plan.pending_approval queda dormido (sin concesiones para ningun rol).
  IF NOT EXISTS (SELECT 1 FROM public.notification_role_types
                  WHERE role_key = 'partner' AND type_key = 'wo.submitted_partner' AND scope_key = 'assigned')
     OR NOT EXISTS (SELECT 1 FROM public.notification_role_types
                     WHERE role_key = 'director' AND type_key = 'wo.submitted_partner' AND scope_key = 'assigned') THEN
    RAISE EXCEPTION 'TEST FAIL — partner/director perdieron wo.submitted_partner';
  END IF;
  IF EXISTS (SELECT 1 FROM public.notification_role_types WHERE type_key = 'wo.payment_plan.pending_approval') THEN
    RAISE EXCEPTION 'TEST FAIL — wo.payment_plan.pending_approval debe quedar dormido (sin concesiones)';
  END IF;
  RAISE NOTICE 'PASS — el SQR ya no tiene wo.submitted_partner ni wo.payment_plan.pending_approval; partner y director los conservan';

  -- notif_engagement_partners devuelve solo al socio, aunque el encargo tenga SQR; el informativo de envío de horas
  -- (notif_timesheet_period_leads) sí conserva al SQR. Se escribe con triggers apagados: es un cambio de fixture que no
  -- debe emitir avisos de cambio de responsables ni de horas, y se revierte al final del bloque.
  EXECUTE 'SET LOCAL session_replication_role = replica';
  UPDATE public.engagements SET sqr_id = '59f00000-0000-4000-8000-000000000003'
   WHERE engagement_id = 'e9f00000-0000-4000-8000-000000000002';
  INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked, hours_logged, period_id, is_forecast)
  VALUES ('59f00000-0000-4000-8000-000000000001', 'e9f00000-0000-4000-8000-000000000002',
          '79f00000-0000-4000-8000-000000000001', (date_trunc('week', CURRENT_DATE)::date - 14), 8,
          '79f00000-0000-4000-8000-0000000000f1', false);

  SELECT array_agg(staff_id ORDER BY staff_id) INTO v_ids
    FROM public.notif_engagement_partners('e9f00000-0000-4000-8000-000000000002');
  IF v_ids IS DISTINCT FROM ARRAY['59f00000-0000-4000-8000-000000000004']::uuid[] THEN
    RAISE EXCEPTION 'TEST FAIL — notif_engagement_partners debía devolver solo al socio (…04), devolvió %', v_ids;
  END IF;
  SELECT array_agg(staff_id ORDER BY staff_id) INTO v_ids
    FROM public.notif_timesheet_period_leads('79f00000-0000-4000-8000-0000000000f1')
   WHERE staff_id IN ('59f00000-0000-4000-8000-000000000002', '59f00000-0000-4000-8000-000000000003',
                      '59f00000-0000-4000-8000-000000000004');
  IF v_ids IS DISTINCT FROM ARRAY['59f00000-0000-4000-8000-000000000002', '59f00000-0000-4000-8000-000000000003',
                                  '59f00000-0000-4000-8000-000000000004']::uuid[] THEN
    RAISE EXCEPTION 'TEST FAIL — notif_timesheet_period_leads debía incluir gerente (…02), SQR (…03) y socio (…04), devolvió %', v_ids;
  END IF;

  DELETE FROM public.time_entries
   WHERE period_id = '79f00000-0000-4000-8000-0000000000f1' AND engagement_id = 'e9f00000-0000-4000-8000-000000000002';
  UPDATE public.engagements SET sqr_id = NULL WHERE engagement_id = 'e9f00000-0000-4000-8000-000000000002';
  EXECUTE 'SET LOCAL session_replication_role = origin';
  RAISE NOTICE 'PASS — notif_engagement_partners es solo el socio; notif_timesheet_period_leads conserva al SQR';

  -- Los avisos de Riesgos marcan la ruta /risks para quien tiene work_order.risk.read (risk_supervisor y risk_partner) y no
  -- marcan sin_ruta aunque risk_supervisor ya no tenga work_order.read. Otro tipo de OT no recibe la marca.
  v_id := public.notify_staff('wo.submitted_risk', '59f00000-0000-4000-8000-000000000005',
                              'e9f00000-0000-4000-8000-000000000002', '{}'::jsonb);
  SELECT payload INTO v_p FROM public.notifications WHERE notification_id = v_id;
  IF v_p IS NULL OR v_p->>'ruta' IS DISTINCT FROM 'risks' OR v_p ? 'sin_ruta' THEN
    RAISE EXCEPTION 'TEST FAIL — wo.submitted_risk al risk_supervisor debía llevar ruta=risks y no sin_ruta (payload %)', v_p;
  END IF;
  DELETE FROM public.notification_emails WHERE notification_id = v_id;
  DELETE FROM public.notifications WHERE notification_id = v_id;

  -- notif (D-30, CA-07): el envio a Riesgos es solo del supervisor; el Socio de Riesgos ya no lo recibe.
  v_id := public.notify_staff('wo.submitted_risk', '59f00000-0000-4000-8000-000000000008',
                              'e9f00000-0000-4000-8000-000000000002', '{}'::jsonb);
  IF v_id IS NOT NULL THEN
    RAISE EXCEPTION 'TEST FAIL — el risk_partner no debe recibir wo.submitted_risk (D-30)';
  END IF;

  -- Review R3-1: el aviso del paso 1 de emergencia lo recibe el risk_partner, que debe firmar el paso 2 en /risks; sin la marca
  -- su enlace caeria en /work-orders/:id, donde ya solo lee las OT en las que es socio.
  v_id := public.notify_staff('wo.emergency.step1_done', '59f00000-0000-4000-8000-000000000008',
                              'e9f00000-0000-4000-8000-000000000002', '{}'::jsonb);
  SELECT payload INTO v_p FROM public.notifications WHERE notification_id = v_id;
  IF v_p IS NULL OR v_p->>'ruta' IS DISTINCT FROM 'risks' OR v_p ? 'sin_ruta' THEN
    RAISE EXCEPTION 'TEST FAIL — wo.emergency.step1_done al risk_partner debía llevar ruta=risks y no sin_ruta (payload %)', v_p;
  END IF;
  DELETE FROM public.notification_emails WHERE notification_id = v_id;
  DELETE FROM public.notifications WHERE notification_id = v_id;

  v_id := public.notify_staff('wo.approved_partner', '59f00000-0000-4000-8000-000000000002',
                              'e9f00000-0000-4000-8000-000000000002', '{}'::jsonb);
  SELECT payload INTO v_p FROM public.notifications WHERE notification_id = v_id;
  IF v_p IS NULL OR v_p ? 'ruta' THEN
    RAISE EXCEPTION 'TEST FAIL — un aviso de OT que no es de Riesgos no debía llevar payload.ruta (payload %)', v_p;
  END IF;
  DELETE FROM public.notification_emails WHERE notification_id = v_id;
  DELETE FROM public.notifications WHERE notification_id = v_id;
  RAISE NOTICE 'PASS — wo.submitted_risk lleva payload.ruta=risks (risk_supervisor, sin sin_ruta) y el risk_partner ya no lo recibe; el resto de OT, no';
END $$;

-- ── Grupo 1 — notify_staff(): el portón ─────────────────────────────────────
DO $$
DECLARE v_id uuid; v_before int; v_after int;
BEGIN
  SELECT COUNT(*) INTO v_before FROM public.notifications;

  -- 1.a El caso feliz: manager SÍ tiene wo.rejected_partner en la matriz.
  v_id := public.notify_staff('wo.rejected_partner',
                              '59f00000-0000-4000-8000-000000000002',
                              'e9f00000-0000-4000-8000-000000000001',
                              '{"engagement_code":"9F01"}'::jsonb);
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'TEST FAIL — notify_staff no creó la notificación de un destinatario elegible';
  END IF;
  RAISE NOTICE 'PASS — notify_staff crea la notificación cuando la matriz concede el tipo';

  -- 1.b El portón: assistant NO tiene wo.rejected_partner. Debe devolver NULL, sin error,
  -- para que un disparador pueda barrer candidatos sin envolver cada llamada en un IF.
  v_id := public.notify_staff('wo.rejected_partner',
                              '59f00000-0000-4000-8000-000000000001', NULL, '{}'::jsonb);
  IF v_id IS NOT NULL THEN
    RAISE EXCEPTION 'TEST FAIL — notify_staff notificó a un rol que la matriz NO incluye';
  END IF;
  RAISE NOTICE 'PASS — un rol sin ese tipo en la matriz no recibe nada (NULL, sin error)';

  -- 1.c Los contadores no se persisten: son estado, no sucesos.
  v_id := public.notify_staff('timesheet.overdue',
                              '59f00000-0000-4000-8000-000000000001', NULL, '{}'::jsonb);
  IF v_id IS NOT NULL THEN
    RAISE EXCEPTION 'TEST FAIL — se persistió un tipo delivery=aggregate';
  END IF;
  RAISE NOTICE 'PASS — un tipo aggregate nunca crea filas en notifications';

  -- 1.d type_key con typo: no revienta ni crea filas huérfanas.
  v_id := public.notify_staff('wo.rejected_partnerr',
                              '59f00000-0000-4000-8000-000000000002', NULL, '{}'::jsonb);
  IF v_id IS NOT NULL THEN
    RAISE EXCEPTION 'TEST FAIL — un type_key inexistente creó una notificación';
  END IF;
  RAISE NOTICE 'PASS — un type_key inexistente devuelve NULL sin romper al llamante';

  -- 1.e Tipo inactivo: sembrado pero no entregable. Se desactiva uno de verdad dentro de la
  -- transaccion (que hace ROLLBACK) en vez de depender de que el catalogo tenga alguno: el
  -- unico que habia, `??.sqr.pendiente`, se retiro al cerrar D-11.
  UPDATE public.notification_types SET is_active = false
   WHERE type_key = 'engagement.deleted';
  v_id := public.notify_staff('engagement.deleted',
                              '59f00000-0000-4000-8000-000000000002', NULL, '{}'::jsonb);
  IF v_id IS NOT NULL THEN
    RAISE EXCEPTION 'TEST FAIL — un tipo con is_active=false entregó una notificación';
  END IF;
  UPDATE public.notification_types SET is_active = true
   WHERE type_key = 'engagement.deleted';
  RAISE NOTICE 'PASS — un tipo inactivo está en el catálogo pero no entrega';

  -- 1.e.2 EL ENLACE SE APAGA CUANDO LA PANTALLA LE QUEDA CERRADA.
  --
  -- El correo no tiene sesion contra la cual chequear permisos: lo arma un cron, horas despues
  -- y para otra persona. El unico momento con el rol del destinatario a la vista es este, asi
  -- que notify_staff marca el payload y `rutas.ts` obedece. Sin eso, el boton llevaba a "Sin
  -- acceso" a pantalla completa.
  --
  -- El manager SI tiene work_order.read, asi que su aviso sale con enlace.
  v_id := public.notify_staff('wo.rejected_partner',
                              '59f00000-0000-4000-8000-000000000002', 'wo-1', '{}'::jsonb);
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'TEST FAIL — el fixture del enlace no se creo';
  END IF;
  IF (SELECT payload ? 'sin_ruta' FROM public.notifications WHERE notification_id = v_id) THEN
    RAISE EXCEPTION 'TEST FAIL — se apago el enlace de un rol que SI puede abrir la pantalla';
  END IF;

  -- Seguridad TI NO lo tiene, y la matriz de notificaciones igual le da avisos de OT.
  INSERT INTO public.notification_role_types (role_key, type_key, scope_key)
  VALUES ('it_security_manager', 'wo.rejected_partner', 'firm')
  ON CONFLICT DO NOTHING;

  v_id := public.notify_staff('wo.rejected_partner',
                              '59f00000-0000-4000-8000-00000000000c', 'wo-1', '{}'::jsonb);
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'TEST FAIL — el aviso no se emitio; sin fila no hay enlace que medir';
  END IF;
  IF (SELECT payload->>'sin_ruta' FROM public.notifications WHERE notification_id = v_id)
     IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'TEST FAIL — no se apago el enlace de un rol sin work_order.read';
  END IF;
  RAISE NOTICE 'PASS — el enlace se apaga solo para quien no puede abrir la pantalla destino';

  -- Y se apaga el ENLACE, no el aviso: que no pueda abrir la pantalla no significa que el hecho
  -- no le importe. La fila existe, con su payload.
  DELETE FROM public.notification_role_types
   WHERE role_key = 'it_security_manager' AND type_key = 'wo.rejected_partner';
  DELETE FROM public.notifications WHERE entity_id = 'wo-1';

  -- 1.f Staff sin cuenta vinculada: sin rol no hay elegibilidad que evaluar.
  v_id := public.notify_staff('wo.rejected_partner',
                              '59f00000-0000-4000-8000-000000000009', NULL, '{}'::jsonb);
  IF v_id IS NOT NULL THEN
    RAISE EXCEPTION 'TEST FAIL — se notificó a un staff sin auth_user_id';
  END IF;
  RAISE NOTICE 'PASS — un staff sin cuenta vinculada no recibe notificaciones';

  SELECT COUNT(*) INTO v_after FROM public.notifications;
  IF v_after - v_before <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL — se crearon % filas, se esperaba exactamente 1', v_after - v_before;
  END IF;
  RAISE NOTICE 'PASS — de 6 llamadas sólo la elegible dejó fila';
END $$;

-- ── Grupo 2 — la bandeja es privada ─────────────────────────────────────────
DO $$
DECLARE v_res jsonb; v_marked int; v_n int;
BEGIN
  -- El manager ve la suya.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');
  v_res := public.get_my_notifications();
  IF jsonb_array_length(v_res->'events') <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL — el destinatario ve % eventos, se esperaba 1',
      jsonb_array_length(v_res->'events');
  END IF;
  IF (v_res->>'unread_count')::int <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL — unread_count = %, se esperaba 1', v_res->>'unread_count';
  END IF;
  RAISE NOTICE 'PASS — el destinatario ve su notificación y cuenta 1 sin leer';

  -- Un tipo que el operador desactiva sale de la bandeja Y del badge, y con el mismo filtro.
  -- Contar las no leídas aparte dejaba la campana con un número que el usuario no podía bajar:
  -- no hay fila que abrir ni que marcar leída.
  UPDATE public.notification_types SET is_active = false WHERE type_key = 'wo.rejected_partner';
  v_res := public.get_my_notifications();
  IF jsonb_array_length(v_res->'events') <> 0 OR (v_res->>'unread_count')::int <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL — un tipo desactivado deja % eventos y unread_count = %',
      jsonb_array_length(v_res->'events'), v_res->>'unread_count';
  END IF;
  UPDATE public.notification_types SET is_active = true WHERE type_key = 'wo.rejected_partner';
  RAISE NOTICE 'PASS — desactivar un tipo lo saca de la bandeja y del badge a la vez';

  -- El assistant NO ve la del manager.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000001');
  v_res := public.get_my_notifications();
  IF jsonb_array_length(v_res->'events') <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL — un tercero ve % eventos ajenos',
      jsonb_array_length(v_res->'events');
  END IF;
  RAISE NOTICE 'PASS — la bandeja de otro no se ve, ni siquiera contada';

  -- Y no puede marcarla leída aunque tenga el uuid: el UPDATE filtra por destinatario.
  v_marked := public.mark_notifications_read(
    ARRAY(SELECT notification_id FROM public.notifications
           WHERE recipient_staff_id = '59f00000-0000-4000-8000-000000000002'));
  IF v_marked <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL — un tercero marcó % notificaciones ajenas como leídas', v_marked;
  END IF;
  RAISE NOTICE 'PASS — mark_notifications_read ignora ids ajenos aunque se los pasen';

  -- El dueño sí, y sólo una vez.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');
  v_marked := public.mark_notifications_read(
    ARRAY(SELECT notification_id FROM public.notifications
           WHERE recipient_staff_id = '59f00000-0000-4000-8000-000000000002'));
  IF v_marked <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL — el dueño marcó %, se esperaba 1', v_marked;
  END IF;
  v_marked := public.mark_notifications_read(
    ARRAY(SELECT notification_id FROM public.notifications
           WHERE recipient_staff_id = '59f00000-0000-4000-8000-000000000002'));
  IF v_marked <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL — re-marcar devolvió % en vez de 0', v_marked;
  END IF;
  RAISE NOTICE 'PASS — el dueño marca leído una vez; repetir es no-op';

  -- Una cola mas grande que el limite DRENA en vez de trancarse.
  --
  -- El panel pide 50 y marca leidas al cerrar las que recibio. Ordenando la ventana solo por
  -- fecha, un usuario con mas de 50 sin leer recibia siempre las 50 mas nuevas: las marcaba
  -- leidas, y la carga siguiente volvia a traer esas mismas —que siguen siendo las mas nuevas—.
  -- Las viejas sin leer no entraban nunca, no se marcaban nunca, y el badge no bajaba.
  DELETE FROM public.notifications;
  INSERT INTO public.notifications (recipient_staff_id, type_key, created_at)
  SELECT '59f00000-0000-4000-8000-000000000002', 'wo.rejected_partner',
         now() - make_interval(mins => n)
    FROM generate_series(1, 8) n;

  -- Limite de 5 sobre 8 sin leer: entran las 5 mas nuevas.
  v_res := public.get_my_notifications(5);
  IF jsonb_array_length(v_res->'events') <> 5 OR (v_res->>'unread_count')::int <> 8 THEN
    RAISE EXCEPTION 'TEST FAIL — la primera tanda dio % eventos y unread=%',
      jsonb_array_length(v_res->'events'), v_res->>'unread_count';
  END IF;

  -- El panel las marca al cerrar.
  v_marked := public.mark_notifications_read(
    ARRAY(SELECT (ev->>'notification_id')::uuid
            FROM jsonb_array_elements(v_res->'events') ev));
  IF v_marked <> 5 THEN
    RAISE EXCEPTION 'TEST FAIL — se marcaron % de 5', v_marked;
  END IF;

  -- LA ASERCION QUE IMPORTA: la tanda siguiente trae las 3 que faltaban, no las mismas 5.
  v_res := public.get_my_notifications(5);
  IF (v_res->>'unread_count')::int <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL — quedaron % sin leer, se esperaban 3', v_res->>'unread_count';
  END IF;
  SELECT COUNT(*) INTO v_n
    FROM jsonb_array_elements(v_res->'events') ev
   WHERE ev->>'read_at' IS NULL;
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL — la segunda tanda trajo % sin leer, se esperaban 3', v_n;
  END IF;

  -- Y al marcarlas, el badge llega a cero: la cola drena entera.
  PERFORM public.mark_notifications_read(
    ARRAY(SELECT (ev->>'notification_id')::uuid
            FROM jsonb_array_elements(v_res->'events') ev));
  IF (public.get_my_notifications(5)->>'unread_count')::int <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL — el badge no llego a cero con la cola drenada';
  END IF;
  RAISE NOTICE 'PASS — una cola mayor que el limite drena en vez de dejar el badge trancado';

  -- La lista sigue saliendo por fecha: lo no leido prioriza QUE entra, no en que orden se ve.
  DELETE FROM public.notifications;
  INSERT INTO public.notifications (recipient_staff_id, type_key, created_at, read_at) VALUES
    ('59f00000-0000-4000-8000-000000000002', 'wo.rejected_partner', now() - interval '1 min', now()),
    ('59f00000-0000-4000-8000-000000000002', 'wo.rejected_partner', now() - interval '9 min', NULL);
  v_res := public.get_my_notifications(50);
  IF (v_res->'events'->0->>'read_at') IS NULL THEN
    RAISE EXCEPTION 'TEST FAIL — la mas nueva dejo de encabezar la lista';
  END IF;
  RAISE NOTICE 'PASS — priorizar lo no leido no reordena la lista que ve el usuario';

  DELETE FROM public.notifications;
END $$;

-- ── Grupo 3 — contadores: gateo por rol y el motivo del SECURITY DEFINER ────
DO $$
DECLARE v_agg jsonb; v_cots jsonb; v_visible int;
BEGIN
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000001');  -- assistant

  -- El caso que justifica todo el diseño: el assistant NO tiene engagement.read, así que
  -- un SELECT directo a engagements no le devuelve nada...
  --
  -- DOS COSAS QUE HAY QUE FORZAR PARA QUE ESTE CHEQUEO SIGNIFIQUE ALGO, y las dos son del
  -- entorno, no del diseño:
  --   1. `SET LOCAL ROLE authenticated` — RLS no se evalúa para el dueño de las tablas, que
  --      es con quien corre el harness (y el SQL Editor del proyecto). Se baja sólo acá y se
  --      vuelve enseguida: el resto de la suite escribe fixtures y necesita al dueño.
  --   2. `ENABLE ROW LEVEL SECURITY` — `engagements` es una de las 18 tablas que quedaron con
  --      RLS APAGADO por el drift de `20260115000154` (docs/hallazgo-rls-drift-ruta-a.md):
  --      tiene políticas y no las aplica. En una base con el drift, el SELECT devuelve la
  --      fila y esta aserción acusaba un cambio de premisa que no existía. Se enciende dentro
  --      de la transacción —que termina en ROLLBACK—, así que en un entorno ya arreglado es
  --      un no-op y en uno con drift prueba lo que dice probar.
  ALTER TABLE public.engagements ENABLE ROW LEVEL SECURITY;
  SET LOCAL ROLE authenticated;
  SELECT COUNT(*) INTO v_visible FROM public.engagements
   WHERE engagement_id = 'e9f00000-0000-4000-8000-000000000001';
  RESET ROLE;
  IF v_visible <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL — el assistant VE engagements por RLS; la premisa del diseño cambió (revisar el seed de engagement.read)';
  END IF;
  RAISE NOTICE 'PASS — el assistant no puede leer engagements directamente (RLS)';

  -- ...pero el RPC sí le entrega el COT, porque es SECURITY DEFINER. Si alguien lo pasa a
  -- SECURITY INVOKER "para simplificar", este chequeo lo atrapa.
  v_agg := public.get_my_notification_aggregates();
  IF NOT (v_agg ? 'timesheet.pending_approval') THEN
    RAISE EXCEPTION 'TEST FAIL — el assistant no recibió el contador timesheet.pending_approval';
  END IF;
  IF (v_agg->'timesheet.pending_approval'->>'count')::int <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL — count = %, se esperaba 1 (una semana pendiente)',
      v_agg->'timesheet.pending_approval'->>'count';
  END IF;
  RAISE NOTICE 'PASS — el contador con COT llega igual: por eso el RPC es SECURITY DEFINER';

  -- Dedup: dos actividades pendientes del mismo encargo son UN código, no dos.
  v_cots := v_agg->'timesheet.pending_approval'->'items'->0->'cots';
  IF jsonb_array_length(v_cots) <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL — % COT devueltos para un solo encargo (falta el DISTINCT)',
      jsonb_array_length(v_cots);
  END IF;
  IF v_cots->>0 <> '9F01' THEN
    RAISE EXCEPTION 'TEST FAIL — COT devuelto %, se esperaba 9F01', v_cots->>0;
  END IF;
  RAISE NOTICE 'PASS — un encargo con dos actividades pendientes rinde un solo COT';

  -- Gateo por rol: accounting_manager no reporta horas, así que no recibe contadores de
  -- timesheet. Es la regla del packet ("los perfiles administrativos no reciben estas alarmas")
  -- aplicada desde la misma matriz que gobierna los eventos.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000003');
  v_agg := public.get_my_notification_aggregates();
  IF v_agg ? 'timesheet.overdue' OR v_agg ? 'timesheet.pending_approval' THEN
    RAISE EXCEPTION 'TEST FAIL — accounting_manager recibió contadores de timesheet';
  END IF;
  RAISE NOTICE 'PASS — los contadores están gateados por la misma matriz que los eventos';
END $$;

-- ── Grupo 3b — el SECURITY DEFINER no es un endpoint público ────────────────
--
-- El Grupo 3 prueba que el helper VE lo que la RLS le esconde al usuario. Este prueba lo
-- otro: que el usuario no puede llamarlo. Las dos mitades juntas son el diseño; sólo la
-- primera es una fuga, y fue exactamente el estado del módulo hasta este PR:
-- `engagement_approval_bucket` contestaba código y nombre de encargo a cualquiera que
-- mandara un staff_id ajeno por /rest/v1/rpc/ con la anon key.
--
-- Se mira `has_function_privilege` y no se intenta la llamada: el harness corre como DUEÑO
-- de las funciones, así que un `SELECT engagement_approval_bucket(...)` acá pasaría siempre
-- y no probaría nada. El privilegio del rol es el dato, no el resultado de la llamada.
DO $$
DECLARE
  r record;
  v_abiertos text;
BEGIN
  -- Ningún helper del módulo puede ser ejecutado por el cliente. El barrido es por catálogo
  -- a propósito: una lista escrita a mano no atrapa el contador que alguien agregue mañana,
  -- que es justo como nació este bug.
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text)
    INTO v_abiertos
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.prosecdef
     AND p.prorettype <> 'pg_catalog.trigger'::regtype
     AND (p.proname LIKE 'notif\_%' OR p.proname = 'engagement_approval_bucket')
     AND (has_function_privilege('authenticated', p.oid, 'EXECUTE')
       OR has_function_privilege('anon', p.oid, 'EXECUTE'));

  IF v_abiertos IS NOT NULL THEN
    RAISE EXCEPTION 'TEST FAIL — helpers ejecutables desde el cliente (PostgREST los publica): %',
      v_abiertos;
  END IF;
  RAISE NOTICE 'PASS — ningún helper del módulo es ejecutable por anon ni authenticated';

  -- El caso nombrado, aparte del barrido: es el que filtraba nombres de encargo y el que hay
  -- que ver fallar si alguien recrea la función sin el REVOKE.
  IF has_function_privilege('authenticated', 'public.engagement_approval_bucket(uuid, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'TEST FAIL — engagement_approval_bucket volvió a quedar expuesta a authenticated';
  END IF;
  RAISE NOTICE 'PASS — engagement_approval_bucket cerrada';

  -- El reverso: cerrar de más deja el panel en blanco, y eso no lo acusa ninguna de las
  -- aserciones de arriba porque el harness corre como dueño.
  FOR r IN
    SELECT unnest(ARRAY[
      'public.get_my_notifications(integer)',
      'public.get_my_notification_aggregates()',
      'public.mark_notifications_read(uuid[])',
      'public.dismiss_notifications(uuid[])',
      'public.dismiss_all_notifications()'
    ]) AS firma
  LOOP
    IF NOT has_function_privilege('authenticated', r.firma, 'EXECUTE') THEN
      RAISE EXCEPTION 'TEST FAIL — % quedó sin EXECUTE para authenticated: el panel no carga',
        r.firma;
    END IF;
    -- Sin sesión no hay bandeja: las cinco derivan el staff de get_my_staff_id().
    IF has_function_privilege('anon', r.firma, 'EXECUTE') THEN
      RAISE EXCEPTION 'TEST FAIL — % ejecutable por anon', r.firma;
    END IF;
  END LOOP;
  RAISE NOTICE 'PASS — las 5 RPC del panel abiertas a authenticated y cerradas a anon';
END $$;

-- ── Grupo 4 — la ventana de alarmas es configurable ─────────────────────────
DO $$
DECLARE v_agg jsonb; v_before int; v_after int; v_dia int; v_lunes date;
BEGIN
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000001');  -- assistant

  -- El fixture tiene su semana pendiente 2 semanas atras (week_start = lunes - 14 dias).
  UPDATE public.global_settings SET setting_value = '4'
   WHERE setting_key = 'TS_ALERT_WINDOW_WEEKS';
  v_agg := public.get_my_notification_aggregates();
  v_before := (v_agg->'timesheet.pending_approval'->>'count')::int;
  IF v_before <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL — con ventana de 4 semanas se esperaba 1, hubo %', v_before;
  END IF;
  RAISE NOTICE 'PASS — con la ventana en 4 semanas la semana de hace 2 entra';

  -- Con la ventana en 1 semana, la de hace 2 queda afuera.
  UPDATE public.global_settings SET setting_value = '1'
   WHERE setting_key = 'TS_ALERT_WINDOW_WEEKS';
  v_agg := public.get_my_notification_aggregates();
  v_after := (v_agg->'timesheet.pending_approval'->>'count')::int;
  IF v_after <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL — con ventana de 1 semana se esperaba 0, hubo %', v_after;
  END IF;
  RAISE NOTICE 'PASS — acortar la ventana saca de la alarma las semanas mas viejas';

  -- Basura en el setting: cae al default (4), no revienta la campana.
  UPDATE public.global_settings SET setting_value = 'cuatro'
   WHERE setting_key = 'TS_ALERT_WINDOW_WEEKS';
  v_agg := public.get_my_notification_aggregates();
  IF (v_agg->'timesheet.pending_approval'->>'count')::int <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL — un valor no numerico no cayo al default de 4 semanas';
  END IF;
  RAISE NOTICE 'PASS — un valor invalido cae al default en vez de tumbar la campana';

  -- 6.d.2 Y "invalido" no es solo "no numerico". El regex validaba la FORMA y el cast reventaba
  -- igual con dos clases de valor que la forma acepta:
  --
  --   * un entero de 20 digitos: '^[0-9]+$' lo aceptaba y `::integer` desborda ANTES de que el
  --     LEAST/GREATEST pueda acotarlo;
  --   * una fecha imposible como 2026-02-31: pasa `\d{4}-\d{2}-\d{2}` y revienta al castear.
  --
  -- notif_timesheet_window_start() no tiene manejo de excepcion, asi que cualquiera de las dos
  -- subia hasta get_my_notifications() y dejaba la campana EN BLANCO para todos — justo lo que el
  -- comentario del regex dice que no puede pasar.
  UPDATE public.global_settings SET setting_value = '99999999999999999999'
   WHERE setting_key = 'TS_ALERT_WINDOW_WEEKS';
  UPDATE public.global_settings SET setting_value = ''
   WHERE setting_key = 'TS_TRACKING_START_DATE';

  IF public.notif_timesheet_window_start() IS NULL THEN
    RAISE EXCEPTION 'TEST FAIL - un entero desbordado no cayo al default';
  END IF;

  UPDATE public.global_settings SET setting_value = '4'
   WHERE setting_key = 'TS_ALERT_WINDOW_WEEKS';
  UPDATE public.global_settings SET setting_value = '2026-02-31'
   WHERE setting_key = 'TS_TRACKING_START_DATE';

  -- La fecha imposible se descarta y la ventana queda sin recorte, que es el default documentado
  -- del ajuste ("Vacio = sin recorte").
  IF public.notif_timesheet_window_start()
     <> (now() AT TIME ZONE 'America/La_Paz')::date - 28 THEN
    RAISE EXCEPTION 'TEST FAIL - una fecha imposible no cayo al default (dio %)',
      public.notif_timesheet_window_start();
  END IF;

  -- Y la campana entera sigue de pie: es la asercion que de verdad importa.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');
  PERFORM public.get_my_notifications(50);
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE NOTICE 'PASS - ni un entero desbordado ni una fecha imposible tumban la campana';

  UPDATE public.global_settings SET setting_value = ''
   WHERE setting_key = 'TS_TRACKING_START_DATE';

  -- TS_TRACKING_START_DATE acorta aunque la ventana sea amplia.
  UPDATE public.global_settings SET setting_value = '12'
   WHERE setting_key = 'TS_ALERT_WINDOW_WEEKS';
  UPDATE public.global_settings SET setting_value = to_char(CURRENT_DATE, 'YYYY-MM-DD')
   WHERE setting_key = 'TS_TRACKING_START_DATE';
  v_agg := public.get_my_notification_aggregates();
  IF (v_agg->'timesheet.pending_approval'->>'count')::int <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL — TS_TRACKING_START_DATE no recorto la ventana';
  END IF;
  RAISE NOTICE 'PASS — la fecha de arranque del sistema recorta la ventana';

  -- Una fecha de arranque VIEJA no debe ALARGAR la ventana.
  UPDATE public.global_settings SET setting_value = '2000-01-01'
   WHERE setting_key = 'TS_TRACKING_START_DATE';
  UPDATE public.global_settings SET setting_value = '1'
   WHERE setting_key = 'TS_ALERT_WINDOW_WEEKS';
  v_agg := public.get_my_notification_aggregates();
  IF (v_agg->'timesheet.pending_approval'->>'count')::int <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL — una fecha de arranque vieja alargo la ventana';
  END IF;
  RAISE NOTICE 'PASS - la fecha de arranque solo acorta, nunca alarga';

  -- Y una fecha de arranque que NO cae lunes se adelanta al lunes siguiente.
  --
  -- Sin eso el recorte es de mentira: get_week_statuses() rebobina lo que recibe al lunes de esa
  -- semana y despues solo clampea contra hire/termination, asi que una fecha de mitad de semana
  -- deja entrar la semana ENTERA — y la alarma reclama horas de los dias anteriores a que la
  -- firma cargara en EMS, que es justo lo que este ajuste existe para evitar.
  -- La semana ancla se DERIVA de hoy; hardcodearla caduca. notif_timesheet_window_start()
  -- devuelve GREATEST(lunes(arranque), hoy - ventana*7), y arriba quedo TS_ALERT_WINDOW_WEEKS
  -- en 1: con la semana fija del 2026-09-14, el 2026-09-22 la ventana (2026-09-15, martes) le
  -- gano al arranque y la funcion devolvia un martes -- 'TEST FAIL - con arranque 2026-09-14 la
  -- ventana empieza en ISODOW 2, y no en lunes'. No era un bug de la funcion: la pata del lunes
  -- es la del ARRANQUE, y para aislarla el arranque tiene que ser el que recorta. Se ancla en el
  -- lunes de la semana QUE VIENE, siempre futuro, asi que siempre gana. Mismo criterio (y misma
  -- zona horaria) que usa la funcion.
  v_lunes := (now() AT TIME ZONE 'America/La_Paz')::date
             + (8 - EXTRACT(ISODOW FROM (now() AT TIME ZONE 'America/La_Paz')::date)::int);

  FOR v_dia IN 0..6 LOOP
    -- Un dia de cada ISODOW, sobre esa semana ancla.
    UPDATE public.global_settings
       SET setting_value = to_char(v_lunes + v_dia, 'YYYY-MM-DD')
     WHERE setting_key = 'TS_TRACKING_START_DATE';

    IF EXTRACT(ISODOW FROM public.notif_timesheet_window_start())::int <> 1 THEN
      RAISE EXCEPTION 'TEST FAIL - con arranque % la ventana empieza en ISODOW %, y no en lunes',
        v_lunes + v_dia,
        EXTRACT(ISODOW FROM public.notif_timesheet_window_start())::int;
    END IF;
  END LOOP;

  -- Un lunes se respeta tal cual: adelantarlo se comeria una semana entera de alarmas.
  UPDATE public.global_settings SET setting_value = to_char(v_lunes, 'YYYY-MM-DD')
   WHERE setting_key = 'TS_TRACKING_START_DATE';
  IF public.notif_timesheet_window_start() <> v_lunes THEN
    RAISE EXCEPTION 'TEST FAIL - el lunes % se movio a %',
      v_lunes, public.notif_timesheet_window_start();
  END IF;

  -- Y el martes siguiente cae en el lunes de la semana QUE VIENE, no en el de la suya.
  UPDATE public.global_settings SET setting_value = to_char(v_lunes + 1, 'YYYY-MM-DD')
   WHERE setting_key = 'TS_TRACKING_START_DATE';
  IF public.notif_timesheet_window_start() <> v_lunes + 7 THEN
    RAISE EXCEPTION 'TEST FAIL - el martes % se resolvio a % y no al lunes %',
      v_lunes + 1, public.notif_timesheet_window_start(), v_lunes + 7;
  END IF;
  RAISE NOTICE 'PASS - una fecha de arranque a mitad de semana se adelanta al lunes siguiente';

  -- Los settings vuelven a como los dejaba este grupo antes de estas aserciones: los que siguen
  -- cuentan con ese estado, y una fecha del 2000 no recorta nada caiga el dia que caiga.
  UPDATE public.global_settings SET setting_value = '2000-01-01'
   WHERE setting_key = 'TS_TRACKING_START_DATE';
  UPDATE public.global_settings SET setting_value = '1'
   WHERE setting_key = 'TS_ALERT_WINDOW_WEEKS';
END $$;

-- -- Grupo 5 -- FASE 3.a: los disparadores de Fondos emiten de verdad ---------
-- Es el grupo que prueba que el catalogo dejo de ser decorativo. Cada asercion sigue una
-- transicion real del flujo y verifica el DESTINATARIO, no solo que exista una fila.
DO $$
DECLARE
  v_fr   uuid := 'f9f00000-0000-4000-8000-000000000001';
  v_wo   uuid;
  v_fre  uuid;
  v_n    int;
  v_prev int;
BEGIN
  -- Una OT aprobada del encargo del fixture: fr_wo_validate_approved() la exige.
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES ('e9f00000-0000-4000-8000-000000000001', 'BOB', 'High', 'Approved')
  RETURNING wo_id INTO v_wo;

  -- Solicitud del ASSISTANT (solicitante), sobre una OT cuyo gerente es S_MGR.
  INSERT INTO public.fund_requests (fund_request_id, requester_staff_id,
                                    total_requested_amount, currency, status)
  VALUES (v_fr, '59f00000-0000-4000-8000-000000000001', 500, 'BOB', 'borrador');
  -- BUG 0923-202: el solicitante tiene que ser del equipo del encargo o estar asignado a el, si no
  -- tr_fr_wo_enforce_requester_engagement rechaza la OT con FUND_REQUEST_ENGAGEMENT_FORBIDDEN. El
  -- ASSISTANT del fixture no ocupa ninguna de las 6 posiciones: se lo asigna al encargo, que es
  -- justamente el segundo camino que habilita la regla.
  INSERT INTO public.engagement_assignments (engagement_id, staff_id, category_id,
                                             start_date, end_date, status)
  SELECT 'e9f00000-0000-4000-8000-000000000001',
         '59f00000-0000-4000-8000-000000000001',
         (SELECT category_id FROM public.categories ORDER BY category_name LIMIT 1),
         current_date - 1, current_date + 30, 'CONFIRMED';

  INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, allocated_amount)
  VALUES (v_fr, v_wo, 500);

  -- fr_wo_set_manager() debe haber resuelto el gerente desde engagements.manager_id.
  SELECT COUNT(*) INTO v_n FROM public.fund_request_work_orders
   WHERE fund_request_id = v_fr
     AND manager_staff_id = '59f00000-0000-4000-8000-000000000002';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - fr_wo_set_manager no resolvio el gerente de la OT';
  END IF;

  -- 5.a Envio a aprobacion: le llega AL GERENTE, no al solicitante.
  UPDATE public.fund_requests SET status = 'pendiente_aprobacion'
   WHERE fund_request_id = v_fr;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.request.submitted_for_approval'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000002';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente de la OT no recibio fund.request.submitted_for_approval (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - enviar la solicitud notifica al gerente de la OT';

  -- El solicitante NO recibe la del aprobador: no esta en la matriz para assistant.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.request.submitted_for_approval'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000001';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el solicitante recibio una notificacion que no le toca';
  END IF;
  RAISE NOTICE 'PASS - el solicitante no recibe la notificacion del aprobador';

  -- El payload lleva el numero de solicitud, que es lo que el usuario reconoce.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.request.submitted_for_approval'
     AND payload->>'request_number' IS NOT NULL
     AND payload->>'currency' = 'BOB';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el payload no viaja completo';
  END IF;
  RAISE NOTICE 'PASS - el payload lleva numero, monto y moneda';

  -- 5.a-bis REENVIO: observada -> corregida -> reenviada debe notificar OTRA VEZ al gerente.
  -- Bug real encontrado por el operador (2026-09-09): la condicion original era
  -- OLD.status='borrador', y un reenvio sale de 'observado'. Ademas quien mueve el estado
  -- cambia segun el camino: desde borrador lo mueve el UPDATE explicito del RPC, desde
  -- observado lo mueve fr_wo_rollup_status(). De ahi que la condicion mire la ENTRADA a
  -- pendiente_aprobacion y no la salida de un estado concreto.
  UPDATE public.fund_requests SET status = 'observado' WHERE fund_request_id = v_fr;
  UPDATE public.fund_requests SET status = 'pendiente_aprobacion' WHERE fund_request_id = v_fr;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.request.submitted_for_approval'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000002';
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - el reenvio desde observado no volvio a notificar al gerente (hubo %, se esperaban 2)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el reenvio desde observado vuelve a notificar al gerente';

  -- Y no dispara de mas: un UPDATE que NO cambia el estado no notifica.
  UPDATE public.fund_requests SET purpose = 'toque sin cambio de estado'
   WHERE fund_request_id = v_fr;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.request.submitted_for_approval'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000002';
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - un UPDATE sin cambio de estado notifico (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - editar sin cambiar el estado no notifica';

  -- 5.b Decision del gerente: le llega AL SOLICITANTE.
  UPDATE public.fund_requests SET status = 'aprobado_gerente'
   WHERE fund_request_id = v_fr;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.request.decided'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000001'
     AND payload->>'decision' = 'aprobado_gerente';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el solicitante no recibio fund.request.decided';
  END IF;
  RAISE NOTICE 'PASS - la decision del gerente vuelve al solicitante, con la decision en el payload';

  -- 5.c Desembolso, liquidacion y cierre: hitos por timestamp, no por status.
  --
  -- Estas tres columnas las gatea `fr_guard_accounting_cols`, que exige
  -- `fund_disbursement.update` / `expense_settlement.update`: hay que ponerse en la piel de
  -- Contabilidad para escribirlas, igual que en la aplicacion. Sin esto el harness moria con
  -- "Solo contabilidad (desembolso) puede modificar estos campos" — el guard funcionando,
  -- no un bug de notificaciones.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000003');  -- accounting_manager

  UPDATE public.fund_requests
     SET disbursed_at = now(), total_disbursed_amount = 500, status = 'fondos_entregados'
   WHERE fund_request_id = v_fr;
  UPDATE public.fund_requests SET settled_at = now(), status = 'en_liquidacion'
   WHERE fund_request_id = v_fr;
  UPDATE public.fund_requests SET closed_at = now(), status = 'cerrado'
   WHERE fund_request_id = v_fr;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE recipient_staff_id = '59f00000-0000-4000-8000-000000000001'
     AND type_key IN ('fund.disbursement.done','fund.settlement.recorded','fund.request.closed');
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - se esperaban 3 hitos al solicitante, hubo %', v_n;
  END IF;
  RAISE NOTICE 'PASS - desembolso, liquidacion y cierre notifican al solicitante';

  -- Repetir el UPDATE no re-notifica: los hitos miran la transicion NULL -> not null.
  -- Se compara ANTES contra DESPUES en vez de fijar un numero: el cierre le llega al
  -- solicitante Y a los gerentes de sus OT (OBS 2026-09-09, "cierre del circulo"), asi que
  -- el total depende de la audiencia. Lo que se prueba aca es que no CREZCA.
  SELECT COUNT(*) INTO v_prev FROM public.notifications
   WHERE type_key = 'fund.request.closed';
  UPDATE public.fund_requests SET closed_at = now() WHERE fund_request_id = v_fr;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.request.closed';
  IF v_n <> v_prev THEN
    RAISE EXCEPTION 'TEST FAIL - re-guardar duplico la notificacion de cierre (% -> %)', v_prev, v_n;
  END IF;
  RAISE NOTICE 'PASS - re-guardar sin cambiar el hito no duplica la notificacion';

  -- 5.d Gasto: enviado al gerente de SU OT.
  INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount,
                                            currency, status)
  VALUES (v_fr, v_wo, CURRENT_DATE, 100, 'BOB', 'borrador')
  RETURNING fre_id INTO v_fre;

  UPDATE public.fund_request_expenses SET status = 'pendiente_aprobacion' WHERE fre_id = v_fre;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expense.submitted_for_approval'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000002';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el gasto enviado no notifico al gerente de su OT';
  END IF;
  RAISE NOTICE 'PASS - el gasto enviado notifica al gerente de SU OT';

  -- D-56b: dos gastos enviados en la MISMA sentencia son UN aviso por solicitud y gerente, con n = 2. Va en un
  -- sub-bloque que se deshace (P0099) para no mover los conteos de los grupos siguientes.
  BEGIN
    INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount, currency, status)
    VALUES (v_fr, v_wo, CURRENT_DATE, 10, 'BOB', 'borrador'), (v_fr, v_wo, CURRENT_DATE, 20, 'BOB', 'borrador');
    SELECT COUNT(*) INTO v_prev FROM public.notifications
     WHERE type_key = 'fund.expense.submitted_for_approval'
       AND recipient_staff_id = '59f00000-0000-4000-8000-000000000002';
    UPDATE public.fund_request_expenses SET status = 'pendiente_aprobacion'
     WHERE fund_request_id = v_fr AND status = 'borrador';
    SELECT COUNT(*) INTO v_n FROM public.notifications
     WHERE type_key = 'fund.expense.submitted_for_approval'
       AND recipient_staff_id = '59f00000-0000-4000-8000-000000000002';
    IF v_n <> v_prev + 1 THEN
      RAISE EXCEPTION 'TEST FAIL - 2 gastos en una sentencia generaron % avisos, se esperaba 1', v_n - v_prev;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.notifications
                    WHERE type_key = 'fund.expense.submitted_for_approval'
                      AND recipient_staff_id = '59f00000-0000-4000-8000-000000000002'
                      AND (payload->>'n')::integer = 2) THEN
      RAISE EXCEPTION 'TEST FAIL - el aviso agrupado no lleva n = 2';
    END IF;
    RAISE NOTICE 'PASS - los gastos enviados en una sentencia salen como UN aviso por solicitud con n';
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = 'deshacer sub-bloque';
  EXCEPTION WHEN SQLSTATE 'P0099' THEN NULL;
  END;

  -- 5.e Multa IVA: al solicitante, con el monto.
  UPDATE public.fund_request_expenses SET iva_penalty_amount = 13 WHERE fre_id = v_fre;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expense.iva_penalty'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000001'
     AND (payload->>'penalty')::numeric = 13;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la multa IVA no notifico al solicitante con el monto';
  END IF;
  RAISE NOTICE 'PASS - la multa IVA notifica al solicitante con el monto en el payload';

  -- 5.f El porton sigue mandando: accounting_manager NO tiene ese tipo en la matriz.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE recipient_staff_id = '59f00000-0000-4000-8000-000000000003'
     AND type_key = 'fund.expense.submitted_for_approval';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - un rol fuera de la matriz recibio la notificacion';
  END IF;
  RAISE NOTICE 'PASS - los disparadores respetan la matriz: notify_staff sigue filtrando';

  -- 5.g Los contadores del area de Contabilidad siguen el estado real, no el historial.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000003');

  -- La solicitud de este grupo quedo CERRADA, y "por cerrar" mide lo contrario (liquidada y
  -- sin cerrar): con el cierre puesto el contador tiene que estar en cero. La version
  -- anterior de esta asercion pedia >= 1 sobre una solicitud ya cerrada, que es justo lo que
  -- el contador NO debe contar.
  IF (public.get_my_notification_aggregates()->'fund.request.closure_pending'->>'count')::int <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - una solicitud ya cerrada sigue contando como "por cerrar"';
  END IF;

  -- Y al reabrirla —lo que hace Contabilidad si se cerro por error— vuelve a aparecer.
  UPDATE public.fund_requests SET closed_at = NULL WHERE fund_request_id = v_fr;
  IF (public.get_my_notification_aggregates()->'fund.request.closure_pending'->>'count')::int < 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la solicitud liquidada y SIN cerrar no aparece en closure_pending';
  END IF;
  RAISE NOTICE 'PASS - el contador de cierres pendientes de Contabilidad sigue el estado real';
END $$;

-- -- Grupo 6 -- set_fund_request_number(): lpad truncaba y duplicaba -----------
-- Bug real encontrado por el operador probando el flujo (2026-09-10). No es de
-- notificaciones, pero se prueba aca porque es el mismo modulo y el mismo harness.
-- lpad(s, 4, '0') TRUNCA por la derecha cuando s ya mide mas de 4: con la secuencia en
-- 20260058, todo valor 2026xxxx daba el mismo 'FR-2026-2026'.
DO $$
DECLARE
  v_staff uuid;
  v_a     text;
  v_b     text;
BEGIN
  SELECT staff_id INTO v_staff FROM public.staff
   WHERE staff_id = '59f00000-0000-4000-8000-000000000001';

  -- Se fuerza la secuencia al rango que rompia.
  PERFORM setval('public.fund_request_number_seq', 20260057, true);

  INSERT INTO public.fund_requests (requester_staff_id, total_requested_amount, currency, status)
  VALUES (v_staff, 10, 'BOB', 'borrador')
  RETURNING request_number INTO v_a;

  INSERT INTO public.fund_requests (requester_staff_id, total_requested_amount, currency, status)
  VALUES (v_staff, 20, 'BOB', 'borrador')
  RETURNING request_number INTO v_b;

  IF v_a = v_b THEN
    RAISE EXCEPTION 'TEST FAIL - dos solicitudes seguidas obtuvieron el mismo numero (%): lpad sigue truncando', v_a;
  END IF;
  IF v_a !~ '^FR-[0-9]{4}-20260058$' OR v_b !~ '^FR-[0-9]{4}-20260059$' THEN
    RAISE EXCEPTION 'TEST FAIL - el numero se trunco: % y %', v_a, v_b;
  END IF;
  RAISE NOTICE 'PASS - con la secuencia en 8 digitos el numero NO se trunca (% / %)', v_a, v_b;

  -- Y por debajo de 10.000 se conserva el formato historico de 4 digitos.
  PERFORM setval('public.fund_request_number_seq', 54, true);
  INSERT INTO public.fund_requests (requester_staff_id, total_requested_amount, currency, status)
  VALUES (v_staff, 30, 'BOB', 'borrador')
  RETURNING request_number INTO v_a;
  IF v_a !~ '^FR-[0-9]{4}-0055$' THEN
    RAISE EXCEPTION 'TEST FAIL - se perdio el relleno a 4 digitos: %', v_a;
  END IF;
  RAISE NOTICE 'PASS - por debajo de 10.000 se conserva el formato 0055';

  -- El limite exacto: 9999 rellena, 10000 no trunca.
  PERFORM setval('public.fund_request_number_seq', 9998, true);
  INSERT INTO public.fund_requests (requester_staff_id, total_requested_amount, currency, status)
  VALUES (v_staff, 40, 'BOB', 'borrador')
  RETURNING request_number INTO v_a;
  INSERT INTO public.fund_requests (requester_staff_id, total_requested_amount, currency, status)
  VALUES (v_staff, 50, 'BOB', 'borrador')
  RETURNING request_number INTO v_b;
  IF v_a !~ '9999$' OR v_b !~ '10000$' THEN
    RAISE EXCEPTION 'TEST FAIL - el cruce de 9999 a 10000 no es correcto: % / %', v_a, v_b;
  END IF;
  RAISE NOTICE 'PASS - el cruce 9999 -> 10000 no trunca ni duplica';
END $$;

-- -- Grupo 7 -- Revision contable: por gasto al solicitante, consolidado al gerente -----
-- Cubre lo que se agrego despues del Grupo 5 (observaciones del operador, 2026-09-09/10):
-- el reenvio a contabilidad, fund.expense.reviewed, fund.expenses.all_reviewed, el Gerente
-- de Contabilidad en la bandeja de revision, y el contador "Gastos por revisar".
DO $$
DECLARE
  v_fr    uuid := 'f9f00000-0000-4000-8000-000000000007';
  v_wo    uuid;
  v_e1    uuid;
  v_e2    uuid;
  v_n     int;
  v_acan  uuid := '59f00000-0000-4000-8000-000000000007';  -- accounting_analyst (id propio: el ...004 ya es S_PARTNER)
BEGIN
  -- Un Analista de Contabilidad, que el fixture base no tiene.
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            raw_app_meta_data, raw_user_meta_data)
    VALUES ('a9f00000-0000-4000-8000-000000000007',
            '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            'notif-test-7@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb)
    ON CONFLICT (id) DO NOTHING;
  END IF;
  INSERT INTO public.user_roles (user_id, role, role_key)
  VALUES ('a9f00000-0000-4000-8000-000000000007', 'senior', 'accounting_analyst')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, is_active,
                            practica_id, society_id, weekly_capacity_hours, hire_date, city)
  VALUES (v_acan, 'a9f00000-0000-4000-8000-000000000007', 'NOTIF', 'AcAnalyst', true,
          (SELECT practica_id FROM public.practicas WHERE code = 1),
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz');

  -- Los fixtures se cargan SIN sesion, igual que los del arranque del archivo: los guards de
  -- `engagements` (enforce_engagement_profile_scope) y de fondos exigen permisos en cuanto
  -- hay `auth.uid()`, y el grupo anterior dejo puesto al Gerente de Contabilidad. Sin
  -- sesion equivale a service_role, que es como los crea el seed.
  PERFORM set_config('request.jwt.claims', '', true);

  -- Encargo propio del grupo: `work_orders` es UNIQUE por engagement_id y el Grupo 5 ya le
  -- puso una OT a E_ONE. Mismo gerente (S_MGR), que es quien tiene que recibir todo esto.
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  manager_id, created_by_staff_id, fecha_cierre, society_id)
  VALUES ('e9f00000-0000-4000-8000-000000000004', 'c9f00000-0000-4000-8000-000000000001',
          'NOTIF Encargo Cuatro', '9F04',
          '59f00000-0000-4000-8000-000000000002',
          '59f00000-0000-4000-8000-000000000002', '2026-12-31',
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES ('e9f00000-0000-4000-8000-000000000004', 'BOB', 'High', 'Approved')
  RETURNING wo_id INTO v_wo;

  INSERT INTO public.fund_requests (fund_request_id, requester_staff_id,
                                    total_requested_amount, currency, status, disbursed_at)
  VALUES (v_fr, '59f00000-0000-4000-8000-000000000001', 300, 'BOB', 'fondos_entregados', now());
  -- BUG 0923-202: mismo motivo que en el Grupo 5 -- el ASSISTANT solicitante tiene que estar asignado a ESTE encargo.
  INSERT INTO public.engagement_assignments (engagement_id, staff_id, category_id,
                                             start_date, end_date, status)
  SELECT 'e9f00000-0000-4000-8000-000000000004',
         '59f00000-0000-4000-8000-000000000001',
         (SELECT category_id FROM public.categories ORDER BY category_name LIMIT 1),
         current_date - 1, current_date + 30, 'CONFIRMED';

  INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, allocated_amount)
  VALUES (v_fr, v_wo, 300);

  -- DOS gastos: el consolidado no debe salir hasta que los dos esten revisados.
  INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount,
                                            currency, status)
  VALUES (v_fr, v_wo, CURRENT_DATE, 100, 'BOB', 'pendiente_aprobacion')
  RETURNING fre_id INTO v_e1;
  INSERT INTO public.fund_request_expenses (fund_request_id, wo_id, expense_date, amount,
                                            currency, status)
  VALUES (v_fr, v_wo, CURRENT_DATE, 200, 'BOB', 'pendiente_aprobacion')
  RETURNING fre_id INTO v_e2;

  -- Piso limpio para este grupo (mismo patron que el Grupo 10): sus aserciones cuentan por
  -- tipo + destinatario sobre TODA la tabla, y el Grupo 5 ya le dejo al mismo gerente un
  -- `fund.expense.submitted_for_approval` de su propio gasto. Sin esto, "no notifico de
  -- mas" fallaba contando la fila de otro grupo.
  DELETE FROM public.notifications;

  -- 7.a El gerente aprueba: la bandeja de revision va al Analista Y al Gerente de Contabilidad.
  UPDATE public.fund_request_expenses SET status = 'aprobado_gerente' WHERE fre_id = v_e1;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expense.batch_sent_to_review'
     AND recipient_staff_id = v_acan;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el Analista de Contabilidad no recibio batch_sent_to_review';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expense.batch_sent_to_review'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000003';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el GERENTE de Contabilidad no recibio batch_sent_to_review';
  END IF;
  -- D-56: ya no hay aviso por gasto de sent_to_support_review; el solicitante recibe UN aviso agrupado 1/2.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expense.sent_to_support_review';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - sigue saliendo el aviso por gasto sent_to_support_review';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expense.batch_approved'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000001'
     AND payload->>'stage' = 'manager' AND (payload->>'n')::int = 1 AND (payload->>'m')::int = 2;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el solicitante no recibio batch_approved 1/2 del gerente (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - la bandeja de revision llega al Analista Y al Gerente de Contabilidad';

  -- 7.b El contador "Gastos por revisar" cuenta lo mismo que el tab expenses_review.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000003');
  IF (public.get_my_notification_aggregates()->'fund.expense.review_pending'->>'count')::int < 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el contador de gastos por revisar no cuenta la solicitud';
  END IF;
  RAISE NOTICE 'PASS - el contador "Gastos por revisar" ve la solicitud en revision';

  -- 7.c Contabilidad devuelve por respaldo y el solicitante reenvia: vuelve a contabilidad,
  -- NO al gerente de la OT.
  UPDATE public.fund_request_expenses
     SET status = 'observado', returned_by_assistant = true WHERE fre_id = v_e1;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expense.returned_no_support'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000001';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la devolucion por respaldo no llego al solicitante';
  END IF;

  UPDATE public.fund_request_expenses
     SET status = 'aprobado_gerente', returned_by_assistant = false WHERE fre_id = v_e1;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expense.resubmitted' AND recipient_staff_id = v_acan;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el reenvio con factura no llego a contabilidad';
  END IF;
  -- Y NO volvio al gerente de la OT: useResendReturnedExpense no lo hace pasar por el.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expense.submitted_for_approval'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000002';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el reenvio a contabilidad notifico de mas al gerente de la OT';
  END IF;
  RAISE NOTICE 'PASS - el reenvio con factura vuelve a contabilidad y NO al gerente de la OT';

  -- 7.d Contabilidad aprueba el PRIMERO: al solicitante, y NADA al gerente todavia.
  UPDATE public.fund_request_expenses SET status = 'revisado_asistente' WHERE fre_id = v_e1;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expense.batch_approved'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000001'
     AND payload->>'stage' = 'accounting';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el solicitante no recibio batch_approved de Contabilidad';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications WHERE type_key = 'fund.expense.reviewed';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - sigue saliendo el aviso por gasto fund.expense.reviewed';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key IN ('fund.expense.reviewed', 'fund.expense.batch_approved')
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000002';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente recibio el aviso POR GASTO (deberia ser solo el consolidado)';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expenses.all_reviewed';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el consolidado salio con un gasto todavia sin revisar';
  END IF;
  RAISE NOTICE 'PASS - el aviso por gasto va solo al solicitante, y el consolidado espera';

  -- 7.e Un gasto RECHAZADO bloquea el consolidado: sigue siendo corregible (expensePhase).
  UPDATE public.fund_request_expenses SET status = 'rechazado' WHERE fre_id = v_e2;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expenses.all_reviewed';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el consolidado salio con un gasto rechazado pendiente';
  END IF;
  RAISE NOTICE 'PASS - un gasto rechazado (aun corregible) no dispara el consolidado';

  -- 7.f Con el ULTIMO revisado, el consolidado sale UNA vez y va al gerente de la OT.
  --
  -- El gasto rechazado NO salta directo a revisado: `fre_validate_transition` solo admite
  -- rechazado -> pendiente_aprobacion (el solicitante corrige y reenvia) -> aprobado_gerente
  -- -> revisado_asistente. Se recorre el camino legal, que es tambien el real.
  UPDATE public.fund_request_expenses SET status = 'pendiente_aprobacion' WHERE fre_id = v_e2;
  UPDATE public.fund_request_expenses SET status = 'aprobado_gerente'     WHERE fre_id = v_e2;
  UPDATE public.fund_request_expenses SET status = 'revisado_asistente'   WHERE fre_id = v_e2;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expenses.all_reviewed'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000002';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el consolidado al gerente salio % veces, se esperaba 1', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'fund.expenses.all_reviewed'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000001';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el consolidado le llego al solicitante (es solo del gerente)';
  END IF;
  RAISE NOTICE 'PASS - el consolidado sale UNA vez, al gerente, cuando cae el ultimo gasto';

  -- 7.g Liquidacion y cierre. D-36b (10/12/2026): la liquidacion registrada va al solicitante con copia de constancia
  -- al gerente (sin campana); el cierre sigue llegando por campana al solicitante y al gerente.
  UPDATE public.fund_requests SET settled_at = now(), status = 'en_liquidacion'
   WHERE fund_request_id = v_fr;
  UPDATE public.fund_requests SET closed_at = now(), status = 'cerrado'
   WHERE fund_request_id = v_fr;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE recipient_staff_id = '59f00000-0000-4000-8000-000000000002'
     AND type_key = 'fund.request.closed';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente recibio % avisos de cierre, se esperaba 1', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE recipient_staff_id = '59f00000-0000-4000-8000-000000000002'
     AND type_key = 'fund.settlement.recorded';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la liquidacion registrada le llego al gerente por campana (% avisos); va solo en copia', v_n;
  END IF;
  RAISE NOTICE 'PASS - el cierre llega al gerente por campana; la liquidacion registrada va en copia, sin campana';
END $$;

-- -- Grupo 8 -- FASE 3.b: work_orders, las dos pistas y sus tres trampas ------
-- Las tres cosas que costaban un bug y que este grupo fija:
--   1. la aprobacion se escribe en DOS sentencias, asi que el trigger corre dos veces;
--   2. tres caminos distintos llegan a 'Pending_Approval' y solo uno es un envio;
--   3. el reenvio tras un rechazo de Riesgos cumple a la vez "entra a la cola" y "reenvia".
DO $$
DECLARE
  v_wo   uuid;
  v_n    int;
  c_part constant uuid := '59f00000-0000-4000-8000-000000000004';  -- S_PARTNER
  c_mgr  constant uuid := '59f00000-0000-4000-8000-000000000002';  -- S_MGR
  v_desc uuid;
  c_risk constant uuid := '59f00000-0000-4000-8000-000000000005';  -- S_RISK (risk_supervisor)
  c_rpart constant uuid := '59f00000-0000-4000-8000-000000000008'; -- S_RPART (risk_partner)
BEGIN
  -- Toda la pista de Riesgos esta gateada por `wo_guard_risk_approval` (can_approve_wo_risk):
  -- escribir `risk_status`, `risk_approved_by` o las firmas de emergencia exige una sesion
  -- autorizada. Se impersona al ADMIN, que pasa el guard y es ademas quien revierte
  -- aprobaciones (8.f). Sin esto el harness moria en 8.c con "Solo un aprobador de Riesgos
  -- autorizado puede aprobar o rechazar la seccion de Riesgos de esta OT" — el guard
  -- funcionando, no un bug de notificaciones.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000006');  -- S_ADMIN

  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES ('e9f00000-0000-4000-8000-000000000002', 'BOB', 'High', 'Draft')
  RETURNING wo_id INTO v_wo;

  -- 8.a Envio a aprobacion: al Socio del encargo, y a Riesgos por la otra pista.
  UPDATE public.work_orders SET approval_status = 'Pending_Approval' WHERE wo_id = v_wo;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.submitted_partner' AND recipient_staff_id = c_part;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el Socio no recibio wo.submitted_partner (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.submitted_risk' AND recipient_staff_id = c_risk;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - Riesgos no recibio wo.submitted_risk (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el envio despierta las dos pistas: Socio y Riesgos';

  -- Sin plan de pagos no hay aviso de plan de pagos: Cobranzas no recibe ruido.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.payment_plan.pending_approval';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - salio el aviso de plan de pagos sin cuotas cargadas';
  END IF;
  RAISE NOTICE 'PASS - una OT sin cuotas no anuncia plan de pagos';

  -- 8.b Firma del Socio: es la PRIMERA de las dos sentencias. El aviso sale ahi, no en el
  -- cierre, y el cierre no debe duplicarlo.
  UPDATE public.work_orders SET approved_by = c_part, approved_at = now() WHERE wo_id = v_wo;
  UPDATE public.work_orders SET approval_status = 'Approved'
   WHERE wo_id = v_wo AND risk_status IN ('Approved', 'Emergency_Approved');  -- no cierra: Riesgos sigue Pending

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.approved_partner' AND recipient_staff_id = c_mgr;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - wo.approved_partner llego % veces al gerente, se esperaba 1', v_n;
  END IF;
  RAISE NOTICE 'PASS - la firma del Socio avisa UNA vez, aunque el cierre sea otra sentencia';

  -- 8.c Riesgos rechaza: D-31/D-60, solo al gerente general (el Socio ya no lo recibe).
  UPDATE public.work_orders SET risk_status = 'Rejected', risk_notes = 'faltan datos'
   WHERE wo_id = v_wo;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.rejected_risk' AND recipient_staff_id = c_mgr;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - wo.rejected_risk no llego al Gerente (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.rejected_risk' AND recipient_staff_id <> c_mgr;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - wo.rejected_risk llego a alguien mas que el gerente general (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el rechazo de Riesgos va solo al gerente general (D-31)';

  -- 8.d Reenvio de los datos: es REENVIO, no una entrada nueva. Sin el `NOT v_resubmit` del
  -- disparador, Riesgos recibiria los dos avisos por el mismo hecho.
  UPDATE public.work_orders SET risk_status = 'Pending', risk_level = 'Bajo' WHERE wo_id = v_wo;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.risk.resubmitted' AND recipient_staff_id = c_risk;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - Riesgos no recibio wo.risk.resubmitted (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.submitted_risk' AND recipient_staff_id = c_risk;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el reenvio tambien conto como entrada a la cola (hubo % submitted_risk)', v_n;
  END IF;

  -- Y el caso que obliga al `NOT v_resubmit` del disparador: retirar y volver a enviar con la
  -- pista de Riesgos en Rejected (useSubmitWorkOrder con resetRiskToPending) mueve las DOS
  -- cosas en una sola sentencia, asi que cumple "entra a la cola" y "reenvia" a la vez.
  UPDATE public.work_orders SET risk_status = 'Rejected' WHERE wo_id = v_wo;
  UPDATE public.work_orders SET approval_status = 'Draft' WHERE wo_id = v_wo;
  UPDATE public.work_orders SET approval_status = 'Pending_Approval', risk_status = 'Pending'
   WHERE wo_id = v_wo;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.submitted_risk' AND recipient_staff_id = c_risk;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - envio+reenvio simultaneos contaron como entrada (hubo % submitted_risk)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.risk.resubmitted' AND recipient_staff_id = c_risk;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - el segundo reenvio no aviso a Riesgos (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - reenviar los datos es reenvio, no una entrada nueva a la cola';

  -- 8.d2 (10/12/2026): el Socio rechaza y el gerente reenvia con Riesgos todavia en Pending. Riesgos ya tenia la OT en su
  -- cola desde el envio inicial y no dictamino: no recibe otro wo.submitted_risk. Sub-bloque que se deshace (P0098).
  DECLARE v_antes integer;
  BEGIN
    SELECT COUNT(*) INTO v_antes FROM public.notifications
     WHERE type_key = 'wo.submitted_risk' AND recipient_staff_id = c_risk;
    UPDATE public.work_orders SET approval_status = 'Rejected' WHERE wo_id = v_wo;
    UPDATE public.work_orders SET approval_status = 'Pending_Approval' WHERE wo_id = v_wo;
    SELECT COUNT(*) INTO v_n FROM public.notifications
     WHERE type_key = 'wo.submitted_risk' AND recipient_staff_id = c_risk;
    IF v_n <> v_antes THEN
      RAISE EXCEPTION 'TEST FAIL - reenviar tras un rechazo del Socio volvio a avisar a Riesgos (% -> %)', v_antes, v_n;
    END IF;
    RAISE NOTICE 'PASS - el reenvio tras un rechazo del Socio no repite el aviso de entrada a Riesgos';
    RAISE EXCEPTION USING ERRCODE = 'P0098', MESSAGE = 'deshacer sub-bloque';
  EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
  END;

  -- 8.e Riesgos aprueba y la OT cierra (segunda sentencia). Un solo wo.approved_risk.
  UPDATE public.work_orders SET risk_status = 'Approved', risk_approved_by = c_risk,
                                risk_approved_at = now()
   WHERE wo_id = v_wo;
  UPDATE public.work_orders SET approval_status = 'Approved'
   WHERE wo_id = v_wo AND approved_at IS NOT NULL;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.approved_risk' AND recipient_staff_id = c_mgr;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - wo.approved_risk llego % veces, se esperaba 1', v_n;
  END IF;
  RAISE NOTICE 'PASS - la aprobacion de Riesgos avisa UNA vez y el cierre no la duplica';

  -- 8.f Reversion de Admin de la pista de Riesgos: avisa la reversion Y devuelve la OT a la
  -- cola de Riesgos (D-23). Son audiencias disjuntas, nadie recibe dos veces lo mismo.
  UPDATE public.work_orders
     SET risk_status = 'Pending', risk_approved_by = NULL, risk_approved_at = NULL
   WHERE wo_id = v_wo;
  UPDATE public.work_orders SET approval_status = 'Pending_Approval'
   WHERE wo_id = v_wo AND approval_status = 'Approved';

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.approval_reverted'
     AND recipient_staff_id IN (c_part, c_mgr)
     AND payload->>'context' = 'risk';
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - wo.approval_reverted no llego a Socio y Gerente (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.submitted_risk' AND recipient_staff_id = c_risk;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - la reversion no devolvio la OT a la cola de Riesgos (hubo % submitted_risk)', v_n;
  END IF;
  -- Y la reapertura de la segunda sentencia NO se cuenta como un envio nuevo: los dos
  -- wo.submitted_partner de este grupo son los dos envios reales (8.a y el reenvio de 8.d).
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.submitted_partner' AND recipient_staff_id = c_part;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - reabrir a Pending_Approval conto como envio (hubo %, se esperaban 2)', v_n;
  END IF;
  RAISE NOTICE 'PASS - la reversion avisa y reabre la cola de Riesgos, sin contar como envio';

  -- 8.g Rechazo del Socio: al Gerente, con el motivo en el payload.
  UPDATE public.work_orders SET approval_status = 'Rejected', notes = 'presupuesto alto'
   WHERE wo_id = v_wo;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.rejected_partner' AND recipient_staff_id = c_mgr
     AND payload->>'reason' = 'presupuesto alto';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente no recibio wo.rejected_partner con el motivo';
  END IF;
  RAISE NOTICE 'PASS - el rechazo del Socio llega al Gerente con el motivo';

  -- 8.h Emergencia: paso 1 al SOCIO de Riesgos, paso 2 (que enciende el plazo) al Gerente.
  -- El paso 1 es el unico evento del modulo que la matriz le da SOLO a `risk_partner` (el
  -- Supervisor no lo tiene): es el aviso de "falta tu firma", y quien firma el paso 2 es el
  -- Socio. Por eso se verifica sobre c_rpart y no sobre c_risk.
  UPDATE public.work_orders SET emergency_review_by = c_risk, emergency_review_at = now()
   WHERE wo_id = v_wo;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.step1_done' AND recipient_staff_id = c_rpart;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el Socio de Riesgos no recibio wo.emergency.step1_done';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.step1_done' AND recipient_staff_id = c_risk;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el Supervisor de Riesgos recibio un aviso que la matriz no le da';
  END IF;

  UPDATE public.work_orders
     SET emergency_partner_by = c_part, emergency_partner_at = now(),
         risk_status = 'Emergency_Approved',
         emergency_deadline_at = (now() AT TIME ZONE 'America/La_Paz')::date + 7
   WHERE wo_id = v_wo;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.created' AND recipient_staff_id = c_mgr;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente no recibio wo.emergency.created';
  END IF;

  -- D-25: la aprobacion de emergencia TAMBIEN es una aprobacion de Riesgos. El gerente
  -- recibe los dos avisos, y el de la pista lleva el estado real para que el badge no
  -- diga "Aprobada" a secas. Sumado al de 8.e, van 2.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.approved_risk' AND recipient_staff_id = c_mgr;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - la aprobacion de emergencia no conto como aprobacion de Riesgos (hubo %, se esperaban 2)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.approved_risk' AND recipient_staff_id = c_mgr
     AND payload->>'status' = 'Emergency_Approved';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el aviso de la emergencia no lleva el estado real en el payload';
  END IF;
  RAISE NOTICE 'PASS - las dos firmas de emergencia avisan, y la emergencia cuenta como aprobacion de Riesgos';

  -- 8.i El cron: a 7 dias no avisa; a 3 si, y correrlo dos veces el mismo dia no duplica.
  PERFORM public.notif_wo_daily_scheduled();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.deadline_near';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el cron aviso con 7 dias de plazo (hubo %)', v_n;
  END IF;

  UPDATE public.work_orders
     SET emergency_deadline_at = (now() AT TIME ZONE 'America/La_Paz')::date + 3
   WHERE wo_id = v_wo;
  PERFORM public.notif_wo_daily_scheduled();
  PERFORM public.notif_wo_daily_scheduled();

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.deadline_near' AND recipient_staff_id = c_mgr
     AND payload->>'days_left' = '3';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el aviso de plazo salio % veces con 3 dias, se esperaba 1', v_n;
  END IF;
  RAISE NOTICE 'PASS - el cron avisa a 3 dias y es idempotente en el dia';

  -- El ultimo dia es OTRO disparo del MISMO tipo, distinguido por days_left (D-09).
  UPDATE public.work_orders
     SET emergency_deadline_at = (now() AT TIME ZONE 'America/La_Paz')::date
   WHERE wo_id = v_wo;
  PERFORM public.notif_wo_daily_scheduled();

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.deadline_near' AND recipient_staff_id = c_mgr
     AND payload->>'context' = 'last_day';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - falto el aviso del ultimo dia (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el ultimo dia es un segundo disparo del mismo tipo';

  -- Y una vez vencido, el aviso de vencimiento va a Riesgos, una sola vez.
  UPDATE public.work_orders
     SET emergency_deadline_at = (now() AT TIME ZONE 'America/La_Paz')::date - 1
   WHERE wo_id = v_wo;
  PERFORM public.notif_wo_daily_scheduled();
  PERFORM public.notif_wo_daily_scheduled();

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.deadline_passed' AND recipient_staff_id = c_risk;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el vencimiento aviso % veces a Riesgos, se esperaba 1', v_n;
  END IF;
  RAISE NOTICE 'PASS - el plazo vencido avisa a Riesgos una sola vez';

  -- 8.j LA REGRESION: descartar el aviso no puede hacer que el cron lo repita.
  --
  -- Los emisores deduplican con NOT EXISTS sobre public.notifications, o sea que la fila es a
  -- la vez el aviso Y el registro de que ya salio. Mientras dismiss_notifications() la BORRABA,
  -- apretar la "x" borraba tambien el registro y el cron del dia siguiente lo volvia a crear,
  -- con un correo nuevo detras (dedupe_key = notification_id, y el recreado tiene otro).
  --
  -- wo.emergency.deadline_passed es el caso que no perdona: su condicion (deadline < hoy) no se
  -- apaga sola nunca, asi que el aviso volvia todos los dias para siempre.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000005');  -- S_RISK
  SELECT notification_id INTO v_desc FROM public.notifications
   WHERE type_key = 'wo.emergency.deadline_passed' AND recipient_staff_id = c_risk;
  IF public.dismiss_notifications(ARRAY[v_desc]) <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el dueno no pudo descartar su propio aviso';
  END IF;

  -- Sale de la bandeja. Se busca ESE aviso y no se exige una bandeja vacia: a esta altura del
  -- grupo el Supervisor de Riesgos ya acumulo otros avisos del flujo de la OT.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(public.get_my_notifications(50)->'events') ev
     WHERE ev->>'notification_id' = v_desc::text
  ) THEN
    RAISE EXCEPTION 'TEST FAIL - el aviso descartado sigue en la bandeja';
  END IF;

  -- ...pero la fila sobrevive como registro de emision.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE notification_id = v_desc AND dismissed_at IS NOT NULL;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la fila descartada se borro: el registro de emision no sobrevive';
  END IF;

  -- Y por eso el cron NO lo repite. Esta es la asercion que fallaba antes del arreglo.
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM public.notif_wo_daily_scheduled();
  PERFORM public.notif_wo_daily_scheduled();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.deadline_passed' AND recipient_staff_id = c_risk;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el cron recreo el aviso descartado (hay % filas)', v_n;
  END IF;

  -- Y tampoco encolo un correo nuevo: sin fila nueva no hay notification_id nuevo, que es de
  -- donde salia el dedupe_key duplicado.
  SELECT COUNT(*) INTO v_n FROM public.notification_emails
   WHERE type_key = 'wo.emergency.deadline_passed' AND recipient_staff_id = c_risk;
  IF v_n > 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el aviso descartado volvio a encolar correo (% filas)', v_n;
  END IF;
  RAISE NOTICE 'PASS - descartar un aviso no hace que el cron lo repita al dia siguiente';

  -- 8.k 1112-227: lo mismo por "Descartar todas". Se vuelve a dejar visible el aviso y se lo
  -- descarta con la RPC masiva: tiene que marcar (no borrar), asi que el cron tampoco lo repite.
  UPDATE public.notifications SET dismissed_at = NULL WHERE notification_id = v_desc;

  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000005');  -- S_RISK
  IF public.dismiss_all_notifications() < 1 THEN
    RAISE EXCEPTION 'TEST FAIL - dismiss_all_notifications no descarto el aviso del dueno';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE notification_id = v_desc AND dismissed_at IS NOT NULL;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - dismiss_all_notifications borro la fila: el registro de emision no sobrevive';
  END IF;

  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM public.notif_wo_daily_scheduled();
  PERFORM public.notif_wo_daily_scheduled();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.deadline_passed' AND recipient_staff_id = c_risk;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el cron recreo un aviso descartado con Descartar todas (hay % filas)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notification_emails
   WHERE type_key = 'wo.emergency.deadline_passed' AND recipient_staff_id = c_risk;
  IF v_n > 1 THEN
    RAISE EXCEPTION 'TEST FAIL - Descartar todas hizo que el aviso volviera a encolar correo (% filas)', v_n;
  END IF;
  RAISE NOTICE 'PASS - Descartar todas tampoco hace que el cron repita el aviso';
END $$;

-- -- Grupo 9 -- FASE 3.b: plan de pagos, cuotas y sus dos contadores ----------
DO $$
DECLARE
  v_wo    uuid;
  v_plan  uuid;
  v_inst  uuid;
  v_inst2 uuid;
  v_n     int;
  v_agg   jsonb;
  c_part constant uuid := '59f00000-0000-4000-8000-000000000004';
  c_mgr  constant uuid := '59f00000-0000-4000-8000-000000000002';
  c_acct constant uuid := '59f00000-0000-4000-8000-000000000003';
BEGIN
  -- Encargo propio, con Socio y Gerente: `work_orders` es UNIQUE por engagement_id y el
  -- Grupo 8 ya le puso su OT a E_TWO. Sin sesion, como el resto de los fixtures (el guard
  -- de `engagements` exige engagement.create en cuanto hay auth.uid()).
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  partner_id, manager_id, created_by_staff_id, fecha_cierre,
                                  society_id)
  VALUES ('e9f00000-0000-4000-8000-000000000005', 'c9f00000-0000-4000-8000-000000000001',
          'NOTIF Encargo Cinco', '9F05', c_part, c_mgr, c_mgr, '2026-12-31',
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES ('e9f00000-0000-4000-8000-000000000005', 'BOB', 'High', 'Draft')
  RETURNING wo_id INTO v_wo;

  -- El plan de pagos SI necesita sesion, al reves que el resto de los fixtures: la rama
  -- 0722-156b agrego trg_wo_payment_plan_guard_exchange_rate, que exige ser el gerente del
  -- encargo o admin para crearlo (EXCHANGE_RATE_FORBIDDEN). Sin sesion, is_admin() y
  -- get_my_staff_id() son falsos los dos y el INSERT se rechaza.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');  -- S_MGR, gerente de E_FIVE

  -- exchange_rate explicito (no confiar en el DEFAULT latest_exchange_rate() de dash_socio,
  -- que depende de exchange_rate_history/default_exchange_rate del ambiente): este grupo
  -- prueba contadores de notificaciones, no tipo de cambio, y exchange_rate_mode sigue en su
  -- DEFAULT 'fijo' -- con un TC real y determinista acá, las 2 cuotas de abajo deben
  -- declarar el mismo valor o el guard EXCHANGE_RATE_LOCKED las rechaza (encontrado corriendo
  -- test:rls de verdad tras dash_socio: antes exchange_rate era NULL por default y NULL
  -- "coincidia" gratis con el NULL de una cuota nueva).
  INSERT INTO public.wo_payment_plan (wo_id, payment_days, exchange_rate)
  VALUES (v_wo, 30, 6.96) RETURNING plan_id INTO v_plan;

  -- De vuelta sin sesion: las cuotas y el resto del grupo se cargan como el resto de los
  -- fixtures, y el contador de mora se mide sin que auth.uid() lo filtre.
  PERFORM set_config('request.jwt.claims', '', true);

  -- OJO CON LA MAQUINA DE ESTADOS DE LA CUOTA. La rama 0722-156b (tipo de cambio por cuota,
  -- aplicada al mirror antes de mergear a development) agrega dos guards sobre esta tabla:
  --   * una cuota NUEVA sólo puede nacer en 'Pending';
  --   * las transiciones legales son Pending->Invoiced, Overdue->Invoiced e
  --     Invoiced->{Completed, Overdue}. NADA vuelve a 'Pending';
  --   * con status <> 'Pending', percentage/amount/installment_number quedan congelados.
  -- Este grupo respeta las tres reglas a propósito: cuando esa rama entre a development, la
  -- suite tiene que seguir pasando sin tocarla.
  --
  -- Cuota 1: vencida hace una semana. Alimenta el contador de mora. Nace 'Pending' — con la
  -- fecha de pago ya pasada el contador la cuenta igual, sin necesidad del estado 'Overdue'.
  INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, percentage,
                                              amount, status, agreed_invoice_date,
                                              agreed_payment_date, invoice_exchange_rate,
                                              payment_exchange_rate)
  VALUES (v_plan, v_wo, 1, 60, 600, 'Pending',
          (now() AT TIME ZONE 'America/La_Paz')::date - 14,
          (now() AT TIME ZONE 'America/La_Paz')::date - 7, 6.96, 6.96)
  RETURNING installment_id INTO v_inst;

  -- Cuota 2: se queda en 'Pending' toda la prueba, con la fecha de facturación de ESTA
  -- semana. Es la única forma de probar `wo.client.billing_week` (9.e), que exige
  -- status='Pending': como ninguna transición vuelve a ese estado, una cuota ya facturada
  -- no puede reusarse para eso.
  INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, percentage,
                                              amount, status, agreed_invoice_date,
                                              agreed_payment_date, invoice_exchange_rate,
                                              payment_exchange_rate)
  VALUES (v_plan, v_wo, 2, 40, 400, 'Pending',
          date_trunc('week', (now() AT TIME ZONE 'America/La_Paz')::date)::date + 2,
          (now() AT TIME ZONE 'America/La_Paz')::date + 30, 6.96, 6.96)
  RETURNING installment_id INTO v_inst2;

  -- 9.a Con cuotas cargadas el envio YA NO anuncia el plan de pagos (D-32: el aviso queda dormido).
  UPDATE public.work_orders SET approval_status = 'Pending_Approval' WHERE wo_id = v_wo;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.payment_plan.pending_approval';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - con cuotas cargadas salio wo.payment_plan.pending_approval (D-32, hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - con cuotas cargadas, el envio no anuncia el plan de pagos (D-32)';

  -- 9.b Cambio de estado de una cuota: a Contabilidad, con el estado en el payload.
  -- Pending -> Invoiced es la única salida legal de 'Pending'.
  --
  -- La OT pasa a 'Approved' antes: la rama 0722-156b agrego INSTALLMENT_LOCKED, que exige la
  -- orden aprobada para mover el estado de una cuota. Se escribe SOLO approval_status y no
  -- approved_at, asi que notify_work_order_events no emite nada por este UPDATE — ninguna de
  -- sus condiciones mira ese salto (Draft/Pending_Approval -> Approved sin firma).
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE wo_id = v_wo;

  -- Cobranzas Fase 1: facturar exige registrar la fecha de facturacion REAL y la de
  -- vencimiento (INSTALLMENT_DATES_REQUIRED), y la mora se mide sobre esa segunda fecha
  -- (decision del operador Q4), ya no sobre agreed_payment_date. Esta cuota tiene que
  -- quedar genuinamente vencida para lo que sigue (9.c cuenta 1 cuota en mora), asi que se
  -- factura CON FECHAS PASADAS: facturada hace 37 dias y vencida hace 7 -- justo el mismo
  -- dia que ya decia su agreed_payment_date en el fixture.
  UPDATE public.wo_payment_installments
     SET status = 'Invoiced',
         collection_invoice_date = (now() AT TIME ZONE 'America/La_Paz')::date - 37,
         collection_payment_date = (now() AT TIME ZONE 'America/La_Paz')::date - 7
   WHERE installment_id = v_inst;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.installment.status_changed' AND recipient_staff_id = c_acct
     AND payload->>'status' = 'Invoiced';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - Contabilidad no recibio wo.installment.status_changed';
  END IF;

  -- Un UPDATE que no toca el estado no avisa. Se mueve una FECHA y no el monto: con la
  -- cuota ya facturada, percentage/amount/installment_number están congelados por el guard
  -- de 0722-156b y tocarlos aborta la transacción en vez de probar lo que se quiere probar.
  UPDATE public.wo_payment_installments
     SET collection_invoice_date = (now() AT TIME ZONE 'America/La_Paz')::date
   WHERE installment_id = v_inst;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.installment.status_changed' AND recipient_staff_id = c_acct;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - editar una fecha de la cuota notifico (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - la cuota avisa al cambiar de estado, y solo entonces';

  -- 2026-10-21: a quien movio la cuota NO se le avisa de su propio clic. El aviso sigue siendo
  -- departamental -- su valor es que se entere la otra persona del circuito-- pero quien
  -- factura treinta cuotas en una manana se comia treinta campanazos propios, y eso enterraba
  -- lo que si importa. Misma regla que todos los demas avisos de cobranzas.
  -- Se usa Invoiced -> Overdue -> Invoiced y no el cobro, porque la cuota tiene que seguir
  -- vencida para el chequeo de mora que viene abajo. Las dos transiciones las hace el propio
  -- destinatario, asi que ninguna deberia dejarle un aviso.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000003');
  UPDATE public.wo_payment_installments SET status = 'Overdue'  WHERE installment_id = v_inst;
  UPDATE public.wo_payment_installments SET status = 'Invoiced' WHERE installment_id = v_inst;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.installment.status_changed' AND recipient_staff_id = c_acct;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - Contabilidad recibio el aviso de su propio cambio de estado (hay %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - a quien mueve la cuota no se le avisa de su propio cambio';

  -- 9.c El contador de mora respeta el scope. El GERENTE lo tiene en `assigned`: cuenta su
  -- encargo y trae el COT como item.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');
  v_agg := public.get_my_notification_aggregates();
  IF COALESCE((v_agg->'wo.installment.overdue'->>'count')::int, 0) <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente ve % cuotas vencidas, se esperaba 1',
                    COALESCE((v_agg->'wo.installment.overdue'->>'count')::int, -1);
  END IF;
  IF jsonb_array_length(v_agg->'wo.installment.overdue'->'items') <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el alcance assigned no trajo el encargo como item';
  END IF;
  RAISE NOTICE 'PASS - el gerente ve la mora de SUS encargos, con el encargo como item';

  -- Contabilidad lo tiene en `department`: cuenta igual, pero sin lista (puede ser enorme).
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000003');
  v_agg := public.get_my_notification_aggregates();
  IF COALESCE((v_agg->'wo.installment.overdue'->>'count')::int, 0) <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - Contabilidad no ve la cuota vencida';
  END IF;
  IF jsonb_array_length(v_agg->'wo.installment.overdue'->'items') <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el alcance department devolvio items (deberia venir vacio)';
  END IF;
  RAISE NOTICE 'PASS - Contabilidad ve la mora de toda la firma, sin lista';

  -- Y el assistant no tiene el tipo en la matriz: la clave ni aparece.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000001');
  v_agg := public.get_my_notification_aggregates();
  IF v_agg ? 'wo.installment.overdue' THEN
    RAISE EXCEPTION 'TEST FAIL - un rol sin el contador en la matriz lo recibio igual';
  END IF;
  RAISE NOTICE 'PASS - el contador de mora no le llega a quien la matriz no se lo concede';
  PERFORM set_config('request.jwt.claims', NULL, true);

  -- 9.d Los dos contadores NO se solapan: una cuota vencida no cuenta como "por vencer".
  IF (public.notif_agg_wo_installment_due_this_week()->>'count')::int <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - una cuota vencida se conto como por vencer esta semana';
  END IF;

  -- Movida a HOY cambia de contador (y deja de ser mora). Se usa hoy y no un dia fijo de la
  -- semana porque el contador cuenta de hoy al domingo: con "viernes" fijo, la suite fallaria
  -- los sabados y domingos. Solo se mueve la FECHA: el estado ya es 'Invoiced' y volver a
  -- escribirlo no aportaria nada (y las fechas no las congela el guard).
  -- Cobranzas Fase 1: lo que mueve de contador es el vencimiento VIGENTE, o sea
  -- collection_payment_date; agreed_payment_date se mueve junto solo para que el fixture
  -- no quede contradictorio.
  UPDATE public.wo_payment_installments
     SET agreed_payment_date = (now() AT TIME ZONE 'America/La_Paz')::date,
         collection_payment_date = (now() AT TIME ZONE 'America/La_Paz')::date
   WHERE installment_id = v_inst;

  IF (public.notif_agg_wo_installment_due_this_week()->>'count')::int <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la cuota de esta semana no entro en el contador';
  END IF;
  RAISE NOTICE 'PASS - vencida y por vencer son contadores disjuntos';

  -- 9.d.2 Disjuntos TAMBIEN por estado, que es la mitad que faltaba.
  --
  -- 9.d los separa por FECHA, y eso solo prueba la mitad facil. El estado `Overdue` se marca A
  -- MANO y la guarda de transiciones no mira el calendario
  -- (`WHEN 'Invoiced' THEN NEW.status IN ('Completed','Overdue')`, migracion 0722-156b), asi que
  -- una cuota puede estar marcada vencida y tener su fecha de pago DENTRO de esta semana. Ahi
  -- caia en los dos contadores: en "por vencer" por la fecha y en "vencidas" por el estado, y
  -- Contabilidad la veia dos veces.
  UPDATE public.wo_payment_installments
     SET status = 'Overdue'
   WHERE installment_id = v_inst;

  IF (public.notif_agg_wo_installment_due_this_week()->>'count')::int <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - una cuota marcada Overdue con fecha de esta semana se conto como por vencer';
  END IF;

  -- Y sigue contando donde corresponde: el arreglo excluye, no esconde.
  IF (public.notif_agg_wo_installment_overdue(c_mgr, 'department')->>'count')::int < 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la cuota Overdue desaparecio tambien del contador de mora';
  END IF;
  RAISE NOTICE 'PASS - una cuota marcada Overdue no cuenta ademas como por vencer';

  -- Se devuelve a Invoiced para lo que sigue del grupo.
  UPDATE public.wo_payment_installments
     SET status = 'Invoiced'
   WHERE installment_id = v_inst;

  -- 9.e Semana de facturacion: el cron avisa al gerente una vez por cuota. La protagonista
  -- es la CUOTA 2, que nunca salio de 'Pending'; la 1 ya esta facturada y por eso queda
  -- fuera, que es justo lo que el tipo tiene que hacer.
  PERFORM public.notif_wo_daily_scheduled();
  PERFORM public.notif_wo_daily_scheduled();

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.client.billing_week' AND recipient_staff_id = c_mgr
     AND payload->>'installment_id' = v_inst2::text;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la semana de facturacion aviso % veces, se esperaba 1', v_n;
  END IF;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.client.billing_week'
     AND payload->>'installment_id' = v_inst::text;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - una cuota ya facturada entro en la semana de facturacion';
  END IF;
  RAISE NOTICE 'PASS - la semana de facturacion avisa una vez por cuota, y solo por las no facturadas';
END $$;

-- -- Grupo 10 -- FASE 3.c: modulo Encargos ------------------------------------
-- Los tres puntos donde este modulo se sale del molde de los anteriores:
--   1. el alta tambien asigna: un encargo nace con SQR y Encargado elegidos;
--   2. la finalizacion es el unico evento que baja hasta el staffing (engagement_assignments),
--      porque seniors/semis/asistentes no se atan al encargo por columna;
--   3. el mismo type_key de staffing se redacta distinto para el afectado y para su gerente.
DO $$
DECLARE
  v_eng  uuid := 'e9f00000-0000-4000-8000-000000000003';
  v_asg  uuid;
  v_n    int;
  v_prev int;
  c_part constant uuid := '59f00000-0000-4000-8000-000000000004';
  c_mgr  constant uuid := '59f00000-0000-4000-8000-000000000002';
  -- El Encargado tiene que ser un SENIOR: `engagement.encargado_assigned` no llega a un
  -- Asistente (la matriz se lo da a Senior y Semi Senior, D-02). Con S_ASSIST aca, la
  -- asercion del alta no podia pasar nunca.
  c_sen  constant uuid := '59f00000-0000-4000-8000-00000000000b';  -- S_SENIOR (senior)
  -- El STAFFING lo lleva otra persona (el Asistente): el Encargado es uno de los 6 cargos
  -- del encargo, asi que recibe la finalizacion por conduccion y no por staffing. Con la
  -- misma persona en los dos papeles, "un staffing borrado no recibe la finalizacion" era
  -- imposible de probar.
  c_stf  constant uuid := '59f00000-0000-4000-8000-000000000001';  -- S_ASSIST (assistant)
  c_adm  constant uuid := '59f00000-0000-4000-8000-000000000006';
  c_ita  constant uuid := '59f00000-0000-4000-8000-0000000000c1';  -- Gerente ESPECIALISTA ITA
  c_tax  constant uuid := '59f00000-0000-4000-8000-0000000000c2';  -- Gerente ESPECIALISTA TAX
BEGIN
  DELETE FROM public.notifications;

  -- Los dos gerentes especialistas: el fixture del archivo no trae ninguno, y D-43 les da un
  -- aviso propio de su asignacion.
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            raw_app_meta_data, raw_user_meta_data)
    VALUES ('a9f00000-0000-4000-8000-0000000000c1', '00000000-0000-0000-0000-000000000000',
            'authenticated', 'authenticated', 'notif-ita@ruizmier.com', 'x', now(), now(), now(),
            '{}'::jsonb, '{}'::jsonb),
           ('a9f00000-0000-4000-8000-0000000000c2', '00000000-0000-0000-0000-000000000000',
            'authenticated', 'authenticated', 'notif-tax@ruizmier.com', 'x', now(), now(), now(),
            '{}'::jsonb, '{}'::jsonb)
    ON CONFLICT (id) DO NOTHING;
  END IF;
  INSERT INTO public.user_roles (user_id, role, role_key) VALUES
    ('a9f00000-0000-4000-8000-0000000000c1', 'staff', 'ita_manager'),
    ('a9f00000-0000-4000-8000-0000000000c2', 'staff', 'tax_manager');
  INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, is_active,
                            practica_id, society_id, weekly_capacity_hours, hire_date, city)
  VALUES (c_ita, 'a9f00000-0000-4000-8000-0000000000c1', 'NOTIF', 'EspIta', true,
          (SELECT practica_id FROM public.practicas WHERE code = 1),
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz'),
         (c_tax, 'a9f00000-0000-4000-8000-0000000000c2', 'NOTIF', 'EspTax', true,
          (SELECT practica_id FROM public.practicas WHERE code = 1),
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2020-01-01', 'La Paz');
  DELETE FROM public.notifications;

  -- 10.a Alta con Socio, Gerente y Encargado ya elegidos.
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  partner_id, manager_id, encargado_id, created_by_staff_id,
                                  fecha_cierre, society_id)
  VALUES (v_eng, 'c9f00000-0000-4000-8000-000000000001', 'NOTIF Encargo Tres', '9F03',
          c_part, c_mgr, c_sen, c_mgr, '2026-12-31',
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.created' AND recipient_staff_id IN (c_part, c_mgr);
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - engagement.created no llego a Socio y Gerente (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el alta avisa a la conduccion del encargo';

  -- O2/O3 (punto 2 de notif, 07/12/2026, R1): el Encargado NO recibe engagement.created, y su aviso de cargo
  -- ya NO sale en el alta: sale cuando la OT se aprueba y el encargo queda habilitado para trabajar.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.created' AND recipient_staff_id = c_sen;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el Encargado recibio engagement.created, que no le toca';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.encargado_assigned' AND recipient_staff_id = c_sen;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el Encargado recibio su asignacion en el alta, antes de habilitarse el encargo (hubo %)', v_n;
  END IF;

  -- Se aprueba la OT del encargo: queda habilitado y el Encargado se entera (una vez).
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES (v_eng, 'BOB', 'High', 'Draft');
  UPDATE public.work_orders SET approval_status = 'Approved' WHERE engagement_id = v_eng;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.encargado_assigned' AND recipient_staff_id = c_sen;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el Encargado no recibio su asignacion al habilitarse el encargo (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el Encargado se entera al habilitarse el encargo, no en el alta';

  -- Desde aqui el encargo esta HABILITADO: los UPDATE de responsables de abajo ejercen D-62 de verdad.
  DELETE FROM public.notifications;
  UPDATE public.engagements SET specialist_it_id = c_ita WHERE engagement_id = v_eng;

  -- 10.a.2 Los GERENTES ESPECIALISTAS tambien se enteran de su propia asignacion (D-43).
  --
  -- Antes solo les llegaba `engagement.owners.changed` —"Cambiaron los responsables del encargo"—,
  -- el mismo aviso generico que reciben cuando cambian al Socio o al SQR: tenian que abrir el
  -- encargo para saber si el cambio era sobre ellos.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = c_ita
     AND payload->'changes' @> '[{"role":"specialist_it","direction":"in"}]'::jsonb
     AND payload->>'role_label' = 'Gerente especialista ITA';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el especialista ITA no recibio el aviso de que entra al cargo (hubo %)', v_n;
  END IF;
  -- D-62: quien entra recibe solo el aviso de cambio de responsable, no ademas el de designacion.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.specialist_assigned' AND recipient_staff_id = c_ita;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el especialista ITA recibio ademas specialist_assigned (D-62, hubo %)', v_n;
  END IF;

  -- Y el aviso tiene que traer CLIENTE, codigo y nombre del encargo, porque este es el unico
  -- tipo del catalogo que sale sin enlace: `is_assigned_to_engagement()` no mira las columnas
  -- de especialista, asi que la ficha del encargo le queda cerrada al destinatario y el texto
  -- es todo lo que va a poder leer del hecho. Sin `client_name` el correo dice "Auditoria
  -- Externa 2026" y no de quien.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = c_ita
     AND payload->>'client_name' = 'NOTIF Cliente SA'
     AND COALESCE(payload->>'engagement_name', '') <> '';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la asignacion del especialista no identifica cliente y encargo (hubo %)', v_n;
  END IF;

  -- El TAX no se asigno todavia: nadie recibe un aviso que no le toca.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key IN ('engagement.specialist_assigned', 'engagement.owners.changed')
     AND recipient_staff_id = c_tax;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el especialista TAX recibio una asignacion que no ocurrio';
  END IF;

  -- Y al asignarlo despues, le llega con SU especialidad.
  DELETE FROM public.notifications;
  UPDATE public.engagements SET specialist_tax_id = c_tax WHERE engagement_id = v_eng;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = c_tax
     AND payload->'changes' @> '[{"role":"specialist_tax","direction":"in"}]'::jsonb;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el especialista TAX no recibio su asignacion al reasignar (hubo %)', v_n;
  END IF;

  -- Re-guardar sin tocar la columna no reavisa.
  DELETE FROM public.notifications;
  UPDATE public.engagements SET engagement_name = 'NOTIF Encargo Tres (bis)'
   WHERE engagement_id = v_eng;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key IN ('engagement.specialist_assigned', 'engagement.owners.changed');
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - renombrar el encargo reaviso la asignacion del especialista';
  END IF;
  RAISE NOTICE 'PASS - cada gerente especialista recibe su asignacion, con su especialidad';

  DELETE FROM public.notifications;

  -- 10.b Cambio de responsables: auditoria al Admin + la conduccion resultante.
  UPDATE public.engagements SET sqr_id = c_part WHERE engagement_id = v_eng;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = c_adm;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el Admin no recibio engagement.owners.changed';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.owners.changed' AND recipient_staff_id = c_part
     AND payload->'changes' @> '[{"role":"sqr","direction":"in"}]'::jsonb;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el nuevo SQR no recibio el aviso de que entra al cargo';
  END IF;
  -- D-62: sin el aviso de designacion aparte.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.sqr_assigned' AND recipient_staff_id = c_part;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el nuevo SQR recibio ademas sqr_assigned (D-62)';
  END IF;
  RAISE NOTICE 'PASS - el cambio de responsables audita y avisa al asignado';

  -- Un UPDATE que no toca ningun responsable no vuelve a avisar. Se compara ANTES contra
  -- DESPUES: el cambio de responsables avisa al Admin (auditoria) Y a la conduccion
  -- resultante, asi que el total depende de la audiencia y fijarlo en 1 era contar de menos.
  SELECT COUNT(*) INTO v_prev FROM public.notifications
   WHERE type_key = 'engagement.owners.changed';
  UPDATE public.engagements SET engagement_name = 'NOTIF Encargo Tres bis'
   WHERE engagement_id = v_eng;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.owners.changed';
  IF v_n <> v_prev THEN
    RAISE EXCEPTION 'TEST FAIL - renombrar el encargo conto como cambio de responsables (% -> %)', v_prev, v_n;
  END IF;
  RAISE NOTICE 'PASS - renombrar el encargo no es un cambio de responsables';

  -- 10.c Staffing: el afectado y su gerente reciben el MISMO tipo con distinta redaccion.
  INSERT INTO public.engagement_assignments (engagement_id, staff_id, category_id,
                                             start_date, end_date, status)
  VALUES (v_eng, c_stf, (SELECT category_id FROM public.categories LIMIT 1),
          CURRENT_DATE, CURRENT_DATE + 30, 'CONFIRMED')
  RETURNING assignment_id INTO v_asg;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.staffing.changed' AND recipient_staff_id = c_stf
     AND payload->>'context' = 'assigned';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el asignado no recibio su aviso de staffing (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.staffing.changed' AND recipient_staff_id = c_mgr
     AND payload->>'context' = 'team_assigned'
     AND payload->>'staff_name' <> '';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente no recibio la version de equipo, con el nombre';
  END IF;
  RAISE NOTICE 'PASS - staffing: el afectado y el gerente reciben redacciones distintas';

  -- 10.d Baja por borrado logico (lo que escribe save_engagement_assignments).
  UPDATE public.engagement_assignments SET deleted_at = now() WHERE assignment_id = v_asg;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.staffing.changed' AND recipient_staff_id = c_stf
     AND payload->>'context' = 'unassigned';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la baja logica no aviso al desasignado (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el borrado logico cuenta como desasignacion';

  -- Y los cambios de fechas/horas NO avisan: el Scheduler los reescribe seguido.
  UPDATE public.engagement_assignments SET hours_per_week = 20 WHERE assignment_id = v_asg;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.staffing.changed' AND recipient_staff_id = c_stf;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - cambiar las horas de la asignacion notifico (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - mover horas o fechas de la asignacion no avisa';

  -- 10.d.2 REEMPLAZO: la tercera forma de sacar a alguien, y la que no dejaba rastro.
  --
  -- `save_engagement_assignments` reasigna una posicion cambiando `staff_id` en la MISMA fila,
  -- sin tocar `deleted_at` ni `status`. Ninguno de los dos predicados se encendia, asi que la
  -- reasignacion no le avisaba a nadie: ni a quien salia, ni a quien entraba, ni a los gerentes.
  --
  -- 10.d dejo la fila borrada logicamente, y un reemplazo solo existe sobre una fila VIVA: se la
  -- revive, se prueba, y se la deja como estaba para que 10.e siga arrancando igual.
  UPDATE public.engagement_assignments SET deleted_at = NULL WHERE assignment_id = v_asg;
  DELETE FROM public.notifications;
  UPDATE public.engagement_assignments SET staff_id = c_sen WHERE assignment_id = v_asg;

  -- Al que sale: su propia baja.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.staffing.changed' AND recipient_staff_id = c_stf
     AND payload->>'context' = 'unassigned';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - al reemplazado no le avisaron que salio (hubo %)', v_n;
  END IF;

  -- Al que entra: su propia alta.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.staffing.changed' AND recipient_staff_id = c_sen
     AND payload->>'context' = 'assigned';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - al reemplazante no le avisaron que entro (hubo %)', v_n;
  END IF;

  -- Al gerente: DOS hechos, y cada uno nombra a su persona. Es la asercion que distingue
  -- "hubo un cambio" de "se fue Fulano y entro Mengano".
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.staffing.changed' AND recipient_staff_id = c_mgr
     AND payload->>'context' = 'team_unassigned';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente no vio la salida del reemplazado (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.staffing.changed' AND recipient_staff_id = c_mgr
     AND payload->>'context' = 'team_assigned';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente no vio la entrada del reemplazante (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - reemplazar a alguien avisa como dos hechos: sale uno, entra otro';

  -- Y el nombre del payload NO es el mismo en los dos: cada mitad nombra a su persona.
  SELECT COUNT(DISTINCT payload->>'staff_name') INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.staffing.changed' AND recipient_staff_id = c_mgr;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - los dos avisos al gerente nombran a la misma persona (distintos: %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - cada mitad del reemplazo nombra a su propia persona';

  -- 10.d.3 UNA ASIGNACION NO SE MUDA DE ENCARGO.
  --
  -- Este bloque probaba lo contrario: que al mover la fila de encargo cada mitad del aviso hablara
  -- del suyo. Funcionaba, pero anunciaba con prolijidad una operacion que deja la fila mintiendo —
  -- `requirement_id` apuntando al requerimiento de un encargo ajeno (y esa columna no tiene FK),
  -- fechas y horas validadas contra otro encargo, solapamiento calculado contra otro conjunto.
  -- El agujero no era la notificacion que faltaba: era que la operacion existiera.
  --
  -- El trigger de C.0 la rechaza. El manejo por-encargo del disparador de avisos se conserva igual:
  -- es correcto, y hoy queda inalcanzable, que es lo que se busca.
  DECLARE
    v_rechazo text;
  BEGIN
    UPDATE public.engagement_assignments
       SET engagement_id = 'e9f00000-0000-4000-8000-000000000002'
     WHERE assignment_id = v_asg;
    RAISE EXCEPTION 'TEST FAIL - se pudo mover la asignacion a otro encargo';
  EXCEPTION
    WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS v_rechazo = MESSAGE_TEXT;
      -- El TEST FAIL de arriba tambien es raise_exception: hay que distinguirlo del rechazo.
      IF v_rechazo LIKE 'TEST FAIL%' THEN
        RAISE EXCEPTION '%', v_rechazo;
      END IF;
      IF v_rechazo NOT LIKE 'ASSIGNMENT_ENGAGEMENT_IMMUTABLE%' THEN
        RAISE EXCEPTION 'TEST FAIL - el movimiento fallo por otro motivo: %', v_rechazo;
      END IF;
  END;
  RAISE NOTICE 'PASS - una asignacion no puede mudarse de encargo';

  -- Y el resto de la fila sigue editable: la guarda mira UNA columna, no congela la asignacion.
  DELETE FROM public.notifications;
  UPDATE public.engagement_assignments SET hours_per_week = 30 WHERE assignment_id = v_asg;
  SELECT COUNT(*) INTO v_n FROM public.engagement_assignments
   WHERE assignment_id = v_asg AND hours_per_week = 30 AND engagement_id = v_eng;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la guarda bloqueo una edicion que no toca el encargo';
  END IF;
  RAISE NOTICE 'PASS - la guarda solo mira el encargo: el resto de la fila se sigue editando';

  -- Se devuelve al estado que espera 10.e: asistente y borrada.
  DELETE FROM public.notifications;
  UPDATE public.engagement_assignments SET staff_id = c_stf WHERE assignment_id = v_asg;
  UPDATE public.engagement_assignments SET deleted_at = now() WHERE assignment_id = v_asg;
  DELETE FROM public.notifications;

  -- 10.e Finalizacion: baja hasta el staffing VIGENTE. La asignacion de arriba quedo borrada,
  -- asi que el staffing NO debe recibirla; se le devuelve la asignacion para comprobar que
  -- con staffing vivo si le llega.
  UPDATE public.engagements SET engagement_state_override = 7 WHERE engagement_id = v_eng;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.finalized' AND recipient_staff_id = c_stf;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - un staffing borrado recibio la finalizacion';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.finalized' AND recipient_staff_id IN (c_part, c_mgr, c_adm);
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - la finalizacion no llego a Socio, Gerente y Admin (hubo %)', v_n;
  END IF;

  UPDATE public.engagement_assignments SET deleted_at = NULL WHERE assignment_id = v_asg;
  UPDATE public.engagements SET engagement_state_override = NULL WHERE engagement_id = v_eng;
  UPDATE public.engagements SET engagement_state_override = 7 WHERE engagement_id = v_eng;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.finalized' AND recipient_staff_id = c_stf;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - con staffing vigente el asistente no recibio la finalizacion (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - la finalizacion baja al staffing vigente, y solo al vigente';

  -- 10.e.2 LA TERCERA FORMA DE SALIR: que la asignacion venza.
  --
  -- El borrado logico y el CANCELLED son salidas ANTICIPADAS y dejan marca. La normal —la
  -- asignacion llega a su end_date— no deja ninguna: `end_date` es NOT NULL, nadie escribe
  -- 'COMPLETED', y la fila se queda en CONFIRMED con deleted_at NULL para siempre. Sin mirar la
  -- fecha, quien estuvo en enero recibia la finalizacion de un encargo que cierra en septiembre.
  --
  -- El fixture del grupo tiene el encargo SIN end_date, asi que primero hay que ponerle una.
  UPDATE public.engagements SET end_date = CURRENT_DATE + 30 WHERE engagement_id = v_eng;

  -- (a) La asignacion cubre el cierre (termina el mismo dia): sigue recibiendo.
  DELETE FROM public.notifications;
  UPDATE public.engagements SET engagement_state_override = NULL WHERE engagement_id = v_eng;
  UPDATE public.engagements SET engagement_state_override = 7 WHERE engagement_id = v_eng;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.finalized' AND recipient_staff_id = c_stf;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el staffing que llega al cierre no recibio la finalizacion (hubo %)', v_n;
  END IF;

  -- (b) Se fue antes: su asignacion vencio 25 dias antes del cierre del encargo.
  UPDATE public.engagement_assignments SET end_date = CURRENT_DATE + 5 WHERE assignment_id = v_asg;
  DELETE FROM public.notifications;
  UPDATE public.engagements SET engagement_state_override = NULL WHERE engagement_id = v_eng;
  UPDATE public.engagements SET engagement_state_override = 7 WHERE engagement_id = v_eng;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.finalized' AND recipient_staff_id = c_stf;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - quien se fue antes del cierre recibio la finalizacion';
  END IF;

  -- Y el aviso NO se apaga: achicar el staffing no puede silenciar el evento, porque la
  -- conduccion y el Admin llegan por otra via.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.finalized' AND recipient_staff_id IN (c_part, c_mgr, c_adm);
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - excluir al staffing vencido apago el aviso de la conduccion (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - la asignacion vencida antes del cierre tampoco recibe la finalizacion';

  -- 10.e.3 Sin end_date en el encargo NO se filtra: un dato faltante no puede vaciar la
  --        audiencia. Es la unica razon por la que el resto de este grupo —cuyo fixture no tiene
  --        end_date— sigue pasando.
  UPDATE public.engagements SET end_date = NULL WHERE engagement_id = v_eng;
  DELETE FROM public.notifications;
  UPDATE public.engagements SET engagement_state_override = NULL WHERE engagement_id = v_eng;
  UPDATE public.engagements SET engagement_state_override = 7 WHERE engagement_id = v_eng;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.finalized' AND recipient_staff_id = c_stf;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - sin end_date del encargo se filtro igual y se perdio el staffing (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - sin fecha de fin del encargo no se filtra por fecha';

  -- Se restaura la asignacion para lo que sigue del grupo.
  UPDATE public.engagement_assignments SET end_date = CURRENT_DATE + 30 WHERE assignment_id = v_asg;

  -- 10.f Borrado del encargo: solo auditoria.
  DELETE FROM public.engagement_assignments WHERE assignment_id = v_asg;
  DELETE FROM public.engagements WHERE engagement_id = v_eng;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.deleted' AND recipient_staff_id = c_adm;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el Admin no recibio engagement.deleted (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.deleted' AND recipient_staff_id IN (c_part, c_mgr, c_sen, c_stf);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el borrado del encargo aviso a alguien fuera de auditoria';
  END IF;
  RAISE NOTICE 'PASS - el borrado del encargo es solo auditoria del Admin';

END $$;

-- -- Grupo 11 -- FASE 3.d: envio de boleta y veredictos sobre sus lineas -------
-- Las cuatro cosas que este grupo fija, y que son las que costaban un bug:
--   1. UN envio, TRES audiencias disjuntas: dueno / aprobador / conduccion (D-12);
--   2. la AUTOAPROBACION no notifica: `approved_by` = el dueno (D-30);
--   3. `rejected -> pending` (reenvio) NO es una solicitud de revision; `approved -> pending`
--      si lo es (D-33);
--   4. el retiro de la boleta es asunto del dueno y de nadie mas.
DO $$
DECLARE
  v_eng    uuid := 'e9f00000-0000-4000-8000-000000000006';
  v_per    uuid := '79f00000-0000-4000-8000-0000000000f2';
  v_appr   uuid;
  v_week   date := date_trunc('week', CURRENT_DATE)::date - 7;
  v_n      int;
  v_prev   int;
  c_own  constant uuid := '59f00000-0000-4000-8000-00000000000b';  -- S_SENIOR, dueno de la boleta
  c_part constant uuid := '59f00000-0000-4000-8000-000000000004';  -- S_PARTNER (conduccion)
  c_mgr  constant uuid := '59f00000-0000-4000-8000-000000000002';  -- S_MGR (aprobador real)
  c_act  constant uuid := '79f00000-0000-4000-8000-000000000001';
BEGIN
  -- Fixtures sin sesion, como el resto del archivo.
  PERFORM set_config('request.jwt.claims', '', true);

  -- Encargo propio con Socio Y Gerente: el reparto del envio se juega justamente entre esos
  -- dos papeles. `work_order_required = false` para que `check_wo_approved` deje cargar
  -- horas sin una OT aprobada, que no es lo que se prueba aca.
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  partner_id, manager_id, created_by_staff_id, fecha_cierre,
                                  society_id, work_order_required)
  VALUES (v_eng, 'c9f00000-0000-4000-8000-000000000001', 'NOTIF Encargo Seis', '9F06',
          c_part, c_mgr, c_mgr, '2026-12-31',
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1), false);

  -- El feriado se limpia para esta fecha: `enforce_holiday_blocking` manda las horas de un
  -- feriado al encargo de feriados, y aca se necesita una hora comun. La transaccion termina
  -- en ROLLBACK, asi que no toca los feriados de nadie.
  DELETE FROM public.holidays WHERE holiday_date = v_week + 1;

  INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number,
                                        year, total_hours)
  VALUES (v_per, c_own, v_week, 2, 2026, 40);

  INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked,
                                   hours_logged, period_id, is_forecast)
  VALUES (c_own, v_eng, c_act, v_week + 1, 8, v_per, false);

  DELETE FROM public.notifications;

  -- 11.a Envio: el acuse propio ya no sale (D-24) y el informativo a la conduccion tampoco (D-25).
  UPDATE public.timesheet_periods SET submitted_at = now() WHERE period_id = v_per;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'timesheet.own_submit_confirmed';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - salio el acuse propio del envio, dormido por D-24 (hubo %)', v_n;
  END IF;

  -- El aprobador REAL (get_timesheet_approvers: gerente del encargo CON
  -- timesheet_approval.approve) recibe el aviso accionable.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'timesheet.team_submitted_for_approval' AND recipient_staff_id = c_mgr;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el aprobador no recibio la boleta enviada (hubo %)', v_n;
  END IF;

  -- Y el Socio —conduccion del encargo, sin permiso de aprobar horas— ya no recibe el informativo (D-25).
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'timesheet.weekly_submitted';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - salio el informativo de envio, dormido por D-25 (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - un envio solo avisa al aprobador (acuse propio e informativo dormidos)';

  -- Nadie recibe DOS filas por el mismo envio: al aprobador no le llega el informativo, y al
  -- dueno tampoco (su celda `propio` salio de la matriz al cerrar D-12).
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'timesheet.weekly_submitted'
     AND recipient_staff_id IN (c_mgr, c_own);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el informativo se solapo con el acuse o con la aprobacion (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE recipient_staff_id = c_own;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el dueno recibio % filas por un solo envio (esperaba 0)', v_n;
  END IF;
  RAISE NOTICE 'PASS - un envio deja como maximo UNA fila por persona';

  -- 11.b Un UPDATE que no toca `submitted_at` no vuelve a avisar.
  SELECT COUNT(*) INTO v_prev FROM public.notifications;
  UPDATE public.timesheet_periods SET total_hours = 41 WHERE period_id = v_per;
  SELECT COUNT(*) INTO v_n FROM public.notifications;
  IF v_n <> v_prev THEN
    RAISE EXCEPTION 'TEST FAIL - tocar las horas del periodo notifico (% -> %)', v_prev, v_n;
  END IF;
  RAISE NOTICE 'PASS - guardar el periodo sin enviarlo no avisa';

  -- 11.c AUTOAPROBACION (D-30): la linea nace aprobada y firmada por el propio dueno, como
  -- la escribe submit_timesheet_safe en un encargo sin aprobacion. No debe avisar nada.
  INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status,
                                               approved_by, approved_at)
  VALUES (v_per, v_eng, c_act, 'approved', c_own, now())
  RETURNING approval_id INTO v_appr;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'approval.line_approved' AND recipient_staff_id = c_own;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la autoaprobacion aviso al dueno (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - la autoaprobacion no notifica: approved_by es el propio dueno';

  -- 11.d Solicitud de revision (D-33): approved -> pending, con la nota.
  UPDATE public.timesheet_line_approvals
     SET status = 'pending', approved_by = NULL, approved_at = NULL,
         review_notes = 'corregi las horas del jueves'
   WHERE approval_id = v_appr;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'approval.revision_requested' AND recipient_staff_id = c_own
     AND payload->>'notes' = 'corregi las horas del jueves'
     AND payload->>'engagement_code' = '9F06'
     AND payload->>'activity_code' <> '';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la solicitud de revision no llego con nota, COT y actividad (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - approved -> pending es solicitud de revision, con la nota en el payload';

  -- 11.e Rechazo: al dueno, con el motivo.
  UPDATE public.timesheet_line_approvals
     SET status = 'rejected', approved_by = c_mgr, approved_at = now(),
         review_notes = 'faltan detalles'
   WHERE approval_id = v_appr;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'approval.line_rejected' AND recipient_staff_id = c_own
     AND payload->>'notes' = 'faltan detalles'
     AND payload->>'reviewer' <> '';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el rechazo no llego al dueno con motivo y revisor (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el rechazo de una linea llega al dueno con el motivo y quien la reviso';

  -- 11.f REENVIO tras corregir (D-33): rejected -> pending es lo que hace
  -- submit_timesheet_safe, y NO es una solicitud de revision.
  SELECT COUNT(*) INTO v_prev FROM public.notifications
   WHERE type_key = 'approval.revision_requested';
  UPDATE public.timesheet_line_approvals
     SET status = 'pending', approved_by = NULL, approved_at = NULL, review_notes = NULL
   WHERE approval_id = v_appr;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'approval.revision_requested';
  IF v_n <> v_prev THEN
    RAISE EXCEPTION 'TEST FAIL - el reenvio tras corregir conto como revision (% -> %)', v_prev, v_n;
  END IF;
  RAISE NOTICE 'PASS - rejected -> pending es el reenvio del usuario, no una revision';

  -- 11.g Aprobacion de verdad: la firma OTRA persona.
  UPDATE public.timesheet_line_approvals
     SET status = 'approved', approved_by = c_mgr, approved_at = now()
   WHERE approval_id = v_appr;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'approval.line_approved' AND recipient_staff_id = c_own;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la aprobacion de un tercero no aviso al dueno (hubo %)', v_n;
  END IF;
  -- Y el veredicto es solo del dueno: el aprobador no se avisa a si mismo.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key IN ('approval.line_approved','approval.line_rejected',
                      'approval.revision_requested')
     AND recipient_staff_id <> c_own;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - un veredicto de linea salio del dueno de la boleta (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el veredicto de una linea es solo para el dueno de la boleta';

  -- 11.h Retiro de la boleta: acuse al dueno con el otro contexto, y a nadie mas.
  SELECT COUNT(*) INTO v_prev FROM public.notifications
   WHERE recipient_staff_id IN (c_mgr, c_part);
  UPDATE public.timesheet_periods SET submitted_at = NULL WHERE period_id = v_per;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'timesheet.own_submit_confirmed';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el retiro avisa al dueno con el acuse dormido (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE recipient_staff_id IN (c_mgr, c_part);
  IF v_n <> v_prev THEN
    RAISE EXCEPTION 'TEST FAIL - el retiro aviso al aprobador o a la conduccion (% -> %)', v_prev, v_n;
  END IF;
  RAISE NOTICE 'PASS - el retiro es asunto del dueno: no despierta al aprobador ni a la conduccion';

  -- 11.i El porton sigue mandando: el Gerente de Contabilidad no reporta horas y no tiene
  -- ninguno de estos tipos en la matriz.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE recipient_staff_id = '59f00000-0000-4000-8000-000000000003';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - un rol fuera de la matriz recibio avisos de timesheet (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - los disparadores de tiempos respetan la matriz';

  -- 11.h La VISTA LEGACY no puede anunciar una boleta que ya no esta enviada.
  --
  -- `unsubmit_timesheet_safe` pone submitted_at en NULL y solo borra las lineas `approved` —y solo
  -- si el periodo estaba completo—, asi que las `pending` quedan. La vista seleccionaba por
  -- `tla.status = 'pending'` a secas, y el aprobador se quedaba con un alerta permanente sobre una
  -- boleta retirada. El contador nuevo del catalogo ya exigia el periodo enviado por este mismo
  -- motivo; la vista no.
  PERFORM set_config('request.jwt.claims', '', true);
  -- La vista hace JOIN contra `categories` por la categoria del DUENO de la boleta, y el fixture
  -- del archivo crea el staff sin categoria: sin esto la fila no aparece y la asercion de abajo
  -- pasaria por el motivo equivocado.
  UPDATE public.staff SET category_id = (SELECT category_id FROM public.categories LIMIT 1)
   WHERE staff_id = c_own AND category_id IS NULL;
  UPDATE public.timesheet_periods SET submitted_at = now() WHERE period_id = v_per;
  UPDATE public.timesheet_line_approvals
     SET status = 'pending', approved_by = c_mgr
   WHERE period_id = v_per;

  SELECT COUNT(*) INTO v_n FROM public.vw_staffing_alerts
   WHERE alert_type = 'timesheet_pending_approval' AND staff_id = c_mgr;
  IF v_n < 1 THEN
    RAISE EXCEPTION 'TEST FAIL - con la boleta enviada el aprobador no ve la alerta (hubo %)', v_n;
  END IF;

  -- El Socio del mismo encargo NO: `partner` no tiene timesheet_approval.approve, Aprobaciones le
  -- lista cero y la fila legacy no tiene "x" — le quedaba fija en la campana (2026-12-02, socio de
  -- riesgos). La vista usa la misma regla que Aprobaciones (can_approve_timesheet_line).
  SELECT COUNT(*) INTO v_n FROM public.vw_staffing_alerts
   WHERE alert_type = 'timesheet_pending_approval' AND staff_id = c_part;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el Socio sin permiso de aprobar horas recibe la alerta legacy (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - la alerta legacy solo llega a quien puede aprobar la linea';

  -- Y al retirarla, desaparece. Las filas `pending` siguen ahi: lo que cambia es que ya no esperan
  -- a nadie.
  UPDATE public.timesheet_periods SET submitted_at = NULL WHERE period_id = v_per;

  SELECT COUNT(*) INTO v_n FROM public.vw_staffing_alerts
   WHERE alert_type = 'timesheet_pending_approval' AND staff_id = c_mgr;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la boleta retirada sigue anunciada al aprobador (hubo %)', v_n;
  END IF;

  SELECT COUNT(*) INTO v_n FROM public.timesheet_line_approvals
   WHERE period_id = v_per AND status = 'pending';
  IF v_n < 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el fixture no dejo lineas pendientes: la asercion no prueba nada';
  END IF;
  RAISE NOTICE 'PASS - la vista legacy deja de anunciar una boleta retirada';
END $$;

-- -- Grupo 12 -- FASE 3.d: cierre automatico del timer y cola de capacitacion --
-- Dos hechos que no nacen de una decision humana:
--   * el cronometro que se cierra solo a las 8 h (D-32), detectado por su MARCA;
--   * el contador de capacitacion (D-31), que mide la cola de un area y no algo del usuario.
DO $$
DECLARE
  v_eng    uuid := 'e9f00000-0000-4000-8000-000000000007';
  v_per    uuid := '79f00000-0000-4000-8000-0000000000f3';
  v_timer  uuid;
  v_week   date := date_trunc('week', CURRENT_DATE)::date - 21;
  v_n      int;
  v_agg    jsonb;
  c_own  constant uuid := '59f00000-0000-4000-8000-00000000000b';  -- S_SENIOR
  c_mgr  constant uuid := '59f00000-0000-4000-8000-000000000002';  -- S_MGR
  c_hr   constant uuid := '59f00000-0000-4000-8000-00000000000a';  -- S_HR (hr_manager)
  c_act  constant uuid := '79f00000-0000-4000-8000-000000000002';
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM public.notifications;

  -- 12.a Cierre AUTOMATICO: `finalize_all_stale_timers()` cierra a las 8 h exactas y esa
  -- igualdad es la marca que el disparador mira. Se usa la funcion real, no un UPDATE a
  -- mano: si alguien cambia como cierra el cron, este test se cae.
  INSERT INTO public.timer_entries (staff_id, engagement_id, activity_id, started_at,
                                    description)
  VALUES (c_own, 'e9f00000-0000-4000-8000-000000000001', c_act,
          now() - interval '9 hours', 'timer olvidado')
  RETURNING timer_id INTO v_timer;

  PERFORM public.finalize_all_stale_timers();

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'tracker.timer.auto_stopped' AND recipient_staff_id = c_own
     AND entity_id = v_timer::text
     AND (payload->>'duration_minutes')::int = 480;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el cierre automatico del timer no aviso a su dueno (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el timer cerrado por el cron avisa a su dueno, con el timer en entity_id';

  -- Y es solo del dueno: nadie mas se entera de un cronometro ajeno.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'tracker.timer.auto_stopped' AND recipient_staff_id <> c_own;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el cierre del timer aviso a alguien mas (hubo %)', v_n;
  END IF;

  -- 12.b Cierre MANUAL: `stop_timer_entry` pone `now()`, que nunca cae exactamente en las
  -- 8 h, asi que no lleva la marca y no debe avisar.
  INSERT INTO public.timer_entries (staff_id, engagement_id, activity_id, started_at,
                                    description)
  VALUES (c_own, 'e9f00000-0000-4000-8000-000000000001', c_act,
          now() - interval '2 hours', 'timer cerrado a mano')
  RETURNING timer_id INTO v_timer;

  UPDATE public.timer_entries
     SET ended_at = now(), duration_minutes = 120
   WHERE timer_id = v_timer;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'tracker.timer.auto_stopped';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - un cierre manual se conto como automatico (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - cerrar el cronometro a mano no dispara el aviso de cierre automatico';

  -- 12.c El contador de capacitacion (D-31): lineas pendientes de un encargo con
  -- funcion = 2, sobre un periodo YA ENVIADO.
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  manager_id, created_by_staff_id, fecha_cierre, society_id,
                                  funcion, work_order_required)
  -- 0722-160: cliente y sociedad ya no son libres para funcion <> 1. El trigger
  -- enforce_administrative_engagement_rules() exige el cliente interno de esa sociedad, asi que
  -- el cliente generico del fixture y la primera sociedad por nombre chocaban con
  -- '0722-160: el cliente interno debe corresponder a la sociedad del encargo'. Se usa el par
  -- controlado que siembra esa misma migracion. El contador solo filtra por e.funcion = 2, asi
  -- que el cambio de cliente/sociedad no toca lo que esta asercion mide.
  VALUES (v_eng,
          (SELECT client_id FROM public.clients WHERE tax_id = '1006979026'),
          'NOTIF Capacitacion', '9F07',
          c_mgr, c_mgr, '2026-12-31',
          (SELECT society_id FROM public.society WHERE name = 'Ruizmier Pelaez S.R.L.'), 2, false);

  INSERT INTO public.timesheet_periods (period_id, staff_id, week_start_date, week_number,
                                        year, total_hours, submitted_at)
  VALUES (v_per, c_own, v_week, 3, 2026, 40, now());

  INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status)
  VALUES (v_per, v_eng, c_act, 'pending');

  -- 2026-11-27: el contador es solo de admin. Talento Humano dejó de recibirlo (lo aprueba el
  -- Aprobador del encargo administrativo, 1110-220), y se verifica más abajo.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000006');  -- ADM
  v_agg := public.get_my_notification_aggregates();
  IF (v_agg->'approval.training_pending'->>'count')::int <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - ADM ve % capacitaciones por aprobar, se esperaba 1',
      v_agg->'approval.training_pending'->>'count';
  END IF;
  RAISE NOTICE 'PASS - el contador de capacitacion cuenta las lineas pendientes de funcion = 2';

  -- Una linea de un encargo de CLIENTE no entra en ese contador: si entrara, Talento Humano
  -- veria la cola de aprobaciones de toda la firma.
  INSERT INTO public.timesheet_line_approvals (period_id, engagement_id, activity_id, status)
  VALUES (v_per, 'e9f00000-0000-4000-8000-000000000001', c_act, 'pending');

  v_agg := public.get_my_notification_aggregates();
  IF (v_agg->'approval.training_pending'->>'count')::int <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - una linea de encargo de cliente entro al contador de capacitacion (%)',
      v_agg->'approval.training_pending'->>'count';
  END IF;

  -- Y al retirar la boleta deja de contar: una linea pendiente de un periodo sin enviar no
  -- espera a nadie (unsubmit_timesheet_safe borra las aprobadas y deja las pendientes).
  UPDATE public.timesheet_periods SET submitted_at = NULL WHERE period_id = v_per;
  v_agg := public.get_my_notification_aggregates();
  IF (v_agg->'approval.training_pending'->>'count')::int <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - una boleta retirada sigue contando como capacitacion pendiente (%)',
      v_agg->'approval.training_pending'->>'count';
  END IF;
  RAISE NOTICE 'PASS - el contador solo mira encargos de capacitacion y periodos enviados';

  -- 12.d El porton, del lado de los contadores: el dueno de las horas NO recibe el contador
  -- de capacitacion (la matriz lo da solo a ADM).
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-00000000000b');  -- S_SENIOR
  v_agg := public.get_my_notification_aggregates();
  IF v_agg ? 'approval.training_pending' THEN
    RAISE EXCEPTION 'TEST FAIL - el contador de capacitacion llego a un rol fuera de la matriz';
  END IF;
  -- Ni Talento Humano: veia la cola de toda la firma sin poder aprobar nada de ella.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-00000000000a');  -- Talento Humano
  v_agg := public.get_my_notification_aggregates();
  IF v_agg ? 'approval.training_pending' THEN
    RAISE EXCEPTION 'TEST FAIL - Talento Humano sigue recibiendo el contador de capacitacion';
  END IF;
  RAISE NOTICE 'PASS - el contador de capacitacion esta gateado por la matriz, como los eventos';

END $$;

-- -- Grupo 13 -- FASE 3.e: cuentas, personal y competencias -------------------
-- Las cuatro cosas que fija este grupo:
--   1. las senales viven en `public` (user_roles / staff / staff_skills), no en `auth` (D-34);
--   2. alta y baja de personal combinan alcance `firm` con `practica` — un gerente de OTRA
--      linea de servicio no se entera;
--   3. la baja tiene tres formas y las tres cuentan una sola vez (D-35);
--   4. el borrado de cuenta es de Seguridad TI y NO del ADM: es la unica fila del catalogo
--      donde el ADM queda afuera.
DO $$
DECLARE
  v_new     uuid := '59f00000-0000-4000-8000-00000000000d';
  v_newuser uuid := 'a9f00000-0000-4000-8000-00000000000d';
  v_pending uuid := 'a9f00000-0000-4000-8000-00000000000e';  -- alta sin confirmar
  v_abort   uuid := 'a9f00000-0000-4000-8000-000000000011';  -- baja que no se concreta
  v_n       int;
  v_prev    int;
  v_res     jsonb;
  c_adm   constant uuid := '59f00000-0000-4000-8000-000000000006';
  c_itsec constant uuid := '59f00000-0000-4000-8000-00000000000c';
  c_hr    constant uuid := '59f00000-0000-4000-8000-00000000000a';
  c_mgr   constant uuid := '59f00000-0000-4000-8000-000000000002';
  c_own   constant uuid := '59f00000-0000-4000-8000-00000000000b';  -- S_SENIOR
  c_acct  constant uuid := '59f00000-0000-4000-8000-000000000003';  -- fuera de la matriz
  c_skill constant uuid := 'c9f00000-0000-4000-8000-0000000000b1';
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM public.notifications;

  -- 13.a Alta de personal: ADM y Talento Humano por `firm`, el Gerente por `practica`.
  INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, is_active,
                            practica_id, society_id, weekly_capacity_hours, hire_date, city)
  VALUES (v_new, NULL, 'NOTIF', 'Nuevo', true,
          (SELECT practica_id FROM public.practicas WHERE code = 1),
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2026-01-01', 'La Paz');

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'staff.created' AND recipient_staff_id IN (c_adm, c_hr, c_mgr);
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - el alta de personal no llego a ADM, TH y Gerente (hubo %)', v_n;
  END IF;

  -- Ni al recien creado ni a un rol fuera de la matriz.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'staff.created' AND recipient_staff_id IN (v_new, c_acct);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el alta aviso a quien no le toca (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el alta de personal combina alcance firm (ADM/TH) con practica (Gerente)';

  -- El alcance `practica` es de verdad: un gerente de OTRA linea no lo recibe. Se mueve al
  -- nuevo a una practica distinta y se da de alta otro para comprobarlo.
  INSERT INTO public.practicas (practica_id, name, code, abbreviation)
  VALUES ('5e000000-0000-4000-8000-000000000009', 'NOTIF Otra Practica', 9, 'OTR')
  ON CONFLICT (code) DO NOTHING;

  DELETE FROM public.notifications;
  INSERT INTO public.staff (staff_id, auth_user_id, first_name, last_name, is_active,
                            practica_id, society_id, weekly_capacity_hours, hire_date, city)
  VALUES ('59f00000-0000-4000-8000-00000000000e', NULL, 'NOTIF', 'OtraPractica', true,
          (SELECT practica_id FROM public.practicas WHERE code = 9),
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1), 40, '2026-01-01', 'La Paz');

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'staff.created' AND recipient_staff_id = c_mgr;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el Gerente recibio el alta de otra linea de servicio';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'staff.created' AND recipient_staff_id IN (c_adm, c_hr);
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - ADM y TH deberian recibir cualquier alta (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - `practica` limita al gerente de esa linea; `firm` no';

  -- 13.b Baja: las tres senales en un solo UPDATE dejan UNA notificacion (D-35).
  DELETE FROM public.notifications;
  UPDATE public.staff
     SET termination_date = CURRENT_DATE, is_active = false, deleted_at = now()
   WHERE staff_id = v_new;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'staff.terminated' AND recipient_staff_id = c_adm;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la baja dejo % avisos al ADM, se esperaba 1', v_n;
  END IF;
  RAISE NOTICE 'PASS - fecha de baja, desactivacion y borrado logico son UN evento';

  -- 13.c Bloqueo de cuenta: ADM y Seguridad TI. Al bloqueado no (D-36).
  DELETE FROM public.notifications;
  UPDATE public.staff SET is_blocked = true WHERE staff_id = c_own;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.account.blocked' AND recipient_staff_id IN (c_adm, c_itsec);
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - el bloqueo no llego a ADM y Seguridad TI (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.account.blocked' AND recipient_staff_id = c_own;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - se le aviso del bloqueo al propio bloqueado';
  END IF;

  -- Y el desbloqueo no emite: la matriz no le dio tipo.
  SELECT COUNT(*) INTO v_prev FROM public.notifications;
  UPDATE public.staff SET is_blocked = false WHERE staff_id = c_own;
  SELECT COUNT(*) INTO v_n FROM public.notifications;
  IF v_n <> v_prev THEN
    RAISE EXCEPTION 'TEST FAIL - el desbloqueo emitio algo (% -> %)', v_prev, v_n;
  END IF;
  RAISE NOTICE 'PASS - el bloqueo es auditoria de ADM/Seguridad TI; el desbloqueo no avisa';

  -- 13.d Alta de cuenta: INSERT en user_roles, auditoria del ADM (D-34).
  DELETE FROM public.notifications;
  IF to_regclass('auth.users') IS NOT NULL THEN
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            raw_app_meta_data, raw_user_meta_data)
    VALUES (v_newuser, '00000000-0000-0000-0000-000000000000', 'authenticated',
            'authenticated', 'notif-test-d@ruizmier.com', 'x', now(), now(), now(),
            '{}'::jsonb, '{}'::jsonb)
    ON CONFLICT (id) DO NOTHING;
  END IF;
  INSERT INTO public.user_roles (user_id, role, role_key)
  VALUES (v_newuser, 'staff', 'assistant');

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.user.registered' AND recipient_staff_id = c_adm;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el ADM no recibio el alta de cuenta (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.user.registered' AND recipient_staff_id = c_itsec;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - Seguridad TI recibio un alta que la matriz no le da';
  END IF;
  RAISE NOTICE 'PASS - el alta de cuenta se lee del INSERT de user_roles, sin tocar auth.users';

  -- 13.e Cambio de rol: al afectado con context=own, y a la auditoria sin duplicar.
  DELETE FROM public.notifications;
  UPDATE public.user_roles SET role_key = 'semisenior'
   WHERE user_id = 'a9f00000-0000-4000-8000-00000000000b';   -- S_SENIOR

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.role.changed' AND recipient_staff_id = c_own
     AND payload->>'context' = 'own'
     AND payload->>'previous_role_key' = 'senior'
     AND payload->>'role_key' = 'semisenior';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el afectado no recibio su cambio de rol con el rol anterior (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.role.changed' AND recipient_staff_id IN (c_adm, c_itsec);
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - la auditoria de rol no llego a ADM y Seguridad TI (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el cambio de rol avisa al afectado y a la auditoria, una vez a cada uno';

  -- Un UPDATE que no toca el rol no avisa.
  SELECT COUNT(*) INTO v_prev FROM public.notifications;
  UPDATE public.user_roles SET created_at = created_at
   WHERE user_id = 'a9f00000-0000-4000-8000-00000000000b';
  SELECT COUNT(*) INTO v_n FROM public.notifications;
  IF v_n <> v_prev THEN
    RAISE EXCEPTION 'TEST FAIL - un UPDATE sin cambio de rol notifico (% -> %)', v_prev, v_n;
  END IF;
  RAISE NOTICE 'PASS - tocar user_roles sin cambiar el rol no avisa';

  -- 13.e-bis Si lo que se movio es el ENUM legacy, el payload tiene que traer el enum.
  --
  -- `admin_set_user_role()` (deprecado, sin componente que lo llame, pero todavia con GRANT a
  -- `authenticated` en cero_06) hace `UPDATE user_roles SET role = ...` y no toca `role_key`.
  -- Leyendo `role_key` de los dos lados, el aviso salia "de senior a senior". Y no es un cambio
  -- cosmetico que se pueda ignorar: `is_admin()` y `has_role()` leen esta columna.
  --
  -- El enum se mueve a 'manager', que NO coincide con el `role_key` de S_SENIOR ('senior'):
  -- asi la asercion distingue de que columna salio el dato.
  DELETE FROM public.notifications;
  UPDATE public.user_roles SET role = 'manager'
   WHERE user_id = 'a9f00000-0000-4000-8000-00000000000b';   -- S_SENIOR, role_key intacto

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.role.changed' AND recipient_staff_id = c_own
     AND payload->>'previous_role_key' = 'senior'
     AND payload->>'role_key' = 'manager';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el cambio de solo el enum no viajo en el payload (hubo %)', v_n;
  END IF;

  -- La propiedad de fondo, para los tres destinatarios: un aviso de cambio de rol NUNCA puede
  -- decir que el rol anterior y el nuevo son el mismo.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.role.changed'
     AND payload->>'previous_role_key' = payload->>'role_key';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - % avisos de cambio de rol con rol anterior identico al nuevo', v_n;
  END IF;
  RAISE NOTICE 'PASS - un cambio de solo el enum legacy viaja con sus propios valores';

  -- Se devuelve el enum: la suite es UNA transaccion y `is_admin()`/`has_role()` lo leen.
  UPDATE public.user_roles SET role = 'senior'
   WHERE user_id = 'a9f00000-0000-4000-8000-00000000000b';
  DELETE FROM public.notifications;

  -- Se devuelve el rol: la suite es UNA transaccion y los grupos siguientes cuentan con que
  -- S_SENIOR siga siendo `senior` (el modulo Hojas de Trabajo se lo concede, `semisenior` no).
  UPDATE public.user_roles SET role_key = 'senior'
   WHERE user_id = 'a9f00000-0000-4000-8000-00000000000b';

  -- 13.f Eliminacion de cuenta: SOLO Seguridad TI.
  DELETE FROM public.notifications;
  DELETE FROM public.user_roles WHERE user_id = v_newuser;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.account.deleted' AND recipient_staff_id = c_itsec;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - Seguridad TI no recibio la eliminacion de cuenta (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.account.deleted' AND recipient_staff_id = c_adm;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el ADM recibio la eliminacion, y la matriz se la da solo a Seguridad TI';
  END IF;
  RAISE NOTICE 'PASS - la eliminacion de cuenta es la unica fila donde el ADM queda afuera';

  -- 13.f.2 DESHACER UN ALTA NO ES UNA BAJA.
  --
  -- register-user borra la cuenta que acaba de crear cuando Microsoft Graph no logra mandar la
  -- confirmacion. Ese borrado llega a user_roles por el CASCADE de auth.users, o sea por el
  -- mismo camino que una baja de verdad — y sin distinguirlos, un 503 de Graph le dispara a
  -- Seguridad TI una alarma de cuenta eliminada. Las alarmas falsas en un canal de seguridad se
  -- pagan con que dejen de mirarse.
  DELETE FROM public.notifications;
  DELETE FROM public.notification_emails;

  IF to_regclass('auth.users') IS NOT NULL THEN
    -- SIN confirmar: es la condicion que la RPC exige para tocar nada.
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            raw_app_meta_data, raw_user_meta_data)
    VALUES (v_pending, '00000000-0000-0000-0000-000000000000', 'authenticated',
            'authenticated', 'notif-test-e@ruizmier.com', 'x', NULL, now(), now(),
            '{}'::jsonb, '{}'::jsonb)
    ON CONFLICT (id) DO NOTHING;
  END IF;
  INSERT INTO public.user_roles (user_id, role, role_key)
  VALUES (v_pending, 'staff', 'assistant');

  -- El alta dejo rastro: el aviso al ADM. Es lo que hay que limpiar.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.user.registered' AND payload->>'user_id' = v_pending::text;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el fixture del alta sin confirmar no genero el aviso (hubo %)', v_n;
  END IF;

  v_res := public.rollback_unconfirmed_signup(v_pending);
  IF (v_res->>'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST FAIL - rollback_unconfirmed_signup se nego: %', v_res;
  END IF;

  -- LA ASERCION QUE IMPORTA: ninguna alarma de baja.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.account.deleted';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - deshacer un alta reporto una baja de cuenta a Seguridad TI';
  END IF;

  -- Y el rastro del alta se fue con ella: el ADM no queda avisado de un registro que ya no
  -- existe, ni le sale el correo.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'auth.user.registered' AND payload->>'user_id' = v_pending::text;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - quedo el aviso de alta de una cuenta deshecha (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notification_emails
   WHERE type_key = 'auth.user.registered' AND status IN ('pending', 'failed');
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - quedo encolado el correo del alta deshecha (hubo %)', v_n;
  END IF;

  -- Y la fila que dispara el CASCADE, para que el deleteUser posterior no tenga que borrarla.
  SELECT COUNT(*) INTO v_n FROM public.user_roles WHERE user_id = v_pending;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la fila de user_roles sobrevivio al rollback';
  END IF;
  RAISE NOTICE 'PASS - deshacer un alta sin confirmar no alarma a Seguridad TI ni deja rastro';

  -- 13.f.2b Y tambien se cancela el correo que el drenaje YA RECLAMO.
  --
  -- El drenaje corre cada 5 minutos y puede tomar el correo del alta mientras register-user
  -- todavia pelea con Graph. Esa fila queda en `sending`, que el filtro viejo
  -- (`IN ('pending','failed')`) no tocaba: el DELETE de notifications solo le ponia
  -- notification_id en NULL —la FK es ON DELETE SET NULL— y el drenaje le mandaba al ADM el aviso
  -- de un alta que se acababa de deshacer.
  PERFORM set_config('ems.account_rollback', '', true);
  DELETE FROM public.notifications;
  DELETE FROM public.notification_emails;

  INSERT INTO public.user_roles (user_id, role, role_key)
  VALUES (v_pending, 'staff', 'assistant');

  -- La fila de correo se arma A MANO, y hay que decir por que: HOY `auth.user.registered` tiene
  -- `email_enabled = false` en el seed, asi que notify_staff() no encola nada y este escenario no
  -- se puede producir por la via normal. Lo que se prueba es el CONTRATO de la funcion —cancelar
  -- todo lo que no haya salido— que no puede depender de una bandera de la matriz: D-44 dice
  -- explicitamente que el correo por tipo se enciende y se apaga desde ahi.
  INSERT INTO public.notification_emails
    (dedupe_key, notification_id, recipient_staff_id, to_email, type_key, payload, status, claimed_at)
  SELECT 'probe-' || n.notification_id::text, n.notification_id, n.recipient_staff_id,
         'adm@ruizmier.com', 'auth.user.registered', n.payload, 'sending', now()
    FROM public.notifications n
   WHERE n.type_key = 'auth.user.registered'
     AND n.payload->>'user_id' = v_pending::text;

  SELECT COUNT(*) INTO v_n FROM public.notification_emails WHERE status = 'sending';
  IF v_n < 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el fixture no dejo ningun correo reclamado: la asercion no prueba nada';
  END IF;

  v_res := public.rollback_unconfirmed_signup(v_pending);
  IF (v_res->>'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST FAIL - el rollback se nego: %', v_res;
  END IF;

  SELECT COUNT(*) INTO v_n FROM public.notification_emails
   WHERE type_key = 'auth.user.registered';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el correo reclamado sobrevivio al rollback (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el rollback cancela tambien el correo que el drenaje ya habia reclamado';

  -- Un correo YA ENVIADO no se toca: es el registro de un hecho.
  PERFORM set_config('ems.account_rollback', '', true);
  DELETE FROM public.notifications;
  DELETE FROM public.notification_emails;
  INSERT INTO public.user_roles (user_id, role, role_key)
  VALUES (v_pending, 'staff', 'assistant');
  INSERT INTO public.notification_emails
    (dedupe_key, notification_id, recipient_staff_id, to_email, type_key, payload, status, sent_at)
  SELECT 'probe-sent-' || n.notification_id::text, n.notification_id, n.recipient_staff_id,
         'adm@ruizmier.com', 'auth.user.registered', n.payload, 'sent', now()
    FROM public.notifications n
   WHERE n.type_key = 'auth.user.registered'
     AND n.payload->>'user_id' = v_pending::text;

  v_res := public.rollback_unconfirmed_signup(v_pending);
  SELECT COUNT(*) INTO v_n FROM public.notification_emails
   WHERE type_key = 'auth.user.registered' AND status = 'sent';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el rollback borro un correo que ya habia salido (quedaron %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - un correo ya enviado sobrevive al rollback: borrarlo esconderia un hecho';

  DELETE FROM public.notification_emails;
  DELETE FROM public.notifications;

  -- 13.f.3 La guarda: una cuenta YA CONFIRMADA no se toca. Hoy la RPC la llama un solo sitio y
  -- con una cuenta recien creada, pero el costo de equivocarse es sacarle el acceso a alguien
  -- que lo estaba usando, asi que la condicion se verifica en la funcion.
  IF to_regclass('auth.users') IS NOT NULL THEN
    DELETE FROM public.notifications;
    INSERT INTO public.user_roles (user_id, role, role_key)
    VALUES (v_newuser, 'staff', 'assistant')
    ON CONFLICT DO NOTHING;

    -- v_newuser se creo en 13.d con email_confirmed_at = now().
    v_res := public.rollback_unconfirmed_signup(v_newuser);
    IF (v_res->>'ok')::boolean IS NOT FALSE OR v_res->>'reason' <> 'ACCOUNT_CONFIRMED' THEN
      RAISE EXCEPTION 'TEST FAIL - el rollback acepto una cuenta ya confirmada: %', v_res;
    END IF;
    SELECT COUNT(*) INTO v_n FROM public.user_roles WHERE user_id = v_newuser;
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'TEST FAIL - el rollback borro el rol de una cuenta confirmada';
    END IF;
    RAISE NOTICE 'PASS - el rollback se niega sobre una cuenta ya confirmada';

    -- Se limpia el fixture sin dejar el aviso de baja dando vueltas en el grupo siguiente.
    DELETE FROM public.user_roles WHERE user_id = v_newuser;
    DELETE FROM public.notifications;
  END IF;

  -- 13.f.4 EL CAMINO REAL DE UNA BAJA, que es el que 13.f NO ejerce.
  --
  -- 13.f borra la fila de `user_roles` a mano y por eso pasa. La baja de verdad no la borra:
  -- `manage-auth-user` llama a deleteUser() y la fila se va por el CASCADE de
  -- `user_roles.user_id -> auth.users`. El trigger corre entonces DENTRO del cascade, con la
  -- fila padre ya borrada, y `SELECT u.email FROM auth.users` no devuelve nada. El correo es el
  -- unico identificador que le queda al aviso —una cuenta con ficha de staff no se puede
  -- borrar— y el texto de la campana es 'Se elimino la cuenta {{email}}': a Seguridad TI le
  -- llegaba esa frase cortada, sin decir cual.
  --
  -- prepare_account_deletion() saca la fila ANTES, con auth.users todavia viva.
  IF to_regclass('auth.users') IS NOT NULL THEN
    -- OJO: 13.f.2 llamo a rollback_unconfirmed_signup(), que pone `ems.account_rollback` con
    -- set_config(..., true). Eso es transaction-local, y esta suite entera es UNA transaccion,
    -- asi que el marcador sigue puesto y silencia toda baja posterior. En produccion no pasa
    -- —cada llamada por PostgREST es su propia transaccion— pero aca hay que bajarlo a mano o
    -- este grupo prueba el silencio en vez del aviso.
    PERFORM set_config('ems.account_rollback', '', true);

    DELETE FROM public.notifications;
    -- v_pending ya tiene su fila en auth.users (13.f.2) y se quedo sin rol; se le repone.
    INSERT INTO public.user_roles (user_id, role, role_key)
    VALUES (v_pending, 'staff', 'assistant');
    DELETE FROM public.notifications;  -- el aviso de alta que acaba de emitir el INSERT

    v_res := public.prepare_account_deletion(v_pending);
    IF (v_res->>'ok')::boolean IS NOT TRUE OR (v_res->>'con_correo')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'TEST FAIL - prepare_account_deletion no marco la baja: %', v_res;
    END IF;
    IF (v_res->>'existe_auth')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'TEST FAIL - existe_auth no reporto la cuenta viva: %', v_res;
    END IF;

    -- PREPARAR NO ANUNCIA NADA. Es lo que hace seguro el hueco entre esta llamada y deleteUser():
    -- si la edge function muere aca, no quedo ni una cuenta sin rol ni una alarma falsa.
    SELECT COUNT(*) INTO v_n FROM public.notifications WHERE type_key = 'auth.account.deleted';
    IF v_n <> 0 THEN
      RAISE EXCEPTION 'TEST FAIL - preparar la baja ya anuncio algo (hubo %)', v_n;
    END IF;
    SELECT COUNT(*) INTO v_n FROM public.user_roles WHERE user_id = v_pending;
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'TEST FAIL - preparar la baja borro el rol antes de tiempo';
    END IF;
    RAISE NOTICE 'PASS - preparar la baja no borra ni anuncia: no hay estado intermedio que reponer';

    -- Y AHORA el borrado de verdad. El aviso sale del CASCADE, y LA ASERCION QUE IMPORTA es que
    -- identifique la cuenta: el trigger corre con auth.users ya vacia y el correo lo saca de la
    -- marca que dejo prepare_account_deletion().
    DELETE FROM auth.users WHERE id = v_pending;

    SELECT COUNT(*) INTO v_n FROM public.notifications
     WHERE type_key = 'auth.account.deleted'
       AND recipient_staff_id = c_itsec
       AND payload->>'email' = 'notif-test-e@ruizmier.com';
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'TEST FAIL - el aviso de baja no salio con el correo de la cuenta (hubo %)', v_n;
    END IF;
    SELECT COUNT(*) INTO v_n FROM public.notifications WHERE type_key = 'auth.account.deleted';
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'TEST FAIL - el borrado duplico el aviso de baja (hubo %)', v_n;
    END IF;
    RAISE NOTICE 'PASS - el borrado real avisa a Seguridad TI UNA vez, con el correo de la cuenta';

    -- 13.f.5 La guarda: una cuenta con ficha de staff vinculada no se toca. `manage-auth-user`
    -- ya lo verifica antes de llamar, pero sacarle el rol a alguien que esta trabajando es
    -- exactamente lo que no puede pasar por un error de quien llama.
    DELETE FROM public.notifications;
    v_res := public.prepare_account_deletion('a9f00000-0000-4000-8000-00000000000b');  -- S_SENIOR
    IF (v_res->>'ok')::boolean IS NOT FALSE OR v_res->>'reason' <> 'LINKED_STAFF' THEN
      RAISE EXCEPTION 'TEST FAIL - se preparo la baja de una cuenta con ficha vinculada: %', v_res;
    END IF;
    SELECT COUNT(*) INTO v_n FROM public.user_roles
     WHERE user_id = 'a9f00000-0000-4000-8000-00000000000b';
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'TEST FAIL - la guarda se nego pero igual borro el rol';
    END IF;
    RAISE NOTICE 'PASS - preparar la baja se niega sobre una cuenta con ficha de staff';

    -- 13.f.6 UNA BAJA QUE NO SE CONCRETA NO DEJA RASTRO.
    --
    -- Antes habia que DESHACERLA: prepare_account_deletion() borraba el rol y emitia el aviso, asi
    -- que un fallo de GoTrue dejaba una cuenta viva sin rol y una alarma falsa, y hacia falta
    -- abort_account_deletion() para revertir las dos cosas. Y solo funcionaba si deleteUser()
    -- DEVOLVIA error: una invocacion interrumpida no devuelve nada, y ese estado quedaba para
    -- siempre.
    --
    -- Desde que preparar solo marca, no hay nada que deshacer. Esto lo verifica.
    DELETE FROM public.notifications;
    INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password,
                            email_confirmed_at, created_at, updated_at,
                            raw_app_meta_data, raw_user_meta_data)
    VALUES (v_abort, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            'notif-test-11@ruizmier.com', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb)
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.user_roles (user_id, role, role_key)
    VALUES (v_abort, 'staff', 'senior');
    DELETE FROM public.notifications;  -- el aviso de alta del INSERT

    v_res := public.prepare_account_deletion(v_abort);
    IF (v_res->>'ok')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'TEST FAIL - prepare_account_deletion se nego: %', v_res;
    END IF;

    -- GoTrue no pudo borrar la cuenta. No se llama a nada para "deshacer": se comprueba que no
    -- haya quedado nada roto, que es el punto entero del rediseno.
    SELECT COUNT(*) INTO v_n FROM public.user_roles
     WHERE user_id = v_abort AND role_key = 'senior';
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'TEST FAIL - la cuenta perdio su rol por un borrado que no ocurrio (hubo %)', v_n;
    END IF;

    SELECT COUNT(*) INTO v_n FROM public.notifications WHERE type_key = 'auth.account.deleted';
    IF v_n <> 0 THEN
      RAISE EXCEPTION 'TEST FAIL - quedo anunciada a Seguridad TI una baja que no ocurrio (hubo %)', v_n;
    END IF;
    RAISE NOTICE 'PASS - un borrado que falla no deja ni cuenta sin rol ni alarma falsa';

    -- La marca se limpia, para que una direccion vieja no espere a un borrado futuro.
    v_res := public.clear_account_deletion_mark(v_abort);
    IF (v_res->>'ok')::boolean IS NOT TRUE OR (v_res->>'limpiadas')::integer <> 1 THEN
      RAISE EXCEPTION 'TEST FAIL - no se limpio la marca de baja: %', v_res;
    END IF;
    SELECT COUNT(*) INTO v_n FROM public.user_roles
     WHERE user_id = v_abort AND deletion_email IS NOT NULL;
    IF v_n <> 0 THEN
      RAISE EXCEPTION 'TEST FAIL - la marca sobrevivio a la limpieza';
    END IF;
    RAISE NOTICE 'PASS - limpiar la marca es idempotente y no toca el rol';

    -- 13.f.7 Sin marca, el aviso sale igual pero sin identificar la cuenta. Es el caso del
    -- borrado hecho POR FUERA de manage-auth-user (Studio, la API de GoTrue): nadie llamo a
    -- prepare_account_deletion(), asi que el trigger corre en el CASCADE sin nada que leer. Se
    -- afirma explicitamente porque es una PERDIDA conocida y aceptada, no un descuido: es
    -- exactamente como se comportaba antes de todo esto.
    DELETE FROM public.notifications;
    DELETE FROM auth.users WHERE id = v_abort;

    SELECT COUNT(*) INTO v_n FROM public.notifications
     WHERE type_key = 'auth.account.deleted'
       AND recipient_staff_id = c_itsec
       AND COALESCE(payload->>'email', '') = '';
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'TEST FAIL - un borrado sin preparar no aviso, o aviso de mas (hubo %)', v_n;
    END IF;
    SELECT COUNT(*) INTO v_n FROM public.user_roles WHERE user_id = v_abort;
    IF v_n <> 0 THEN
      RAISE EXCEPTION 'TEST FAIL - el CASCADE no se llevo la fila de user_roles';
    END IF;
    RAISE NOTICE 'PASS - un borrado por fuera del flujo avisa igual, aunque sin el correo';

    -- El marcador vuelve a bajarse: es transaction-local y la suite es una sola transaccion.
    PERFORM set_config('ems.account_rollback', '', true);
    DELETE FROM public.notifications;
  END IF;

  -- 13.g Competencias: dos tipos distintos (D-03), solo al afectado.
  DELETE FROM public.notifications;
  INSERT INTO public.staff_skills (staff_id, skill_id, proficiency_level)
  VALUES (c_own, c_skill, 'Intermediate');

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'staff.competency.assigned' AND recipient_staff_id = c_own
     AND payload->>'skill_name' = 'NOTIF Competencia'
     AND payload->>'proficiency_level' = 'Intermediate';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el alta de competencia no llego con nombre y nivel (hubo %)', v_n;
  END IF;

  -- Subir el nivel de una competencia que ya tenia NO avisa.
  SELECT COUNT(*) INTO v_prev FROM public.notifications;
  UPDATE public.staff_skills SET proficiency_level = 'Advanced'
   WHERE staff_id = c_own AND skill_id = c_skill;
  SELECT COUNT(*) INTO v_n FROM public.notifications;
  IF v_n <> v_prev THEN
    RAISE EXCEPTION 'TEST FAIL - reevaluar el nivel notifico (% -> %)', v_prev, v_n;
  END IF;

  DELETE FROM public.staff_skills WHERE staff_id = c_own AND skill_id = c_skill;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'staff.competency.removed' AND recipient_staff_id = c_own;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la baja de competencia no aviso (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key LIKE 'staff.competency.%' AND recipient_staff_id <> c_own;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - una competencia ajena le llego a alguien mas (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - competencia: alta y baja son tipos distintos, y solo del afectado';

END $$;

-- -- Grupo 14 -- FASE 3.f: modulo Clientes -------------------------------------
-- Las tres cosas que fija este grupo:
--   1. el alta le llega al Senior Partner Y al creador, porque `asignados` esta vacio el dia
--      del alta: el cliente todavia no tiene encargos (D-37);
--   2. "asignado a un cliente" se resuelve dando la vuelta por sus encargos;
--   3. la inactivacion NO cuenta ademas como edicion, aunque las dos sean el mismo UPDATE.
DO $$
DECLARE
  v_cli  uuid := 'c9f00000-0000-4000-8000-000000000002';
  v_eng  uuid := 'e9f00000-0000-4000-8000-000000000008';
  v_n    int;
  v_prev int;
  c_spart constant uuid := '59f00000-0000-4000-8000-00000000000f';  -- S_SPART (senior_partner)
  c_mgr   constant uuid := '59f00000-0000-4000-8000-000000000002';  -- S_MGR
  c_part  constant uuid := '59f00000-0000-4000-8000-000000000004';  -- S_PARTNER
BEGIN
  -- Este grupo corre CON sesion, y no sin ella como los demas: `created_by_staff_id` no la
  -- escribe el INSERT sino el trigger `set_client_created_by`, que la saca de
  -- get_my_staff_id(). Sin sesion la columna queda NULL y el aviso al creador —que es el
  -- punto de D-37— no tendria a quien ir.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');  -- S_MGR
  DELETE FROM public.notifications;

  -- 14.a Alta: Senior Partner (global) + el creador (D-37). El Gerente lo recibe por CREADOR,
  -- no por asignado: el cliente todavia no tiene ningun encargo suyo.
  INSERT INTO public.clients (client_id, client_legal_name, tax_id)
  VALUES (v_cli, 'NOTIF Cliente Dos', 'NOTIF-9F02');

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'client.created' AND recipient_staff_id = c_spart;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el Senior Partner no recibio el alta de cliente (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'client.created' AND recipient_staff_id = c_mgr
     AND payload->>'unique_tax_id' = 'NOTIF-9F02';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el creador no recibio el alta de su propio cliente (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el alta llega al Senior Partner y al creador, aun sin encargos';

  -- 1028-211: el alta de un gerente nace pendiente de activacion. Se activa sin sesion (como lo haria
  -- Cobranzas/Contabilidad) para que la inactivacion de 14.d sea un cambio real.
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.clients SET is_active = true WHERE client_id = v_cli;
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');  -- S_MGR

  -- 14.b Edicion sin encargos: nadie esta asignado todavia, asi que no hay a quien avisar.
  DELETE FROM public.notifications;
  -- Cobranzas Fase 5: los contact_* salieron de `clients` (ahora viven en
  -- client_contacts). Este caso prueba el disparador de `client.updated`, no esa columna:
  -- se edita `address`, que sigue en la ficha.
  UPDATE public.clients SET address = 'Av. Siempre Viva 742' WHERE client_id = v_cli;

  SELECT COUNT(*) INTO v_n FROM public.notifications WHERE type_key = 'client.updated';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la edicion aviso sin que nadie tenga encargos del cliente (hubo %)', v_n;
  END IF;

  -- El encargo se crea SIN sesion: `enforce_engagement_profile_scope` exige que sociedad,
  -- practica y oficina del encargo coincidan con la ficha del creador, y este fixture no
  -- llena esas tres columnas. Es un guard de otro modulo, no lo que se prueba aca.
  PERFORM set_config('request.jwt.claims', '', true);

  -- Con un encargo del cliente, el Gerente pasa a estar asignado y SI recibe la edicion.
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  partner_id, manager_id, created_by_staff_id, fecha_cierre,
                                  society_id)
  VALUES (v_eng, v_cli, 'NOTIF Encargo Ocho', '9F08', c_part, c_mgr, c_mgr, '2026-12-31',
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

  DELETE FROM public.notifications;
  UPDATE public.clients SET address = 'Calle Nueva 100' WHERE client_id = v_cli;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'client.updated' AND recipient_staff_id = c_mgr;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente del cliente no recibio la edicion (hubo %)', v_n;
  END IF;
  -- Y el Socio no: la matriz da `client.updated` solo a los gerentes.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'client.updated' AND recipient_staff_id = c_part;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el Socio recibio una edicion que la matriz no le da';
  END IF;
  RAISE NOTICE 'PASS - la edicion llega a los gerentes del cliente, y solo con encargo de por medio';

  -- 14.c Un UPDATE que no cambia nada no avisa.
  SELECT COUNT(*) INTO v_prev FROM public.notifications WHERE type_key = 'client.updated';
  UPDATE public.clients SET address = 'Calle Nueva 100' WHERE client_id = v_cli;
  SELECT COUNT(*) INTO v_n FROM public.notifications WHERE type_key = 'client.updated';
  IF v_n <> v_prev THEN
    RAISE EXCEPTION 'TEST FAIL - guardar sin cambiar nada conto como edicion (% -> %)', v_prev, v_n;
  END IF;
  RAISE NOTICE 'PASS - re-guardar la ficha sin tocar nada no es una edicion';

  -- 14.d Inactivacion: al Senior Partner y a los asignados, y NO cuenta como edicion.
  DELETE FROM public.notifications;
  UPDATE public.clients SET is_active = false WHERE client_id = v_cli;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'client.deactivated' AND recipient_staff_id IN (c_spart, c_part, c_mgr);
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - la inactivacion no llego a Senior Partner, Socio y Gerente (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications WHERE type_key = 'client.updated';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la inactivacion conto ademas como edicion (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - la inactivacion avisa a mas gente y no duplica con la edicion';

  -- 14.e El porton: un rol fuera de la matriz no recibe nada del modulo.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key LIKE 'client.%'
     AND recipient_staff_id = '59f00000-0000-4000-8000-000000000003';  -- accounting_manager
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - Contabilidad recibio eventos del modulo Clientes (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - los eventos de Clientes respetan la matriz';

END $$;

-- -- Grupo 15 -- FASES 3.g y 3.h: Hojas de Trabajo y cobertura del Scheduler ---
-- Los dos modulos que cierran el catalogo, y los dos con una particularidad:
--   * la hoja de trabajo tiene disparador pero el producto todavia no lo dispara (D-38):
--     aca se ejercita la transicion a mano, que es la unica forma de probarlo hoy;
--   * el gap de cobertura es la resta entre lo que la OT aprobada pidio y el staffing
--     vigente, con TRES alcances distintos segun el rol (D-40).
--
-- O5 (punto 2 de notif, 07/12/2026, R4-R6): el contador cuenta OT con posiciones sin cubrir (no posiciones) y cada
-- item lleva las que le faltan a SU OT; lo ven solo quienes asignan personal (el alcance lo decide el cargo,
-- partner_id / manager_id). `pg_temp.cov(agg)` devuelve 'OT/posiciones de la primera OT' ('-' sin items).
-- work_orders tiene UNIQUE(engagement_id): hoy no existe un encargo con dos OT aprobadas, asi que el reparto
-- acumulado entre varias OT no se puede ejercitar aqui.
CREATE FUNCTION pg_temp.cov(p_agg jsonb) RETURNS text LANGUAGE sql AS $$
  SELECT COALESCE(p_agg->'scheduler.coverage_gap'->>'count', 'null') || '/' ||
         COALESCE(p_agg->'scheduler.coverage_gap'->'items'->0->>'count', '-')
$$;

DO $$
DECLARE
  v_eng   uuid := 'e9f00000-0000-4000-8000-000000000009';
  v_wo    uuid;
  v_ws    uuid := 'a7f00000-0000-4000-8000-000000000001';
  v_cat   uuid := 'c9f00000-0000-4000-8000-0000000000c1';
  v_asg   uuid;
  v_n     int;
  v_agg   jsonb;
  c_part  constant uuid := '59f00000-0000-4000-8000-000000000004';  -- S_PARTNER (socio)
  c_mgr   constant uuid := '59f00000-0000-4000-8000-000000000002';  -- S_MGR
  c_sen   constant uuid := '59f00000-0000-4000-8000-00000000000b';  -- S_SENIOR (SQR del encargo)
  c_adm   constant uuid := '59f00000-0000-4000-8000-000000000006';  -- ADM (alcance firm)
  c_acct  constant uuid := '59f00000-0000-4000-8000-000000000003';  -- fuera de la matriz
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM public.notifications;

  -- Encargo propio con Socio, Gerente y SQR: los tres alcances del contador se juegan sobre
  -- los cargos del encargo.
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  partner_id, manager_id, sqr_id, created_by_staff_id,
                                  fecha_cierre, society_id)
  VALUES (v_eng, 'c9f00000-0000-4000-8000-000000000001', 'NOTIF Encargo Nueve', '9F09',
          c_part, c_mgr, c_sen, c_mgr, '2026-12-31',
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

  -- 15.a Hoja de trabajo: la transicion draft -> approved avisa a la conduccion (D-38).
  INSERT INTO public.activity_worksheets (id, engagement_id, status, created_by_staff_id)
  VALUES (v_ws, v_eng, 'draft', c_mgr);

  DELETE FROM public.notifications;
  UPDATE public.activity_worksheets SET status = 'approved' WHERE id = v_ws;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'worksheet.sent_to_quality' AND recipient_staff_id IN (c_part, c_sen)
     AND payload->>'engagement_code' = '9F09';
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - la hoja enviada a calidad no llego al Socio y al SQR (hubo %)', v_n;
  END IF;
  -- El Gerente NO: la matriz da esta fila a los cinco roles que pueden ocupar la funcion SQR,
  -- y el Gerente no es uno de ellos.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'worksheet.sent_to_quality' AND recipient_staff_id IN (c_mgr, c_acct);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la hoja aviso a un rol que la matriz no incluye (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - la hoja enviada a calidad avisa a quien la revisa, y a nadie mas';

  -- Volver a guardar la hoja ya aprobada no vuelve a avisar.
  UPDATE public.activity_worksheets SET notes = 'revisada' WHERE id = v_ws;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'worksheet.sent_to_quality';
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - editar la hoja ya aprobada volvio a avisar (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - solo la transicion a approved avisa, no cada guardado';

  -- 15.b Cobertura: la OT aprobada pide 3 de una categoria y no hay nadie asignado (D-40).
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES (v_eng, 'BOB', 'High', 'Approved')
  RETURNING wo_id INTO v_wo;

  INSERT INTO public.wo_staffing_requirements (wo_id, category_id, staff_count)
  VALUES (v_wo, v_cat, 3);

  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');  -- S_MGR (assigned)
  v_agg := public.get_my_notification_aggregates();
  IF pg_temp.cov(v_agg) <> '1/3' THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente ve % (OT/posiciones), se esperaba 1/3', pg_temp.cov(v_agg);
  END IF;
  RAISE NOTICE 'PASS - sin nadie asignado, la OT cuenta 1 y le faltan todas las posiciones que pidio';

  -- Con una persona asignada a esa categoria, el gap baja a 2.
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.engagement_assignments (engagement_id, staff_id, category_id,
                                             start_date, end_date, status)
  VALUES (v_eng, '59f00000-0000-4000-8000-000000000001', v_cat,
          CURRENT_DATE, CURRENT_DATE + 30, 'CONFIRMED')
  RETURNING assignment_id INTO v_asg;

  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');
  v_agg := public.get_my_notification_aggregates();
  IF pg_temp.cov(v_agg) <> '1/2' THEN
    RAISE EXCEPTION 'TEST FAIL - con una persona asignada el gap quedo en % (OT/posiciones), se esperaba 1/2',
      pg_temp.cov(v_agg);
  END IF;

  -- Y el COT viaja en `items` para pintarse como chip `codigo · N` (alcance `assigned`), con la OT y el encargo.
  IF (v_agg->'scheduler.coverage_gap'->'items'->0->>'wo_id') <> v_wo::text
     OR (v_agg->'scheduler.coverage_gap'->'items'->0->>'engagement_id') <> v_eng::text THEN
    RAISE EXCEPTION 'TEST FAIL - el item de cobertura no trae la OT y el encargo';
  END IF;
  IF (v_agg->'scheduler.coverage_gap'->'items'->0->>'engagement_code') <> '9F09' THEN
    RAISE EXCEPTION 'TEST FAIL - el contador no devolvio el COT del encargo con gap';
  END IF;
  RAISE NOTICE 'PASS - cada persona asignada baja el gap, y el COT viaja como chip';

  -- Una asignacion dada de baja NO cubre: el gap vuelve a 3.
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.engagement_assignments SET deleted_at = now() WHERE assignment_id = v_asg;

  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');
  v_agg := public.get_my_notification_aggregates();
  IF pg_temp.cov(v_agg) <> '1/3' THEN
    RAISE EXCEPTION 'TEST FAIL - una asignacion borrada siguio cubriendo (OT/posiciones %)', pg_temp.cov(v_agg);
  END IF;
  RAISE NOTICE 'PASS - el staffing borrado deja de cubrir la posicion';

  -- 15.b.2 Y una asignacion VENCIDA tampoco cubre, aunque no tenga ninguna marca.
  --
  -- Es la tercera forma de dejar de cubrir y la unica que no deja rastro: nadie escribe
  -- 'COMPLETED', asi que al pasar su end_date la fila se queda en CONFIRMED con deleted_at NULL
  -- para siempre. El contador la sumaba como cobertura y decia "0 gaps" sobre un encargo VIVO
  -- cuyo equipo ya se habia ido — justo al reves de lo que muestra el Scheduler, que si filtra
  -- por fechas.
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.engagement_assignments
     SET deleted_at = NULL,
         start_date = (now() AT TIME ZONE 'America/La_Paz')::date - 60,
         end_date   = (now() AT TIME ZONE 'America/La_Paz')::date - 1
   WHERE assignment_id = v_asg;

  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');
  v_agg := public.get_my_notification_aggregates();
  IF pg_temp.cov(v_agg) <> '1/3' THEN
    RAISE EXCEPTION 'TEST FAIL - una asignacion vencida siguio cubriendo (OT/posiciones %)', pg_temp.cov(v_agg);
  END IF;
  RAISE NOTICE 'PASS - la asignacion vencida deja de cubrir, aunque no tenga marca de estado';

  -- Pero la que arranca EN EL FUTURO si cubre: la posicion esta comprometida. Excluirla
  -- convertiria cada encargo por empezar en un gap completo aunque el equipo ya este armado.
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.engagement_assignments
     SET start_date = (now() AT TIME ZONE 'America/La_Paz')::date + 30,
         end_date   = (now() AT TIME ZONE 'America/La_Paz')::date + 60
   WHERE assignment_id = v_asg;

  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');
  v_agg := public.get_my_notification_aggregates();
  IF pg_temp.cov(v_agg) <> '1/2' THEN
    RAISE EXCEPTION 'TEST FAIL - el staffing planificado a futuro no conto como cobertura (OT/posiciones %)',
      pg_temp.cov(v_agg);
  END IF;
  RAISE NOTICE 'PASS - el staffing planificado a futuro si cubre la posicion';

  -- Se devuelve al estado que espera 15.c: borrada.
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.engagement_assignments SET deleted_at = now() WHERE assignment_id = v_asg;

  -- 15.c Los tres alcances. El ADM lo tiene por `firm` y ve el mismo gap sin estar asignado.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000006');  -- ADM
  v_agg := public.get_my_notification_aggregates();
  IF (v_agg->'scheduler.coverage_gap'->>'count')::int < 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el ADM no ve las OT sin cubrir de un encargo ajeno (alcance firm)';
  END IF;
  -- En `firm` TAMBIEN viajan los items (08/12/2026, prueba manual: el admin quiere ver cuales OT estan sin cubrir). El tope de
  -- chips lo pone la pantalla (5 + "+N"), no el RPC.
  IF jsonb_array_length(v_agg->'scheduler.coverage_gap'->'items') <> (v_agg->'scheduler.coverage_gap'->>'count')::int THEN
    RAISE EXCEPTION 'TEST FAIL - el alcance firm debe traer un item por OT sin cubrir: %', v_agg->'scheduler.coverage_gap';
  END IF;
  RAISE NOTICE 'PASS - `firm` ve toda la firma, con un item por OT';

  -- Y el porton sigue mandando: Contabilidad no tiene el contador en la matriz.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000003');  -- accounting_manager
  v_agg := public.get_my_notification_aggregates();
  IF v_agg ? 'scheduler.coverage_gap' THEN
    RAISE EXCEPTION 'TEST FAIL - el contador de cobertura llego a un rol fuera de la matriz';
  END IF;
  RAISE NOTICE 'PASS - el contador de cobertura esta gateado por la matriz';

  -- 15.c.2 O5 (R6): lo ven quienes asignan personal, por CARGO. El SQR y el Encargado/Senior del encargo ya no.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-00000000000b');  -- S_SENIOR (SQR del encargo, rol senior)
  v_agg := public.get_my_notification_aggregates();
  IF v_agg ? 'scheduler.coverage_gap' THEN
    RAISE EXCEPTION 'TEST FAIL - el SQR/senior del encargo sigue viendo la cobertura (O5)';
  END IF;
  IF EXISTS (SELECT 1 FROM public.notification_role_types
              WHERE type_key = 'scheduler.coverage_gap' AND role_key IN ('sqr', 'senior')) THEN
    RAISE EXCEPTION 'TEST FAIL - sqr/senior siguen en la matriz de cobertura (O5)';
  END IF;
  -- Matriz final de R6: admin y senior_partner firm; partner, director, manager, ita_manager, tax_manager assigned.
  IF (SELECT string_agg(role_key || ':' || scope_key, ',' ORDER BY role_key) FROM public.notification_role_types
       WHERE type_key = 'scheduler.coverage_gap')
     IS DISTINCT FROM 'admin:firm,director:assigned,ita_manager:assigned,manager:assigned,partner:assigned,senior_partner:firm,tax_manager:assigned' THEN
    RAISE EXCEPTION 'TEST FAIL - la matriz de cobertura no es la de R6: %',
      (SELECT string_agg(role_key || ':' || scope_key, ',' ORDER BY role_key) FROM public.notification_role_types
        WHERE type_key = 'scheduler.coverage_gap');
  END IF;

  -- El Socio (partner) lo ve solo por los encargos donde es partner_id (el alcance ya no es la sociedad).
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000004');  -- S_PARTNER (partner_id de 9F09)
  v_agg := public.get_my_notification_aggregates();
  IF pg_temp.cov(v_agg) <> '1/3' THEN
    RAISE EXCEPTION 'TEST FAIL - el Socio del encargo ve % (OT/posiciones), se esperaba 1/3', pg_temp.cov(v_agg);
  END IF;
  -- Un manager que NO es socio ni gerente del encargo no lo ve (aunque sea del mismo staff/sociedad).
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.engagements SET partner_id = c_mgr, manager_id = c_part WHERE engagement_id = v_eng;
  UPDATE public.engagements SET partner_id = c_part, manager_id = c_mgr WHERE engagement_id = v_eng;
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000001');  -- S_ASSIST: no esta en la matriz
  v_agg := public.get_my_notification_aggregates();
  IF v_agg ? 'scheduler.coverage_gap' THEN
    RAISE EXCEPTION 'TEST FAIL - un rol fuera de la matriz ve la cobertura';
  END IF;
  RAISE NOTICE 'PASS - la cobertura la ven socio y gerente del encargo (y el admin con el numero); SQR y senior ya no';

  -- 15.c.3 Un gerente especialista (tax_manager) que es manager_id de OTRO encargo ve el suyo y no el ajeno (R6).
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  partner_id, manager_id, created_by_staff_id, fecha_cierre, society_id)
  VALUES ('e9f00000-0000-4000-8000-0000000000f9', 'c9f00000-0000-4000-8000-000000000001', 'NOTIF Encargo Cobertura TAX', '9F99',
          c_part, '59f00000-0000-4000-8000-0000000000c2', c_mgr, '2026-12-31',
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1));
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES ('e9f00000-0000-4000-8000-0000000000f9', 'BOB', 'High', 'Approved') RETURNING wo_id INTO v_wo;
  INSERT INTO public.wo_staffing_requirements (wo_id, category_id, staff_count) VALUES (v_wo, v_cat, 5);
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-0000000000c2');  -- tax_manager, manager_id de 9F99
  v_agg := public.get_my_notification_aggregates();
  IF pg_temp.cov(v_agg) <> '1/5' OR (v_agg->'scheduler.coverage_gap'->'items'->0->>'engagement_code') <> '9F99' THEN
    RAISE EXCEPTION 'TEST FAIL - el tax_manager no ve su encargo con 5 posiciones por cubrir: %', pg_temp.cov(v_agg);
  END IF;
  -- Con el cupo cubierto, la OT deja de aparecer (count 0, sin items).
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.engagement_assignments (engagement_id, staff_id, category_id, start_date, end_date, status)
  SELECT 'e9f00000-0000-4000-8000-0000000000f9', s.staff_id, v_cat, CURRENT_DATE, CURRENT_DATE + 30, 'CONFIRMED'
    FROM (SELECT staff_id FROM public.staff WHERE first_name = 'NOTIF' ORDER BY staff_id LIMIT 5) s;
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-0000000000c2');
  v_agg := public.get_my_notification_aggregates();
  IF (v_agg->'scheduler.coverage_gap'->>'count')::int <> 0
     OR jsonb_array_length(v_agg->'scheduler.coverage_gap'->'items') <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - una OT completamente cubierta sigue apareciendo: %', v_agg->'scheduler.coverage_gap';
  END IF;
  RAISE NOTICE 'PASS - el gerente especialista ve su encargo por el cargo; una OT cubierta no aparece';
  -- Se limpia el encargo extra para no afectar al resto del grupo (el ADM y el finalizado de 15.d).
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM public.engagement_assignments WHERE engagement_id = 'e9f00000-0000-4000-8000-0000000000f9';
  DELETE FROM public.work_orders WHERE engagement_id = 'e9f00000-0000-4000-8000-0000000000f9';
  DELETE FROM public.engagements WHERE engagement_id = 'e9f00000-0000-4000-8000-0000000000f9';

  -- 15.d Un encargo finalizado deja de reclamar cobertura.
  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.engagements SET engagement_state_override = 7 WHERE engagement_id = v_eng;

  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');
  v_agg := public.get_my_notification_aggregates();
  IF (v_agg->'scheduler.coverage_gap'->>'count')::int <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - un encargo finalizado sigue reclamando cobertura (gap %)',
      v_agg->'scheduler.coverage_gap'->>'count';
  END IF;
  RAISE NOTICE 'PASS - un encargo cerrado no reclama cobertura';

END $$;

-- -- Grupo 16 -- D-05: aviso previo a la fecha fin del encargo ------------------
-- El segundo cron del catalogo, y el mismo patron que el plazo de emergencia (D-09): UN tipo
-- con DOS disparos (7 dias y 1 dia), distinguidos por `days_left`, e idempotente por
-- destinatario para que correrlo dos veces el mismo dia no duplique.
DO $$
DECLARE
  v_eng  uuid := 'e9f00000-0000-4000-8000-00000000000a';
  v_n    int;
  v_sent int;
  c_part constant uuid := '59f00000-0000-4000-8000-000000000004';  -- S_PARTNER
  c_mgr  constant uuid := '59f00000-0000-4000-8000-000000000002';  -- S_MGR
  c_adm  constant uuid := '59f00000-0000-4000-8000-000000000006';  -- ADM (alcance firm)
  c_stf  constant uuid := '59f00000-0000-4000-8000-000000000001';  -- S_ASSIST (staffing)
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  partner_id, manager_id, created_by_staff_id, fecha_cierre,
                                  society_id, end_date)
  VALUES (v_eng, 'c9f00000-0000-4000-8000-000000000001', 'NOTIF Encargo Diez', '9F10',
          c_part, c_mgr, c_mgr, '2026-12-31',
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1),
          (now() AT TIME ZONE 'America/La_Paz')::date + 7);

  -- El staffing del encargo NO recibe este aviso (a diferencia de `finalized`): un asistente
  -- no decide una prorroga.
  INSERT INTO public.engagement_assignments (engagement_id, staff_id, category_id,
                                             start_date, end_date, status)
  VALUES (v_eng, c_stf, 'c9f00000-0000-4000-8000-0000000000c1',
          CURRENT_DATE, CURRENT_DATE + 30, 'CONFIRMED');

  DELETE FROM public.notifications;

  -- 16.a A 7 dias: conduccion + ADM, con days_left en el payload.
  v_sent := public.notif_engagement_daily_scheduled();

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.ending_soon'
     AND recipient_staff_id IN (c_part, c_mgr, c_adm)
     AND payload->>'days_left' = '7'
     AND payload->>'engagement_code' = '9F10';
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - el aviso a 7 dias no llego a Socio, Gerente y ADM (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.ending_soon' AND recipient_staff_id = c_stf;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el aviso previo bajo al staffing, que no decide prorrogas';
  END IF;
  RAISE NOTICE 'PASS - a 7 dias avisa a la conduccion y al ADM, no al staffing';

  -- Correrlo otra vez el mismo dia no duplica.
  PERFORM public.notif_engagement_daily_scheduled();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.ending_soon' AND payload->>'days_left' = '7';
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - el cron duplico el aviso de 7 dias (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - re-ejecutar el cron el mismo dia no duplica';

  -- 16.b A 1 dia: segundo disparo del MISMO tipo, con su propia redaccion.
  UPDATE public.engagements
     SET end_date = (now() AT TIME ZONE 'America/La_Paz')::date + 1
   WHERE engagement_id = v_eng;

  PERFORM public.notif_engagement_daily_scheduled();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.ending_soon'
     AND recipient_staff_id = c_mgr
     AND payload->>'days_left' = '1'
     AND payload->>'context' = 'last_day';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - falto el aviso del ultimo dia (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el ultimo dia es un segundo disparo del mismo tipo';

  -- 16.c A 3 dias no avisa: solo 7 y 1.
  DELETE FROM public.notifications;
  UPDATE public.engagements
     SET end_date = (now() AT TIME ZONE 'America/La_Paz')::date + 3
   WHERE engagement_id = v_eng;

  PERFORM public.notif_engagement_daily_scheduled();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.ending_soon';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - el cron aviso a 3 dias (hubo %)', v_n;
  END IF;

  -- Y un encargo ya finalizado tampoco, aunque su fecha caiga en la ventana.
  UPDATE public.engagements
     SET end_date = (now() AT TIME ZONE 'America/La_Paz')::date + 7,
         engagement_state_override = 7
   WHERE engagement_id = v_eng;

  PERFORM public.notif_engagement_daily_scheduled();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.ending_soon';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - un encargo finalizado recibio el aviso previo (hubo %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - solo 7 y 1 dia, y solo sobre encargos vivos';

END $$;

-- -- Grupo 18 -- El permiso del boton sale del CONTADOR; los hitos no se duplican ----
-- Dos hallazgos de revision (2026-09-16), los dos del mismo tipo: una regla escrita una vez
-- para todo un tipo, cuando el tipo reparte por fila.
--
--   18.a-18.b `approval.reminder.weekly` resume TRES colas que viven en pantallas distintas.
--             La RUTA ya salia del contador poblado (DESTINOS_POR_CONCEPTO); el PERMISO salia
--             del modulo y era siempre `timesheet.read`.
--   18.c      El solicitante de fondos puede ser tambien el gerente de la OT, y cada hito lo
--             notificaba dos veces.
DO $$
DECLARE
  c_assist constant uuid := '59f00000-0000-4000-8000-000000000001';  -- S_ASSIST
  c_mgr    constant uuid := '59f00000-0000-4000-8000-000000000002';  -- S_MGR
  c_hr     constant uuid := '59f00000-0000-4000-8000-00000000000a';  -- S_HR (hr_manager)
  c_acct   constant uuid := '59f00000-0000-4000-8000-000000000003';  -- S_ACCT
  c_risk   constant uuid := '59f00000-0000-4000-8000-000000000005';  -- S_RISK
  c_cli    constant uuid := 'c9f00000-0000-4000-8000-00000000000b';  -- cliente propio de 18.d
  v_fr     uuid := 'f9f00000-0000-4000-8000-000000000008';
  v_wo     uuid;
  v_n      int;
  v_perm   text;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);

  -- 18.a notif_permiso_de_ruta elige por contador, en el MISMO orden de prioridad que
  --      DESTINOS_POR_CONCEPTO (capacitacion, encargos, lineas). Si los dos ordenes divergen,
  --      el correo gatea por una pantalla y linkea a otra.
  v_perm := public.notif_permiso_de_ruta('approval.reminder.weekly', 'timesheet_approval',
              '{"lineas": null, "capacitacion": {"count": 3}, "encargos": null}'::jsonb);
  IF v_perm IS DISTINCT FROM 'timesheet_approval.read' THEN
    RAISE EXCEPTION 'TEST FAIL - con solo capacitacion el permiso fue %, se esperaba timesheet_approval.read', v_perm;
  END IF;

  v_perm := public.notif_permiso_de_ruta('approval.reminder.weekly', 'timesheet_approval',
              '{"lineas": null, "capacitacion": null, "encargos": {"count": 2}}'::jsonb);
  IF v_perm IS DISTINCT FROM 'engagement.read' THEN
    RAISE EXCEPTION 'TEST FAIL - con solo encargos el permiso fue %, se esperaba engagement.read', v_perm;
  END IF;

  v_perm := public.notif_permiso_de_ruta('approval.reminder.weekly', 'timesheet_approval',
              '{"lineas": {"count": 1}, "capacitacion": null, "encargos": null}'::jsonb);
  IF v_perm IS DISTINCT FROM 'timesheet.read' THEN
    RAISE EXCEPTION 'TEST FAIL - con solo lineas el permiso fue %, se esperaba timesheet.read', v_perm;
  END IF;

  -- Prioridad: con dos contadores poblados manda el primero de la lista, igual que la ruta.
  v_perm := public.notif_permiso_de_ruta('approval.reminder.weekly', 'timesheet_approval',
              '{"lineas": {"count": 9}, "capacitacion": {"count": 1}, "encargos": null}'::jsonb);
  IF v_perm IS DISTINCT FROM 'timesheet_approval.read' THEN
    RAISE EXCEPTION 'TEST FAIL - con capacitacion Y lineas gano %, se esperaba la prioridad de capacitacion', v_perm;
  END IF;

  -- Un contador en CERO no es un contador poblado: el emisor saltea esos buckets al armar el
  -- texto, y el destino tiene que saltearlos igual.
  v_perm := public.notif_permiso_de_ruta('approval.reminder.weekly', 'timesheet_approval',
              '{"lineas": {"count": 2}, "capacitacion": {"count": 0}, "encargos": null}'::jsonb);
  IF v_perm IS DISTINCT FROM 'timesheet.read' THEN
    RAISE EXCEPTION 'TEST FAIL - un bucket en cero decidio el permiso (fue %)', v_perm;
  END IF;

  -- Sin ningun contador: cae al destino fijo de RUTAS_RECORDATORIO, /timesheet/approvals.
  v_perm := public.notif_permiso_de_ruta('approval.reminder.weekly', 'timesheet_approval',
              '{}'::jsonb);
  IF v_perm IS DISTINCT FROM 'timesheet_approval.read' THEN
    RAISE EXCEPTION 'TEST FAIL - sin contadores el permiso fue %, se esperaba el del destino fijo', v_perm;
  END IF;
  RAISE NOTICE 'PASS - el permiso del recordatorio de aprobaciones sale del contador poblado';

  -- El resto del modulo NO cambia: los dos avisos de envio ajeno siguen pidiendo la bandeja,
  -- y un tipo cualquiera de `timesheet_approval` sigue cayendo al permiso del modulo.
  IF public.notif_permiso_de_ruta('timesheet.weekly_submitted', 'timesheet', '{}'::jsonb)
     IS DISTINCT FROM 'timesheet_approval.read' THEN
    RAISE EXCEPTION 'TEST FAIL - se perdio la excepcion de los avisos de envio ajeno';
  END IF;
  IF public.notif_permiso_de_ruta('approval.line_approved', 'timesheet_approval',
       '{}'::jsonb) IS DISTINCT FROM 'timesheet.read' THEN
    RAISE EXCEPTION 'TEST FAIL - un tipo del modulo dejo de caer al permiso del modulo';
  END IF;

  -- 18.b De punta a punta: el correo de hr_manager deja de salir sin boton.
  --
  -- `hr_manager` no tiene `timesheet.read` y por eso el gateo por modulo le marcaba `sin_ruta`
  -- SIEMPRE. Pero su unico bucket es capacitacion (la matriz no le da ni `lineas` ni
  -- `encargos`), que rutea a /timesheet/approvals, pantalla que SI puede abrir:
  -- `timesheet_approval.read` con alcance `assigned_engagements` desde 0817-180.
  --
  -- El tipo es delivery='email', asi que no hay fila de campana que mirar: la evidencia esta
  -- en notification_emails. Los fixtures del archivo no cargan `staff.email`, y sin correo
  -- notify_staff no encola nada.
  UPDATE public.staff SET email = 'notif-hr@ruizmier.com'     WHERE staff_id = c_hr;
  UPDATE public.staff SET email = 'notif-assist@ruizmier.com' WHERE staff_id = c_assist;

  -- notif (D-15): approval.reminder.weekly quedo dormido (sin concesiones y sin correo). El codigo del gateo
  -- por contador sigue vivo para cuando se reactive, asi que el recorrido de punta a punta lo reactiva solo
  -- aqui y lo devuelve al final de 18.b.
  UPDATE public.notification_types SET email_enabled = true WHERE type_key = 'approval.reminder.weekly';
  INSERT INTO public.notification_role_types (role_key, type_key, scope_key)
  SELECT r.role_key, 'approval.reminder.weekly', 'own'
    FROM (SELECT ur.role_key FROM public.user_roles ur
           WHERE ur.user_id IN (SELECT auth_user_id FROM public.staff WHERE staff_id IN (c_hr, c_assist))) r
  ON CONFLICT DO NOTHING;

  PERFORM public.notify_staff('approval.reminder.weekly', c_hr, NULL,
            '{"dedupe": "g18-hr", "total": 3, "lineas": null, "encargos": null,
              "capacitacion": {"count": 3}}'::jsonb);

  SELECT COUNT(*) INTO v_n FROM public.notification_emails
   WHERE dedupe_key = 'approval.reminder.weekly|' || c_hr::text || '|g18-hr';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el recordatorio de hr_manager no se encolo (hubo %)', v_n;
  END IF;
  IF (SELECT payload ? 'sin_ruta' FROM public.notification_emails
       WHERE dedupe_key = 'approval.reminder.weekly|' || c_hr::text || '|g18-hr') THEN
    RAISE EXCEPTION 'TEST FAIL - se apago el boton de hr_manager, que SI puede abrir /timesheet/approvals';
  END IF;
  RAISE NOTICE 'PASS - hr_manager conserva el boton del recordatorio de capacitacion';

  -- Y el porton NO se aflojo: el mismo bucket para un assistant, que tiene `timesheet.read`
  -- pero NO `timesheet_approval.read`, sigue saliendo sin boton.
  PERFORM public.notify_staff('approval.reminder.weekly', c_assist, NULL,
            '{"dedupe": "g18-as-capac", "total": 3, "lineas": null, "encargos": null,
              "capacitacion": {"count": 3}}'::jsonb);
  IF (SELECT payload->>'sin_ruta' FROM public.notification_emails
       WHERE dedupe_key = 'approval.reminder.weekly|' || c_assist::text || '|g18-as-capac')
     IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'TEST FAIL - un assistant conservo el boton a la bandeja de aprobaciones';
  END IF;

  -- Mismo destinatario, otro bucket: su propia hoja de tiempo, que si puede abrir.
  PERFORM public.notify_staff('approval.reminder.weekly', c_assist, NULL,
            '{"dedupe": "g18-as-lineas", "total": 1, "capacitacion": null, "encargos": null,
              "lineas": {"count": 1}}'::jsonb);
  IF (SELECT payload ? 'sin_ruta' FROM public.notification_emails
       WHERE dedupe_key = 'approval.reminder.weekly|' || c_assist::text || '|g18-as-lineas') THEN
    RAISE EXCEPTION 'TEST FAIL - se apago el boton a /timesheet, que el assistant SI puede abrir';
  END IF;
  RAISE NOTICE 'PASS - el mismo tipo enciende o apaga el boton segun el contador, para el mismo rol';

  DELETE FROM public.notification_emails WHERE dedupe_key LIKE 'approval.reminder.weekly|%|g18-%';
  UPDATE public.staff SET email = NULL WHERE staff_id IN (c_hr, c_assist);
  DELETE FROM public.notification_role_types WHERE type_key = 'approval.reminder.weekly';
  UPDATE public.notification_types SET email_enabled = false WHERE type_key = 'approval.reminder.weekly';

  -- 18.c Un GERENTE que pide fondos contra una OT de SU PROPIO encargo esta en las dos listas:
  --      es el solicitante y es el `manager_staff_id` que resuelve `fr_wo_set_manager()` desde
  --      `engagements.manager_id`. notify_staff no deduplica, asi que cada hito le llegaba dos
  --      veces (dos campanas y, por el notification_id distinto, dos correos).
  --
  --      Encargo propio: `work_orders` es UNIQUE por engagement_id y los grupos 5/7/9 ya
  --      gastaron los suyos.
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  manager_id, created_by_staff_id, fecha_cierre, society_id)
  VALUES ('e9f00000-0000-4000-8000-00000000000b', 'c9f00000-0000-4000-8000-000000000001',
          'NOTIF Encargo Once', '9F0B', c_mgr, c_mgr, '2026-12-31',
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES ('e9f00000-0000-4000-8000-00000000000b', 'BOB', 'High', 'Approved')
  RETURNING wo_id INTO v_wo;

  INSERT INTO public.fund_requests (fund_request_id, requester_staff_id,
                                    total_requested_amount, currency, status)
  VALUES (v_fr, c_mgr, 700, 'BOB', 'borrador');
  INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, allocated_amount)
  VALUES (v_fr, v_wo, 700);

  -- La premisa del hallazgo, verificada y no supuesta: el gerente de la OT ES el solicitante.
  SELECT COUNT(*) INTO v_n FROM public.fund_request_work_orders frw
    JOIN public.fund_requests fr ON fr.fund_request_id = frw.fund_request_id
   WHERE frw.fund_request_id = v_fr
     AND frw.manager_staff_id = fr.requester_staff_id;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el fixture no reproduce solicitante = gerente de la OT';
  END IF;

  UPDATE public.fund_requests SET status = 'pendiente_aprobacion' WHERE fund_request_id = v_fr;

  -- Las tres columnas de Contabilidad las gatea `fr_guard_accounting_cols`: hay que ponerse en
  -- la piel de Contabilidad, igual que en 5.c.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000003');  -- accounting_manager
  UPDATE public.fund_requests
     SET disbursed_at = now(), total_disbursed_amount = 700, status = 'fondos_entregados'
   WHERE fund_request_id = v_fr;
  UPDATE public.fund_requests SET settled_at = now(), status = 'en_liquidacion'
   WHERE fund_request_id = v_fr;
  UPDATE public.fund_requests SET closed_at = now(), status = 'cerrado'
   WHERE fund_request_id = v_fr;
  PERFORM set_config('request.jwt.claims', '', true);

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE entity_id = v_fr::text
     AND recipient_staff_id = c_mgr
     AND type_key IN ('fund.disbursement.done', 'fund.settlement.recorded',
                      'fund.request.closed');
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente-solicitante recibio % avisos de hito, se esperaban 3 (eran 6)', v_n;
  END IF;
  RAISE NOTICE 'PASS - solicitante y gerente en la misma persona recibe cada hito UNA vez';

  -- Y el UNION no se llevo puesto a nadie: con el solicitante SEPARADO del gerente, los dos
  -- siguen recibiendo el hito. Control sobre la misma OT, otra solicitud.
  INSERT INTO public.fund_requests (fund_request_id, requester_staff_id,
                                    total_requested_amount, currency, status)
  VALUES ('f9f00000-0000-4000-8000-000000000009', c_assist, 200, 'BOB', 'borrador');
  -- BUG 0923-202: mismo motivo que en el Grupo 5 -- el ASSISTANT solicitante tiene que estar asignado a ESTE encargo.
  INSERT INTO public.engagement_assignments (engagement_id, staff_id, category_id,
                                             start_date, end_date, status)
  SELECT 'e9f00000-0000-4000-8000-00000000000b',
         '59f00000-0000-4000-8000-000000000001',
         (SELECT category_id FROM public.categories ORDER BY category_name LIMIT 1),
         current_date - 1, current_date + 30, 'CONFIRMED';

  INSERT INTO public.fund_request_work_orders (fund_request_id, wo_id, allocated_amount)
  VALUES ('f9f00000-0000-4000-8000-000000000009', v_wo, 200);
  UPDATE public.fund_requests SET status = 'pendiente_aprobacion'
   WHERE fund_request_id = 'f9f00000-0000-4000-8000-000000000009';

  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000003');  -- accounting_manager
  UPDATE public.fund_requests
     SET disbursed_at = now(), total_disbursed_amount = 200, status = 'fondos_entregados'
   WHERE fund_request_id = 'f9f00000-0000-4000-8000-000000000009';
  PERFORM set_config('request.jwt.claims', '', true);

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE entity_id = 'f9f00000-0000-4000-8000-000000000009'
     AND type_key = 'fund.disbursement.done'
     AND recipient_staff_id IN (c_assist, c_mgr);
  -- D-36b: UN aviso (campana y correo) al solicitante; el gerente de la OT va en copia de constancia, sin campana.
  IF v_n <> 1 OR EXISTS (SELECT 1 FROM public.notifications
                          WHERE entity_id = 'f9f00000-0000-4000-8000-000000000009'
                            AND type_key = 'fund.disbursement.done' AND recipient_staff_id = c_mgr) THEN
    RAISE EXCEPTION 'TEST FAIL - con solicitante y gerente distintos hubo % avisos de desembolso entre ambos, se esperaba 1 (solo el solicitante)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el desembolso es un solo aviso al solicitante; el gerente que no lo es queda en copia, sin campana';

  -- 18.d `is_assigned_to_client()` tiene que reconocer las MISMAS columnas que
  --      `notif_client_assigned()`. Si no, el aviso de cliente sale con enlace —los dos
  --      gerentes especialistas tienen `client.read`, asi que `notif_permiso_de_ruta` no lo
  --      marca `sin_ruta`— hacia una ficha que la policy "clients read" les esconde.
  --
  --      Se corre sobre un cliente PROPIO con UN solo encargo: los fixtures del archivo
  --      cuelgan todos de `c9f...001`, donde estos actores ya ocupan otros cargos y la
  --      asercion no aislaria nada.
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO public.clients (client_id, client_legal_name, tax_id)
  VALUES (c_cli, 'NOTIF Cliente Once', 'NOTIF-9F0B');

  -- `chk_engagements_manager_not_specialist` (0828-185) prohibe que el gerente general sea
  -- ademas especialista, asi que van tres personas distintas.
  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  manager_id, specialist_it_id, specialist_tax_id,
                                  created_by_staff_id, fecha_cierre, society_id)
  VALUES ('e9f00000-0000-4000-8000-00000000000c', c_cli,
          'NOTIF Encargo Doce', '9F0C', c_mgr, c_assist, c_acct, c_mgr, '2026-12-31',
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

  -- La premisa: el disparador SI los considera destinatarios del cliente.
  SELECT COUNT(*) INTO v_n FROM public.notif_client_assigned(c_cli)
   WHERE staff_id IN (c_assist, c_acct);
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - notif_client_assigned no incluye a los dos especialistas (hubo %)', v_n;
  END IF;

  -- Y la policy tiene que decir lo mismo, para cada uno por su columna.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000001');  -- S_ASSIST = specialist_it
  IF NOT public.is_assigned_to_client(c_cli) THEN
    RAISE EXCEPTION 'TEST FAIL - is_assigned_to_client ignora specialist_it_id: el aviso linkearia a una ficha escondida';
  END IF;

  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000003');  -- S_ACCT = specialist_tax
  IF NOT public.is_assigned_to_client(c_cli) THEN
    RAISE EXCEPTION 'TEST FAIL - is_assigned_to_client ignora specialist_tax_id: el aviso linkearia a una ficha escondida';
  END IF;

  -- Y no se abrio de mas: quien no ocupa NINGUNA de las seis columnas sigue afuera.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000005');  -- S_RISK, sin cargo aca
  IF public.is_assigned_to_client(c_cli) THEN
    RAISE EXCEPTION 'TEST FAIL - is_assigned_to_client dio true para quien no ocupa ningun cargo del encargo';
  END IF;
  IF (SELECT COUNT(*) FROM public.notif_client_assigned(c_cli) WHERE staff_id = c_risk) <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - notif_client_assigned incluyo a quien no ocupa ningun cargo';
  END IF;

  PERFORM set_config('request.jwt.claims', '', true);
  RAISE NOTICE 'PASS - la policy de clientes y el disparador reconocen las mismas seis columnas';
END $$;

-- -- Grupo 17b -- 1112-227: Descartar todas las novedades ---------------------
-- El panel carga a lo sumo 200 eventos, asi que el fixture tiene MAS que eso: si la RPC
-- dependiera de lo cargado, las de afuera sobrevivirian.
DO $$
DECLARE
  v_n        int;
  v_del      int;
  v_agg_pre  jsonb;
  v_agg_post jsonb;
  v_marca    timestamptz;
  v_payload  jsonb;
  c_mgr  constant uuid := '59f00000-0000-4000-8000-000000000002';  -- S_MGR
  c_part constant uuid := '59f00000-0000-4000-8000-000000000004';  -- S_PARTNER
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM public.notifications;

  -- 210 propias (la mitad leidas), mas 1 de un tipo DESACTIVADO, mas 3 de otra persona.
  INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id, created_at, read_at)
  SELECT c_mgr, 'wo.rejected_partner', 'wo-' || g,
         now() - make_interval(mins => g),
         CASE WHEN g % 2 = 0 THEN now() ELSE NULL END
    FROM generate_series(1, 210) g;

  UPDATE public.notification_types SET is_active = false WHERE type_key = 'wo.rejected_risk';
  INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id)
  VALUES (c_mgr, 'wo.rejected_risk', 'wo-inactivo');

  INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id)
  SELECT c_part, 'wo.rejected_partner', 'ajena-' || g FROM generate_series(1, 3) g;

  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');  -- S_MGR
  v_agg_pre := public.get_my_notifications(50)->'aggregates';

  -- 17b.a Descarta TODAS las propias, tambien las que no entran en la ventana del panel y la
  -- del tipo desactivado.
  v_del := public.dismiss_all_notifications();
  IF v_del <> 211 THEN
    RAISE EXCEPTION 'TEST FAIL - dismiss_all_notifications descarto % filas, se esperaban 211', v_del;
  END IF;

  v_payload := public.get_my_notifications(200);
  IF jsonb_array_length(v_payload->'events') <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - despues de Descartar todas quedan % eventos en la bandeja',
      jsonb_array_length(v_payload->'events');
  END IF;
  IF (v_payload->>'unread_count')::int <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - despues de Descartar todas el badge sigue contando % no leidas',
      (v_payload->>'unread_count')::int;
  END IF;
  RAISE NOTICE 'PASS - Descartar todas vacia la bandeja aunque haya mas que el limite del panel';

  -- 17b.b Los contadores de pendientes no son novedades: siguen igual.
  v_agg_post := v_payload->'aggregates';
  IF v_agg_post IS DISTINCT FROM v_agg_pre THEN
    RAISE EXCEPTION 'TEST FAIL - Descartar todas cambio los contadores: antes %, despues %',
      v_agg_pre, v_agg_post;
  END IF;
  RAISE NOTICE 'PASS - los contadores de pendientes no se tocan';

  -- 17b.c Marca, no borra: las 211 siguen en la tabla como registro de emision.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE recipient_staff_id = c_mgr AND dismissed_at IS NOT NULL;
  IF v_n <> 211 THEN
    RAISE EXCEPTION 'TEST FAIL - Descartar todas borro filas (quedan % marcadas de 211)', v_n;
  END IF;
  RAISE NOTICE 'PASS - Descartar todas conserva las filas (registro de emision)';

  -- 17b.d Las de otra persona quedan intactas, aunque la RPC sea SECURITY DEFINER.
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE recipient_staff_id = c_part AND dismissed_at IS NULL;
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - Descartar todas toco notificaciones ajenas (quedan % de 3)', v_n;
  END IF;
  RAISE NOTICE 'PASS - Descartar todas solo alcanza al usuario de la sesion';

  -- 17b.e Idempotente: la segunda vez no descarta nada ni mueve la marca de la primera.
  SELECT MIN(dismissed_at) INTO v_marca FROM public.notifications WHERE recipient_staff_id = c_mgr;
  IF public.dismiss_all_notifications() <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la segunda llamada a Descartar todas volvio a contar filas';
  END IF;
  IF (SELECT MIN(dismissed_at) FROM public.notifications WHERE recipient_staff_id = c_mgr)
     IS DISTINCT FROM v_marca THEN
    RAISE EXCEPTION 'TEST FAIL - la segunda llamada movio la marca de descarte (estira la retencion)';
  END IF;
  RAISE NOTICE 'PASS - Descartar todas es idempotente';

  -- 17b.f Una sesion sin ficha de staff no descarta nada ni falla.
  PERFORM pg_temp.impersonate('00000000-0000-4000-8000-00000000dead');
  IF public.dismiss_all_notifications() <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - una sesion sin staff descarto filas';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE recipient_staff_id = c_part AND dismissed_at IS NULL;
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - una sesion sin staff descarto notificaciones de otro';
  END IF;
  RAISE NOTICE 'PASS - sin ficha de staff, Descartar todas es un no-op';

  PERFORM set_config('request.jwt.claims', '', true);
  UPDATE public.notification_types SET is_active = true WHERE type_key = 'wo.rejected_risk';
  DELETE FROM public.notifications;
END $$;

-- -- Grupo 17 -- Descarte manual y retencion ----------------------------------
-- La "x" saca la fila de la VISTA; el cron es el unico que la saca de la TABLA. No es un
-- detalle de implementacion: la fila es a la vez el aviso y el registro de que el aviso ya
-- salio, y los emisores del cron viven del segundo. Si la "x" borrara, descartar un aviso lo
-- traeria de vuelta al dia siguiente (ver 8.j).
-- Lo descartado paga esa supervivencia con la ventana de retencion mas corta de las tres, y
-- contada desde el descarte.
DO $$
DECLARE
  v_mine  uuid;
  v_other uuid;
  v_n     int;
  v_del   int;
  c_mgr  constant uuid := '59f00000-0000-4000-8000-000000000002';  -- S_MGR
  c_part constant uuid := '59f00000-0000-4000-8000-000000000004';  -- S_PARTNER
  v_wo    uuid;
  v_vivas int;
  v_inst  uuid;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM public.notifications;

  -- Una notificacion de cada uno, del mismo tipo.
  v_mine  := public.notify_staff('wo.rejected_partner', c_mgr,  'wo-1', '{}'::jsonb);
  v_other := public.notify_staff('wo.rejected_risk',    c_part, 'wo-1', '{}'::jsonb);
  IF v_mine IS NULL OR v_other IS NULL THEN
    RAISE EXCEPTION 'TEST FAIL - los fixtures del grupo no se crearon';
  END IF;

  -- 17.a El dueno descarta la suya: sale de la bandeja y la fila queda marcada.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');  -- S_MGR
  v_del := public.dismiss_notifications(ARRAY[v_mine]);
  IF v_del <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - dismiss_notifications descarto % filas, se esperaba 1', v_del;
  END IF;
  IF jsonb_array_length(public.get_my_notifications(50)->'events') <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la notificacion descartada sigue en la bandeja';
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE notification_id = v_mine AND dismissed_at IS NOT NULL;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la fila descartada no sobrevive marcada (registro de emision)';
  END IF;
  RAISE NOTICE 'PASS - la x saca el aviso de la bandeja y conserva el registro de emision';

  -- Descartar dos veces no mueve la marca: el plazo de retencion se cuenta desde el PRIMER
  -- descarte, asi que un doble click no le regala 30 dias mas de vida a la fila.
  IF public.dismiss_notifications(ARRAY[v_mine]) <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - descartar dos veces volvio a contar la fila';
  END IF;
  RAISE NOTICE 'PASS - descartar es idempotente';

  -- Tampoco cuenta como no leida: la campana no puede seguir mostrando lo que se descarto.
  IF (public.get_my_notifications(50)->>'unread_count')::int <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - lo descartado sigue contando como no leido';
  END IF;
  RAISE NOTICE 'PASS - lo descartado no cuenta en el badge';

  -- 17.b Con el uuid de OTRO no pasa nada: el UPDATE filtra por destinatario.
  v_del := public.dismiss_notifications(ARRAY[v_other]);
  IF v_del <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - se descarto la notificacion de otro (marco %)', v_del;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE notification_id = v_other AND dismissed_at IS NULL;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la notificacion ajena se descarto o desaparecio';
  END IF;
  RAISE NOTICE 'PASS - pasar el uuid de otro no descarta nada';

  -- Y sin ids no rompe: el panel puede llamar con la lista vacia.
  IF public.dismiss_notifications(ARRAY[]::uuid[]) <> 0
     OR public.dismiss_notifications(NULL) <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - dismiss_notifications con lista vacia o NULL no devolvio 0';
  END IF;
  RAISE NOTICE 'PASS - descartar sin ids es un no-op, no un error';

  -- 17.c Retencion: las ventanas son distintas para leidas y no leidas.
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM public.notifications;

  INSERT INTO public.notifications (recipient_staff_id, type_key, created_at, read_at) VALUES
    -- Leida y vieja (40 dias): se va, la ventana por defecto es 30.
    (c_mgr, 'wo.rejected_partner', now() - interval '40 days', now() - interval '39 days'),
    -- Leida y reciente (10 dias): se queda.
    (c_mgr, 'wo.rejected_partner', now() - interval '10 days', now() - interval '9 days'),
    -- SIN leer y de 40 dias: se queda. Todavia tiene algo que decir, y su ventana es 90.
    (c_mgr, 'wo.rejected_partner', now() - interval '40 days', NULL),
    -- SIN leer y de 100 dias: se va. A esa altura el hecho lo cuenta la pantalla del modulo.
    (c_mgr, 'wo.rejected_partner', now() - interval '100 days', NULL);

  v_del := public.purge_old_notifications();
  IF v_del <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - la retencion borro % filas, se esperaban 2', v_del;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - quedaron % filas tras la purga, se esperaban 2', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE read_at IS NULL AND created_at < now() - interval '30 days';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la purga se llevo una no leida dentro de su ventana';
  END IF;
  RAISE NOTICE 'PASS - retencion: 30 dias para las leidas, 90 para las que nadie miro';

  -- 17.c.2 La TERCERA ventana: lo descartado, contado desde el descarte y no desde que se creo.
  --        Es lo que separa "el cron no lo repite" de "la tabla crece sin fin": descartar le
  --        compra al cron 30 dias de silencio, ni cero (borrar) ni para siempre (conservar).
  DELETE FROM public.notifications;
  INSERT INTO public.notifications
    (recipient_staff_id, type_key, created_at, read_at, dismissed_at) VALUES
    -- Descartada hace 40 dias: se va.
    (c_mgr, 'wo.rejected_partner', now() - interval '200 days', NULL, now() - interval '40 days'),
    -- Descartada ANTEAYER pero creada hace 200: se QUEDA. Con la fecha base equivocada
    -- (created_at) caia en el brazo de "sin leer, 90 dias" y se borraba, y el cron volvia a
    -- avisar justo lo que el usuario acababa de silenciar.
    (c_mgr, 'wo.rejected_partner', now() - interval '200 days', NULL, now() - interval '2 days'),
    -- Descartada anteayer y ya leida antes: misma regla, manda el descarte.
    (c_mgr, 'wo.rejected_partner', now() - interval '200 days', now() - interval '199 days',
     now() - interval '2 days');

  v_del := public.purge_old_notifications();
  IF v_del <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - la retencion de lo descartado borro % filas, se esperaba 1', v_del;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE dismissed_at > now() - interval '30 days';
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - se borro un descarte reciente (quedaron %, se esperaban 2)', v_n;
  END IF;
  RAISE NOTICE 'PASS - lo descartado vive 30 dias contados DESDE el descarte, no desde su fecha';

  -- 17.d Las ventanas salen de global_settings, y un valor invertido no borra de mas.
  UPDATE public.global_settings SET setting_value = '60'
   WHERE setting_key = 'NOTIF_RETENTION_READ_DAYS';
  UPDATE public.global_settings SET setting_value = '5'
   WHERE setting_key = 'NOTIF_RETENTION_UNREAD_DAYS';

  DELETE FROM public.notifications;
  INSERT INTO public.notifications (recipient_staff_id, type_key, created_at, read_at) VALUES
    -- Leida de 40 dias: con la ventana en 60 ahora SOBREVIVE.
    (c_mgr, 'wo.rejected_partner', now() - interval '40 days', now() - interval '39 days'),
    -- Sin leer de 40 dias: la ventana invertida (5) NO puede borrarla, porque una no leida
    -- nunca vive menos que una leida.
    (c_mgr, 'wo.rejected_partner', now() - interval '40 days', NULL);

  v_del := public.purge_old_notifications();
  IF v_del <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - con las ventanas invertidas la purga borro % filas', v_del;
  END IF;
  RAISE NOTICE 'PASS - las ventanas son configurables y la invertida no borra de mas';

  -- Un valor basura cae al default en vez de romper el cron.
  UPDATE public.global_settings SET setting_value = 'treinta'
   WHERE setting_key = 'NOTIF_RETENTION_READ_DAYS';
  UPDATE public.global_settings SET setting_value = ''
   WHERE setting_key = 'NOTIF_RETENTION_UNREAD_DAYS';

  DELETE FROM public.notifications;
  INSERT INTO public.notifications (recipient_staff_id, type_key, created_at, read_at)
  VALUES (c_mgr, 'wo.rejected_partner', now() - interval '40 days', now() - interval '39 days');

  v_del := public.purge_old_notifications();
  IF v_del <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - con un valor no numerico la purga no cayo al default de 30 dias';
  END IF;
  RAISE NOTICE 'PASS - un valor mal tipeado cae al default y no rompe el cron';

  -- 17.e LA OTRA MITAD DE 8.j: la retencion tampoco puede borrar el registro de emision.
  --
  -- 8.j arreglo el descarte (marcar en vez de borrar) para que el cron no repitiera el aviso.
  -- La purga abria la MISMA puerta unos dias despues: es el unico dedupe del cron sin cota
  -- propia, porque `deadline < hoy` con la OT en Emergency_Approved no se apaga solo nunca.
  -- Y no hacia falta descartar: bastaba con LEER el aviso y esperar la ventana de 30 dias.
  UPDATE public.global_settings SET setting_value = '30'
   WHERE setting_key = 'NOTIF_RETENTION_READ_DAYS';
  UPDATE public.global_settings SET setting_value = '90'
   WHERE setting_key = 'NOTIF_RETENTION_UNREAD_DAYS';

  SELECT wo_id INTO v_wo FROM public.work_orders
   WHERE risk_status = 'Emergency_Approved' ORDER BY wo_id LIMIT 1;
  IF v_wo IS NULL THEN
    SELECT wo_id INTO v_wo FROM public.work_orders ORDER BY wo_id LIMIT 1;
  END IF;
  UPDATE public.work_orders
     SET risk_status = 'Emergency_Approved',
         emergency_deadline_at = (now() AT TIME ZONE 'America/La_Paz')::date - 10
   WHERE wo_id = v_wo;

  -- Se emite por la via real y no a mano: lo que se prueba es el par cron/purga.
  DELETE FROM public.notifications;
  DELETE FROM public.notification_emails;
  PERFORM public.notif_wo_daily_scheduled();

  SELECT COUNT(*) INTO v_vivas FROM public.notifications
   WHERE type_key = 'wo.emergency.deadline_passed' AND entity_id = v_wo::text;
  IF v_vivas < 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el cron no emitio el vencimiento, el fixture no sirve';
  END IF;

  -- Leidas y viejas: las tres ventanas las alcanzan.
  UPDATE public.notifications
     SET created_at = now() - interval '200 days', read_at = now() - interval '199 days';

  -- Control: MISMO tipo, pero sobre una OT que no existe. Esa si tiene que caducar, porque la
  -- excepcion es "el hecho sigue vigente", no "este type_key es intocable".
  INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id, created_at, read_at)
  VALUES (c_mgr, 'wo.emergency.deadline_passed', gen_random_uuid()::text,
          now() - interval '200 days', now() - interval '199 days');

  v_del := public.purge_old_notifications();

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.deadline_passed' AND entity_id = v_wo::text;
  IF v_n <> v_vivas THEN
    RAISE EXCEPTION 'TEST FAIL - la purga se llevo el registro de emision vigente (quedaron % de %)',
      v_n, v_vivas;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.deadline_passed' AND entity_id <> v_wo::text;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la excepcion salvo un aviso cuya OT ya no esta en emergencia';
  END IF;

  -- Y por eso el cron no reemite: sin fila nueva no hay correo nuevo.
  PERFORM public.notif_wo_daily_scheduled();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.deadline_passed' AND entity_id = v_wo::text;
  IF v_n <> v_vivas THEN
    RAISE EXCEPTION 'TEST FAIL - el cron repitio la alarma tras la purga (hay % filas, habia %)',
      v_n, v_vivas;
  END IF;
  RAISE NOTICE 'PASS - la retencion no borra el dedupe de una alarma todavia vigente';

  -- 17.f ...y NO es una exencion permanente. En cuanto el Gerente completa los datos de riesgo
  --      el hecho deja de ser cierto y la fila vuelve a envejecer con las reglas de siempre.
  UPDATE public.work_orders SET risk_status = 'Pending' WHERE wo_id = v_wo;

  v_del := public.purge_old_notifications();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.emergency.deadline_passed';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la exencion quedo permanente: sobreviven % filas vencidas', v_n;
  END IF;
  RAISE NOTICE 'PASS - resuelta la emergencia, el registro caduca como cualquier otro';

  -- 17.g El MISMO problema, mas angosto: la semana de facturacion. Su condicion si muere sola
  --      (el domingo), asi que solo se rompe con la retencion por debajo de 7 dias. Se reproduce
  --      con la ventana en 2: la fila se purga al tercer dia y el cron del siguiente reemite la
  --      misma cuota dentro de la misma semana.
  SELECT installment_id INTO v_inst FROM public.wo_payment_installments
   WHERE status = 'Pending' AND agreed_invoice_date IS NOT NULL
     AND agreed_invoice_date >= date_trunc('week', (now() AT TIME ZONE 'America/La_Paz')::date)::date
     AND agreed_invoice_date <= date_trunc('week', (now() AT TIME ZONE 'America/La_Paz')::date)::date + 6
   ORDER BY installment_id LIMIT 1;
  IF v_inst IS NULL THEN
    RAISE EXCEPTION 'TEST FAIL - no quedo ninguna cuota facturable esta semana, el fixture del grupo 9 cambio';
  END IF;

  UPDATE public.global_settings SET setting_value = '2'
   WHERE setting_key IN ('NOTIF_RETENTION_READ_DAYS', 'NOTIF_RETENTION_UNREAD_DAYS');

  DELETE FROM public.notifications;
  DELETE FROM public.notification_emails;
  PERFORM public.notif_wo_daily_scheduled();

  SELECT COUNT(*) INTO v_vivas FROM public.notifications
   WHERE type_key = 'wo.client.billing_week' AND payload->>'installment_id' = v_inst::text;
  IF v_vivas < 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el cron no emitio la semana de facturacion, el fixture no sirve';
  END IF;

  UPDATE public.notifications
     SET created_at = now() - interval '3 days', read_at = now() - interval '3 days';

  -- Control: mismo tipo, cuota que no existe. Esa caduca, porque la exencion pregunta por el
  -- hecho y no por el type_key.
  INSERT INTO public.notifications (recipient_staff_id, type_key, entity_id, payload,
                                    created_at, read_at)
  VALUES (c_mgr, 'wo.client.billing_week', gen_random_uuid()::text,
          jsonb_build_object('installment_id', gen_random_uuid()::text),
          now() - interval '3 days', now() - interval '3 days');

  v_del := public.purge_old_notifications();

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.client.billing_week' AND payload->>'installment_id' = v_inst::text;
  IF v_n <> v_vivas THEN
    RAISE EXCEPTION 'TEST FAIL - la purga se llevo el dedupe de una cuota aun facturable (quedaron % de %)',
      v_n, v_vivas;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.client.billing_week' AND payload->>'installment_id' <> v_inst::text;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - la excepcion salvo el aviso de una cuota que ya no es facturable';
  END IF;

  PERFORM public.notif_wo_daily_scheduled();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.client.billing_week' AND payload->>'installment_id' = v_inst::text;
  IF v_n <> v_vivas THEN
    RAISE EXCEPTION 'TEST FAIL - el cron repitio la semana de facturacion tras la purga (hay %, habia %)',
      v_n, v_vivas;
  END IF;
  RAISE NOTICE 'PASS - con la retencion corta, la semana de facturacion tampoco se repite';

  -- Y tampoco es permanente: corrida la fecha fuera de la semana, la fila caduca.
  UPDATE public.wo_payment_installments
     SET agreed_invoice_date = agreed_invoice_date + 30
   WHERE installment_id = v_inst;

  v_del := public.purge_old_notifications();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.client.billing_week';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - pasada la semana, el dedupe siguio exento (sobreviven %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - pasada la semana de facturacion, el registro caduca como cualquier otro';

END $$;

-- -- Grupo 19 -- 2026-11-27: los avisos de OT y plan de pagos son del Socio y el Gerente --------------
-- El Gerente ESPECIALISTA ITA/TAX recibia la aprobacion/rechazo/reversion de la OT y los avisos del plan de
-- pagos porque notif_engagement_managers() devolvia los tres gerentes. Ahora devuelve solo al general, y los
-- dos avisos que si son de los tres (staffing y envio de boleta) usan notif_engagement_managers_all().
-- La limpieza de avisos ya emitidos NO es migracion (politica from-zero): va en el script de pegado de
-- bugs/notif-ot/ para los proyectos que ya tienen ledger, asi que aqui solo se prueba lo que se emite ahora.
DO $$
DECLARE
  v_eng  uuid := 'e9f00000-0000-4000-8000-0000000000f1';
  v_wo   uuid;
  v_plan uuid;
  v_inst uuid;
  v_n    int;
  v_hoy  date := (now() AT TIME ZONE 'America/La_Paz')::date;
  c_part constant uuid := '59f00000-0000-4000-8000-000000000004';
  c_mgr  constant uuid := '59f00000-0000-4000-8000-000000000002';
  c_ita  constant uuid := '59f00000-0000-4000-8000-0000000000c1';
  c_tax  constant uuid := '59f00000-0000-4000-8000-0000000000c2';
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  DELETE FROM public.notifications;

  INSERT INTO public.engagements (engagement_id, client_id, engagement_name, engagement_code,
                                  partner_id, manager_id, specialist_it_id, specialist_tax_id,
                                  created_by_staff_id, fecha_cierre, society_id)
  VALUES (v_eng, 'c9f00000-0000-4000-8000-000000000001', 'NOTIF Encargo OT Gerente', '9F19',
          c_part, c_mgr, c_ita, c_tax, c_mgr, '2026-12-31',
          (SELECT society_id FROM public.society ORDER BY name LIMIT 1));

  -- 19.a Los resolutores.
  IF (SELECT array_agg(staff_id ORDER BY staff_id) FROM public.notif_engagement_managers(v_eng))
       IS DISTINCT FROM ARRAY[c_mgr] THEN
    RAISE EXCEPTION 'TEST FAIL - notif_engagement_managers debe devolver solo al gerente general';
  END IF;
  IF (SELECT array_agg(staff_id ORDER BY staff_id) FROM public.notif_engagement_managers_all(v_eng))
       IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[c_mgr, c_ita, c_tax]) x) THEN
    RAISE EXCEPTION 'TEST FAIL - notif_engagement_managers_all debe devolver los tres gerentes';
  END IF;
  RAISE NOTICE 'PASS - el resolutor de OT es solo el gerente; el de los tres gerentes sigue existiendo';

  -- 19.b La aprobacion de la OT llega al gerente y NO a los especialistas.
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000006');  -- S_ADMIN
  INSERT INTO public.work_orders (engagement_id, currency, season_mode, approval_status)
  VALUES (v_eng, 'BOB', 'High', 'Draft') RETURNING wo_id INTO v_wo;
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000002');  -- S_MGR: el guard de TC lo exige
  INSERT INTO public.wo_payment_plan (wo_id, payment_days, exchange_rate)
  VALUES (v_wo, 30, 6.96) RETURNING plan_id INTO v_plan;
  PERFORM set_config('request.jwt.claims', '', true);

  INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, percentage,
                                              amount, status, agreed_invoice_date,
                                              agreed_payment_date, invoice_exchange_rate,
                                              payment_exchange_rate)
  VALUES (v_plan, v_wo, 1, 60, 600, 'Pending', v_hoy - 14, v_hoy - 7, 6.96, 6.96)
  RETURNING installment_id INTO v_inst;
  INSERT INTO public.wo_payment_installments (plan_id, wo_id, installment_number, percentage,
                                              amount, status, agreed_invoice_date,
                                              agreed_payment_date, invoice_exchange_rate,
                                              payment_exchange_rate)
  VALUES (v_plan, v_wo, 2, 40, 400, 'Pending',
          date_trunc('week', v_hoy)::date + 2, v_hoy + 30, 6.96, 6.96);
  PERFORM pg_temp.impersonate('a9f00000-0000-4000-8000-000000000006');  -- de vuelta al ADMIN
  UPDATE public.work_orders SET approval_status = 'Pending_Approval' WHERE wo_id = v_wo;
  UPDATE public.work_orders SET approved_by = c_part, approved_at = now() WHERE wo_id = v_wo;
  UPDATE public.work_orders SET risk_status = 'Rejected', risk_notes = 'faltan datos' WHERE wo_id = v_wo;

  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key IN ('wo.approved_partner', 'wo.rejected_risk') AND recipient_staff_id = c_mgr;
  IF v_n <> 2 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente general debia recibir la aprobacion y el rechazo de Riesgos (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key LIKE 'wo.%' AND recipient_staff_id IN (c_ita, c_tax);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - un gerente especialista recibio % avisos de OT', v_n;
  END IF;
  RAISE NOTICE 'PASS - aprobacion y rechazo de la OT: gerente si, especialistas no';

  -- 19.c Plan de pagos: la mora y la semana de facturacion son del gerente general.

  -- Una cuota solo 'Pending' no es mora (es facturacion atrasada, Cobranzas Fase 1): se la pasa por las
  -- transiciones legales Pending -> Invoiced -> Overdue, como hace el Grupo 9.
  UPDATE public.wo_payment_installments
     SET status = 'Invoiced',
         collection_invoice_date = v_hoy - 37,
         collection_payment_date = v_hoy - 7
   WHERE installment_id = v_inst;
  UPDATE public.wo_payment_installments SET status = 'Overdue'  WHERE installment_id = v_inst;

  IF (public.notif_agg_wo_installment_overdue(c_mgr, 'assigned')->>'count')::int < 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente general dejo de ver la mora de su encargo';
  END IF;
  IF (public.notif_agg_wo_installment_overdue(c_ita, 'assigned')->>'count')::int <> 0
     OR (public.notif_agg_wo_installment_overdue(c_tax, 'assigned')->>'count')::int <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - un gerente especialista cuenta la mora del encargo';
  END IF;

  PERFORM public.notif_wo_daily_scheduled();
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'wo.client.billing_week' AND entity_id = v_wo::text AND recipient_staff_id = c_mgr;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'TEST FAIL - el gerente general no recibio la semana de facturacion (hubo %)', v_n;
  END IF;
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key LIKE 'wo.%' AND entity_id = v_wo::text AND recipient_staff_id IN (c_ita, c_tax);
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'TEST FAIL - un especialista recibio % avisos del plan de pagos', v_n;
  END IF;
  RAISE NOTICE 'PASS - mora y semana de facturacion: gerente si, especialistas no';

  -- 19.d Lo que SI es de los tres gerentes no cambia: el cambio de staffing sigue llegando al especialista.
  DELETE FROM public.notifications;
  INSERT INTO public.engagement_assignments (engagement_id, staff_id, category_id, start_date, end_date,
                                             hours_per_week, allocation_percent, status)
  SELECT v_eng, '59f00000-0000-4000-8000-000000000001', 'c9f00000-0000-4000-8000-0000000000c1',
         '2026-01-01', '2026-12-31', 10, 25, 'CONFIRMED';
  SELECT COUNT(*) INTO v_n FROM public.notifications
   WHERE type_key = 'engagement.staffing.changed' AND recipient_staff_id IN (c_mgr, c_ita, c_tax);
  IF v_n <> 3 THEN
    RAISE EXCEPTION 'TEST FAIL - el cambio de staffing debe llegar a los tres gerentes (llego a %)', v_n;
  END IF;
  RAISE NOTICE 'PASS - el aviso de staffing sigue llegando a los tres gerentes';

  -- 19.e El informativo de envio de boleta (quien cargo horas en el encargo) es del socio y del gerente general:
  -- los gerentes especialistas quedan fuera. Se escribe con triggers apagados, como en el Grupo 0.
  EXECUTE 'SET LOCAL session_replication_role = replica';
  INSERT INTO public.time_entries (staff_id, engagement_id, activity_id, date_worked, hours_logged, period_id, is_forecast)
  VALUES ('59f00000-0000-4000-8000-000000000001', v_eng, '79f00000-0000-4000-8000-000000000001',
          (date_trunc('week', CURRENT_DATE)::date - 14), 8, '79f00000-0000-4000-8000-0000000000f1', false);
  EXECUTE 'SET LOCAL session_replication_role = origin';

  IF NOT EXISTS (SELECT 1 FROM public.notif_timesheet_period_leads('79f00000-0000-4000-8000-0000000000f1') WHERE staff_id = c_mgr)
     OR NOT EXISTS (SELECT 1 FROM public.notif_timesheet_period_leads('79f00000-0000-4000-8000-0000000000f1') WHERE staff_id = c_part) THEN
    RAISE EXCEPTION 'TEST FAIL - el informativo de boleta debe llegar al gerente general y al socio';
  END IF;
  IF EXISTS (SELECT 1 FROM public.notif_timesheet_period_leads('79f00000-0000-4000-8000-0000000000f1')
              WHERE staff_id IN (c_ita, c_tax)) THEN
    RAISE EXCEPTION 'TEST FAIL - un gerente especialista recibe el informativo de quien cargo horas en el encargo';
  END IF;
  RAISE NOTICE 'PASS - el informativo de boleta es del socio y el gerente general, no de los especialistas';

  RAISE NOTICE 'NOTIFICACIONES FASE 1: ALL CHECKS PASSED (rolled back)';
END $$;

ROLLBACK;
