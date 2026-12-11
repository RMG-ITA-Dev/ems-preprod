// supabase/functions/_shared/mail-mensaje.ts

/**
 * Armado puro del mensaje de Microsoft Graph y resolución de destinatarios.
 *
 * Vive aparte de `mail-graph.ts` a propósito: este archivo no usa APIs de Deno ni importa por URL,
 * así que Vitest lo puede cubrir (`vitest.config.ts` excluye lo que sí las usa). `mail-graph.ts`
 * conserva la parte con efectos: entorno, token, red y logs.
 *
 * Reglas (plan notif-ot, §3.3–§3.4):
 *  - `ccRecipients` e `importance` viajan SOLO si hay copias / importancia alta. Sin ellos el
 *    mensaje es idéntico al histórico: las llamadas de cuenta (auth-email-hook, register-user,
 *    request-password-reset, unlock-account) no cambian.
 *  - Con `MAIL_TEST_RECIPIENT` el mensaje sale a UNA dirección, sin copias; el resultado conserva
 *    los destinatarios y las copias originales para que el log los registre.
 */

export type AdjuntoGraph = {
  "@odata.type": "#microsoft.graph.fileAttachment";
  name: string;
  contentType: string;
  contentBytes: string;
  /** Las dos viajan juntas: `contentId` sin `isInline` deja el adjunto visible en la lista. */
  contentId?: string;
  isInline?: boolean;
};

export type Importancia = "normal" | "high";

type DireccionGraph = { emailAddress: { address: string } };

export type MensajeGraph = {
  subject: string;
  body: { contentType: "Text" | "HTML"; content: string };
  toRecipients: DireccionGraph[];
  ccRecipients?: DireccionGraph[];
  importance?: "high";
  attachments?: AdjuntoGraph[];
  from?: { emailAddress: { address: string; name: string } };
};

/** Quita vacíos y repetidos (sin distinguir mayúsculas) conservando la primera grafía. */
export function normalizarDestinatarios(destinatarios: string[]): string[] {
  const vistos = new Set<string>();
  const normalizados: string[] = [];
  for (const raw of destinatarios) {
    const valor = raw.trim();
    if (!valor) continue;
    const clave = valor.toLowerCase();
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    normalizados.push(valor);
  }
  return normalizados;
}

/** Copias en minúsculas, sin vacíos, sin repetidos y sin ningún destinatario principal. */
export function normalizarCopias(copias: string[] | null | undefined, principales: string[]): string[] {
  const excluidos = new Set(principales.map((p) => p.trim().toLowerCase()));
  const vistos = new Set<string>();
  const normalizadas: string[] = [];
  for (const raw of copias ?? []) {
    const clave = raw.trim().toLowerCase();
    if (!clave || excluidos.has(clave) || vistos.has(clave)) continue;
    vistos.add(clave);
    normalizadas.push(clave);
  }
  return normalizadas;
}

export type DestinatariosResueltos = {
  /** Los principales que realmente reciben el correo (ya redirigidos). */
  efectivos: string[];
  /** Las copias que realmente reciben el correo. Vacío cuando se redirige. */
  copiasEfectivas: string[];
  redirigido: boolean;
  /** Lo pedido antes de redirigir, para el log. */
  originales: { to: string[]; cc: string[] };
};

/**
 * Si `testRecipient` viene con valor, reemplaza a TODOS los destinatarios por esa dirección y
 * descarta las copias (nada sale a una dirección real). Si no, devuelve los principales
 * normalizados y las copias deduplicadas sin los principales.
 */
export function resolverDestinatarios(
  destinatarios: string[],
  copias: string[] | null | undefined,
  testRecipient: string | null | undefined,
): DestinatariosResueltos {
  const to = normalizarDestinatarios(destinatarios);
  const cc = normalizarCopias(copias, to);
  const prueba = testRecipient?.trim();
  if (prueba) {
    return {
      efectivos: [prueba],
      copiasEfectivas: [],
      redirigido: true,
      originales: { to, cc },
    };
  }
  return { efectivos: to, copiasEfectivas: cc, redirigido: false, originales: { to, cc } };
}

export type EntradaMensaje = {
  asunto: string;
  cuerpoTexto: string;
  cuerpoHtml?: string;
  efectivos: string[];
  copiasEfectivas?: string[];
  importancia?: Importancia;
  adjuntos?: AdjuntoGraph[];
  remitente: string;
  remitenteNombre: string | null;
};

export function construirMensajeGraph(entrada: EntradaMensaje): MensajeGraph {
  const copias = entrada.copiasEfectivas ?? [];
  const adjuntos = entrada.adjuntos ?? [];
  return {
    subject: entrada.asunto,
    body: entrada.cuerpoHtml?.trim()
      ? { contentType: "HTML", content: entrada.cuerpoHtml }
      : { contentType: "Text", content: entrada.cuerpoTexto },
    toRecipients: entrada.efectivos.map((direccion) => ({ emailAddress: { address: direccion } })),
    ...(copias.length > 0
      ? { ccRecipients: copias.map((direccion) => ({ emailAddress: { address: direccion } })) }
      : {}),
    ...(entrada.importancia === "high" ? { importance: "high" as const } : {}),
    ...(adjuntos.length > 0 ? { attachments: adjuntos } : {}),
    // Exchange suele sobreescribir el display name; siempre con la dirección del propio buzón autorizado.
    ...(entrada.remitenteNombre
      ? { from: { emailAddress: { address: entrada.remitente, name: entrada.remitenteNombre } } }
      : {}),
  };
}
