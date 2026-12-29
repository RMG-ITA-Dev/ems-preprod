// supabase/functions/_shared/plantillas/resumen.ts

/**
 * El correo del resumen diario (`digest.daily`, bugs/notif-ot/plan_v2.md §3.7): UN correo por
 * persona y día con los bloques que le corresponden.
 *
 * El payload lo produce `notif_emit_daily_digest` (migración 20261209090000):
 *
 *   { dedupe, date, is_monday, urgent, importance?, blocks: { <bloque>: { urgent, items… } } }
 *
 * Qué entra en cada bloque, a quién y con qué cadencia lo decide la base de datos; acá sólo se
 * redacta. Por eso el armado TOLERA todo lo que falte: un bloque o un campo ausente se omite, nunca
 * lanza. Un resumen que revienta por un campo nulo deja a la persona sin su correo del día.
 *
 * El HTML y el texto salen de `renderizar` (`layout.ts`): esto sólo prepara copia, detalles y
 * secciones. Todo texto dinámico viaja como texto plano y el layout lo escapa.
 *
 * TypeScript puro, sin APIs de Deno ni imports por URL: vitest importa este archivo tal cual.
 */

import {
  renderizar,
  type Copia,
  type CorreoRenderizado,
  type ItemSeccion,
  type SeccionCuerpo,
} from "./layout.ts";
import { fechaDdMmAaaa, montoConMoneda } from "./formato.ts";
import { rutaDeBloqueResumen, rutasDeCobranzas, urlAbsoluta } from "./rutas.ts";

export type DatosResumen = {
  payload?: Record<string, unknown> | null;
  /** Origen de la aplicación: https://ems.ruizmier.com, http://localhost:8080… */
  urlApp: string;
  nombre?: string | null;
};

type Obj = Record<string, unknown>;

/**
 * Los bloques que pueden salir como URGENTES, en el orden en que encabezan el correo (§3.7): horas
 * por aprobar, cuotas vencidas, plazos de fondos del último día y encargos que finalizan mañana.
 * Un bloque entra en este grupo solo si el payload lo marca `urgent: true`.
 */
const ORDEN_URGENTES = ["hours_to_approve", "installments_overdue", "fund_deadlines", "ending_soon"];

/** El orden fijo del resto (§3.7). La felicitación no está: no es una sección, es el cierre. */
const ORDEN_BLOQUES = [
  "hours_to_approve",
  "own_hours",
  "returns",
  "fund_deadlines",
  "expenses_to_approve",
  "expenses_approved_by_manager",
  "fund_queues",
  "installments_overdue",
  "installments_upcoming",
  "assignments",
  "ending_soon",
  "approved_wo",
];

const ASUNTO = "Resumen diario EMS";
const ASUNTO_URGENTE = `URGENTE — ${ASUNTO}`;

/** El texto del enlace de cada pantalla. Va por ruta porque algunos bloques eligen destino. */
const TEXTO_ENLACE: Record<string, string> = {
  "/timesheet/approvals": "Ir a aprobaciones de horas",
  "/timesheet": "Ir a mi hoja de tiempo",
  "/fund-requests": "Ir a solicitudes de fondos",
  "/fund-requests/approvals": "Ir a aprobación de gastos",
  "/fund-requests/approvals?tab=expenses": "Ir a aprobación de gastos",
  "/fund-requests/disbursements?tab=expenses_review": "Ir a revisión de gastos",
  "/fund-requests/disbursements?tab=to_disburse": "Ir a desembolsos",
  "/fund-requests/disbursements?tab=ready_to_settle": "Ir a liquidaciones",
  "/fund-requests/disbursements?tab=in_settlement": "Ir a cierres de solicitudes",
  "/work-orders": "Ir a órdenes de trabajo",
  "/collections?tab=en_mora": "Ir a cuotas en mora",
  "/collections?tab=por_facturar": "Ir a cuotas por facturar",
  "/engagements": "Ir a encargos",
};

// ── Lectura tolerante del payload ──────────────────────────────────────────────────────────────

function obj(valor: unknown): Obj {
  return valor && typeof valor === "object" && !Array.isArray(valor) ? (valor as Obj) : {};
}

/** Los renglones de un bloque. Un renglón que no es objeto o viene vacío no dice nada y se descarta. */
function lista(valor: unknown): Obj[] {
  return Array.isArray(valor) ? valor.map(obj).filter((o) => Object.keys(o).length > 0) : [];
}

