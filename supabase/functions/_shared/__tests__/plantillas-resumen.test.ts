import { describe, expect, it } from "vitest";
import { renderizarResumenDiario } from "../plantillas/resumen.ts";
import { renderizarCorreoNotificacion } from "../plantillas/notificaciones.ts";
import { rutaDeBloqueResumen } from "../plantillas/rutas.ts";

const URL_APP = "https://ems.ruizmier.com";

const resumen = (payload: Record<string, unknown>, nombre: string | null = "Ana") =>
  renderizarResumenDiario({ payload, urlApp: URL_APP, nombre });

/** Un payload con todos los bloques, con la forma exacta de `notif_emit_daily_digest`. */
const payloadCompleto = (): Record<string, unknown> => ({
  dedupe: "2026-12-07",
  date: "2026-12-07",
  is_monday: true,
  urgent: true,
  importance: "high",
  blocks: {
    // Se declaran en desorden a propósito: el orden lo decide la plantilla, no el payload.
    approved_wo: {
      urgent: false,
      items: [
        {
          engagement_code: "12-06",
          partner_approved: true,
          partner_by: "Luis Pérez",
          partner_date: "2026-12-04",
          risk_applies: true,
          risk_approved: false,
        },
      ],
    },
    ending_soon: {
      urgent: true,
      items: [
        { engagement_code: "15-01", engagement_name: "Revisión Limitada", end_date: "2026-12-08", days_left: 1 },
      ],
    },
    assignments: {
      urgent: false,
      items: [{ type: "engagement.sqr_assigned", context: null, engagement_code: "20-03", engagement_name: "Auditoría" }],
    },
    installments: {
      urgent: true,
      items: [
        {
          bucket: "overdue",
          engagement_code: "12-06",
          installment_number: 2,
          amount: 12500,
          currency: "BOB",
          invoice_date: "2026-12-01",
          confirmed: true,
          days_late: 6,
        },
        {
          bucket: "upcoming",
          engagement_code: "12-07",
          installment_number: 1,
          amount: 3000,
          currency: "USD",
          invoice_date: "2026-12-10",
          confirmed: false,
          days_late: null,
        },
      ],
    },
    expenses_approved_by_manager: {
      urgent: false,
      items: [{ engagement_code: "12-06", request_number: "SF-7", n: 3 }],
    },
    expenses_to_approve: {
      urgent: false,
      items: [{ engagement_code: "12-06", wo_id: "wo-1", count: 2, urgent: false }],
    },
    fund_deadlines: {
      urgent: true,
      items: [
        { kind: "requester", request_number: "SF-1", deadline: "2026-12-07", last_day: true, expense_count: 2 },
        { kind: "manager", request_number: "SF-2", deadline: "2026-12-10", last_day: false, expense_count: 1 },
      ],
    },
    returns: {
      urgent: false,
      items: [
        {
          type: "fund.expense.returned_no_support",
          request_number: "SF-1",
          reason: "Falta factura",
          description: "Taxi",
          amount: 80,
          currency: "BOB",
          penalty: null,
        },
      ],
    },
    own_hours: {
      urgent: false,
      overdue: { count: 1, missing_hours: 8, items: [{ week_start: "2026-11-30", missing_hours: 8 }] },
      reverted: { count: 1, items: [{ week_start: "2026-11-23" }] },
    },
    hours_to_approve: {
      urgent: true,
      items: [
        {
          engagement_code: "12-06",
          count: 2,
          urgent: true,
          people: [
            { name: "Carla Rojas", week_number: 48, week_start: "2026-11-23", sent_date: "2026-11-27", lines: 5, urgent: true },
            { name: "Diego Vaca", week_number: 49, week_start: "2026-11-30", sent_date: "2026-12-04", lines: 3, urgent: false },
          ],
        },
      ],
    },
    congrats: {},
  },
});

const posiciones = (texto: string, titulos: string[]) => titulos.map((t) => texto.indexOf(t));

describe("renderizarResumenDiario — asunto", () => {
  it("lleva URGENTE cuando el payload es urgente", () => {
    expect(resumen(payloadCompleto()).asunto).toBe("URGENTE — Resumen diario EMS");
  });

  it("sin urgencia el asunto es el normal", () => {
    const payload = {
      date: "2026-12-08",
      urgent: false,
      blocks: { assignments: { urgent: false, items: [{ type: "engagement.sqr_assigned", engagement_code: "1" }] } },
    };
    expect(resumen(payload).asunto).toBe("Resumen diario EMS");
  });

  it("urgent ausente cuenta como no urgente", () => {
    expect(resumen({ blocks: {} }).asunto).toBe("Resumen diario EMS");
  });
});

