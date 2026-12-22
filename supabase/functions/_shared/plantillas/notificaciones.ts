// supabase/functions/_shared/plantillas/notificaciones.ts

/**
 * Arma el correo de un tipo del catálogo: los 22 por suceso y el resumen diario (`digest.daily`),
 * que arma `./resumen.ts` (bugs/notif-ot/plan_v2.md §3.1).
 *
 * Lo consume el drenaje de la bandeja de salida (`send-notification-emails`), que sólo pasa la
 * fila tal como la dejó `notify_staff()` y despacha el resultado.
 *
 * TypeScript puro, sin APIs de Deno ni imports por URL: vitest importa este archivo tal cual.
 */

import { renderizar, type Copia, type CorreoRenderizado } from "./layout.ts";
import {
  DETALLES_PAYLOAD,
  NOMBRES_CARGO_ENCARGO,
  NOMBRES_ROL_CORREO,
  TEXTOS_NOTIFICACION,
} from "./constants/notificaciones.ts";
import { fechaDdMmAaaa, montoConMoneda } from "./formato.ts";
import { rutaDeNotificacion, urlAbsoluta } from "./rutas.ts";
import { renderizarResumenDiario } from "./resumen.ts";
import { tablasDeSolicitud } from "./solicitudFacturacion.ts";

export class TipoSinPlantilla extends Error {
  constructor(typeKey: string) {
    super(`El tipo "${typeKey}" no tiene plantilla de correo.`);
    this.name = "TipoSinPlantilla";
  }
}

export type DatosNotificacion = {
  typeKey: string;
  entityId?: string | null;
  payload?: Record<string, unknown> | null;
  /** Origen de la aplicación: https://ems.ruizmier.com, http://localhost:8080… */
  urlApp: string;
  nombre?: string | null;
};

/** El tipo del resumen diario: no tiene texto fijo en `TEXTOS_NOTIFICACION`, lo arma `resumen.ts`. */
const TIPO_RESUMEN = "digest.daily";

/**
 * La Solicitud de Facturación lleva, además de la copia, las tablas del Excel que reemplaza
 * (`./solicitudFacturacion.ts`). El monto va ahí con centavos; en las líneas de detalle no se
 * repite, porque ahí saldría redondeado.
 */
const TIPO_SOLICITUD_FACTURACION = "wo.billing_request.sent";

/** Todos los tipos que este módulo sabe renderizar. Lo usa el test de cobertura. */
export function tiposConPlantilla(): string[] {
  return [...Object.keys(TEXTOS_NOTIFICACION).filter((k) => !k.includes(":")), TIPO_RESUMEN];
}

