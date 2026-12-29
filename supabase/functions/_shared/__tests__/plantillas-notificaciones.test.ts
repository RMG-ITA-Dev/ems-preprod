import { describe, it, expect } from "vitest";
import {
  renderizarCorreoNotificacion,
  tiposConPlantilla,
  TipoSinPlantilla,
} from "../plantillas/notificaciones.ts";
import { rutaDeNotificacion, urlAbsoluta } from "../plantillas/rutas.ts";

const URL_APP = "https://ems.ruizmier.com";

const base = (parche: Record<string, unknown> = {}) => ({
  typeKey: "wo.submitted_partner",
  entityId: "wo-1",
  payload: {},
  urlApp: URL_APP,
  nombre: "Ana",
  ...parche,
});

/**
 * Los tipos con correo, tal como los fija la migración 20261209090000 (bugs/notif-ot/plan_v2.md
 * §3.1): exactamente estos 25 tienen `email_enabled = true`. Es una lista EXPLÍCITA a propósito:
 * antes se infería del seed 02, que ya no describe el catálogo final. Si la migración cambia qué
 * tipos mandan correo, se cambia esta lista y las plantillas en el mismo commit.
 */
const TIPOS_CON_CORREO = [
  "auth.role.changed",
  "client.pending_activation",
  "client.rejected",
  "engagement.owners.changed",
  "wo.submitted_partner",
  "wo.submitted_risk",
  "wo.risk.resubmitted",
  "wo.rejected_partner",
  "wo.rejected_risk",
  "wo.approval_reverted",
  "wo.emergency.deadline_near",
  "wo.emergency.deadline_passed",
  "wo.emergency.step1_done",
  "fund.request.submitted_for_approval",
  "fund.disbursement.done",
  "fund.settlement.recorded",
  "fund.settlement.confirmed",
  "fund.expense.expired",
  "wo.installment.confirmed",
  "wo.installment.not_confirmed",
  "wo.installment.billed",
  "wo.installment.note_added",
  "wo.billing_request.sent",
  "wo.billing_request.returned",
  "digest.daily",
];

/** Los tipos que dejaron de mandar correo individual: sus textos se quitaron. */
const TIPOS_SIN_CORREO = [
  "timesheet.own_submit_confirmed",
  "timesheet.team_submitted_for_approval",
  "timesheet.reminder.daily",
  "approval.reminder.weekly",
  "fund.reminder.weekly",
  "wo.installment.reminder.weekly",
  "engagement.created",
  "engagement.staffing.changed",
  "engagement.ending_soon",
  "engagement.sqr_assigned",
  "engagement.encargado_assigned",
  "engagement.specialist_assigned",
  "wo.payment_plan.pending_approval",
  "wo.installment.confirmation_pending",
  "wo.installment.billing_late",
  "wo.installment.expense_row_created",
  "wo.installment.adjustment_added",
  "fund.expenses.all_reviewed",
  "fund.request.closed",
  "fund.request.cancelled",
  "fund.expense.returned_no_support",
  "fund.expense.iva_penalty",
  "fund.expense.deadline_reminder",
  "fund.expense.approval_reminder",
  "fund.expense.review_reminder",
  "fund.expense.manager_auto_approved",
  "fund.expense.review_auto_approved",
  "fund.expense.rejected_by_accounting",
];

describe("cobertura contra el catálogo final", () => {
  it("son 25 tipos y no hay repetidos", () => {
    expect(TIPOS_CON_CORREO).toHaveLength(25);
    expect(new Set(TIPOS_CON_CORREO).size).toBe(25);
  });

  it("todo tipo con correo tiene plantilla y no sobra ninguna", () => {
    // Faltante: el drenaje lo descubriría en producción lanzando TipoSinPlantilla.
    // Sobrante: texto muerto que alguien cree vigente.
    expect([...tiposConPlantilla()].sort()).toEqual([...TIPOS_CON_CORREO].sort());
  });

  it("los tipos que dejaron de mandar correo individual no tienen plantilla", () => {
    const conPlantilla = new Set(tiposConPlantilla());
    expect(TIPOS_SIN_CORREO.filter((t) => conPlantilla.has(t))).toEqual([]);
    for (const typeKey of TIPOS_SIN_CORREO) {
      expect(() => renderizarCorreoNotificacion(base({ typeKey })), typeKey).toThrow(TipoSinPlantilla);
    }
  });

  it("todo tipo con correo rinde con un payload mínimo, con asunto y cuerpo", () => {
    for (const typeKey of TIPOS_CON_CORREO) {
      const correo = renderizarCorreoNotificacion(base({ typeKey, payload: {} }));
      expect(correo.asunto.length, typeKey).toBeGreaterThan(0);
      expect(correo.cuerpoTexto, typeKey).toContain("Estimado/a Ana:");
      expect(correo.adjuntos, typeKey).toHaveLength(2);
    }
  });

  it("todo tipo con correo llega a una pantalla", () => {
    // El hermano del de arriba, para la OTRA mitad del correo: tener plantilla no sirve si el
    // botón lleva a la portada. Los dos ruteadores despachan por criterios distintos sobre los
    // mismos datos (`notificationRoute()` por `module_key`, este por prefijo del `type_key`), así
    // que "está cubierto en la app" no implica "está cubierto acá".
    //
    // `digest.daily` queda fuera: no tiene una ruta única, cada bloque del resumen lleva a la suya
    // (`rutaDeBloqueResumen`, probado en plantillas-resumen.test.ts).
    const sinRuta = TIPOS_CON_CORREO.filter((t) => t !== "digest.daily").filter(
      (typeKey) =>
        rutaDeNotificacion({
          typeKey,
          entityId: "entidad-1",
          payload: { fund_request_id: "fr-1", staff_id: "staff-1" },
        }) === null,
    );
    expect(sinRuta).toEqual([]);
  });

  it("todo botón de un tipo con correo es un enlace absoluto a la aplicación", () => {
    for (const typeKey of TIPOS_CON_CORREO.filter((t) => t !== "digest.daily")) {
      const correo = renderizarCorreoNotificacion(
        base({
          typeKey,
          entityId: "entidad-1",
          payload: { fund_request_id: "fr-1", staff_id: "staff-1" },
        }),
      );
      expect(correo.cuerpoHtml, typeKey).toContain(`href="${URL_APP}/`);
    }
  });

  it("el acuse de la boleta propia lleva a la hoja de tiempo, no a la portada", () => {
    // El ruteador conserva la rama aunque el tipo ya no mande correo: espeja `notificationRoute`.
    for (const typeKey of ["timesheet.own_submit_confirmed"]) {
      expect(rutaDeNotificacion({ typeKey, entityId: "period-1" })).toBe("/timesheet");
      expect(
        urlAbsoluta(URL_APP, rutaDeNotificacion({ typeKey, entityId: "period-1" })),
      ).toBe("https://ems.ruizmier.com/timesheet");
    }
  });
});