describe("renderizarResumenDiario — orden de bloques", () => {
  const titulos = [
    "Horas que le toca aprobar",
    "Cuotas vencidas",
    "Plazos de fondos",
    "Encargos por finalizar",
    "Sus horas pendientes",
    "Devoluciones y rechazos",
    "Gastos por aprobar",
    "Gastos aprobados por el gerente",
    "Cuotas por facturar",
    "Nuevas asignaciones",
    "Órdenes de trabajo aprobadas",
  ];

  it("los urgentes van primero en su orden y el resto sigue el orden fijo", () => {
    const { cuerpoTexto } = resumen(payloadCompleto());
    const p = posiciones(cuerpoTexto, titulos);
    expect(p.every((n) => n >= 0)).toBe(true);

    // Urgentes: horas, cuotas vencidas, plazos de fondos, encargos por finalizar. Luego: horas propias,
    // devoluciones, gastos por aprobar, gastos aprobados, cuotas por facturar, asignaciones, OT aprobadas.
    const esperado = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const orden = [...p.keys()].sort((a, b) => p[a] - p[b]);
    expect(orden).toEqual(esperado);
  });

  it("un bloque que podría ser urgente pero no lo es sigue el orden fijo, no sube", () => {
    const payload = {
      urgent: true,
      blocks: {
        own_hours: { urgent: false, overdue: { count: 1, items: [{ week_start: "2026-11-30", missing_hours: 4 }] } },
        installments: {
          urgent: false,
          items: [{ bucket: "upcoming", engagement_code: "1", installment_number: 1, amount: 10, currency: "BOB" }],
        },
        fund_deadlines: {
          urgent: true,
          items: [{ kind: "requester", request_number: "SF-1", deadline: "2026-12-07", last_day: true, expense_count: 1 }],
        },
      },
    };
    const { cuerpoTexto } = resumen(payload);
    const orden = ["Plazos de fondos", "Sus horas pendientes", "Cuotas por facturar"].map((t) => cuerpoTexto.indexOf(t));
    expect(orden[0]).toBeGreaterThan(-1);
    expect(orden[0]).toBeLessThan(orden[1]);
    expect(orden[1]).toBeLessThan(orden[2]);
  });

  it("marca como urgentes las secciones y los renglones que lo son", () => {
    const { cuerpoTexto, cuerpoHtml } = resumen(payloadCompleto());
    expect(cuerpoTexto).toContain("[URGENTE] Horas que le toca aprobar");
    expect(cuerpoTexto).toContain("(URGENTE)");
    expect(cuerpoTexto).not.toContain("[URGENTE] Sus horas pendientes");
    expect(cuerpoHtml).toContain(">URGENTE</strong>");
  });

  it("el botón lleva a la pantalla del primer bloque", () => {
    const { cuerpoTexto, cuerpoHtml } = resumen(payloadCompleto());
    expect(cuerpoTexto).toContain("Ir a aprobaciones de horas: https://ems.ruizmier.com/timesheet/approvals");
    expect(cuerpoHtml).toContain('href="https://ems.ruizmier.com/timesheet/approvals"');
  });

  it("cada bloque siguiente trae el enlace a su pantalla, con rutas que ya existen", () => {
    const { cuerpoTexto } = resumen(payloadCompleto());
    expect(cuerpoTexto).toContain("https://ems.ruizmier.com/work-orders");
    // O7: los gastos por aprobar abren la pestaña Gastos de la bandeja del gerente.
    expect(cuerpoTexto).toContain("https://ems.ruizmier.com/fund-requests/approvals?tab=expenses");
    expect(cuerpoTexto).toContain("https://ems.ruizmier.com/engagements");
    expect(cuerpoTexto).toContain("https://ems.ruizmier.com/timesheet");
  });

  it("el sin_ruta GLOBAL del payload se ignora: los enlaces se deciden por bloque (R6/M6)", () => {
    const { cuerpoTexto } = resumen({ ...payloadCompleto(), sin_ruta: true });
    expect(cuerpoTexto).toContain("https://ems.ruizmier.com/timesheet/approvals");
    expect(cuerpoTexto).toContain("https://ems.ruizmier.com/work-orders");
  });

  it("un bloque con sin_ruta pierde SOLO su enlace; el resto conserva el suyo y el botón pasa al primer bloque con ruta", () => {
    const base = payloadCompleto();
    const bloques = base.blocks as Record<string, Record<string, unknown>>;
    bloques.hours_to_approve = { ...bloques.hours_to_approve, sin_ruta: true };
    bloques.installments = { ...bloques.installments, sin_ruta: true };
    const { cuerpoTexto, cuerpoHtml } = resumen(base);
    // Sin enlace de horas por aprobar ni de cuotas, pero el contenido sale.
    expect(cuerpoTexto).toContain("Horas que le toca aprobar");
    expect(cuerpoTexto).not.toContain("https://ems.ruizmier.com/timesheet/approvals");
    expect(cuerpoTexto).not.toContain("https://ems.ruizmier.com/work-orders: ");
    // Las demás pantallas siguen con enlace y hay un botón (el primer bloque con ruta).
    expect(cuerpoTexto).toContain("https://ems.ruizmier.com/fund-requests");
    expect(cuerpoHtml).toContain("<a href=");
  });

  it("un rol sin permiso para NINGUNA pantalla recibe el resumen sin botón ni enlaces", () => {
    const base = payloadCompleto();
    const bloques = base.blocks as Record<string, Record<string, unknown>>;
    for (const clave of Object.keys(bloques)) bloques[clave] = { ...bloques[clave], sin_ruta: true };
    const { cuerpoTexto, cuerpoHtml } = resumen(base);
    expect(cuerpoTexto).not.toContain("https://ems.ruizmier.com");
    expect(cuerpoHtml).not.toContain("<a href=");
    expect(cuerpoTexto).toContain("Horas que le toca aprobar");
  });
});

describe("renderizarResumenDiario — felicitación", () => {
  it("sale sola cuando es el único bloque, con texto cálido y sin botón", () => {
    const correo = resumen({ date: "2026-12-07", is_monday: true, urgent: false, blocks: { congrats: {} } });
    expect(correo.asunto).toBe("Resumen diario EMS");
    expect(correo.cuerpoTexto).toContain("Estimado/a Ana:");
    expect(correo.cuerpoTexto).toContain("Felicitaciones");
    expect(correo.cuerpoTexto).toContain("Gracias por mantener todo al día");
    expect(correo.cuerpoTexto).not.toContain("Horas que le toca aprobar");
    expect(correo.cuerpoHtml).not.toContain("<a href=");
    expect(correo.cuerpoTexto).not.toContain("https://ems.ruizmier.com");
  });

  it("con otros bloques va como cierre, no como sección", () => {
    const correo = resumen({
      urgent: false,
      blocks: {
        assignments: { urgent: false, items: [{ type: "engagement.sqr_assigned", engagement_code: "20-03" }] },
        congrats: {},
      },
    });
    expect(correo.cuerpoTexto).toContain("Nuevas asignaciones");
    expect(correo.cuerpoTexto).toContain("no tiene horas ni gastos pendientes de aprobación");
    expect(correo.cuerpoTexto).not.toContain("Felicitaciones");
  });
});