/** "Entra como Socio, Gerente general; sale como SQR". Null con menos de dos cambios o con datos rotos. */
function textoDeCambios(valor: unknown): string | null {
  if (!Array.isArray(valor) || valor.length < 2) return null;
  const nombres = (direccion: string) =>
    valor
      .filter(
        (c): c is Record<string, unknown> =>
          !!c && typeof c === "object" && (c as Record<string, unknown>).direction === direccion,
      )
      .map((c) => (typeof c.role === "string" ? NOMBRES_CARGO_ENCARGO[c.role] ?? c.role : ""))
      .filter(Boolean);
  const entra = nombres("in");
  const sale = nombres("out");
  const partes = [
    ...(entra.length > 0 ? [`entra como ${entra.join(", ")}`] : []),
    ...(sale.length > 0 ? [`sale como ${sale.join(", ")}`] : []),
  ];
  if (partes.length === 0) return null;
  const texto = partes.join("; ");
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

/** Las líneas de un evento: las claves del payload que existan, en el orden declarado. */
function detallesDeEvento(payload: Record<string, unknown>): { etiqueta: string; valor: string }[] {
  const salida: { etiqueta: string; valor: string }[] = [];

  // La semana se compone: el payload trae `week_number` y `year` por separado, y "Semana: 37"
  // seguido de "Año: 2026" son dos líneas para un solo dato.
  const semana = payload.week_number;
  const anio = payload.year;
  if (semana !== undefined && semana !== null && anio !== undefined && anio !== null) {
    payload = { ...payload, semana: `${semana}/${anio}` };
  }
  // El encargo se compone igual: el codigo identifica y el nombre explica, pero separados gastan
  // dos renglones para decir una sola cosa. Con uno solo de los dos sale ese, tal cual:
  // `engagement_code` es nullable en la tabla y `engagement_name` no.
  const codigo = typeof payload.engagement_code === "string" ? payload.engagement_code.trim() : "";
  const nombre = typeof payload.engagement_name === "string" ? payload.engagement_name.trim() : "";
  if (codigo && nombre) {
    payload = { ...payload, engagement_code: `${codigo} — ${nombre}` };
  } else if (!codigo && nombre) {
    payload = { ...payload, engagement_code: nombre };
  }

  // Los responsables se componen igual (D-26): `changes` es [{role, direction}]. Con un solo cambio
  // alcanza `role_label` (el cargo ya resuelto); con varios, una línea "Cambios" los junta y el
  // cargo suelto sobra.
  const cambios = textoDeCambios(payload.changes);
  if (cambios) {
    payload = { ...payload, cambios, role_label: null };
  }

  for (const { clave, etiqueta, formato } of DETALLES_PAYLOAD) {
    const valor = payload[clave];
    if (valor === null || valor === undefined) continue;
    const texto = typeof valor === "string" ? valor.trim() : String(valor);
    if (!texto) continue;
    // Una OT sin cuotas no tiene nada que contar: "Cuotas del plan de pagos: 0" sólo confunde.
    if (clave === "installment_count" && !(Number(texto) > 0)) continue;
    let mostrado = texto;
    if (clave === "previous_role_key" || clave === "role_key") {
      mostrado = NOMBRES_ROL_CORREO[texto] ?? texto;
    } else if (formato === "fecha") mostrado = fechaDdMmAaaa(texto);
    else if (formato === "monto") mostrado = montoConMoneda(texto, payload.currency);
    salida.push({ etiqueta, valor: mostrado });
  }
  return salida;
}

/**
 * Un mismo tipo puede tener varias redacciones, porque el hecho se lee distinto según la variante:
 * el cambio de rol directo o derivado de la categoría (`payload.source`), el envío o el retiro de
 * la boleta (`payload.context`). Es la misma idea que usa el panel con el `context` de i18next, y
 * evita partir un tipo en dos sólo para cambiar una frase.
 *
 * Se prueban las variantes y se cae al texto base, que siempre existe.
 */
function copiaDeEvento(typeKey: string, payload: Record<string, unknown>): Copia {
  // D-32: la OT que llega al Socio con plan de pagos tiene su propia redacción.
  if (payload.has_installments === true) {
    const copia = TEXTOS_NOTIFICACION[`${typeKey}:installments`];
    if (copia) return copia;
  }
  for (const clave of ["context", "source"]) {
    const variante = payload[clave];
    if (typeof variante === "string" && variante) {
      const copia = TEXTOS_NOTIFICACION[`${typeKey}:${variante}`];
      if (copia) return copia;
    }
  }
  const copia = TEXTOS_NOTIFICACION[typeKey];
  if (!copia) throw new TipoSinPlantilla(typeKey);
  return copia;
}

export function renderizarCorreoNotificacion(datos: DatosNotificacion): CorreoRenderizado {
  // El resumen diario no tiene texto fijo ni ruta única: cada bloque lleva a su pantalla.
  if (datos.typeKey === TIPO_RESUMEN) {
    return renderizarResumenDiario({
      payload: datos.payload,
      urlApp: datos.urlApp,
      nombre: datos.nombre,
    });
  }

  const payload = datos.payload ?? {};
  // SIN RUTA NO HAY ENLACE, y sin enlace no hay boton. Antes esto era `urlAbsoluta(urlApp, ruta)`
  // a secas, y `urlAbsoluta` devuelve el origen pelado cuando la ruta es null: el correo salia
  // con "Ver encargo" o "Ir a aprobaciones" apuntando a la portada. Le pasaba a TODOS los
  // `sin_ruta` —riesgo, plan de pagos, revision de gastos— y ahora tambien a los avisos que
  // nacen sin destino, como `engagement.owners.changed:out`.
  const ruta = rutaDeNotificacion({ typeKey: datos.typeKey, entityId: datos.entityId, payload });
  const enlace = ruta === null ? null : urlAbsoluta(datos.urlApp, ruta);

  const esSolicitud = datos.typeKey === TIPO_SOLICITUD_FACTURACION;
  return renderizar(copiaDeEvento(datos.typeKey, payload), enlace, {
    nombre: datos.nombre,
    detalles: detallesDeEvento(esSolicitud ? { ...payload, amount: null } : payload),
    tablas: esSolicitud ? tablasDeSolicitud(payload.solicitud) : undefined,
  });
}