/** Texto recortado; los números se aceptan porque jsonb los manda como tales. Vacío si no hay dato. */
function texto(valor: unknown): string {
  if (typeof valor === "string") return valor.trim();
  if (typeof valor === "number" && Number.isFinite(valor)) return String(valor);
  return "";
}

function entero(valor: unknown): number | null {
  if (valor === null || valor === undefined || valor === "") return null;
  const numero = typeof valor === "number" ? valor : Number(valor);
  return Number.isFinite(numero) ? Math.trunc(numero) : null;
}

function fecha(valor: unknown): string {
  const t = texto(valor);
  return t ? fechaDdMmAaaa(t) : "";
}

/** Monto con moneda, o vacío si no hay un valor escalar. Un objeto (p. ej. una penalidad rota) no se muestra. */
function monto(valor: unknown, moneda: unknown): string {
  const t = texto(valor);
  return t ? montoConMoneda(t, moneda) : "";
}

/** Horas: entero si lo es, un decimal con coma si no ("2,5"). Las horas no son dinero. */
function horas(valor: unknown): string {
  const numero = typeof valor === "number" ? valor : Number(valor);
  if (!Number.isFinite(numero)) return "";
  return Number.isInteger(numero) ? String(numero) : numero.toFixed(1).replace(".", ",");
}

