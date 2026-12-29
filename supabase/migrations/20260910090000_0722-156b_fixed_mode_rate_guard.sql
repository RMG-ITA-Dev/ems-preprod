-- Bug 0722-156b (Fase 2) — review iteracion 12 (codex), hallazgo #1. No se reescribe la
-- migracion existente 20260905172820_0722-156b_add_payment_exchange_rates.sql (convencion
-- del proyecto: esa migracion ya se confirmo aplicada contra el Supabase de Test el
-- 2026-09-08 -- ver bugs/0722-156/review.md) -- esta migracion nueva reemplaza la funcion
-- del trigger via CREATE OR REPLACE, valido entre migraciones.
--
-- Hallazgo: el chequeo de aprobacion (v_exchange_rate_mode = 'variable' AND
-- v_approval_status IS DISTINCT FROM 'Approved') solo se evaluaba en modo variable. En
-- modo fijo, mientras la cuota siguiera 'Pending', no habia NINGUN chequeo de valor -- un
-- UPDATE directo (mismo rol de equipo que ya autoriza la policy RLS, sin chequear
-- approval_status) podia poner cualquier numero en invoice_exchange_rate/
-- payment_exchange_rate, rompiendo la garantia central de "Fijo": todas las cuotas deben
-- reflejar siempre el mismo TC congelado del plan. La UI nunca permite esto (en modo Fijo
-- las celdas de TC por cuota son de solo lectura, ver WorkOrderPaymentPlanSection.tsx) --
-- alcanzable solo via un UPDATE directo/malformado -- defensa en profundidad, no una
-- regresion de UI.
--
-- Fix: ademas del chequeo ya existente para modo variable, exigir en modo fijo que el
-- valor nuevo coincida exactamente con el TC vigente del plan (wo_payment_plan.
-- exchange_rate) -- en Fijo nunca existe una captura independiente por cuota.
--
-- Decision del operador 2026-09-10: la captura independiente por cuota (solo existe en
-- modo Variable, una vez aprobada la OT) queda reservada a collections_analyst (o
-- admin) -- "el departamento de contabilidad". En modo Fijo el valor nunca es una
-- captura independiente (es un espejo automatico del TC del plan, ya resincronizado
-- por el propio gerente al editar el plan), asi que ese caso NO exige este rol -- solo
-- el chequeo de coincidencia con el TC del plan de mas arriba.
--
-- MUST FIX review iteracion 14 #2: el chequeo de coincidencia en modo Fijo de arriba
-- solo se agrego en la ruta de UPDATE -- el branch de INSERT (mas abajo) solo validaba
-- status = 'Pending', nunca el TC, dejando el mismo bypass abierto para un INSERT
-- directo de una cuota nueva con un TC arbitrario. Nota: NO se agrega una restriccion
-- equivalente para modo Variable en INSERT -- verificado contra
-- handleNumInstallmentsChange (WorkOrderPaymentPlanSection.tsx) que una cuota nueva en
-- modo Variable SI se inserta legitimamente con un TC no nulo (initialRate =
-- latestBuyRate), consistente con que invoice_exchange_rate es capturable desde
-- 'Pending' en Variable (Decision #4) -- restringir el INSERT ahi romperia ese flujo.

CREATE OR REPLACE FUNCTION public.wo_payment_installments_guard_exchange_rate() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_approval_status text;
  v_exchange_rate_mode text;
  v_plan_exchange_rate numeric;
  v_plan_wo_id uuid;
  v_legal_transition boolean;
  v_is_accounting_or_admin boolean;
  v_wo_currency text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF EXISTS (SELECT 1 FROM public.wo_payment_installments WHERE installment_id = NEW.installment_id) THEN
      -- No es una insercion real -- resolvera como UPDATE por conflicto; el BEFORE
      -- UPDATE real que Postgres dispara a continuacion para esta misma fila aplica
      -- el resto de este guard con el OLD correcto.
      RETURN NEW;
    END IF;
    IF NEW.status <> 'Pending' THEN
      RAISE EXCEPTION 'INSTALLMENT_LOCKED: una cuota nueva debe crearse en estado Pending';
    END IF;
    -- 1028-214 (review de Codex): de que cotizacion salio un TC se registra despues, al
    -- capturarlo (Contabilidad o admin, OT aprobada; ver mas abajo). Una cuota nueva no la
    -- trae: el alta la hace el gerente con la OT en Draft, y por aca podia inventarla.
    IF NEW.invoice_exchange_rate_date IS NOT NULL OR NEW.payment_exchange_rate_date IS NOT NULL THEN
      RAISE EXCEPTION 'EXCHANGE_RATE_FORBIDDEN: una cuota nueva no puede traer la cotizacion de origen del tipo de cambio';
    END IF;
    -- Solicitud de Facturacion (P9): la exencion solo la pone el script de despliegue, sin
    -- sesion. Una cuota nueva con sesion nace sin exencion.
    IF NEW.billing_request_exempt AND auth.uid() IS NOT NULL THEN
      RAISE EXCEPTION 'BILLING_REQUEST_EXEMPT_FORBIDDEN: la exencion de solicitud de facturacion no se puede asignar';
    END IF;

    -- MUST FIX review iteracion 18 #1: se resuelve el plan por NEW.plan_id (la
    -- referencia que la fila declara), no por NEW.wo_id -- un wo_id que no coincida
    -- con el wo_id real del plan se rechaza explicitamente en el chequeo de abajo,
    -- en vez de dejar que la fila quede insertada con una referencia inconsistente.
    SELECT p.wo_id, p.exchange_rate_mode, p.exchange_rate, wo.approval_status
    INTO v_plan_wo_id, v_exchange_rate_mode, v_plan_exchange_rate, v_approval_status
    FROM public.wo_payment_plan p
    JOIN public.work_orders wo ON wo.wo_id = p.wo_id
    WHERE p.plan_id = NEW.plan_id;

    IF v_plan_wo_id IS DISTINCT FROM NEW.wo_id THEN
      RAISE EXCEPTION 'INSTALLMENT_WO_MISMATCH: el wo_id de la cuota no coincide con el de su plan de pagos';
    END IF;

    -- MUST FIX review iteracion 19 #2 (codex): nada en el branch de INSERT
    -- consultaba approval_status -- en modo Variable, un gerente podia insertar
    -- directamente una cuota Pending con invoice_exchange_rate/payment_exchange_rate
    -- arbitrarios en un plan YA Aprobado; los chequeos de rol/aprobacion de esas 2
    -- columnas (mas abajo) solo corren cuando CAMBIAN en un UPDATE posterior, asi
    -- que un collections_analyst que solo transiciona status despues nunca los
    -- dispara -- bypass completo del modelo de autorizacion de la Iteracion 13 por
    -- una via nunca cubierta. No rompe ningun flujo legitimo: isEditable &&
    -- canEditPaymentPlan ya le impide a la UI agregar cuotas una vez Aprobada.
    --
    -- MUST FIX review iteracion 20 #1 (greptile): el chequeo original solo
    -- comparaba contra 'Approved' -- una OT en 'Pending_Approval' (enviada a
    -- revision, esperando al socio) quedaba con el plan de pagos "de solo
    -- lectura" segun el mismo criterio ya usado en wo_payment_plan_guard_exchange_rate
    -- (que si bloquea INSERT/DELETE del plan en ambos estados), pero el INSERT de
    -- una cuota nueva se colaba igual durante esa ventana.
    -- Cobranzas Fase 7: la fila de GASTOS EJECUTADOS es la excepcion. El bloqueo de arriba
    -- protege el plan de HONORARIOS, que es un contrato cerrado antes de aprobar la OT; los
    -- gastos ejecutados aparecen despues, por definicion, asi que exigir la OT en Draft los
    -- dejaria sin poder facturarse nunca. La crea create_expense_reimbursement_row(), que ya
    -- verifica que quien llama sea contabilidad o admin.
    IF NOT public.is_admin()
       AND NEW.installment_type <> 'expense_reimbursement'
       AND v_approval_status IN ('Approved', 'Pending_Approval') THEN
      RAISE EXCEPTION 'INSTALLMENT_LOCKED: no se pueden agregar cuotas nuevas a un plan de pagos cuya orden de trabajo ya fue aprobada o esta en revision';
    END IF;

    -- Cobranzas Fase 7: la fila de gastos ejecutados tampoco entra aca. El modo Fijo es una
    -- garantia sobre el HONORARIO: toda cuota que lo reparte se convierte al mismo TC. Los
    -- gastos se rinden y se cobran en BOB, asi que no hay nada que convertir, y exigirles el
    -- TC del plan solo le pondria un numero sin sentido a una fila que no lo usa.
    IF v_exchange_rate_mode = 'fijo'
       AND NEW.installment_type <> 'expense_reimbursement' AND (
      NEW.invoice_exchange_rate IS DISTINCT FROM v_plan_exchange_rate
      OR NEW.payment_exchange_rate IS DISTINCT FROM v_plan_exchange_rate
    ) THEN
      RAISE EXCEPTION 'EXCHANGE_RATE_LOCKED: en modo fijo, el tipo de cambio de una cuota nueva debe coincidir con el del plan';
    END IF;

    RETURN NEW;
  END IF;

  -- MUST FIX review iteracion 18 #1 (greptile): plan_id/wo_id de una cuota nunca eran
  -- inmutables para nadie que no fuera collections_analyst (el chequeo de abajo solo
  -- restringe ESE rol) -- un gerente (o cualquier team member con UPDATE) podia
  -- reasignar wo_id a una OT Approved ajena en el mismo UPDATE que factura la cuota;
  -- el chequeo de aprobacion de mas abajo resolvia la OT via el NEW.wo_id ya
  -- manipulado, no via el plan real, y pasaba. Se congela plan_id/wo_id para TODO
  -- rol, sin excepcion de is_admin() -- mismo criterio que WO_ID_IMMUTABLE en
  -- wo_payment_plan_guard_exchange_rate: no hay motivo legitimo para reasignar una
  -- cuota a otro plan/OT (el flujo real borra la fila huerfana e inserta una nueva
  -- via sync_wo_payment_installments).
  IF NEW.plan_id IS DISTINCT FROM OLD.plan_id OR NEW.wo_id IS DISTINCT FROM OLD.wo_id THEN
    RAISE EXCEPTION 'INSTALLMENT_PLAN_IMMUTABLE: una cuota no puede reasignarse a otro plan de pagos ni a otra orden de trabajo';
  END IF;

  -- Cobranzas Fase 7: una fila de honorarios no se convierte en una de gastos ni al reves.
  -- Son cosas distintas (una reparte el 100% del fee, la otra lleva monto fijo y gastos
  -- vinculados) y convertirla dejaria el plan sin cuadrar, sin que nada lo avise.
  IF NEW.installment_type IS DISTINCT FROM OLD.installment_type THEN
    RAISE EXCEPTION 'INSTALLMENT_TYPE_IMMUTABLE: el tipo de una cuota no se puede cambiar';
  END IF;

  -- Solicitud de Facturacion (P9): la exencion la pone solo el script de despliegue (sin
  -- sesion). Si la pudiera cambiar quien tiene escritura sobre la cuota (gerente o Cobranzas),
  -- seria una forma de saltarse la solicitud.
  IF NEW.billing_request_exempt IS DISTINCT FROM OLD.billing_request_exempt AND auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'BILLING_REQUEST_EXEMPT_FORBIDDEN: la exencion de solicitud de facturacion no se puede cambiar';
  END IF;

  -- Solicitud de Facturacion (D12, V2): con la solicitud enviada, Cobranzas trabaja con la foto
  -- que se le mando. Ni el gerente (politica "Manager can manage payment installments") ni
  -- nadie puede mover la fecha, la confirmacion, el porcentaje, el monto o la moneda por un
  -- UPDATE directo: primero se retira la solicitud. Admin incluido, por la misma razon.
  -- La transicion a Facturada NO esta en la lista: es justamente como se cierra la solicitud.
  IF (NEW.current_invoice_date IS DISTINCT FROM OLD.current_invoice_date
      OR NEW.current_payment_date IS DISTINCT FROM OLD.current_payment_date
      OR NEW.agreed_invoice_date IS DISTINCT FROM OLD.agreed_invoice_date
      OR NEW.confirmation_status IS DISTINCT FROM OLD.confirmation_status
      OR NEW.confirmed_for_date IS DISTINCT FROM OLD.confirmed_for_date
      OR NEW.percentage IS DISTINCT FROM OLD.percentage
      OR NEW.amount IS DISTINCT FROM OLD.amount
      OR NEW.currency IS DISTINCT FROM OLD.currency)
     AND EXISTS (SELECT 1 FROM public.wo_installment_billing_requests r
                  WHERE r.installment_id = OLD.installment_id AND r.status = 'enviada') THEN
    RAISE EXCEPTION 'BILLING_REQUEST_OPEN: la cuota tiene una solicitud de facturacion enviada a Cobranzas; retirela antes de cambiarla';
  END IF;

  -- MUST FIX review iteracion 16 #1 (greptile + codex): la policy RLS "Accounting can
  -- update payment installments" (mas abajo en este archivo) autoriza a
  -- collections_analyst a hacer UPDATE de la fila COMPLETA -- ningun chequeo de este
  -- trigger restringia por columna para ese rol especificamente. Sin este guard, un
  -- collections_analyst podia reasignar la cuota a otro plan/OT (plan_id/wo_id) o
  -- tocar fechas/porcentaje/monto "acordados" -- campos que la decision del operador
  -- 2026-09-10 (ver plan_v2.md, Amendment del mismo dia) reservo exclusivamente al
  -- gerente del encargo. Se rechaza cualquier cambio a esas columnas hecho por un
  -- collections_analyst no-admin; status, fechas de Cobranza
  -- (collection_invoice_date/collection_payment_date/payment_date_actual) e
  -- invoice_exchange_rate/payment_exchange_rate (ya gateadas mas abajo) quedan sin
  -- restriccion adicional por este chequeo -- son exactamente las columnas que ese rol
  -- SI debe poder tocar.
  -- plan_id/wo_id ya no estan en esta lista: el guard universal de arriba (review
  -- iteracion 18 #1) los congela para todo rol, incluido collections_analyst.
  -- MUST FIX review iteracion 18 #5 (greptile + codex): created_at no estaba en el
  -- allowlist -- a diferencia de updated_at (restaurado por
  -- update_wo_payment_installments_updated_at en cada UPDATE), nada impedia que
  -- collections_analyst falsificara la fecha de creacion de una cuota via un UPDATE
  -- directo.
  -- Cobranzas Fase 1 (2026-10-15): el literal 'collections_analyst' pasa a
  -- is_collections_role() -- accounting_manager (Gerente de Contabilidad) tiene
  -- EXACTAMENTE los mismos permisos de cobranza que collections_analyst (decision del
  -- operador Q58). Sin este cambio el Gerente de Contabilidad quedaba fuera del allowlist
  -- por columna, es decir SIN restriccion, que es lo contrario de lo que se quiere.
  --
  -- current_invoice_date/current_payment_date (la fecha VIGENTE tras una reprogramacion)
  -- se suman a la lista prohibida: reprogramar es exclusivo del gerente del encargo
  -- (decision del operador Q42), no de contabilidad.
  IF NOT public.is_admin() AND public.is_collections_role() THEN
    IF NEW.agreed_invoice_date IS DISTINCT FROM OLD.agreed_invoice_date
       OR NEW.agreed_payment_date IS DISTINCT FROM OLD.agreed_payment_date
       OR NEW.current_invoice_date IS DISTINCT FROM OLD.current_invoice_date
       OR NEW.current_payment_date IS DISTINCT FROM OLD.current_payment_date
       -- Cobranzas Fase 3: la gestion de la confirmacion con el cliente es del gerente del
       -- encargo (decision del operador Q11), no de contabilidad.
       OR NEW.confirmation_status IS DISTINCT FROM OLD.confirmation_status
       OR NEW.confirmed_for_date IS DISTINCT FROM OLD.confirmed_for_date
       OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by
       OR NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at
       OR NEW.percentage IS DISTINCT FROM OLD.percentage
       -- Cobranzas Fase 7 (decision Q24): el monto SI lo corrige contabilidad, pero solo en
       -- la fila de los gastos ejecutados, y por su RPC. En una cuota de HONORARIOS el monto
       -- sigue siendo del gerente del encargo: ahi el monto es el contrato con el cliente.
       OR (NEW.amount IS DISTINCT FROM OLD.amount
           AND OLD.installment_type <> 'expense_reimbursement')
       -- La moneda de una cuota de HONORARIOS es parte del contrato que arma el gerente
       -- (Q29). Faltaba en esta lista: con la OT en Borrador la pantalla le dejaba elegirla
       -- a Contabilidad, y aca nada lo frenaba. La de la fila de gastos SI la cambia
       -- Contabilidad (Fase 9, useSetInstallmentCurrency), igual que su monto.
       OR (NEW.currency IS DISTINCT FROM OLD.currency
           AND OLD.installment_type <> 'expense_reimbursement')
       OR NEW.installment_number IS DISTINCT FROM OLD.installment_number
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'INSTALLMENT_FIELD_FORBIDDEN: contabilidad solo puede modificar estado, fechas de cobranza y tipo de cambio por cuota';
    END IF;
  END IF;

  -- Cobranzas Fase 6 (decision del operador Q29): una cuota puede ir en otra moneda que la OT
  -- ("tipo de cambio MIX" = cuotas en monedas distintas). NULL = la moneda de la OT, que es el
  -- caso normal. Las dos restricciones que SI aplican:
  --   * USDT no se mezcla: el proyecto no lo convierte en ningun lado (los dashboards le dan
  --     rate_to_bob NULL y lo cuentan como no convertible), asi que una OT en USDT lleva todas
  --     sus cuotas en USDT y una cuota USDT solo existe en una OT USDT.
  --   * Una vez facturada, la moneda queda congelada junto con el monto y el TC: cambiarla
  --     despues reescribiria lo que ya se le facturo al cliente.
  IF NEW.currency IS DISTINCT FROM OLD.currency THEN
    IF OLD.status <> 'Pending' THEN
      RAISE EXCEPTION 'INSTALLMENT_LOCKED: la moneda de una cuota ya facturada no se puede cambiar';
    END IF;

    -- Cobranzas Fase 9: un descuento vive en la moneda que tenia la cuota cuando se cargo, y
    -- lo que queda por cobrar solo suma los ajustes de la moneda ACTUAL. Cambiarla con un
    -- descuento vigente lo hacia desaparecer en silencio de todos los totales -- y del tope
    -- que impide descontar mas de lo que queda. Primero se retira el ajuste, despues se cambia
    -- la moneda: asi el cambio queda explicito en el historial en vez de ocurrir de costado.
    IF EXISTS (
      SELECT 1 FROM public.wo_installment_adjustments a
       WHERE a.installment_id = OLD.installment_id
         AND a.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'INSTALLMENT_CURRENCY_HAS_ADJUSTMENTS: la cuota tiene ajustes vigentes; retirelos antes de cambiar la moneda';
    END IF;

    SELECT wo.currency INTO v_wo_currency
    FROM public.wo_payment_plan p
    JOIN public.work_orders wo ON wo.wo_id = p.wo_id
    WHERE p.plan_id = NEW.plan_id;

    IF v_wo_currency = 'USDT' AND COALESCE(NEW.currency, 'USDT') <> 'USDT' THEN
      RAISE EXCEPTION 'INSTALLMENT_CURRENCY_INVALID: una orden de trabajo en USDT no admite cuotas en otra moneda';
    END IF;
    IF NEW.currency = 'USDT' AND v_wo_currency <> 'USDT' THEN
      RAISE EXCEPTION 'INSTALLMENT_CURRENCY_INVALID: solo una orden de trabajo en USDT puede tener cuotas en USDT';
    END IF;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    v_legal_transition := CASE OLD.status
      WHEN 'Pending'   THEN NEW.status = 'Invoiced'
      WHEN 'Overdue'   THEN NEW.status = 'Invoiced'
      WHEN 'Invoiced'  THEN NEW.status IN ('Completed', 'Overdue')
      ELSE false
    END;
    IF NOT v_legal_transition THEN
      RAISE EXCEPTION 'INVALID_STATUS_TRANSITION: % -> % no es una transicion de estado permitida', OLD.status, NEW.status;
    END IF;

    -- Solicitud de Facturacion (D17, V1): Cobranzas factura una cuota de honorarios solo si el
    -- gerente le mando la solicitud. Va en el guard y no solo en invoice_installment porque
    -- Cobranzas tiene politica UPDATE sobre la tabla y podia facturar por un UPDATE directo.
    -- Excepciones: admin (por role_key), la fila de gastos ejecutados (D18), las cuotas que ya
    -- se pidieron por Excel antes del despliegue (billing_request_exempt, P9) y los procesos
    -- sin sesion (SQL Editor, ETL).
    IF OLD.status = 'Pending' AND NEW.status = 'Invoiced'
       AND OLD.installment_type = 'fee'
       AND NOT OLD.billing_request_exempt
       AND auth.uid() IS NOT NULL
       AND public.current_role_key() IS DISTINCT FROM 'admin'
       -- Facturar sin solicitud (docs/plan-facturar-sin-solicitud.md): pasa solo si la operacion viene de
       -- invoice_installment_without_request(), que deja el motivo en app.billing_without_request, y
       -- quien factura tiene el permiso. Un UPDATE directo por PostgREST no puede poner esa marca.
       AND NOT (NULLIF(current_setting('app.billing_without_request', true), '') IS NOT NULL
                AND public.has_permission('work_order.installment.invoice_without_request'))
       AND NOT EXISTS (SELECT 1 FROM public.wo_installment_billing_requests r
                        WHERE r.installment_id = OLD.installment_id AND r.status = 'enviada') THEN
      RAISE EXCEPTION 'BILLING_REQUEST_REQUIRED: la cuota no tiene una solicitud de facturacion enviada por el gerente';
    END IF;

    -- Iteración 17 #2 (codex): la UI (isStatusEditable) exige la OT Aprobada para
    -- transicionar el estado de una cuota -- la base de datos nunca lo replicaba,
    -- solo validaba que la transicion fuera legal. Sin esto, un collections_analyst
    -- (o cualquiera con RLS de escritura sobre esta tabla) podia facturar/completar
    -- una cuota de una OT todavia en Draft o en revision via un UPDATE directo.
    -- MUST FIX review iteracion 18 #1: se resuelve la OT dueña via NEW.plan_id -> el
    -- wo_id real del plan, no via NEW.wo_id directamente -- defensa en profundidad
    -- ademas del guard de inmutabilidad de arriba (si ese guard alguna vez cambiara,
    -- este chequeo sigue mirando la OT correcta, nunca una que el propio UPDATE haya
    -- intentado falsificar).
    IF NOT public.is_admin() THEN
      SELECT wo.approval_status INTO v_approval_status
      FROM public.wo_payment_plan p
      JOIN public.work_orders wo ON wo.wo_id = p.wo_id
      WHERE p.plan_id = NEW.plan_id;

      IF v_approval_status IS DISTINCT FROM 'Approved' THEN
        RAISE EXCEPTION 'INSTALLMENT_LOCKED: la transicion de estado de una cuota solo puede hacerse con la orden de trabajo aprobada';
      END IF;
    END IF;

    -- Cobranzas Fase 1 (issue #352): INVARIANTES de cada etapa. El camino normal son las
    -- RPC invoice_installment()/collect_installment()/set_installment_overdue(), que
    -- ademas validan rol, concurrencia y fechas; esto es la red de seguridad para que
    -- NINGUN camino (UPDATE directo de un admin, script, backfill) pueda dejar una cuota
    -- en un estado que el calendario no sabe interpretar:
    --   * 'Invoiced' sin collection_invoice_date/collection_payment_date deja la cuota sin
    --     fecha de vencimiento real -- y la mora se mide justamente sobre esa fecha
    --     (decision del operador Q4), asi que la cuota nunca entraria en mora.
    --   * 'Completed' sin payment_date_actual pierde cuando se cobro de verdad.
    -- No se exigen al revertir Overdue -> Invoiced: esa cuota ya venia facturada y
    -- conserva sus fechas.
    IF NEW.status = 'Invoiced' AND OLD.status <> 'Overdue'
       AND (NEW.collection_invoice_date IS NULL OR NEW.collection_payment_date IS NULL) THEN
      RAISE EXCEPTION 'INSTALLMENT_DATES_REQUIRED: facturar una cuota exige registrar la fecha de facturacion y la de vencimiento de pago';
    END IF;

    IF NEW.status = 'Completed' AND NEW.payment_date_actual IS NULL THEN
      RAISE EXCEPTION 'INSTALLMENT_DATES_REQUIRED: marcar una cuota como cobrada exige registrar la fecha de pago';
    END IF;
  END IF;

  -- MUST FIX review iteracion 19 #1 (codex): la UI (isStatusEditable) exige OT
  -- Aprobada para TODA la seccion de Cobranza (estado + fechas + TC) -- la base de
  -- datos solo lo replicaba para la transicion de estado (arriba, Iteracion 17 #2)
  -- y las 2 columnas de TC (mas abajo), nunca para estas 3 fechas cuando cambian
  -- solas (sin cambiar status en el mismo UPDATE). Un collections_analyst podia
  -- registrar fechas de facturacion/pago/cobro de una cuota de una OT todavia en
  -- Draft o en revision via useUpdateCollectionDate.
  IF NEW.collection_invoice_date IS DISTINCT FROM OLD.collection_invoice_date
     OR NEW.collection_payment_date IS DISTINCT FROM OLD.collection_payment_date
     OR NEW.payment_date_actual IS DISTINCT FROM OLD.payment_date_actual THEN
    IF NOT public.is_admin() THEN
      SELECT wo.approval_status INTO v_approval_status
      FROM public.wo_payment_plan p
      JOIN public.work_orders wo ON wo.wo_id = p.wo_id
      WHERE p.plan_id = NEW.plan_id;

      IF v_approval_status IS DISTINCT FROM 'Approved' THEN
        RAISE EXCEPTION 'INSTALLMENT_LOCKED: las fechas de cobranza de una cuota solo pueden registrarse con la orden de trabajo aprobada';
      END IF;
    END IF;
  END IF;

  -- MUST FIX review iteracion 2 #1/#3 (decision del operador 2026-09-07: "si una cuota
  -- ya esta facturada, no se puede modificar o eliminar de ninguna manera"): una vez
  -- que status sale de 'Pending', percentage/amount/installment_number tambien quedan
  -- congelados -- no solo las 2 columnas de TC. Sin esto, agregar/quitar cuotas del
  -- plan podia redistribuir el porcentaje de una cuota ya facturada, desalineandolo
  -- del TC ya congelado (que se calculo sobre el porcentaje original).
  IF OLD.status <> 'Pending' AND (
    NEW.percentage IS DISTINCT FROM OLD.percentage
    OR NEW.amount IS DISTINCT FROM OLD.amount
    OR NEW.installment_number IS DISTINCT FROM OLD.installment_number
  ) THEN
    RAISE EXCEPTION 'INSTALLMENT_LOCKED: esta cuota ya fue facturada y no puede modificarse (porcentaje/monto/numero)';
  END IF;

  IF NEW.invoice_exchange_rate IS DISTINCT FROM OLD.invoice_exchange_rate
     OR NEW.payment_exchange_rate IS DISTINCT FROM OLD.payment_exchange_rate THEN
    -- review iteracion 18 #1: resuelto via NEW.plan_id (mismo criterio que el resto
    -- de este trigger tras el fix), no via NEW.wo_id directamente.
    SELECT wo.approval_status, p.exchange_rate_mode, p.exchange_rate
    INTO v_approval_status, v_exchange_rate_mode, v_plan_exchange_rate
    FROM public.wo_payment_plan p
    JOIN public.work_orders wo ON wo.wo_id = p.wo_id
    WHERE p.plan_id = NEW.plan_id;
  END IF;

  -- 1028-214: de que cotizacion salio cada TC. Se congela en la misma ventana que el TC al
  -- que acompana -- si no, la trazabilidad que pidio Q49 se podria reescribir despues de
  -- facturar o de cobrar. Quien puede escribirla se controla en el bloque siguiente.
  IF NEW.invoice_exchange_rate_date IS DISTINCT FROM OLD.invoice_exchange_rate_date
     AND OLD.status <> 'Pending' THEN
    RAISE EXCEPTION 'EXCHANGE_RATE_LOCKED: la fecha del tipo de cambio de facturacion de esta cuota ya esta congelada';
  END IF;
  IF NEW.payment_exchange_rate_date IS DISTINCT FROM OLD.payment_exchange_rate_date
     AND OLD.status = 'Completed' THEN
    RAISE EXCEPTION 'EXCHANGE_RATE_LOCKED: la fecha del tipo de cambio de pago de esta cuota ya esta congelada';
  END IF;
  -- Y la escribe solo quien captura el TC por cuota: Contabilidad o un admin, con la OT
  -- aprobada (review de Codex sobre el PR de 1028-214). La policy "Manager can manage..." le
  -- deja al gerente actualizar la fila, y sin esto podia inventar de que cotizacion salio un
  -- TC que despues la bitacora y la pantalla muestran como cierto. Ningun camino legitimo del
  -- gerente toca estas fechas: ni el guardado del plan, ni el resincronizado de modo fijo.
  -- Admin por role_key, no is_admin() (enum legacy): mismo criterio que la pantalla.
  -- Este bloque es el de REGISTRAR una fecha; borrarla tiene su propia regla abajo, porque el
  -- resincronizado de modo fijo (corre como el gerente, con la OT en Draft) la borra cuando
  -- reemplaza el TC de una cuota por el del plan.
  IF (NEW.invoice_exchange_rate_date IS DISTINCT FROM OLD.invoice_exchange_rate_date
      AND NEW.invoice_exchange_rate_date IS NOT NULL)
     OR (NEW.payment_exchange_rate_date IS DISTINCT FROM OLD.payment_exchange_rate_date
      AND NEW.payment_exchange_rate_date IS NOT NULL) THEN
    IF NOT (public.current_role_key() IS NOT DISTINCT FROM 'admin' OR public.is_collections_role()) THEN
      RAISE EXCEPTION 'EXCHANGE_RATE_FORBIDDEN: solo contabilidad (o un administrador) puede registrar de que cotizacion salio el tipo de cambio';
    END IF;
    SELECT wo.approval_status INTO v_approval_status
    FROM public.wo_payment_plan p
    JOIN public.work_orders wo ON wo.wo_id = p.wo_id
    WHERE p.plan_id = NEW.plan_id;
    IF v_approval_status IS DISTINCT FROM 'Approved' THEN
      RAISE EXCEPTION 'EXCHANGE_RATE_LOCKED: la fecha del tipo de cambio solo puede registrarse con la orden de trabajo aprobada';
    END IF;
  END IF;
  -- Borrarla tampoco queda libre (review de Codex sobre el PR de 1028-214): si el gerente
  -- borra la fecha sin tocar el TC, ese TC -- que salio de una cotizacion -- pasa a verse como
  -- escrito a mano o del plan. Fuera de Contabilidad o un admin, solo se borra en el
  -- resincronizado de modo fijo: el plan esta en 'fijo' y la cuota queda con el TC del plan,
  -- que no sale de ninguna cotizacion. Cualquier otro cambio del TC por el gerente ya lo
  -- rechazan los bloques de abajo.
  IF (NEW.invoice_exchange_rate_date IS DISTINCT FROM OLD.invoice_exchange_rate_date
      AND NEW.invoice_exchange_rate_date IS NULL)
     OR (NEW.payment_exchange_rate_date IS DISTINCT FROM OLD.payment_exchange_rate_date
      AND NEW.payment_exchange_rate_date IS NULL) THEN
    IF NOT (public.current_role_key() IS NOT DISTINCT FROM 'admin' OR public.is_collections_role()) THEN
      SELECT p.exchange_rate_mode, p.exchange_rate
      INTO v_exchange_rate_mode, v_plan_exchange_rate
      FROM public.wo_payment_plan p
      WHERE p.plan_id = NEW.plan_id;
      IF (NEW.invoice_exchange_rate_date IS DISTINCT FROM OLD.invoice_exchange_rate_date
          AND NOT (v_exchange_rate_mode = 'fijo'
                   AND NEW.invoice_exchange_rate IS NOT DISTINCT FROM v_plan_exchange_rate))
         OR (NEW.payment_exchange_rate_date IS DISTINCT FROM OLD.payment_exchange_rate_date
          AND NOT (v_exchange_rate_mode = 'fijo'
                   AND NEW.payment_exchange_rate IS NOT DISTINCT FROM v_plan_exchange_rate)) THEN
        RAISE EXCEPTION 'EXCHANGE_RATE_FORBIDDEN: solo contabilidad (o un administrador) puede borrar de que cotizacion salio el tipo de cambio';
      END IF;
    END IF;
  END IF;

  IF NEW.invoice_exchange_rate IS DISTINCT FROM OLD.invoice_exchange_rate THEN
    IF OLD.status <> 'Pending' THEN
      RAISE EXCEPTION 'EXCHANGE_RATE_LOCKED: el tipo de cambio de facturacion de esta cuota ya esta congelado';
    END IF;
    -- Cobranzas Fase 6 (decision del operador Q49): el modo del plan ya no decide SI se puede
    -- tocar el TC, solo con que valor se autocompleta. En los dos modos, quien factura puede
    -- corregirlo -- escribirlo a mano o traerlo de una fecha del calendario.
    --
    -- v_capturando_al_facturar es la ventana donde eso vale: la MISMA sentencia que pasa la
    -- cuota de Pendiente a Facturada. Fuera de esa ventana, el modo fijo sigue exigiendo que
    -- el TC coincida con el del plan, porque mientras la cuota sigue Pendiente el trigger
    -- trg_wo_payment_plan_sync_fixed_installments le copia el TC del plan: dejar otro valor
    -- ahi solo duraria hasta la proxima edicion del plan.
    -- En modo fijo, que el valor nuevo COINCIDA con el del plan no es una captura: es el
    -- resincronizado automatico de trg_wo_payment_plan_sync_fixed_installments, que corre
    -- cuando el gerente edita el TC del plan, con la OT todavia en Draft y sin rol de
    -- cobranza. Ese camino no pasa por los chequeos de abajo -- si pasara, editar el plan
    -- quedaria roto.
    IF NOT (v_exchange_rate_mode = 'fijo'
            AND NEW.invoice_exchange_rate IS NOT DISTINCT FROM v_plan_exchange_rate) THEN

      IF v_approval_status IS DISTINCT FROM 'Approved' THEN
        RAISE EXCEPTION 'EXCHANGE_RATE_LOCKED: el tipo de cambio de facturacion solo puede capturarse una vez que la orden de trabajo fue aprobada';
      END IF;
      SELECT is_admin() OR public.is_collections_role() INTO v_is_accounting_or_admin;
      IF NOT v_is_accounting_or_admin THEN
        RAISE EXCEPTION 'EXCHANGE_RATE_FORBIDDEN: solo contabilidad (o un administrador) puede capturar el tipo de cambio de facturacion por cuota';
      END IF;

      -- Y en modo fijo, apartarse del TC del plan solo vale en la MISMA sentencia que factura
      -- la cuota: mientras sigue Pendiente, el resincronizado se lo volveria a pisar.
      IF v_exchange_rate_mode = 'fijo'
         AND NOT (OLD.status = 'Pending' AND NEW.status = 'Invoiced') THEN
        RAISE EXCEPTION 'EXCHANGE_RATE_LOCKED: en modo fijo, el tipo de cambio de facturacion solo se puede apartar del TC del plan al facturar la cuota';
      END IF;
    END IF;
  END IF;

  IF NEW.payment_exchange_rate IS DISTINCT FROM OLD.payment_exchange_rate THEN
    IF OLD.status = 'Completed' THEN
      RAISE EXCEPTION 'EXCHANGE_RATE_LOCKED: el tipo de cambio de pago de esta cuota ya esta congelado';
    END IF;
    IF v_exchange_rate_mode = 'variable' THEN
      IF OLD.status = 'Pending' THEN
        RAISE EXCEPTION 'EXCHANGE_RATE_LOCKED: el tipo de cambio de pago solo puede capturarse una vez facturada la cuota';
      END IF;
      IF v_approval_status IS DISTINCT FROM 'Approved' THEN
        RAISE EXCEPTION 'EXCHANGE_RATE_LOCKED: el tipo de cambio de pago solo puede capturarse una vez que la orden de trabajo fue aprobada';
      END IF;
      SELECT is_admin() OR public.is_collections_role() INTO v_is_accounting_or_admin;
      IF NOT v_is_accounting_or_admin THEN
        RAISE EXCEPTION 'EXCHANGE_RATE_FORBIDDEN: solo contabilidad (o un administrador) puede capturar el tipo de cambio de pago por cuota';
      END IF;
    END IF;
    -- Cobranzas Fase 6 (Q49), extendida al TC de PAGO el 2026-10-21: el modo decide con que
    -- valor se autocompleta, no si se puede corregir. En modo fijo, apartarse del TC del plan
    -- vale solo en la MISMA sentencia que cobra la cuota -- la misma ventana que ya tenia el
    -- TC de facturacion. Antes el dialogo de cobro ofrecia un TC editable y, en fijo, cobrar
    -- con otro valor revento con EXCHANGE_RATE_LOCKED: la cuota quedaba sin poder cobrarse.
    IF v_exchange_rate_mode = 'fijo'
       AND NEW.payment_exchange_rate IS DISTINCT FROM v_plan_exchange_rate
       AND NOT (OLD.status IN ('Invoiced', 'Overdue') AND NEW.status = 'Completed') THEN
      RAISE EXCEPTION 'EXCHANGE_RATE_LOCKED: en modo fijo, el tipo de cambio de pago solo se puede apartar del TC del plan al cobrar la cuota';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- Decision del operador 2026-09-10 (misma sesion, tras acotar "Team can manage
-- payment plans/installments" a solo el gerente del encargo en
-- 20260908150000_0722-156b_plan_insert_guard.sql): collections_analyst nunca tuvo
-- NINGUN camino de escritura RLS hacia wo_payment_installments -- la unica policy de
-- escritura para no-admin era "Team can manage..."/ahora "Manager can manage..."
-- (nunca colections_analyst, is_engagement_team_member() no lo contempla -- ver
-- 20260826221706_0817-180_grant_hr_engagement_work_order.sql) y la unica policy
-- department-scope existente ("payment_installments firm read") es de solo lectura.
-- Sin esto, isStatusEditable (WorkOrderEdit.tsx: admin O collections_analyst, con la
-- OT Approved) habilitaba en pantalla 3 capacidades -- transicion de estado,
-- correccion de fecha de Cobranza, y captura de TC por cuota en modo Variable -- que
-- en la practica fallaban en silencio (UPDATE de 0 filas, sin error, sin .select()
-- encadenado en ninguna de las 3 mutaciones) para cualquier collections_analyst.
-- Se agrega UNA policy de UPDATE (no INSERT/DELETE -- collections_analyst nunca crea
-- ni borra cuotas, es tarea exclusiva del gerente) para el rol puntual -- el resto de
-- las reglas (transicion legal de estado, freeze por status, rol/aprobacion para las 2
-- columnas de TC) ya las aplica el trigger de este mismo archivo, independientemente
-- de quien pase esta policy.
-- Idempotente: mismo motivo que en las migraciones de 0820-182/0828-185/0828-186 -- posible
-- prototipo manual previo en Dev 2.0.
DROP POLICY IF EXISTS "Accounting can update payment installments" ON public.wo_payment_installments;

-- Cobranzas Fase 1 (2026-10-15, decision del operador Q58): la policy se abre a
-- is_collections_role() -- accounting_manager ademas de collections_analyst. Hasta ahora el
-- Gerente de Contabilidad veia en pantalla las acciones de cobranza (isStatusEditable las
-- habilita para su rol) pero su UPDATE no pasaba ninguna policy: fallaba en silencio,
-- exactamente el mismo desfase que esta policy habia venido a corregir para
-- collections_analyst. accounting_analyst (Analista de Contabilidad) sigue fuera: solo
-- trabaja solicitudes de fondos.
CREATE POLICY "Accounting can update payment installments" ON public.wo_payment_installments
  FOR UPDATE
  TO authenticated
  USING (public.is_collections_role())
  WITH CHECK (public.is_collections_role());