describe("renderizarCorreoNotificacion — eventos", () => {
  it("arma asunto, cuerpo y enlace absoluto a la pantalla del registro", () => {
    const correo = renderizarCorreoNotificacion(base());

    expect(correo.asunto).toBe("Orden de trabajo pendiente de su aprobación");
    expect(correo.cuerpoTexto).toContain("Estimado/a Ana:");
    expect(correo.cuerpoTexto).toContain("https://ems.ruizmier.com/work-orders/wo-1");
    expect(correo.cuerpoHtml).toContain("https://ems.ruizmier.com/work-orders/wo-1");
  });

  it("los identificadores del payload bajan a detalles y no al texto", () => {
    // "Se cerro la solicitud FR-2026-2027 de BOB 1.500" obliga a redactar una frase por tipo.
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "fund.settlement.recorded",
        entityId: "fr-9",
        payload: { request_number: "FR-2026-2027", amount: 1500, currency: "BOB" },
      }),
    );

    expect(correo.asunto).toBe("Liquidación registrada");
    expect(correo.cuerpoTexto).toContain("- Solicitud: FR-2026-2027");
    // El comentario de arriba ya decia "BOB 1.500"; la linea salia "1500" a secas.
    expect(correo.cuerpoTexto).toContain("- Monto: BOB 1.500");
  });

  it("la confirmacion del movimiento se redacta segun el tipo de movimiento (Fase 4)", () => {
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "fund.settlement.confirmed",
        entityId: "fr-9",
        payload: {
          context: "reimbursement",
          amount: 350,
          currency: "BOB",
          confirmed_label: "08/10/2026 14:32",
          reference: "CH-123",
        },
      }),
    );

    expect(correo.asunto).toBe("Su reembolso fue pagado");
    expect(correo.cuerpoTexto).toContain("- Monto: BOB 350");
    expect(correo.cuerpoTexto).toContain("- Confirmado: 08/10/2026 14:32");
    expect(correo.cuerpoTexto).toContain("- Referencia: CH-123");
    expect(correo.cuerpoTexto).toContain("https://ems.ruizmier.com/fund-requests/fr-9");
  });

  it("un cambio de rol derivado de la categoria tiene otra redaccion", () => {
    const directo = renderizarCorreoNotificacion(
      base({ typeKey: "auth.role.changed", entityId: null, payload: { staff_id: "s-1" } }),
    );
    const porCategoria = renderizarCorreoNotificacion(
      base({
        typeKey: "auth.role.changed",
        entityId: null,
        payload: { staff_id: "s-1", source: "category" },
      }),
    );

    expect(directo.asunto).toBe("Su rol cambió");
    expect(porCategoria.asunto).toBe("Su categoría cambió");
    expect(porCategoria.cuerpoTexto).toContain("/staff/s-1");
  });

  it("1110-220: el rol nuevo Jefe de Secretaría sale con su nombre, no con la clave técnica", () => {
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "auth.role.changed",
        entityId: null,
        payload: { staff_id: "s-1", previous_role_key: "assistant", role_key: "secretariat_head" },
      }),
    );
    expect(correo.cuerpoTexto).toContain("- Rol actual: Jefe de Secretaría");
    expect(correo.cuerpoTexto).not.toContain("secretariat_head");
  });

  it("un cambio de rol muestra nombres legibles y conserva un role_key futuro como fallback", () => {
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "auth.role.changed",
        entityId: null,
        payload: { staff_id: "s-1", previous_role_key: "hr_analyst", role_key: "director" },
      }),
    );
    const desconocido = renderizarCorreoNotificacion(
      base({
        typeKey: "auth.role.changed",
        entityId: null,
        payload: { staff_id: "s-1", role_key: "future_role" },
      }),
    );
    const legacy = renderizarCorreoNotificacion(
      base({
        typeKey: "auth.role.changed",
        entityId: null,
        payload: { staff_id: "s-1", previous_role_key: "staff", role_key: "viewer" },
      }),
    );
    const legacyEspecialista = renderizarCorreoNotificacion(
      base({
        typeKey: "auth.role.changed",
        entityId: null,
        payload: {
          staff_id: "s-1",
          previous_role_key: "specialist_it",
          role_key: "specialist_tax",
        },
      }),
    );

    expect(correo.cuerpoTexto).toContain("- Rol anterior: Analista de Talento Humano");
    expect(correo.cuerpoTexto).toContain("- Rol actual: Director");
    expect(correo.cuerpoTexto).not.toContain("hr_analyst");
    expect(desconocido.cuerpoTexto).toContain("- Rol actual: future_role");
    expect(legacy.cuerpoTexto).toContain("- Rol anterior: Asistente");
    expect(legacy.cuerpoTexto).toContain("- Rol actual: Visualizador");
    expect(legacyEspecialista.cuerpoTexto).toContain("- Rol anterior: Especialista IT");
    expect(legacyEspecialista.cuerpoTexto).toContain("- Rol actual: Especialista Tax");
  });

  it("sin ruta el correo igual sale, pero SIN boton y sin enlace", () => {
    // El hecho ya ocurrio y vale por si mismo, asi que el correo sale igual. Lo que no sale es
    // el boton: hasta 2026-09-16 la ruta null se convertia en el origen pelado y el mensaje
    // llevaba "Ver solicitud" a la portada, que es la misma mentira que un enlace roto.
    const correo = renderizarCorreoNotificacion(
      base({ typeKey: "fund.settlement.recorded", entityId: null, payload: {} }),
    );

    expect(correo.cuerpoTexto).not.toContain("https://ems.ruizmier.com");
    expect(correo.cuerpoTexto).not.toContain("Ver solicitud");
    expect(correo.cuerpoHtml).not.toContain("<a href=");
    expect(correo.cuerpoHtml).not.toContain("copie esta direcci\u00f3n");
    // Y el aviso sigue estando: sin boton no es lo mismo que sin correo.
    expect(correo.cuerpoTexto).toContain("Estimado/a Ana:");
    expect(correo.cuerpoTexto).toContain("EMS 2.0 - Ruizmier");
  });

  it("la OT con plan de pagos le dice al Socio cuántas cuotas trae", () => {
    const con = renderizarCorreoNotificacion(
      base({
        typeKey: "wo.submitted_partner",
        entityId: "wo-1",
        payload: { engagement_code: "12-06", has_installments: true, installment_count: 4 },
      }),
    );
    expect(con.asunto).toBe("Orden de trabajo pendiente de su aprobación");
    expect(con.cuerpoTexto).toContain("Incluye un plan de pagos");
    expect(con.cuerpoTexto).toContain("- Cuotas del plan de pagos: 4");
    expect(con.cuerpoTexto).toContain("https://ems.ruizmier.com/work-orders/wo-1");

    const sin = renderizarCorreoNotificacion(
      base({
        typeKey: "wo.submitted_partner",
        entityId: "wo-1",
        payload: { engagement_code: "12-06", has_installments: false, installment_count: 0 },
      }),
    );
    expect(sin.cuerpoTexto).not.toContain("plan de pagos");
    expect(sin.cuerpoTexto).not.toContain("Cuotas del plan de pagos");
  });

  it("el paso 1 de una emergencia le pide su firma al Socio de Riesgos y lleva a /risks", () => {
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "wo.emergency.step1_done",
        entityId: "wo-9",
        payload: { engagement_code: "12-06", ruta: "risks" },
      }),
    );
    expect(correo.asunto).toBe("Orden de emergencia pendiente de su firma");
    expect(correo.cuerpoTexto).toContain("paso 2");
    expect(correo.cuerpoTexto).toContain("https://ems.ruizmier.com/risks/wo-9");
  });

  describe("cuotas del plan de pagos", () => {
    const cuota = (typeKey: string, payload: Record<string, unknown>) =>
      renderizarCorreoNotificacion(
        base({
          typeKey,
          entityId: "wo-3",
          payload: {
            engagement_code: "12-06",
            installment_number: 2,
            amount: 12500,
            currency: "BOB",
            ...payload,
          },
        }),
      );

    it("confirmada: encargo, cuota, fecha de facturación y quién confirmó", () => {
      const correo = cuota("wo.installment.confirmed", {
        invoice_date: "2026-12-15",
        confirmed_by_name: "Luis Pérez",
      });
      expect(correo.asunto).toBe("Cuota confirmada por el cliente");
      expect(correo.cuerpoTexto).toContain("- Encargo: 12-06");
      expect(correo.cuerpoTexto).toContain("- Cuota: 2");
      expect(correo.cuerpoTexto).toContain("- Monto: BOB 12.500");
      expect(correo.cuerpoTexto).toContain("- Confirmada por: Luis Pérez");
      expect(correo.cuerpoTexto).toContain("- Fecha de facturación: 15/12/2026");
      expect(correo.cuerpoTexto).toContain("https://ems.ruizmier.com/work-orders/wo-3");
    });

    it("no confirmada: la fecha nueva y el motivo salen en el detalle", () => {
      const correo = cuota("wo.installment.not_confirmed", {
        old_date: "2026-12-01",
        new_date: "2027-01-20",
        reason: "El cliente pidió esperar al cierre de gestión",
      });
      expect(correo.asunto).toBe("Cuota no confirmada por el cliente");
      expect(correo.cuerpoTexto).toContain("- Fecha anterior: 01/12/2026");
      expect(correo.cuerpoTexto).toContain("- Nueva fecha de facturación: 20/01/2027");
      expect(correo.cuerpoTexto).toContain("- Motivo: El cliente pidió esperar al cierre de gestión");
      expect(correo.cuerpoTexto).not.toContain("2027-01-20");
    });

    it("facturada y cobrada tienen cada una su redacción; sin contexto sale la base", () => {
      expect(cuota("wo.installment.billed", { context: "invoiced" }).asunto).toBe("Cuota facturada");
      expect(cuota("wo.installment.billed", { context: "completed" }).asunto).toBe("Cuota cobrada");
      expect(cuota("wo.installment.billed", {}).asunto).toBe("Cuota actualizada");
      expect(cuota("wo.installment.billed", { context: "otro" }).asunto).toBe("Cuota actualizada");
      expect(cuota("wo.installment.billed", { context: "invoiced" }).cuerpoTexto).toContain(
        "Se facturó una cuota",
      );
      expect(cuota("wo.installment.billed", { context: "completed" }).cuerpoTexto).toContain(
        "Se registró el cobro",
      );
    });

    it("facturada sin solicitud: su asunto, el motivo, quién facturó y el enlace al plan de pagos", () => {
      const correo = cuota("wo.installment.billed", {
        context: "invoiced_without_request",
        currency: "USD",
        reason: "Gerente de viaje, el cliente pidió la factura hoy",
        invoiced_by_name: "Ana Cobranza",
        invoice_date: "2026-12-26",
        invoice_exchange_rate: 6.97,
      });
      expect(correo.asunto).toBe("Cuota facturada sin solicitud del gerente");
      expect(correo.cuerpoTexto).toContain("sin la solicitud de facturación del gerente");
      expect(correo.cuerpoTexto).toContain("- Motivo: Gerente de viaje, el cliente pidió la factura hoy");
      expect(correo.cuerpoTexto).toContain("- Facturada por: Ana Cobranza");
      expect(correo.cuerpoTexto).toContain("- Fecha de facturación: 26/12/2026");
      expect(correo.cuerpoTexto).toContain("- Tipo de cambio: 6.97");
      expect(correo.cuerpoTexto).toContain("https://ems.ruizmier.com/work-orders/wo-3?tab=payment");
    });

    it("los avisos de cuota y de solicitud llevan a la pestaña del plan de pagos", () => {
      for (const typeKey of ["wo.installment.billed", "wo.installment.confirmed", "wo.billing_request.sent"]) {
        expect(rutaDeNotificacion({ typeKey, entityId: "wo-3" }), typeKey).toBe("/work-orders/wo-3?tab=payment");
      }
      expect(rutaDeNotificacion({ typeKey: "wo.approved_partner", entityId: "wo-3" })).toBe("/work-orders/wo-3");
    });

    it("nota de cuota: correo inmediato con el extracto, la cuota y el enlace a la OT", () => {
      const correo = cuota("wo.installment.note_added", {
        amount: null,
        excerpt: "El cliente pidió facturar a otra razón social antes del viernes",
      });
      expect(correo.asunto).toBe("Nota nueva en el plan de pagos");
      expect(correo.cuerpoTexto).toContain("Se agregó una nota en el plan de pagos");
      expect(correo.cuerpoTexto).toContain("- Cuota: 2");
      expect(correo.cuerpoTexto).toContain("- Nota: El cliente pidió facturar a otra razón social antes del viernes");
      expect(correo.cuerpoTexto).not.toContain("Monto");
      expect(correo.cuerpoTexto).toContain("https://ems.ruizmier.com/work-orders/wo-3");
    });

    it("nota del plan (sin cuota): no inventa la línea de cuota", () => {
      const correo = cuota("wo.installment.note_added", {
        amount: null,
        installment_number: null,
        excerpt: "Pendiente de contrato firmado",
      });
      expect(correo.cuerpoTexto).not.toContain("- Cuota:");
      expect(correo.cuerpoTexto).toContain("- Nota: Pendiente de contrato firmado");
    });
  });

  describe("responsables del encargo (D-26)", () => {
    const payloadBase = {
      engagement_code: "12-06",
      engagement_name: "Auditoría Externa 2026",
      client_name: "ACME S.A.",
    };

    it("quien entra recibe el texto base, con botón y el cargo", () => {
      const correo = renderizarCorreoNotificacion(
        base({
          typeKey: "engagement.owners.changed",
          entityId: "eng-1",
          payload: {
            ...payloadBase,
            role_label: "Gerente general",
            changes: [{ role: "manager", direction: "in" }],
          },
        }),
      );
      expect(correo.asunto).toBe("Cambios en responsables del encargo");
      expect(correo.cuerpoTexto).toContain("- Cargo: Gerente general");
      expect(correo.cuerpoTexto).toContain("- Encargo: 12-06 \u2014 Auditoría Externa 2026");
      expect(correo.cuerpoTexto).toContain("https://ems.ruizmier.com/engagements/eng-1");
      // Un solo cambio no necesita la línea compuesta.
      expect(correo.cuerpoTexto).not.toContain("- Cambios:");
    });

    it("quien solo sale (context out) recibe la variante de salida, sin botón", () => {
      const correo = renderizarCorreoNotificacion(
        base({
          typeKey: "engagement.owners.changed",
          entityId: "eng-1",
          payload: {
            ...payloadBase,
            context: "out",
            role_label: "Socio",
            changes: [{ role: "partner", direction: "out" }],
          },
        }),
      );
      expect(correo.asunto).toBe("Dejó de ser responsable de un encargo");
      expect(correo.cuerpoTexto).toContain("Ya no figura como responsable");
      expect(correo.cuerpoTexto).toContain("- Cargo: Socio");
      expect(correo.cuerpoTexto).not.toContain("https://ems.ruizmier.com");
      expect(correo.cuerpoHtml).not.toContain("<a href=");
    });

    it("la variante de entrada explícita existe", () => {
      const correo = renderizarCorreoNotificacion(
        base({
          typeKey: "engagement.owners.changed",
          entityId: "eng-1",
          payload: { ...payloadBase, context: "in", role_label: "Socio" },
        }),
      );
      expect(correo.asunto).toBe("Lo designaron responsable de un encargo");
    });

    it("entrar a un cargo y salir de otro en el mismo guardado sale en una sola línea", () => {
      const correo = renderizarCorreoNotificacion(
        base({
          typeKey: "engagement.owners.changed",
          entityId: "eng-1",
          payload: {
            ...payloadBase,
            role_label: "Socio",
            changes: [
              { role: "partner", direction: "in" },
              { role: "manager", direction: "out" },
            ],
          },
        }),
      );
      expect(correo.cuerpoTexto).toContain("- Cambios: Entra como Socio; sale como Gerente general");
      // El cargo suelto sobra cuando la línea compuesta ya lo dice.
      expect(correo.cuerpoTexto).not.toContain("- Cargo:");
    });

    it("con changes mal formado no lanza y cae al cargo ya resuelto", () => {
      const correo = renderizarCorreoNotificacion(
        base({
          typeKey: "engagement.owners.changed",
          entityId: "eng-1",
          payload: { ...payloadBase, role_label: "SQR", changes: "roto" },
        }),
      );
      expect(correo.cuerpoTexto).toContain("- Cargo: SQR");
    });
  });

  it("los gastos vencidos llevan a la pantalla de gastos de su solicitud", () => {
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "fund.expense.expired",
        entityId: "fre-1",
        payload: { fund_request_id: "fr-9", request_number: "SF-1", expense_count: 2 },
      }),
    );
    expect(correo.asunto).toBe("Gastos vencidos en su solicitud de fondos");
    expect(correo.cuerpoTexto).toContain("- Gastos: 2");
    expect(correo.cuerpoTexto).toContain("https://ems.ruizmier.com/fund-requests/fr-9/expenses");
  });

  it("el plazo vencido sin ningún gasto tiene su propia redacción", () => {
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "fund.expense.expired",
        entityId: "fr-9",
        payload: { fund_request_id: "fr-9", request_number: "SF-1", deadline: "2027-01-03", context: "no_expenses" },
      }),
    );
    expect(correo.asunto).toBe("Venció el plazo para registrar gastos de su solicitud de fondos");
    expect(correo.cuerpoTexto).toContain("no tiene gastos registrados");
    expect(correo.cuerpoTexto).toContain("- Plazo: 03/01/2027");
    expect(correo.cuerpoTexto).not.toContain("- Gastos:");
  });

  it("el desembolso dice hasta cuándo registrar y enviar gastos", () => {
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "fund.disbursement.done",
        entityId: "fr-9",
        payload: { request_number: "SF-1", expense_deadline: "2027-01-03" },
      }),
    );
    expect(correo.cuerpoTexto).toContain("- Registrar y enviar gastos hasta: 03/01/2027");
  });

  it("con el encargo sin código se identifica por su nombre", () => {
    // `engagement_code` es nullable en la tabla y el disparador lo manda como cadena vacía.
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "engagement.owners.changed",
        entityId: "eng-1",
        payload: { engagement_code: "", engagement_name: "Auditoria Externa 2026" },
      }),
    );
    expect(correo.cuerpoTexto).toContain("- Encargo: Auditoria Externa 2026");
  });

  it("el rechazo de un cliente lleva el motivo y el digest se desvía al resumen", () => {
    const rechazo = renderizarCorreoNotificacion(
      base({
        typeKey: "client.rejected",
        entityId: "cli-1",
        payload: { client_legal_name: "ACME S.A.", rejection_reason: "NIT duplicado" },
      }),
    );
    expect(rechazo.cuerpoTexto).toContain("- Motivo del rechazo: NIT duplicado");
    expect(rechazo.cuerpoTexto).toContain("https://ems.ruizmier.com/clients/cli-1");

    const resumen = renderizarCorreoNotificacion(
      base({
        typeKey: "digest.daily",
        entityId: null,
        payload: { urgent: true, blocks: { congrats: {} } },
      }),
    );
    expect(resumen.asunto).toBe("URGENTE — Resumen diario EMS");
  });

  it("un tipo sin texto falla ruidoso en vez de mandar un correo vacio", () => {
    expect(() => renderizarCorreoNotificacion(base({ typeKey: "client.created" }))).toThrow(
      TipoSinPlantilla,
    );
  });

  it("las fechas del payload salen en DD/MM/YYYY y no en ISO", () => {
    // `emergency_deadline_at` es una columna `date`, asi que jsonb la serializa "2026-09-18" y
    // String() la dejaba pasar tal cual hasta el correo. Regla 3 de AGENTS.md.
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "wo.emergency.deadline_passed",
        entityId: "wo-1",
        payload: { deadline: "2026-09-18" },
      }),
    );

    expect(correo.cuerpoTexto).toContain("- Plazo: 18/09/2026");
    expect(correo.cuerpoTexto).not.toContain("2026-09-18");
    expect(correo.cuerpoHtml).toContain("18/09/2026");
  });

  it("el otro disparo del mismo plazo tambien formatea", () => {
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "wo.emergency.deadline_near",
        entityId: "wo-1",
        payload: { deadline: "2026-12-01", days_left: 3 },
      }),
    );

    expect(correo.cuerpoTexto).toContain("- Plazo: 01/12/2026");
  });

  it("el dia no se corre por zona horaria", () => {
    // `new Date("2026-01-01")` es medianoche UTC; formatearla en La Paz (UTC-4) devuelve el 31 de
    // diciembre. Por eso el formateo reordena texto y no construye un Date.
    const correo = renderizarCorreoNotificacion(
      base({ typeKey: "wo.emergency.deadline_passed", entityId: "wo-1", payload: { deadline: "2026-01-01" } }),
    );

    expect(correo.cuerpoTexto).toContain("- Plazo: 01/01/2026");
    expect(correo.cuerpoTexto).not.toContain("31/12/2025");
  });

  it("solo formatea las claves declaradas como fecha, no el texto libre", () => {
    // Una observacion que el usuario escriba con forma de fecha es texto suyo, no un dato de
    // calendario: reordenarla seria corromperla.
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "fund.disbursement.done",
        entityId: "fr-1",
        payload: { notes: "2026-09-18" },
      }),
    );

    expect(correo.cuerpoTexto).toContain("- Observaciones: 2026-09-18");
  });

  it("una fecha que no calza el patron sale tal cual en vez de perderse", () => {
    const correo = renderizarCorreoNotificacion(
      base({ typeKey: "wo.emergency.deadline_passed", entityId: "wo-1", payload: { deadline: "sin definir" } }),
    );

    expect(correo.cuerpoTexto).toContain("- Plazo: sin definir");
  });

  it("el monto lleva separador de miles y no decimales", () => {
    // jsonb manda 1500.00 y JSON.parse lo vuelve 1500; String() lo imprimia pelado. Regla 4 de
    // AGENTS.md: miles separados, cero decimales.
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "fund.settlement.recorded",
        entityId: "fr-9",
        payload: { amount: 1234567.89, currency: "USD" },
      }),
    );

    expect(correo.cuerpoTexto).toContain("- Monto: USD 1.234.568");
  });

  it("sin moneda en el payload el monto igual sale formateado", () => {
    const correo = renderizarCorreoNotificacion(
      base({ typeKey: "fund.settlement.recorded", entityId: "fr-9", payload: { amount: 9500 } }),
    );

    expect(correo.cuerpoTexto).toContain("- Monto: 9.500");
  });

  it("la moneda no ocupa una linea propia", () => {
    // "Moneda: BOB" como detalle suelto no le dice nada a nadie: viaja pegada al monto.
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "fund.settlement.recorded",
        entityId: "fr-9",
        payload: { amount: 100, currency: "BOB" },
      }),
    );

    expect(correo.cuerpoTexto).not.toContain("Moneda:");
    expect(correo.cuerpoTexto).toContain("- Monto: BOB 100");
  });

  it("un monto que no es numero sale tal cual en vez de perderse", () => {
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "fund.settlement.recorded",
        entityId: "fr-9",
        payload: { amount: "por definir", currency: "BOB" },
      }),
    );

    expect(correo.cuerpoTexto).toContain("- Monto: por definir");
  });

  it("escapa el payload: lo escriben los usuarios", () => {
    const correo = renderizarCorreoNotificacion(
      base({ typeKey: "fund.disbursement.done", entityId: "fr-1", payload: { notes: "<script>x</script>" } }),
    );
    expect(correo.cuerpoHtml).not.toContain("<script>");
    expect(correo.cuerpoHtml).toContain("&lt;script&gt;");
  });
});
describe("rutas", () => {
  it("la asignacion de especialista no lleva a ninguna pantalla", () => {
    // No es `sin_ruta` —`ita_manager` y `tax_manager` SI tienen `engagement.read`—: lo que les
    // falta es la FILA, porque `list_portfolio_engagements()` (BUG 0828-185) resuelve su
    // portafolio por `manager_id`, no por las columnas de especialista. Espejo de
    // `notificationRoute` en src/lib/notifications.ts.
    expect(
      rutaDeNotificacion({ typeKey: "engagement.specialist_assigned", entityId: "eng-1" }),
    ).toBeNull();

    // Y el resto del modulo sigue entrando por la rama generica.
    expect(
      rutaDeNotificacion({ typeKey: "engagement.sqr_assigned", entityId: "eng-1" }),
    ).toBe("/engagements/eng-1");
  });

  it("R14: owners.changed de quien solo cambia en cargos de especialista sale sin enlace (D-62 lo dejo como unico aviso)", () => {
    const ruta = (changes: unknown) =>
      rutaDeNotificacion({ typeKey: "engagement.owners.changed", entityId: "eng-1", payload: { changes } });
    expect(ruta([{ role: "specialist_it", direction: "in" }])).toBeNull();
    expect(ruta([{ role: "specialist_tax", direction: "out" }])).toBeNull();
    expect(ruta([{ role: "specialist_it", direction: "in" }, { role: "specialist_tax", direction: "in" }])).toBeNull();
    // Con otro cargo de por medio, o sin cambios propios (admin) / sin `changes`, conserva el enlace.
    expect(ruta([{ role: "specialist_it", direction: "in" }, { role: "manager", direction: "out" }]))
      .toBe("/engagements/eng-1");
    expect(ruta([])).toBe("/engagements/eng-1");
    expect(rutaDeNotificacion({ typeKey: "engagement.owners.changed", entityId: "eng-1" })).toBe("/engagements/eng-1");
    expect(ruta([{ role: "partner", direction: "in" }])).toBe("/engagements/eng-1");
  });

  it("R14: el correo de quien solo entra como especialista sale sin botón ni enlace", () => {
    const correo = renderizarCorreoNotificacion(
      base({
        typeKey: "engagement.owners.changed",
        entityId: "eng-1",
        payload: {
          engagement_code: "12-06",
          engagement_name: "Auditoría Externa 2026",
          client_name: "ACME S.A.",
          role_label: "Gerente especialista ITA",
          changes: [{ role: "specialist_it", direction: "in" }],
        },
      }),
    );
    expect(correo.asunto).toBe("Cambios en responsables del encargo");
    expect(correo.cuerpoTexto).toContain("- Cargo: Gerente especialista ITA");
    expect(correo.cuerpoTexto).not.toContain("https://ems.ruizmier.com");
    expect(correo.cuerpoHtml).not.toContain("<a href=");
  });

  it("un gasto lleva a la pantalla de gastos de SU solicitud", () => {
    // entity_id es el fre_id, que no es parametro de ninguna ruta.
    const ruta = rutaDeNotificacion({
      typeKey: "fund.expense.returned_no_support",
      entityId: "fre-1",
      payload: { fund_request_id: "fr-7" },
    });
    expect(ruta).toBe("/fund-requests/fr-7/expenses");
  });

  it("el consolidado se emite sobre la solicitud, no sobre un gasto", () => {
    const ruta = rutaDeNotificacion({
      typeKey: "fund.expenses.all_reviewed",
      entityId: "fr-7",
      payload: {},
    });
    expect(ruta).toBe("/fund-requests/fr-7/expenses");
  });

  describe("sin_ruta: el destinatario no puede abrir la pantalla", () => {
    // Quien decide es `notify_staff`, al encolar: es el unico momento con el rol del
    // destinatario a la vista. Aca no hay sesion contra la cual chequear permisos, asi que el
    // renderizador solo obedece la marca. Antes habia una excepcion a mano para dos tipos de
    // encargo; esto cubre la clase entera.
    it("apaga el enlace sea cual sea el modulo", () => {
      const casos = [
        { typeKey: "wo.submitted_risk", entityId: "wo-1" },
        { typeKey: "wo.payment_plan.pending_approval", entityId: "wo-1" },
        { typeKey: "engagement.sqr_assigned", entityId: "eng-1" },
        { typeKey: "engagement.encargado_assigned", entityId: "eng-1" },
        { typeKey: "fund.request.approved", entityId: "fr-1" },
      ];
      for (const caso of casos) {
        expect(rutaDeNotificacion({ ...caso, payload: { sin_ruta: true } }), caso.typeKey)
          .toBeNull();
      }
    });

    // 1028-213 (D-17, AC-32): los avisos de Riesgos llevan a /risks/:woId cuando notify_staff marca
    // payload.ruta = 'risks'; sin la marca (otros roles) siguen a /work-orders/:id.
    it("los avisos de Riesgos van a /risks/:woId con payload.ruta = 'risks'", () => {
      // step1_done: lo recibe el risk_partner, que debe firmar el paso 2 en /risks (review R3-1).
      for (const typeKey of [
        "wo.submitted_risk",
        "wo.risk.resubmitted",
        "wo.emergency.step1_done",
        "wo.emergency.deadline_passed",
      ]) {
        expect(rutaDeNotificacion({ typeKey, entityId: "wo-9", payload: { ruta: "risks" } }), typeKey)
          .toBe("/risks/wo-9");
        expect(rutaDeNotificacion({ typeKey, entityId: "wo-9" }), typeKey).toBe("/work-orders/wo-9");
      }
      // La marca solo aplica a esos cuatro tipos y sin_ruta sigue ganando.
      expect(rutaDeNotificacion({ typeKey: "wo.approved_partner", entityId: "wo-9", payload: { ruta: "risks" } }))
        .toBe("/work-orders/wo-9");
      expect(rutaDeNotificacion({ typeKey: "wo.submitted_risk", entityId: "wo-9", payload: { ruta: "risks", sin_ruta: true } }))
        .toBeNull();
    });

    it("gana sobre cualquier destino", () => {
      const ruta = rutaDeNotificacion({
        typeKey: "wo.rejected_partner",
        entityId: "wo-1",
        payload: { sin_ruta: true },
      });
      expect(ruta).toBeNull();
    });

    it("el borrado de encargo no rutea, aunque el destinatario tenga el permiso", () => {
      // No lo cubre `sin_ruta`: al admin no le falta `engagement.read`, lo que falta es la fila.
      // El borrado es duro (TG_OP='DELETE'), asi que el detalle solo puede dar "no disponible".
      expect(rutaDeNotificacion({ typeKey: "engagement.deleted", entityId: "eng-1" })).toBeNull();
      expect(rutaDeNotificacion({ typeKey: "engagement.finalized", entityId: "eng-1" }))
        .toBe("/engagements/eng-1");
    });

    it("sin la marca el enlace sale normal: no se apaga por las dudas", () => {
      // La marca la pone la base cuando corresponde. Un payload que no la trae es un
      // destinatario que SI puede entrar, y quitarle el enlace seria el error opuesto.
      expect(rutaDeNotificacion({ typeKey: "wo.submitted_risk", entityId: "wo-1" }))
        .toBe("/work-orders/wo-1");
      expect(
        rutaDeNotificacion({
          typeKey: "engagement.sqr_assigned",
          entityId: "eng-1",
          payload: { sin_ruta: false },
        }),
      ).toBe("/engagements/eng-1");
    });
  });

  it("urlAbsoluta no duplica la barra", () => {
    expect(urlAbsoluta("https://ems.ruizmier.com/", "/timesheet")).toBe(
      "https://ems.ruizmier.com/timesheet",
    );
  });
});