describe("renderizarResumenDiario — fechas y moneda", () => {
  it("todas las fechas salen en DD/MM/YYYY y ninguna en ISO", () => {
    const { cuerpoTexto, cuerpoHtml } = resumen(payloadCompleto());
    expect(cuerpoTexto).toContain("Este es su resumen del 07/12/2026.");
    expect(cuerpoTexto).toContain("del 23/11/2026");
    expect(cuerpoTexto).toContain("enviada el 27/11/2026");
    expect(cuerpoTexto).toContain("Facturación: 01/12/2026");
    expect(cuerpoTexto).toContain("finaliza el 08/12/2026");
    expect(cuerpoTexto).toContain("el 04/12/2026");
    expect(cuerpoTexto).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(cuerpoHtml).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("el día no se corre por zona horaria", () => {
    const correo = resumen({
      blocks: {
        ending_soon: { urgent: false, items: [{ engagement_code: "1", end_date: "2026-01-01", days_left: 7 }] },
      },
    });
    expect(correo.cuerpoTexto).toContain("finaliza el 01/01/2026");
    expect(correo.cuerpoTexto).not.toContain("31/12/2025");
  });

  it("los montos llevan moneda, separador de miles y ningún decimal", () => {
    const { cuerpoTexto } = resumen(payloadCompleto());
    expect(cuerpoTexto).toContain("BOB 12.500");
    expect(cuerpoTexto).toContain("USD 3.000");
    expect(cuerpoTexto).toContain("BOB 80");

    const redondeo = resumen({
      blocks: {
        installments: {
          urgent: false,
          items: [{ bucket: "upcoming", engagement_code: "1", installment_number: 1, amount: 1234567.89, currency: "USD" }],
        },
      },
    });
    expect(redondeo.cuerpoTexto).toContain("USD 1.234.568");
  });

  it("la cuota vencida muestra el atraso y que el cliente la había confirmado", () => {
    const { cuerpoTexto } = resumen(payloadCompleto());
    expect(cuerpoTexto).toContain("Vencida: 12-06, cuota 2, BOB 12.500");
    expect(cuerpoTexto).toContain("6 días de atraso");
    expect(cuerpoTexto).toContain("6 días de atraso. Confirmada por el cliente");
    expect(cuerpoTexto).toContain("Próxima: 12-07, cuota 1, USD 3.000");
  });

  it("las cuotas vencidas salen de MÁS a MENOS días de atraso; luego las próximas por fecha (Cobranzas, 11/12)", () => {
    const { cuerpoTexto } = resumen({
      blocks: {
        installments: {
          urgent: true,
          // En desorden a propósito (como las manda la base: por COT): la plantilla las ordena.
          items: [
            { bucket: "upcoming", engagement_code: "05", installment_number: 2, amount: 600, currency: "USD", invoice_date: "2026-12-17" },
            { bucket: "overdue", engagement_code: "01", installment_number: 1, amount: 100, currency: "BOB", invoice_date: "2026-12-08", days_late: 6 },
            { bucket: "overdue", engagement_code: "02", installment_number: 1, amount: 200, currency: "BOB", invoice_date: "2026-06-22", days_late: 175 },
            { bucket: "upcoming", engagement_code: "04", installment_number: 1, amount: 500, currency: "USD", invoice_date: "2026-12-15" },
            { bucket: "overdue", engagement_code: "03", installment_number: 2, amount: 300, currency: "BOB", invoice_date: "2026-11-15", days_late: 29 },
            { bucket: "overdue", engagement_code: "03", installment_number: 1, amount: 301, currency: "BOB", invoice_date: "2026-11-15", days_late: 29 },
          ],
        },
      },
    });
    const orden = ["02, cuota 1", "03, cuota 1", "03, cuota 2", "01, cuota 1", "04, cuota 1", "05, cuota 2"].map((c) =>
      cuerpoTexto.indexOf(c),
    );
    expect(orden.every((i) => i >= 0)).toBe(true);
    // 175 d, luego 29 d (desempate por COT y cuota), luego 6 d; después las próximas: 15/12 antes que 17/12.
    expect(orden).toEqual([...orden].sort((a, b) => a - b));
  });

  it("las cuotas se cortan en 10 y se resume el resto con \"y N más\" (Cobranzas, 11/12)", () => {
    const cuotas = Array.from({ length: 20 }, (_, i) => ({
      bucket: "overdue",
      engagement_code: `OT-${String(i + 1).padStart(2, "0")}`,
      installment_number: 1,
      amount: 100,
      currency: "BOB",
      invoice_date: "2026-11-01",
      days_late: 100 - i, // OT-01 la más atrasada (100 días) … OT-20 la menos (81)
    }));
    const { cuerpoTexto } = resumen({ blocks: { installments: { urgent: true, items: cuotas } } });
    expect(cuerpoTexto).toContain("OT-01, cuota 1");
    expect(cuerpoTexto).toContain("OT-10, cuota 1");
    expect(cuerpoTexto).not.toContain("OT-11, cuota 1");
    expect(cuerpoTexto).not.toContain("OT-20, cuota 1");
    expect(cuerpoTexto).toContain("… y 10 más, 10 urgentes. El detalle completo está en EMS.");
  });

  it("hasta 10 cuotas salen completas y sin el renglón de resumen", () => {
    const cuotas = Array.from({ length: 10 }, (_, i) => ({
      bucket: "overdue",
      engagement_code: `OT-${String(i + 1).padStart(2, "0")}`,
      installment_number: 1,
      amount: 100,
      currency: "BOB",
      days_late: 50 - i,
    }));
    const { cuerpoTexto } = resumen({ blocks: { installments: { urgent: true, items: cuotas } } });
    expect(cuerpoTexto).toContain("OT-10, cuota 1");
    expect(cuerpoTexto).not.toContain("más.");
    expect(cuerpoTexto).not.toContain("El detalle completo está en EMS");
  });

  it("el tope vale para cualquier sección (p. ej. horas por aprobar) y recorta primero lo menos urgente", () => {
    const horas = Array.from({ length: 18 }, (_, i) => ({
      engagement_code: `H-${String(i + 1).padStart(2, "0")}`,
      boletas: 1,
      urgent: i >= 16, // las 2 últimas son urgentes: deben quedar visibles aunque vengan al final
      people: [],
    }));
    const { cuerpoTexto } = resumen({ blocks: { hours_to_approve: { urgent: true, items: horas } } });
    expect(cuerpoTexto).toContain("H-17");
    expect(cuerpoTexto).toContain("H-18");
    expect(cuerpoTexto).toContain("… y 3 más.");
    expect(cuerpoTexto).not.toContain("H-15");
  });

  it("un renglón con muchas boletas muestra 5 personas de detalle y resume el resto, urgentes primero", () => {
    const gente = Array.from({ length: 25 }, (_, i) => ({
      name: `Persona ${String(i + 1).padStart(2, "0")}`,
      week_number: 40,
      lines: 1,
      urgent: i === 24, // la última es urgente: debe verse aunque venga al final
    }));
    const { cuerpoTexto } = resumen({
      blocks: { hours_to_approve: { urgent: false, items: [{ engagement_code: "H-01", count: 25, urgent: false, people: gente }] } },
    });
    expect(cuerpoTexto).toContain("Persona 25");
    expect(cuerpoTexto).toContain("Persona 04");
    expect(cuerpoTexto).not.toContain("Persona 06");
    expect(cuerpoTexto).toContain("… y 20 más");
  });

  it("las boletas de una misma persona se agrupan en UNA línea; con una sola boleta sale como siempre", () => {
    const { cuerpoTexto } = resumen({
      blocks: {
        hours_to_approve: {
          urgent: true,
          items: [
            {
              engagement_code: "H-01",
              count: 4,
              urgent: true,
              people: [
                { name: "Ana", week_number: 9, week_start: "2026-11-23", sent_date: "2026-12-04", lines: 1, urgent: false },
                { name: "Ana", week_number: 8, week_start: "2026-11-16", sent_date: "2026-11-30", lines: 2, urgent: true },
                { name: "Ana", week_number: 10, week_start: "2026-11-30", sent_date: "2026-12-07", lines: 1, urgent: false },
                { name: "Beto", week_number: 9, week_start: "2026-11-23", sent_date: "2026-12-02", lines: 1, urgent: false },
              ],
            },
          ],
        },
      },
    });
    expect(cuerpoTexto).toContain("Ana: 3 boletas (semanas 8, 9 y 10), la más antigua enviada el 30/11/2026, 4 líneas, URGENTE");
    expect(cuerpoTexto).toContain("Beto: semana 9 del 23/11/2026, enviada el 02/12/2026, 1 línea");
    expect(cuerpoTexto.match(/- Ana:/g)?.length).toBe(1);
  });

  it("horas por aprobar: solo las 3 OT más urgentes llevan detalle; las demás, una línea de resumen", () => {
    const ot = (codigo: string, urgente: boolean, enviada: string, nombres: string[]) => ({
      engagement_code: codigo,
      count: nombres.length,
      urgent: urgente,
      people: nombres.map((name) => ({ name, week_number: 9, week_start: "2026-11-23", sent_date: enviada, lines: 1, urgent: urgente })),
    });
    const { cuerpoTexto } = resumen({
      blocks: {
        hours_to_approve: {
          urgent: true,
          // Desordenadas a propósito: la plantilla pone primero las urgentes y, entre ellas, la que espera hace más.
          items: [
            ot("D-04", false, "2026-12-09", ["Dora", "Dino"]),
            ot("B-02", true, "2026-12-02", ["Beto"]),
            ot("E-05", false, "2026-12-01", ["Eva"]),
            ot("A-01", true, "2026-11-30", ["Ana", "Alan"]),
            ot("C-03", true, "2026-12-04", ["Carla"]),
          ],
        },
      },
    });
    // Las 3 con detalle: A-01 (la urgente más antigua), B-02 y C-03.
    expect(cuerpoTexto).toContain("- Ana: semana 9 del 23/11/2026, enviada el 30/11/2026, 1 línea, URGENTE");
    expect(cuerpoTexto).toContain("- Beto: semana 9");
    expect(cuerpoTexto).toContain("- Carla: semana 9");
    // Las otras dos, solo el resumen y sin personas.
    expect(cuerpoTexto).toContain("E-05: 1 boleta por aprobar, 1 persona, la más antigua enviada el 01/12/2026");
    expect(cuerpoTexto).toContain("D-04: 2 boletas por aprobar, 2 personas, la más antigua enviada el 09/12/2026");
    expect(cuerpoTexto).not.toContain("Eva:");
    expect(cuerpoTexto).not.toContain("Dora:");
    // Orden: A-01, B-02, C-03 (urgentes por antigüedad), luego E-05 (la que espera hace más) y D-04.
    const orden = ["A-01:", "B-02:", "C-03:", "E-05:", "D-04:"].map((c) => cuerpoTexto.indexOf(c));
    expect(orden.every((i) => i >= 0)).toBe(true);
    expect(orden).toEqual([...orden].sort((a, b) => a - b));
  });

  it("las cuotas van en DOS secciones: vencidas (urgentes) y por facturar, cada una con su tope de 10", () => {
    const vencidas = Array.from({ length: 12 }, (_, i) => ({
      bucket: "overdue", engagement_code: `V-${String(i + 1).padStart(2, "0")}`, installment_number: 1, amount: 10, currency: "BOB", days_late: 50 - i,
    }));
    const proximas = [
      { bucket: "upcoming", engagement_code: "P-02", installment_number: 1, amount: 20, currency: "USD", invoice_date: "2026-12-16" },
      { bucket: "upcoming", engagement_code: "P-01", installment_number: 1, amount: 30, currency: "USD", invoice_date: "2026-12-15" },
      { bucket: "confirmed", engagement_code: "C-01", installment_number: 2, amount: 40, currency: "USD", invoice_date: "2026-12-20", confirmed: true },
    ];
    const { cuerpoTexto } = resumen({ blocks: { installments: { urgent: true, items: [...proximas, ...vencidas] } } });
    const iVencidas = cuerpoTexto.indexOf("Cuotas vencidas");
    const iPorFacturar = cuerpoTexto.indexOf("Cuotas por facturar");
    expect(iVencidas).toBeGreaterThan(-1);
    expect(iPorFacturar).toBeGreaterThan(iVencidas);
    expect(cuerpoTexto).not.toContain("Cuotas del plan de pagos");
    // Vencidas: 10 visibles y "… y 2 más, 2 urgentes".
    expect(cuerpoTexto).toContain("V-10, cuota 1");
    expect(cuerpoTexto).not.toContain("V-11, cuota 1");
    expect(cuerpoTexto).toContain("… y 2 más, 2 urgentes.");
    // Por facturar: TODAS (3 < 10), aunque haya muchas vencidas, y por fecha de facturación; las próximas antes que las confirmadas.
    const orden = ["Próxima: P-01", "Próxima: P-02", "Confirmada por el cliente, sin facturar: C-01"].map((x) => cuerpoTexto.indexOf(x));
    expect(orden.every((i) => i > iPorFacturar)).toBe(true);
    expect(orden).toEqual([...orden].sort((a, b) => a - b));
    // Las dos comparten pantalla: el enlace a órdenes de trabajo sale UNA sola vez.
    expect(cuerpoTexto.match(/\/work-orders/g)?.length).toBe(1);
    // Solo "por facturar" (sin vencidas): no aparece la sección de vencidas.
    const soloProximas = resumen({ blocks: { installments: { urgent: false, items: proximas } } }).cuerpoTexto;
    expect(soloProximas).toContain("Cuotas por facturar");
    expect(soloProximas).not.toContain("Cuotas vencidas");
  });

  it("las cuotas de Cobranzas enlazan a las pestañas donde están, cada enlace una sola vez", () => {
    const cuota = (bucket: string, late: string | null) => ({ bucket, late, engagement_code: "X", installment_number: 1, amount: 1, currency: "BOB" });
    const correo = (...items: unknown[]) => resumen({ blocks: { installments: { urgent: true, screen: "collections", items } } }).cuerpoTexto;
    const veces = (t: string, ruta: string) => t.split(ruta).length - 1;
    const [mora, porFacturar] = ["/collections?tab=en_mora", "/collections?tab=por_facturar"];

    const soloMora = correo(cuota("overdue", "payment"));
    expect(soloMora).toContain(`Ir a cuotas en mora: https://ems.ruizmier.com${mora}`);
    expect(veces(soloMora, porFacturar)).toBe(0);

    const sinFacturar = correo(cuota("overdue", "billing"));
    expect(veces(sinFacturar, mora)).toBe(0);
    expect(veces(sinFacturar, porFacturar)).toBe(1);

    const mixto = correo(cuota("overdue", "billing"), cuota("overdue", "payment"), cuota("upcoming", null));
    expect(veces(mixto, mora)).toBe(1);
    expect(veces(mixto, porFacturar)).toBe(1);

    const moraYProximas = correo(cuota("overdue", "payment"), cuota("upcoming", null));
    expect(moraYProximas.indexOf(porFacturar)).toBeGreaterThan(moraYProximas.indexOf("Cuotas por facturar"));
    expect(moraYProximas).not.toContain("/work-orders");
  });

  it("la penalidad de una devolución sale con moneda y la multa en cero no", () => {
    const con = resumen({
      blocks: {
        returns: {
          urgent: false,
          items: [
            {
              type: "fund.expense.iva_penalty",
              request_number: "SF-9",
              description: "Hotel",
              amount: 500,
              currency: "BOB",
              penalty: 65,
            },
            { type: "fund.expense.returned_no_support", request_number: "SF-9", description: "Taxi", penalty: 0 },
          ],
        },
      },
    });
    expect(con.cuerpoTexto).toContain("Multa de IVA aplicada: Hotel (BOB 500) penalidad BOB 65");
    expect(con.cuerpoTexto).not.toContain("penalidad BOB 0");
    // Las devoluciones de gastos se agrupan por solicitud: un solo encabezado.
    expect(con.cuerpoTexto.match(/Solicitud SF-9/g)).toHaveLength(1);
  });
});

describe("renderizarResumenDiario — contenido de los bloques", () => {
  it("horas por aprobar: por encargo, con persona, semana, envío y líneas", () => {
    const { cuerpoTexto } = resumen(payloadCompleto());
    expect(cuerpoTexto).toContain("12-06: 2 boletas por aprobar (URGENTE)");
    expect(cuerpoTexto).toContain("Carla Rojas: semana 48 del 23/11/2026, enviada el 27/11/2026, 5 líneas, URGENTE");
    expect(cuerpoTexto).toContain("Diego Vaca: semana 49 del 30/11/2026, enviada el 04/12/2026, 3 líneas");
  });

  it("horas propias: semanas sin enviar con horas faltantes y semanas devueltas", () => {
    const { cuerpoTexto } = resumen(payloadCompleto());
    expect(cuerpoTexto).toContain("1 semana sin registrar o sin enviar");
    expect(cuerpoTexto).toContain("Semana del 30/11/2026: faltan 8 horas");
    expect(cuerpoTexto).toContain("1 semana devuelta para corrección");
    expect(cuerpoTexto).toContain("Semana del 23/11/2026");
  });

  it("plazos de fondos: el último día dice 'hoy' y es urgente", () => {
    const { cuerpoTexto } = resumen(payloadCompleto());
    expect(cuerpoTexto).toContain("Solicitud SF-1: 2 gastos sin enviar o por corregir. Vence hoy (07/12/2026) (URGENTE)");
    expect(cuerpoTexto).toContain("Solicitud SF-2: 1 gasto por aprobar. Vence el 10/12/2026");
  });

  it("un vencimiento en fin de semana avisado el viernes dice la fecha real y no 'hoy' (M13)", () => {
    // Viernes 2027-01-01; el plazo cae el domingo 2027-01-03.
    const { cuerpoTexto } = resumen({
      date: "2027-01-01",
      blocks: {
        fund_deadlines: {
          urgent: true,
          items: [{ kind: "requester", request_number: "SF-9", deadline: "2027-01-03", last_day: true, expense_count: 1 }],
        },
      },
    });
    expect(cuerpoTexto).toContain("Vence el 03/01/2027 (hoy es el último día hábil)");
    expect(cuerpoTexto).not.toContain("Vence hoy");
  });

  it("el plazo de una solicitud sin ningún gasto lo dice", () => {
    const { cuerpoTexto } = resumen({
      blocks: {
        fund_deadlines: {
          urgent: false,
          items: [{ kind: "requester", request_number: "SF-9", deadline: "2027-01-03", expense_count: 0, no_expenses: true }],
        },
      },
    });
    expect(cuerpoTexto).toContain("Solicitud SF-9: todavía no registró gastos. Vence el 03/01/2027");
    expect(cuerpoTexto).not.toContain("0 gastos");
  });

  it("plazo de revisión de Contabilidad", () => {
    const { cuerpoTexto, cuerpoHtml } = resumen({
      blocks: {
        fund_deadlines: {
          urgent: false,
          items: [{ kind: "review", deadline: "2026-12-05", last_day: false, expense_count: 4, request_count: 2 }],
        },
      },
    });
    expect(cuerpoTexto).toContain("Revisión de Contabilidad: 4 gastos aprobados por el gerente en 2 solicitudes. Vence la revisión el 05/12/2026");
    expect(cuerpoHtml).toContain('href="https://ems.ruizmier.com/fund-requests/disbursements?tab=expenses_review"');
  });

  it("encargos por finalizar: mañana es urgente; en varios días no", () => {
    const { cuerpoTexto } = resumen({
      blocks: {
        ending_soon: {
          urgent: true,
          items: [
            { engagement_code: "15-01", engagement_name: "Revisión", end_date: "2026-12-08", days_left: 1 },
            { engagement_code: "15-02", engagement_name: "Otra", end_date: "2026-12-14", days_left: 7 },
          ],
        },
      },
    });
    expect(cuerpoTexto).toContain("15-01 — Revisión: finaliza el 08/12/2026 (mañana) (URGENTE)");
    expect(cuerpoTexto).toContain("15-02 — Otra: finaliza el 14/12/2026 (en 7 días)");
    expect(cuerpoTexto).not.toContain("(en 7 días) (URGENTE)");
  });

  it("encargos por finalizar: los días ya vienen contra el día del resumen; hoy es urgente (R10)", () => {
    const { cuerpoTexto } = resumen({
      blocks: {
        ending_soon: {
          urgent: true,
          items: [
            { engagement_code: "15-03", engagement_name: "Termina hoy", end_date: "2026-12-08", days_left: 0 },
            { engagement_code: "15-04", engagement_name: "En tres", end_date: "2026-12-11", days_left: 3 },
          ],
        },
      },
    });
    expect(cuerpoTexto).toContain("15-03 — Termina hoy: finaliza el 08/12/2026 (hoy) (URGENTE)");
    expect(cuerpoTexto).toContain("15-04 — En tres: finaliza el 11/12/2026 (en 3 días)");
    expect(cuerpoTexto).not.toContain("(en 3 días) (URGENTE)");
  });

  it("OT aprobadas: quién, cuándo y qué falta", () => {
    const { cuerpoTexto } = resumen(payloadCompleto());
    expect(cuerpoTexto).toContain("Orden de trabajo del encargo 12-06");
    expect(cuerpoTexto).toContain("Aprobada por el socio Luis Pérez el 04/12/2026");
    expect(cuerpoTexto).toContain("Falta la aprobación de Riesgos");
  });

  it("asignaciones y gastos por aprobar", () => {
    const { cuerpoTexto } = resumen(payloadCompleto());
    expect(cuerpoTexto).toContain("20-03 — Auditoría: Lo asignaron como Socio de Riesgos");
    expect(cuerpoTexto).toContain("12-06: 2 gastos por aprobar");
    expect(cuerpoTexto).toContain("12-06 (solicitud SF-7): 3 gastos aprobados por el gerente");
  });

  it("los bloques de gastos abiertos dicen cuándo vencen (CA-34)", () => {
    const { cuerpoTexto } = resumen({
      blocks: {
        expenses_to_approve: {
          urgent: false,
          items: [{ engagement_code: "12-06", wo_id: "wo-1", count: 2, deadline: "2026-12-03", urgent: false }],
        },
        expenses_approved_by_manager: {
          urgent: false,
          items: [{ engagement_code: "12-06", request_number: "SF-7", n: 3, deadline: "2026-12-05" }],
        },
      },
    });
    expect(cuerpoTexto).toContain("12-06: 2 gastos por aprobar. Vence el 03/12/2026");
    expect(cuerpoTexto).toContain("3 gastos aprobados por el gerente. Vence la revisión el 05/12/2026");
  });
});

describe("renderizarResumenDiario — colas de fondos de Contabilidad (R15, D-15)", () => {
  const colas = (items: unknown[], extra: Record<string, unknown> = {}) =>
    resumen({
      date: "2026-12-14",
      urgent: false,
      blocks: { fund_queues: { urgent: false, items, ...extra } },
    });

  it("una línea por cola con algo pendiente, en singular o plural, y el enlace va a la primera cola", () => {
    const correo = colas([
      { kind: "review", count: 1 },
      { kind: "disbursement", count: 3 },
      { kind: "settlement", count: 2 },
      { kind: "closure", count: 1 },
    ]);
    expect(correo.cuerpoTexto).toContain("Fondos pendientes de atender");
    expect(correo.cuerpoTexto).toContain("1 solicitud con gastos por revisar");
    expect(correo.cuerpoTexto).toContain("3 solicitudes aprobadas por desembolsar");
    expect(correo.cuerpoTexto).toContain("2 solicitudes listas para liquidar");
    expect(correo.cuerpoTexto).toContain("1 solicitud liquidada por cerrar");
    expect(correo.cuerpoTexto).toContain("https://ems.ruizmier.com/fund-requests/disbursements?tab=expenses_review");
    expect(correo.cuerpoTexto).toContain("Ir a revisión de gastos");
  });

  it("el enlace sigue a la primera cola presente (sin revisión, va a desembolsos)", () => {
    const correo = colas([{ kind: "disbursement", count: 2 }, { kind: "closure", count: 1 }]);
    expect(correo.cuerpoTexto).toContain("https://ems.ruizmier.com/fund-requests/disbursements?tab=to_disburse");
    expect(correo.cuerpoTexto).toContain("Ir a desembolsos");
    expect(correo.cuerpoTexto).not.toContain("por revisar");
  });

  it("una cola en 0 o desconocida no dice nada, y un bloque sin líneas no deja sección", () => {
    const sola = colas([{ kind: "settlement", count: 4 }, { kind: "review", count: 0 }, { kind: "otra", count: 5 }]);
    expect(sola.cuerpoTexto).toContain("4 solicitudes listas para liquidar");
    expect(sola.cuerpoTexto).not.toContain("por revisar");
    expect(sola.cuerpoTexto).not.toContain("otra");
    const vacio = colas([{ kind: "review", count: 0 }]);
    expect(vacio.cuerpoTexto).not.toContain("Fondos pendientes de atender");
  });

  it("sin permiso sobre la pantalla (sin_ruta) el bloque sale sin enlace", () => {
    const correo = colas([{ kind: "disbursement", count: 1 }], { sin_ruta: true });
    expect(correo.cuerpoTexto).toContain("1 solicitud aprobada por desembolsar");
    expect(correo.cuerpoTexto).not.toContain("/fund-requests/disbursements");
  });
});

describe("renderizarResumenDiario — escape de HTML", () => {
  it("escapa todo texto dinámico en el HTML", () => {
    const hostil = '<img src=x onerror="alert(1)">';
    const correo = resumen(
      {
        date: "2026-12-07",
        urgent: false,
        blocks: {
          hours_to_approve: {
            urgent: false,
            items: [
              {
                engagement_code: hostil,
                count: 1,
                people: [{ name: hostil, week_number: 1, week_start: "2026-11-30", sent_date: "2026-12-01", lines: 1 }],
              },
            ],
          },
          returns: {
            urgent: false,
            items: [{ type: "fund.expense.returned_no_support", request_number: hostil, reason: hostil, description: hostil }],
          },
          assignments: { urgent: false, items: [{ type: "engagement.sqr_assigned", engagement_code: hostil, engagement_name: "A & B" }] },
        },
      },
      hostil,
    );
    expect(correo.cuerpoHtml).not.toContain("<img src=x");
    expect(correo.cuerpoHtml).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(correo.cuerpoHtml).toContain("A &amp; B");
    // El texto plano no se escapa: no es HTML.
    expect(correo.cuerpoTexto).toContain(hostil);
  });
});

describe("renderizarResumenDiario — tolerancia", () => {
  it("payload nulo, vacío o sin bloques no lanza", () => {
    for (const payload of [null, undefined, {}, { blocks: null }, { blocks: [] }, { blocks: "roto" }]) {
      const correo = renderizarResumenDiario({ payload: payload as never, urlApp: URL_APP });
      expect(correo.asunto).toBe("Resumen diario EMS");
      expect(correo.cuerpoTexto).toContain("Estimado/a:");
      expect(correo.cuerpoTexto).toContain("no tiene pendientes ni novedades");
    }
  });

  it("bloques con campos ausentes o de tipo equivocado se omiten o se acomodan, sin lanzar", () => {
    const payload = {
      date: 20261207,
      urgent: "sí",
      blocks: {
        hours_to_approve: { items: [{}, { people: [{}, null, "x"] }, null] },
        own_hours: {},
        returns: { items: [{}, { type: "fund.expense.iva_penalty", penalty: { a: 1 }, amount: {} }] },
        fund_deadlines: { items: [{}, { kind: "review" }, { kind: "requester", deadline: {} }] },
        expenses_to_approve: { items: "roto" },
        expenses_approved_by_manager: { items: [{}] },
        installments: { items: [{}, { bucket: "desconocido", amount: "no es número" }] },
        assignments: { items: [{}] },
        ending_soon: { items: [{ days_left: "x" }] },
        approved_wo: { items: [{}] },
        desconocido: { items: [1, 2, 3] },
      },
    };
    const correo = resumen(payload as never);
    expect(correo.asunto).toBe("Resumen diario EMS");
    expect(correo.cuerpoTexto).toContain("Este es su resumen diario.");
    expect(correo.cuerpoTexto).not.toContain("undefined");
    expect(correo.cuerpoTexto).not.toContain("null");
    expect(correo.cuerpoTexto).not.toContain("NaN");
    expect(correo.cuerpoTexto).not.toContain("[object Object]");
    expect(correo.cuerpoHtml).not.toContain("undefined");
    // Un monto que no es número sale tal cual, igual que en los demás correos.
    expect(correo.cuerpoTexto).toContain("no es número");
  });

  it("sin nombre el saludo es genérico", () => {
    expect(resumen({ blocks: { congrats: {} } }, null).cuerpoTexto).toContain("Estimado/a:");
  });
});

describe("integración con renderizarCorreoNotificacion", () => {
  it("digest.daily se desvía al resumen con el nombre del destinatario", () => {
    const correo = renderizarCorreoNotificacion({
      typeKey: "digest.daily",
      entityId: null,
      payload: payloadCompleto(),
      urlApp: URL_APP,
      nombre: "Ana",
    });
    expect(correo.asunto).toBe("URGENTE — Resumen diario EMS");
    expect(correo.cuerpoTexto).toContain("Estimado/a Ana:");
    expect(correo.adjuntos).toHaveLength(2);
  });

  it("payload nulo tampoco lanza", () => {
    const correo = renderizarCorreoNotificacion({ typeKey: "digest.daily", payload: null, urlApp: URL_APP });
    expect(correo.asunto).toBe("Resumen diario EMS");
  });
});

describe("rutaDeBloqueResumen", () => {
  it("cada bloque lleva a una pantalla existente", () => {
    expect(rutaDeBloqueResumen("hours_to_approve")).toBe("/timesheet/approvals");
    expect(rutaDeBloqueResumen("own_hours")).toBe("/timesheet");
    expect(rutaDeBloqueResumen("expenses_to_approve")).toBe("/fund-requests/approvals?tab=expenses");
    expect(rutaDeBloqueResumen("expenses_approved_by_manager")).toBe(
      "/fund-requests/disbursements?tab=expenses_review",
    );
    expect(rutaDeBloqueResumen("installments")).toBe("/work-orders");
    expect(rutaDeBloqueResumen("approved_wo")).toBe("/work-orders");
    expect(rutaDeBloqueResumen("assignments")).toBe("/engagements");
    expect(rutaDeBloqueResumen("ending_soon")).toBe("/engagements");
    expect(rutaDeBloqueResumen("congrats")).toBeNull();
  });

  it("las colas de fondos de Contabilidad llevan a la pestaña de su primera cola", () => {
    const base = "/fund-requests/disbursements?tab=";
    expect(rutaDeBloqueResumen("fund_queues", [{ kind: "review" }, { kind: "closure" }])).toBe(`${base}expenses_review`);
    expect(rutaDeBloqueResumen("fund_queues", [{ kind: "disbursement" }])).toBe(`${base}to_disburse`);
    expect(rutaDeBloqueResumen("fund_queues", [{ kind: "settlement" }])).toBe(`${base}ready_to_settle`);
    expect(rutaDeBloqueResumen("fund_queues", [{ kind: "closure" }])).toBe(`${base}in_settlement`);
    // Sin renglones o con un tipo desconocido cae en la primera pestaña, no en una ruta inventada.
    expect(rutaDeBloqueResumen("fund_queues", [])).toBe(`${base}to_disburse`);
    expect(rutaDeBloqueResumen("fund_queues", [{ kind: "otra" }])).toBe(`${base}to_disburse`);
  });

  it("devoluciones y plazos eligen destino según lo que traen", () => {
    expect(rutaDeBloqueResumen("returns", [{ type: "approval.line_rejected" }])).toBe("/timesheet");
    expect(rutaDeBloqueResumen("returns", [{ type: "fund.expense.iva_penalty" }])).toBe("/fund-requests");
    expect(rutaDeBloqueResumen("returns", [])).toBe("/fund-requests");
    expect(rutaDeBloqueResumen("fund_deadlines", [{ kind: "requester" }])).toBe("/fund-requests");
    expect(rutaDeBloqueResumen("fund_deadlines", [{ kind: "manager" }])).toBe("/fund-requests/approvals?tab=expenses");
    expect(rutaDeBloqueResumen("fund_deadlines", [{ kind: "review" }])).toBe(
      "/fund-requests/disbursements?tab=expenses_review",
    );
  });
});