function cantidad(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

/** Une los fragmentos que existan; los vacíos no dejan comas colgando. */
function unir(partes: (string | null | undefined | false)[], separador: string): string {
  return partes.filter((p): p is string => typeof p === "string" && p !== "").join(separador);
}

function codigoDeEncargo(item: Obj): string {
  return texto(item.engagement_code) || "Sin código";
}

// ── Bloques ────────────────────────────────────────────────────────────────────────────────────

/** "8, 9 y 10": lista en español, sin repetidos y en orden numérico. */
function unirConY(valores: string[]): string {
  const unicos = [...new Set(valores)].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
  return unicos.length <= 1 ? unicos.join("") : `${unicos.slice(0, -1).join(", ")} y ${unicos[unicos.length - 1]}`;
}

/**
 * Una línea de detalle por PERSONA. Con una sola boleta sale como siempre (semana, envío, líneas); con varias se agrupan ("3 boletas
 * (semanas 8, 9 y 10), la más antigua enviada el …") para que un gerente con muchas boletas no reciba una línea por cada una.
 */
function detalleDeBoletas(personas: Obj[]): string[] {
  const grupos = new Map<string, Obj[]>();
  for (const p of personas) {
    const nombre = texto(p.name) || "Colaborador";
    grupos.set(nombre, [...(grupos.get(nombre) ?? []), p]);
  }
  return [...grupos].map(([nombre, boletas]) => {
    const urgente = boletas.some((p) => p.urgent === true);
    if (boletas.length === 1) {
      const p = boletas[0];
      return unir(
        [
          nombre,
          unir(
            [
              unir([texto(p.week_number) && `semana ${texto(p.week_number)}`, fecha(p.week_start) && `del ${fecha(p.week_start)}`], " "),
              fecha(p.sent_date) && `enviada el ${fecha(p.sent_date)}`,
              entero(p.lines) !== null && cantidad(entero(p.lines) ?? 0, "línea", "líneas"),
              p.urgent === true && "URGENTE",
            ],
            ", ",
          ),
        ],
        ": ",
      );
    }
    const semanas = boletas.map((p) => texto(p.week_number)).filter((w) => w !== "");
    const enviadas = boletas.map((p) => texto(p.sent_date)).filter((d) => d !== "").sort();
    const lineas = boletas.reduce((total, p) => total + (entero(p.lines) ?? 0), 0);
    return unir(
      [
        nombre,
        unir(
          [
            cantidad(boletas.length, "boleta", "boletas") + (semanas.length > 0 ? ` (semanas ${unirConY(semanas)})` : ""),
            enviadas.length > 0 && `la más antigua enviada el ${fecha(enviadas[0])}`,
            lineas > 0 && cantidad(lineas, "línea", "líneas"),
            urgente && "URGENTE",
          ],
          ", ",
        ),
      ],
      ": ",
    );
  });
}

/** Fecha de envío (texto ISO) de la boleta más antigua de una OT; sin dato, al final. */
function envioMasAntiguo(item: Obj): string {
  return lista(item.people).map((p) => texto(p.sent_date)).filter((d) => d !== "").sort()[0] ?? "9999-12-31";
}

/** Orden de las OT de "horas por aprobar": urgentes primero, luego la que espera hace más tiempo, luego por COT. */
function ordenarOtDeHoras(items: Obj[]): Obj[] {
  return [...items].sort((a, b) => {
    const ua = a.urgent === true ? 0 : 1;
    const ub = b.urgent === true ? 0 : 1;
    if (ua !== ub) return ua - ub;
    const ea = envioMasAntiguo(a);
    const eb = envioMasAntiguo(b);
    if (ea !== eb) return ea < eb ? -1 : 1;
    const ca = codigoDeEncargo(a);
    const cb = codigoDeEncargo(b);
    return ca < cb ? -1 : ca > cb ? 1 : 0;
  });
}

function seccionHoras(bloque: Obj): ItemSeccion[] {
  return ordenarOtDeHoras(lista(bloque.items)).map((item, indice) => {
    const personas = lista(item.people);
    const n = entero(item.count) ?? personas.length;
    const titulo = `${codigoDeEncargo(item)}: ${cantidad(n, "boleta", "boletas")} por aprobar`;
    if (indice < MAX_OT_CON_DETALLE) {
      return { texto: titulo, urgente: item.urgent === true, detalle: detalleDeBoletas(personas) };
    }
    // Las demás OT: solo el resumen (cuántas personas y desde cuándo espera la más antigua).
    const nombres = new Set(personas.map((p) => texto(p.name) || "Colaborador"));
    const antiguo = envioMasAntiguo(item);
    return {
      texto: unir(
        [
          titulo,
          nombres.size > 0 && cantidad(nombres.size, "persona", "personas"),
          antiguo !== "9999-12-31" && `la más antigua enviada el ${fecha(antiguo)}`,
        ],
        ", ",
      ),
      urgente: item.urgent === true,
    };
  });
}

function seccionHorasPropias(bloque: Obj): ItemSeccion[] {
  const items: ItemSeccion[] = [];

  const atrasadas = obj(bloque.overdue);
  const semanasAtrasadas = lista(atrasadas.items);
  const nAtrasadas = entero(atrasadas.count) ?? semanasAtrasadas.length;
  if (nAtrasadas > 0) {
    items.push({
      texto: cantidad(nAtrasadas, "semana sin registrar o sin enviar", "semanas sin registrar o sin enviar"),
      detalle: semanasAtrasadas.map((s) => {
        const faltan = horas(s.missing_hours);
        return unir(
          [
            `Semana del ${fecha(s.week_start) || "—"}`,
            faltan && Number(s.missing_hours) > 0 && `faltan ${faltan} horas`,
          ],
          ": ",
        );
      }),
    });
  }

  const devueltas = obj(bloque.reverted);
  const semanasDevueltas = lista(devueltas.items);
  const nDevueltas = entero(devueltas.count) ?? semanasDevueltas.length;
  if (nDevueltas > 0) {
    items.push({
      texto: cantidad(nDevueltas, "semana devuelta para corrección", "semanas devueltas para corrección"),
      detalle: semanasDevueltas.map((s) => `Semana del ${fecha(s.week_start) || "—"}`),
    });
  }
  return items;
}

const ETIQUETA_DEVOLUCION: Record<string, string> = {
  "approval.line_rejected": "Horas rechazadas",
  "approval.revision_requested": "Corrección de horas solicitada",
  "fund.expense.returned_no_support": "Gasto devuelto por falta de respaldo",
  "fund.expense.rejected_by_accounting": "Gasto rechazado por Contabilidad",
  "fund.expense.iva_penalty": "Multa de IVA aplicada",
};

/**
 * Devoluciones y rechazos (D-18, D-42). Las de horas van una por una; las de gastos se agrupan por
 * solicitud, con el motivo y la penalidad de cada gasto debajo.
 */
function seccionDevoluciones(bloque: Obj): ItemSeccion[] {
  const items: ItemSeccion[] = [];
  const porSolicitud = new Map<string, ItemSeccion>();

  for (const d of lista(bloque.items)) {
    const tipo = texto(d.type);
    const etiqueta = ETIQUETA_DEVOLUCION[tipo] ?? "Novedad";
    const motivo = texto(d.reason);

    if (tipo.startsWith("approval.")) {
      items.push({
        texto: unir(
          [
            etiqueta,
            texto(d.engagement_code) && `encargo ${texto(d.engagement_code)}`,
            fecha(d.week_start) && `semana del ${fecha(d.week_start)}`,
          ],
          " — ",
        ),
        detalle: motivo ? [`Motivo: ${motivo}`] : undefined,
      });
      continue;
    }

    const solicitud = texto(d.request_number) || "sin número";
    let grupo = porSolicitud.get(solicitud);
    if (!grupo) {
      grupo = { texto: `Solicitud ${solicitud}`, detalle: [] };
      porSolicitud.set(solicitud, grupo);
      items.push(grupo);
    }
    const penalidad = Number(texto(d.penalty)) > 0 ? monto(d.penalty, d.currency) : "";
    grupo.detalle?.push(
      unir(
        [
          unir([etiqueta, texto(d.description)], ": "),
          monto(d.amount, d.currency) && `(${monto(d.amount, d.currency)})`,
          penalidad && `penalidad ${penalidad}`,
          motivo && `Motivo: ${motivo}`,
        ],
        " ",
      ),
    );
  }
  return items;
}

/**
 * "Vence ..." con la fecha real. Un vencimiento en sábado o domingo se avisa el viernes (M13): ahí `last_day` es
 * verdadero pero la fecha no es la de hoy, así que no se escribe "hoy" y se aclara que es el último día hábil.
 * `hoy` es la fecha del resumen (ISO); sin ella se asume que el último día es hoy.
 */
function vencimiento(item: Obj, prefijo: string, hoy = ""): string {
  const f = fecha(item.deadline);
  if (item.last_day === true) {
    const esHoy = !hoy || texto(item.deadline) === hoy;
    return esHoy
      ? `${prefijo} hoy${f ? ` (${f})` : ""}`
      : `${prefijo} el ${f} (hoy es el último día hábil)`;
  }
  return f ? `${prefijo} el ${f}` : "";
}

/** Plazos de fondos (D-54): el último día es urgente. */
function seccionPlazosFondos(bloque: Obj, hoy = ""): ItemSeccion[] {
  return lista(bloque.items).map((item) => {
    const n = entero(item.expense_count) ?? 0;
    const solicitud = texto(item.request_number);
    const urgente = item.last_day === true;

    if (item.kind === "review") {
      const solicitudes = entero(item.request_count);
      return {
        texto: unir(
          [
            `Revisión de Contabilidad: ${cantidad(n, "gasto aprobado por el gerente", "gastos aprobados por el gerente")}${
              solicitudes ? ` en ${cantidad(solicitudes, "solicitud", "solicitudes")}` : ""
            }`,
            vencimiento(item, "Vence la revisión", hoy),
          ],
          ". ",
        ),
        urgente,
      };
    }

    const queFalta = item.kind === "manager"
      ? cantidad(n, "gasto por aprobar", "gastos por aprobar")
      : item.kind === "requester" && item.no_expenses === true
      ? "todavía no registró gastos"
      : item.kind === "requester"
      ? cantidad(n, "gasto sin enviar o por corregir", "gastos sin enviar o por corregir")
      : cantidad(n, "gasto", "gastos");
    return {
      texto: unir(
        [`Solicitud ${solicitud || "sin número"}: ${queFalta}`, vencimiento(item, "Vence", hoy)],
        ". ",
      ),
      urgente,
    };
  });
}

function seccionGastosPorAprobar(bloque: Obj): ItemSeccion[] {
  return lista(bloque.items).map((item) => ({
    // CA-34: un correo sobre fondos sin cerrar dice cuándo vence (día 3 del mes siguiente).
    texto: unir(
      [
        `${codigoDeEncargo(item)}: ${cantidad(entero(item.count) ?? 0, "gasto", "gastos")} por aprobar`,
        vencimiento(item, "Vence"),
      ],
      ". ",
    ),
  }));
}

function seccionGastosAprobados(bloque: Obj): ItemSeccion[] {
  return lista(bloque.items).map((item) => ({
    texto: unir(
      [
        `${codigoDeEncargo(item)}${texto(item.request_number) ? ` (solicitud ${texto(item.request_number)})` : ""}: ${
          cantidad(entero(item.n) ?? 0, "gasto aprobado", "gastos aprobados")
        } por el gerente`,
        vencimiento(item, "Vence la revisión"),
      ],
      ". ",
    ),
  }));
}

/**
 * Colas de fondos de Contabilidad (R15, D-15): lo que cubría el semanal `fund.reminder.weekly`. Una línea por cola con
 * algo pendiente; el emisor no manda las que están en 0. Cuenta solicitudes, no gastos.
 */
function seccionColasFondos(bloque: Obj): ItemSeccion[] {
  const frases: Record<string, [string, string]> = {
    review: ["solicitud con gastos por revisar", "solicitudes con gastos por revisar"],
    disbursement: ["solicitud aprobada por desembolsar", "solicitudes aprobadas por desembolsar"],
    settlement: ["solicitud lista para liquidar", "solicitudes listas para liquidar"],
    closure: ["solicitud liquidada por cerrar", "solicitudes liquidadas por cerrar"],
  };
  return lista(bloque.items).flatMap((item) => {
    const frase = frases[texto(item.kind)];
    const n = entero(item.count) ?? 0;
    return frase && n > 0 ? [{ texto: cantidad(n, frase[0], frase[1]) }] : [];
  });
}

const ETIQUETA_CUOTA: Record<string, string> = {
  overdue: "Vencida",
  upcoming: "Próxima",
  confirmed: "Confirmada por el cliente, sin facturar",
};

const PESO_BUCKET_CUOTA: Record<string, number> = { overdue: 1, upcoming: 2, confirmed: 3 };

/**
 * Orden del bloque de cuotas (pedido de Cobranzas, 11/12/2026): primero las vencidas y, dentro de ellas, de MÁS a MENOS días de
 * atraso; después las próximas y las confirmadas por fecha de facturación (la más cercana primero). Desempate: COT y número de cuota.
 * El payload no se toca: el orden lo decide la plantilla, igual que el de los bloques.
 */
function ordenarCuotas(items: Obj[]): Obj[] {
  const numero = (valor: unknown): number => Number(texto(valor)) || 0;
  return [...items].sort((a, b) => {
    const ba = texto(a.bucket);
    const bb = texto(b.bucket);
    const pesoA = PESO_BUCKET_CUOTA[ba] ?? 9;
    const pesoB = PESO_BUCKET_CUOTA[bb] ?? 9;
    if (pesoA !== pesoB) return pesoA - pesoB;
    if (ba === "overdue") {
      const dif = (entero(b.days_late) ?? 0) - (entero(a.days_late) ?? 0);
      if (dif !== 0) return dif;
    } else {
      const fa = texto(a.invoice_date);
      const fb = texto(b.invoice_date);
      if (fa !== fb) return fa < fb ? -1 : 1;
    }
    const codigoA = codigoDeEncargo(a);
    const codigoB = codigoDeEncargo(b);
    if (codigoA !== codigoB) return codigoA < codigoB ? -1 : 1;
    return numero(a.installment_number) - numero(b.installment_number);
  });
}

/** Cuotas (D-39): cada una en su bloque más grave; las vencidas son urgentes. */
function seccionCuotas(bloque: Obj): ItemSeccion[] {
  return ordenarCuotas(lista(bloque.items)).map((item) => {
    const bucket = texto(item.bucket);
    const atraso = entero(item.days_late);
    return {
      texto: unir(
        [
          unir(
            [
              ETIQUETA_CUOTA[bucket] ?? "Cuota",
              unir(
                [
                  codigoDeEncargo(item),
                  texto(item.installment_number) && `cuota ${texto(item.installment_number)}`,
                  monto(item.amount, item.currency),
                ],
                ", ",
              ),
            ],
            ": ",
          ),
          fecha(item.invoice_date) && `Facturación: ${fecha(item.invoice_date)}`,
          bucket === "overdue" && atraso !== null && atraso > 0 && cantidad(atraso, "día de atraso", "días de atraso"),
          // La confirmación se ve aunque la cuota ya esté en un bloque más grave.
          bucket !== "confirmed" && item.confirmed === true && "Confirmada por el cliente",
        ],
        ". ",
      ),
      urgente: bucket === "overdue",
    };
  });
}

function seccionAsignaciones(bloque: Obj): ItemSeccion[] {
  return lista(bloque.items).map((item) => {
    const contexto = texto(item.context);
    const como: Record<string, string> = {
      "engagement.sqr_assigned": "Lo asignaron como Socio de Riesgos",
      "engagement.encargado_assigned": "Lo asignaron como Encargado",
      "engagement.specialist_assigned": `Lo asignaron como especialista${
        contexto === "it" ? " ITA" : contexto === "tax" ? " TAX" : ""
      }`,
      "engagement.staffing.changed": "Lo asignaron al equipo de trabajo",
    };
    return {
      texto: unir(
        [
          unir([texto(item.engagement_code), texto(item.engagement_name)], " — ") || "Encargo sin identificar",
          como[texto(item.type)] ?? "Nueva asignación",
        ],
        ": ",
      ),
    };
  });
}

function seccionPorFinalizar(bloque: Obj): ItemSeccion[] {
  return lista(bloque.items).map((item) => {
    const dias = entero(item.days_left);
    // Los días vienen calculados contra el día del resumen (R10): 0 = termina hoy, 1 = mañana.
    const cuando = dias === 0 ? "hoy" : dias === 1 ? "mañana" : dias !== null && dias > 1 ? `en ${cantidad(dias, "día", "días")}` : "";
    return {
      texto: unir(
        [
          unir([texto(item.engagement_code), texto(item.engagement_name)], " — ") || "Encargo sin identificar",
          unir(
            [`finaliza el ${fecha(item.end_date) || "—"}`, cuando && `(${cuando})`],
            " ",
          ),
        ],
        ": ",
      ),
      urgente: dias !== null && dias >= 0 && dias <= 1,
    };
  });
}

/** OT aprobadas (D-57): quién aprobó, cuándo y qué falta. */
function seccionOtAprobadas(bloque: Obj): ItemSeccion[] {
  return lista(bloque.items).map((item) => {
    const socio = item.partner_approved === true
      ? unir(["Aprobada por el socio", texto(item.partner_by), fecha(item.partner_date) && `el ${fecha(item.partner_date)}`], " ")
      : "Falta la aprobación del socio";
    const riesgos = item.risk_applies === false
      ? "Riesgos: no aplica"
      : item.risk_approved === true
      ? unir(["Aprobada por Riesgos", texto(item.risk_by), fecha(item.risk_date) && `el ${fecha(item.risk_date)}`], " ")
      : "Falta la aprobación de Riesgos";
    return {
      texto: `Orden de trabajo del encargo ${codigoDeEncargo(item)}`,
      detalle: [socio, riesgos],
    };
  });
}

/** Tope de renglones por sección (Cobranzas, 11/12/2026): una lista más larga se corta y se resume con "y N más". */
const MAX_RENGLONES_POR_SECCION = 15;
/** Tope de líneas de detalle dentro de un renglón (p. ej. las boletas de una OT); mismo criterio. */
const MAX_DETALLE_POR_RENGLON = 5;
/** Horas por aprobar: solo las OT más urgentes llevan detalle por persona; el resto sale como UNA línea de resumen. */
const MAX_OT_CON_DETALLE = 3;
/** Tope por sección cuando no es el general (Cobranzas pidió 10 para las cuotas). */
const MAX_RENGLONES_POR_BLOQUE: Record<string, number> = { installments_overdue: 10, installments_upcoming: 10 };

/**
 * Acota una sección larga a sus MAX_RENGLONES más graves y agrega un renglón final con lo que quedó fuera. Los urgentes van primero
 * (partición estable: respeta el orden que ya traía cada sección), así que lo que se recorta es siempre lo menos urgente.
 * Una sección de hasta MAX_RENGLONES renglones sale igual que antes.
 */
function acotarDetalle(item: ItemSeccion): ItemSeccion {
  const detalle = item.detalle;
  if (!detalle || detalle.length <= MAX_DETALLE_POR_RENGLON) return item;
  // Las líneas urgentes terminan en "URGENTE" (ver seccionHoras): se muestran primero.
  const ordenado = [...detalle.filter((d) => d.endsWith("URGENTE")), ...detalle.filter((d) => !d.endsWith("URGENTE"))];
  return {
    ...item,
    detalle: [...ordenado.slice(0, MAX_DETALLE_POR_RENGLON), `… y ${ordenado.length - MAX_DETALLE_POR_RENGLON} más`],
  };
}

function acotarRenglones(items: ItemSeccion[], maximo: number = MAX_RENGLONES_POR_SECCION): ItemSeccion[] {
  if (items.length <= maximo) return items.map(acotarDetalle);
  const ordenados = [...items.filter((i) => i.urgente === true), ...items.filter((i) => i.urgente !== true)];
  const visibles = ordenados.slice(0, maximo).map(acotarDetalle);
  const ocultos = ordenados.slice(maximo);
  const urgentesOcultos = ocultos.filter((i) => i.urgente === true).length;
  const resto = unir(
    [`… y ${ocultos.length} más`, urgentesOcultos > 0 && cantidad(urgentesOcultos, "urgente", "urgentes")],
    ", ",
  );
  return [...visibles, { texto: `${resto}. El detalle completo está en EMS.` }];
}

const BLOQUES: Record<string, { titulo: string; items: (bloque: Obj, hoy: string) => ItemSeccion[] }> = {
  hours_to_approve: { titulo: "Horas que le toca aprobar", items: seccionHoras },
  own_hours: { titulo: "Sus horas pendientes", items: seccionHorasPropias },
  returns: { titulo: "Devoluciones y rechazos", items: seccionDevoluciones },
  fund_deadlines: { titulo: "Plazos de fondos", items: seccionPlazosFondos },
  expenses_to_approve: { titulo: "Gastos por aprobar", items: seccionGastosPorAprobar },
  expenses_approved_by_manager: {
    titulo: "Gastos aprobados por el gerente, pendientes de su revisión",
    items: seccionGastosAprobados,
  },
  fund_queues: { titulo: "Fondos pendientes de atender", items: seccionColasFondos },
  installments_overdue: { titulo: "Cuotas vencidas", items: seccionCuotas },
  installments_upcoming: { titulo: "Cuotas por facturar", items: seccionCuotas },
  assignments: { titulo: "Nuevas asignaciones", items: seccionAsignaciones },
  ending_soon: { titulo: "Encargos por finalizar", items: seccionPorFinalizar },
  approved_wo: { titulo: "Órdenes de trabajo aprobadas", items: seccionOtAprobadas },
};

/** Las dos secciones de cuotas salen del MISMO bloque del payload (`installments`) ; para el gerente comparten pantalla y enlace. */
const BLOQUE_DEL_PAYLOAD: Record<string, string> = { installments_overdue: "installments", installments_upcoming: "installments" };

/**
 * Cuotas en DOS secciones (pedido del operador, 11/12/2026), tanto para el gerente del encargo como para Cobranzas:
 * "Cuotas vencidas" (urgentes) y "Cuotas por facturar" (próximas a facturar y confirmadas sin facturar). Cada una con su tope,
 * así que las próximas no quedan tapadas cuando hay muchas vencidas. El payload no cambia: se separa aquí.
 */
function separarCuotas(bloques: Obj): Obj {
  if (!("installments" in bloques)) return bloques;
  const { installments, ...resto } = bloques;
  const original = obj(installments);
  const items = lista(original.items);
  const vencidas = items.filter((i) => texto(i.bucket) === "overdue");
  const porFacturar = items.filter((i) => texto(i.bucket) !== "overdue");
  const salida: Obj = { ...resto };
  if (vencidas.length > 0) salida.installments_overdue = { ...original, urgent: true, items: vencidas };
  if (porFacturar.length > 0) salida.installments_upcoming = { ...original, urgent: false, items: porFacturar };
  return salida;
}

/** Las pantallas de una sección. Vacío si el rol no puede abrir la suya (`sin_ruta`) o el bloque no tiene. */
function rutasDeSeccion(clave: string, bloque: Obj): string[] {
  if (bloque.sin_ruta === true) return [];
  const items = lista(bloque.items);
  if (bloque.screen === "collections") return rutasDeCobranzas(items);
  const ruta = rutaDeBloqueResumen(BLOQUE_DEL_PAYLOAD[clave] ?? clave, items);
  return ruta ? [ruta] : [];
}

/** El orden en que salen los bloques presentes: primero los urgentes, luego el resto. */
function ordenDeBloques(bloques: Obj): string[] {
  const urgentes = ORDEN_URGENTES.filter((k) => k in bloques && obj(bloques[k]).urgent === true);
  const resto = ORDEN_BLOQUES.filter((k) => k in bloques && !urgentes.includes(k));
  return [...urgentes, ...resto];
}

/** Arma el correo del resumen diario. Nunca lanza por un bloque o un campo ausente. */
export function renderizarResumenDiario(datos: DatosResumen): CorreoRenderizado {
  const payload = obj(datos.payload);
  const bloques = separarCuotas(obj(payload.blocks));
  const urgente = payload.urgent === true;
  // Los enlaces se deciden POR BLOQUE (R6/M6): notif_emit_daily_digest marca `sin_ruta` en el bloque cuyo destino el
  // rol no puede abrir. El `sin_ruta` global del payload NO se mira: notify_staff lo calcula con el permiso del módulo
  // del tipo (timesheet.read), que no representa a un correo con pantallas distintas.
  const hoy = typeof payload.date === "string" ? payload.date : "";

  const secciones: (SeccionCuerpo & { rutas: string[] })[] = [];
  for (const clave of ordenDeBloques(bloques)) {
    const definicion = BLOQUES[clave];
    if (!definicion) continue;
    const bloque = obj(bloques[clave]);
    try {
      const todos = definicion.items(bloque, hoy);
      if (todos.length === 0) continue;
      const items = acotarRenglones(todos, MAX_RENGLONES_POR_BLOQUE[clave] ?? MAX_RENGLONES_POR_SECCION);
      secciones.push({
        titulo: definicion.titulo,
        urgente: bloque.urgent === true,
        items,
        rutas: rutasDeSeccion(clave, bloque).filter(
          // Las dos secciones de cuotas pueden compartir pantalla: cada enlace va una sola vez (en la primera o en el botón).
          (ruta) => clave !== "installments_upcoming" || !secciones.some((s) => s.rutas.includes(ruta)),
        ),
      });
    } catch {
      // Un bloque con forma inesperada se omite: el resto del resumen sale igual.
    }
  }

  const felicitacion = "congrats" in bloques;
  // La fecha del resumen viaja como texto ISO (`date` de Postgres); cualquier otra cosa se ignora.
  const dia = typeof payload.date === "string" ? fecha(payload.date) : "";

  const asunto = urgente ? ASUNTO_URGENTE : ASUNTO;

  // Sin secciones: la felicitación sola (D-65), o un aviso de que no hay nada si el payload vino vacío.
  if (secciones.length === 0) {
    const copia: Copia = felicitacion
      ? {
          asunto,
          intro:
            "¡Felicitaciones! No tiene horas ni gastos pendientes de aprobación. Gracias por mantener todo al día.",
        }
      : {
          asunto,
          intro: `${dia ? `Resumen del ${dia}: ` : ""}hoy no tiene pendientes ni novedades.`,
        };
    return renderizar(copia, null, { nombre: datos.nombre });
  }

  // El botón lleva a la pantalla del primer bloque que el destinatario puede abrir; los demás traen su propio enlace.
  const indiceBoton = secciones.findIndex((s) => s.rutas.length > 0);
  const rutaBoton = indiceBoton >= 0 ? secciones[indiceBoton].rutas[0] : null;
  const enlaceBoton = rutaBoton ? urlAbsoluta(datos.urlApp, rutaBoton) : null;
  const boton = rutaBoton ? TEXTO_ENLACE[rutaBoton] ?? "Abrir EMS" : undefined;

  const seccionesFinales: SeccionCuerpo[] = secciones.map(({ rutas, ...seccion }, indice) => ({
    ...seccion,
    enlaces: (indice === indiceBoton ? rutas.slice(1) : rutas).map((ruta) => ({
      texto: TEXTO_ENLACE[ruta] ?? "Abrir EMS",
      url: urlAbsoluta(datos.urlApp, ruta),
    })),
  }));

  const copia: Copia = {
    asunto,
    intro: unir(
      [
        dia ? `Este es su resumen del ${dia}.` : "Este es su resumen diario.",
        urgente ? "Hay asuntos urgentes: aparecen primero." : "",
      ],
      " ",
    ),
    boton,
    cierre: felicitacion
      ? "Además, no tiene horas ni gastos pendientes de aprobación. Gracias por mantener todo al día."
      : undefined,
  };

  return renderizar(copia, enlaceBoton, { nombre: datos.nombre, secciones: seccionesFinales });
}