describe("solicitud de facturación (docs/plan-solicitud-facturacion.md)", () => {
  const solicitud = {
    contacts: [{ name: "Romy Cordero", email: "romy@cliente.test" }],
    cc_contacts: [
      { name: "Ariel Miranda", email: "ariel@cliente.test" },
      { name: "Eddy Robles", email: "eddy@cliente.test" },
    ],
    business_name: "Cliente <S.A.>",
    nit: "480265027",
    glosa: "Honorarios profesionales.\nCorresponde a: segunda cuota.",
    engagement_code: "2026.211.045",
    service_name: "Auditoría Externa",
    manager_name: "Ana Pérez",
    fiscal_close_date: "2026-12-31",
    installment_number: 2,
    installment_count: 3,
    percentage: 33.333333,
    currency: "USD",
    amount: 7536,
    wo_total: 22608.5,
    exchange_rate: 11.96,
    rate_date: "2026-12-19",
    amount_bob: 90130.56,
    payment_days: 60,
  };
  const correo = (payload: Record<string, unknown>) =>
    renderizarCorreoNotificacion(
      base({ typeKey: "wo.billing_request.sent", entityId: "wo-9", payload: { engagement_code: "2026.211.045", ...payload } }),
    );

  it("arma las tablas del Excel con centavos, TC y condición", () => {
    const { cuerpoTexto } = correo({ solicitud, amount: 7536, currency: "USD" });
    for (const esperado of [
      "Datos del contacto",
      "- Nombre y apellido: Romy Cordero",
      "- Correo: romy@cliente.test",
      "- Con copia a: Ariel Miranda <ariel@cliente.test>; Eddy Robles <eddy@cliente.test>",
      "Datos de la factura",
      "- NIT: 480265027",
      "- Importe USD (incluye impuestos): 7.536,00",
      "- Importe BOB (incluye impuestos): 90.130,56",
      "- Tipo de cambio: 11,96 (BCB, 19/12/2026)",
      "- Cuota: 2 de 3 (33,33 %)",
      "- Cierre del ejercicio: 31/12/2026",
      "- Honorario total de la OT: USD 22.608,50",
      "- Pago: En 60 días de emitida la factura fiscal",
    ]) {
      expect(cuerpoTexto).toContain(esperado);
    }
    // El monto no se repite redondeado en las líneas de detalle.
    expect(cuerpoTexto).not.toContain("Monto: USD 7.536");
  });

  it("la glosa conserva los saltos de línea y el HTML escapa", () => {
    const { cuerpoTexto, cuerpoHtml } = correo({ solicitud });
    expect(cuerpoTexto).toContain("- Glosa: Honorarios profesionales.\n    Corresponde a: segunda cuota.");
    expect(cuerpoHtml).toContain("Honorarios profesionales.<br />Corresponde a: segunda cuota.");
    expect(cuerpoHtml).toContain("Cliente &lt;S.A.&gt;");
    expect(cuerpoHtml).not.toContain("Cliente <S.A.>");
  });

  it("una cuota en BOB no muestra conversión", () => {
    const { cuerpoTexto } = correo({
      solicitud: { ...solicitud, currency: "BOB", amount: 5000, exchange_rate: null, amount_bob: null, rate_date: null },
    });
    expect(cuerpoTexto).toContain("- Importe BOB (incluye impuestos): 5.000,00");
    expect(cuerpoTexto).not.toContain("Tipo de cambio");
  });

  it("el reenvío tiene su propio asunto y lleva al plan de pagos", () => {
    const r = correo({ solicitud, context: "resent" });
    expect(r.asunto).toBe("Solicitud de facturación (reenvío)");
    expect(r.cuerpoTexto).toContain("/work-orders/wo-9");
  });

  it("sin foto no rompe: queda el aviso sin tablas", () => {
    const r = correo({});
    expect(r.asunto).toBe("Solicitud de facturación");
    expect(r.cuerpoTexto).not.toContain("Datos del contacto");
  });
});
