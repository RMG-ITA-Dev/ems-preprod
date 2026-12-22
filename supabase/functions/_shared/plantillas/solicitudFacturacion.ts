// supabase/functions/_shared/plantillas/solicitudFacturacion.ts

/**
 * Las tablas del correo de la Solicitud de Facturación (docs/plan-solicitud-facturacion.md).
 *
 * Copian la forma del Excel que reemplazan: Datos del contacto, Datos de la factura, Importes,
 * Datos informativos y Condición. Salen de `payload.solicitud`, la foto que guardó
 * `submit_billing_request()`: el correo dice exactamente lo que se pidió, aunque el cliente o el
 * plan cambien después.
 *
 * Los contactos del cliente van como DATOS: el correo nunca se manda a ellos.
 *
 * TypeScript puro, sin APIs de Deno: vitest importa este archivo tal cual.
 */

import type { TablaCuerpo } from "./layout.ts";
import { fechaDdMmAaaa, montoConCentavos } from "./formato.ts";

type Contacto = { name?: unknown; email?: unknown };

function texto(valor: unknown): string {
  return typeof valor === "string" ? valor.trim() : valor === null || valor === undefined ? "" : String(valor);
}

function contactos(valor: unknown): Contacto[] {
  return Array.isArray(valor) ? (valor as Contacto[]) : [];
}

/** "Nombre <correo>" o lo que haya de los dos. */
function contactoConCorreo(c: Contacto): string {
  const nombre = texto(c.name);
  const correo = texto(c.email);
  if (nombre && correo) return `${nombre} <${correo}>`;
  return nombre || correo;
}

/** Porcentaje con hasta 2 decimales y coma: 33,33 %, 50 %. */
function porcentaje(valor: unknown): string {
  const n = Number(valor);
  if (!Number.isFinite(n)) return texto(valor);
  const redondeado = Math.round(n * 100) / 100;
  return `${redondeado.toString().replace(".", ",")} %`;
}

/** Tipo de cambio con todos sus decimales (el BCB publica 2; un TC escrito a mano puede traer más). */
function tipoDeCambio(valor: unknown): string {
  const n = Number(valor);
  return Number.isFinite(n) ? n.toString().replace(".", ",") : texto(valor);
}

function fila(etiqueta: string, valor: string): { etiqueta: string; valor: string }[] {
  return valor ? [{ etiqueta, valor }] : [];
}

export function tablasDeSolicitud(solicitudBruta: unknown): TablaCuerpo[] {
  if (!solicitudBruta || typeof solicitudBruta !== "object") return [];
  const s = solicitudBruta as Record<string, unknown>;

  const principales = contactos(s.contacts);
  const copias = contactos(s.cc_contacts);
  const moneda = texto(s.currency);
  const conConversion = moneda !== "BOB" && s.amount_bob !== null && s.amount_bob !== undefined;

  const cuota = (() => {
    const n = texto(s.installment_number);
    const total = texto(s.installment_count);
    if (!n) return "";
    const pct = s.percentage !== null && s.percentage !== undefined ? ` (${porcentaje(s.percentage)})` : "";
    return `${n}${total ? ` de ${total}` : ""}${pct}`;
  })();

  const dias = texto(s.payment_days);

  return [
    {
      titulo: "Datos del contacto",
      filas: [
        ...fila("Nombre y apellido", principales.map((c) => texto(c.name)).filter(Boolean).join("; ")),
        ...fila("Correo", principales.map((c) => texto(c.email)).filter(Boolean).join("; ")),
        ...fila("Con copia a", copias.map(contactoConCorreo).filter(Boolean).join("; ")),
      ],
    },
    {
      titulo: "Datos de la factura",
      filas: [
        ...fila("Razón social", texto(s.business_name)),
        ...fila("NIT", texto(s.nit)),
        ...fila("Glosa", texto(s.glosa)),
      ],
    },
    {
      titulo: "Importes",
      filas: [
        ...fila(`Importe ${moneda} (incluye impuestos)`, s.amount !== undefined ? montoConCentavos(s.amount) : ""),
        ...(conConversion
          ? [
              ...fila("Importe BOB (incluye impuestos)", montoConCentavos(s.amount_bob)),
              ...fila(
                "Tipo de cambio",
                `${tipoDeCambio(s.exchange_rate)}${texto(s.rate_date) ? ` (BCB, ${fechaDdMmAaaa(texto(s.rate_date))})` : ""}`,
              ),
            ]
          : []),
      ],
    },
    {
      titulo: "Datos informativos",
      filas: [
        ...fila("Engagement Code", texto(s.engagement_code)),
        ...fila("Servicio", texto(s.service_name)),
        ...fila("Gerente a cargo", texto(s.manager_name)),
        ...fila("Cierre del ejercicio", texto(s.fiscal_close_date) ? fechaDdMmAaaa(texto(s.fiscal_close_date)) : ""),
        ...fila("Cuota", cuota),
        ...fila("Honorario total de la OT", s.wo_total !== null && s.wo_total !== undefined ? montoConCentavos(s.wo_total, moneda) : ""),
      ],
    },
    {
      titulo: "Condición",
      filas: fila("Pago", dias ? `En ${dias} días de emitida la factura fiscal` : ""),
    },
  ];
}
