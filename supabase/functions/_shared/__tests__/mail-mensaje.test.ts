import { describe, expect, it } from "vitest";
import {
  construirMensajeGraph,
  normalizarCopias,
  resolverDestinatarios,
  type AdjuntoGraph,
} from "../mail-mensaje";

const REMITENTE = "avisos@ruizmier.com";

/** Réplica literal del armado histórico de `enviarCorreo` (antes de las copias), como referencia. */
function mensajeHistorico(opts: {
  asunto: string;
  cuerpoTexto: string;
  cuerpoHtml?: string;
  efectivos: string[];
  adjuntos: AdjuntoGraph[];
  remitenteNombre: string | null;
}) {
  return {
    subject: opts.asunto,
    body: opts.cuerpoHtml?.trim()
      ? { contentType: "HTML", content: opts.cuerpoHtml }
      : { contentType: "Text", content: opts.cuerpoTexto },
    toRecipients: opts.efectivos.map((direccion) => ({ emailAddress: { address: direccion } })),
    ...(opts.adjuntos.length > 0 ? { attachments: opts.adjuntos } : {}),
    ...(opts.remitenteNombre
      ? { from: { emailAddress: { address: REMITENTE, name: opts.remitenteNombre } } }
      : {}),
  };
}

const ADJUNTO: AdjuntoGraph = {
  "@odata.type": "#microsoft.graph.fileAttachment",
  name: "logo.png",
  contentType: "image/png",
  contentBytes: "AAAA",
  contentId: "logo",
  isInline: true,
};

describe("construirMensajeGraph", () => {
  it("sin copias ni importancia es idéntico al mensaje histórico (mismo JSON, mismo orden)", () => {
    for (const cuerpoHtml of [undefined, "<p>hola</p>", "   "]) {
      for (const remitenteNombre of [null, "Ruizmier"]) {
        for (const adjuntos of [[], [ADJUNTO]]) {
          const base = {
            asunto: "Asunto",
            cuerpoTexto: "texto",
            cuerpoHtml,
            efectivos: ["a@x.com", "b@x.com"],
            adjuntos,
            remitenteNombre,
          };
          const nuevo = construirMensajeGraph({ ...base, remitente: REMITENTE });
          expect(JSON.stringify(nuevo)).toBe(JSON.stringify(mensajeHistorico(base)));
        }
      }
    }
  });

  it("no emite ccRecipients ni importance cuando vienen vacíos o normales", () => {
    const m = construirMensajeGraph({
      asunto: "A",
      cuerpoTexto: "t",
      efectivos: ["a@x.com"],
      copiasEfectivas: [],
      importancia: "normal",
      remitente: REMITENTE,
      remitenteNombre: null,
    });
    expect(m).not.toHaveProperty("ccRecipients");
    expect(m).not.toHaveProperty("importance");
  });

  it("importance solo con 'high'", () => {
    const base = {
      asunto: "A",
      cuerpoTexto: "t",
      efectivos: ["a@x.com"],
      remitente: REMITENTE,
      remitenteNombre: null,
    };
    expect(construirMensajeGraph({ ...base, importancia: "high" }).importance).toBe("high");
    expect(construirMensajeGraph({ ...base, importancia: "normal" })).not.toHaveProperty("importance");
    expect(construirMensajeGraph(base)).not.toHaveProperty("importance");
  });

  it("emite ccRecipients con las copias", () => {
    const m = construirMensajeGraph({
      asunto: "A",
      cuerpoTexto: "t",
      efectivos: ["a@x.com"],
      copiasEfectivas: ["c@x.com", "d@x.com"],
      remitente: REMITENTE,
      remitenteNombre: null,
    });
    expect(m.ccRecipients).toEqual([
      { emailAddress: { address: "c@x.com" } },
      { emailAddress: { address: "d@x.com" } },
    ]);
  });
});

describe("resolverDestinatarios", () => {
  it("sin copias ni testRecipient devuelve los principales normalizados", () => {
    const r = resolverDestinatarios([" A@x.com ", "a@X.com", ""], undefined, undefined);
    expect(r).toEqual({
      efectivos: ["A@x.com"],
      copiasEfectivas: [],
      redirigido: false,
      originales: { to: ["A@x.com"], cc: [] },
    });
  });

  it("deduplica las copias (minúsculas, sin vacíos) y excluye al principal", () => {
    const r = resolverDestinatarios(
      ["Jefe@x.com", "otro@x.com"],
      [" C@x.com", "c@X.com", "jefe@x.com", "", "OTRO@x.com", "d@x.com"],
      null,
    );
    expect(r.efectivos).toEqual(["Jefe@x.com", "otro@x.com"]);
    expect(r.copiasEfectivas).toEqual(["c@x.com", "d@x.com"]);
    expect(r.redirigido).toBe(false);
  });

  it("con testRecipient hay un solo to y ningún CC, y expone los originales", () => {
    const r = resolverDestinatarios(["real@x.com"], ["copia@x.com", "real@x.com"], " prueba@x.com ");
    expect(r.efectivos).toEqual(["prueba@x.com"]);
    expect(r.copiasEfectivas).toEqual([]);
    expect(r.redirigido).toBe(true);
    expect(r.originales).toEqual({ to: ["real@x.com"], cc: ["copia@x.com"] });

    const m = construirMensajeGraph({
      asunto: "A",
      cuerpoTexto: "t",
      efectivos: r.efectivos,
      copiasEfectivas: r.copiasEfectivas,
      remitente: REMITENTE,
      remitenteNombre: null,
    });
    expect(m.toRecipients).toEqual([{ emailAddress: { address: "prueba@x.com" } }]);
    expect(m).not.toHaveProperty("ccRecipients");
  });

  it("testRecipient vacío o en blanco no redirige", () => {
    expect(resolverDestinatarios(["a@x.com"], undefined, "   ").redirigido).toBe(false);
    expect(resolverDestinatarios(["a@x.com"], undefined, "").redirigido).toBe(false);
  });
});

describe("normalizarCopias", () => {
  it("tolera null y undefined", () => {
    expect(normalizarCopias(null, ["a@x.com"])).toEqual([]);
    expect(normalizarCopias(undefined, [])).toEqual([]);
  });
});
