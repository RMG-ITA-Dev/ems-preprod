import { describe, it, expect } from "vitest";
import {
  buildEngagementName,
  buildEngagementNamePreview,
  buildEngagementNameSegments,
  extractEngagementNameDescription,
  joinEngagementNameSegments,
  ENGAGEMENT_NAME_MAX_LENGTH,
} from "../engagementName";

const dec31 = new Date(2026, 11, 31);
const base = { clientName: "Banco X S.A.", funcion: 1, practicaAbbreviation: "AUD", closingDate: dec31 };

describe("buildEngagementName", () => {
  it("Cliente: RAZÓN SOCIAL · abreviatura de la práctica · fecha de corte (sin año fiscal)", () => {
    expect(buildEngagementName(base)).toBe("BANCO X S.A. · AUD · 31/12/2026");
  });

  it.each([
    ["Audit Engagements Regulados Nuevos", "AUD-RN"],
    ["Audit Engagements Regulados Recurrente", "AUD-RR"],
    ["Audit Engagements No Regulados Nuevos", "AUD-NN"],
    ["Audit Engagements No Regulados Recurrente", "AUD-NR"],
  ])("Cliente con servicio del mapa por nombre (%s): usa %s aunque el código sea otro", (name, abbreviation) => {
    expect(buildEngagementName({ ...base, service: { name, code: "S77" } })).toBe(
      `BANCO X S.A. · ${abbreviation} · 31/12/2026`
    );
  });

  it("el nombre se compara sin mayúsculas ni espacios de más", () => {
    expect(
      buildEngagementName({ ...base, service: { name: "  audit engagements  NO regulados recurrente ", code: null } })
    ).toBe("BANCO X S.A. · AUD-NR · 31/12/2026");
  });

  it.each([
    ["S01", "AUD-RN"],
    ["S04", "AUD-NR"],
  ])("servicio renombrado: cae al código de la carga inicial (%s → %s)", (code, abbreviation) => {
    expect(buildEngagementName({ ...base, service: { name: "Otro nombre", code } })).toBe(
      `BANCO X S.A. · ${abbreviation} · 31/12/2026`
    );
  });

  it.each([
    ["servicio nuevo fuera del mapa", { name: "Due Diligence", code: "S30" }],
    ["sin servicio elegido todavía", null],
  ])("Cliente, %s: respaldo a la abreviatura de la práctica", (_label, service) => {
    expect(buildEngagementName({ ...base, service })).toBe("BANCO X S.A. · AUD · 31/12/2026");
  });

  it("no-Cliente ignora el servicio: va la función", () => {
    expect(
      buildEngagementName({ ...base, funcion: 2, service: { name: "Audit Engagements Regulados Nuevos" }, description: "Cursos" })
    ).toBe(
      "BANCO X S.A. · Capacitación · 31/12/2026 · Cursos"
    );
  });

  it("pasa a mayúsculas con tildes y eñes", () => {
    expect(
      buildEngagementName({ ...base, clientName: "Compañía Andina de Energía", closingDate: new Date(2027, 2, 31) })
    ).toBe("COMPAÑÍA ANDINA DE ENERGÍA · AUD · 31/03/2027");
  });

  const adm = { clientName: "Ruizmier Pelaez S.R.L.", practicaAbbreviation: "FIR", closingDate: new Date(2027, 8, 30) };

  it.each([
    [0, "RUIZMIER PELAEZ S.R.L. · Administrativa · 30/09/2027 · Vacación"],
    [2, "RUIZMIER PELAEZ S.R.L. · Capacitación · 30/09/2027 · Vacación"],
    [3, "RUIZMIER PELAEZ S.R.L. · Control de Calidad · 30/09/2027 · Vacación"],
  ])("no-Cliente (funcion %i): función en lugar del servicio y la descripción al final", (funcion, expected) => {
    expect(buildEngagementName({ ...adm, funcion, description: "  Vacación " })).toBe(expected);
  });

  it.each([
    ["sin descripción", undefined],
    ["descripción en blanco", "   "],
  ])("no-Cliente %s: no hay nombre (todos los administrativos se llamarían igual)", (_label, description) => {
    expect(buildEngagementName({ ...adm, funcion: 0, description })).toBeNull();
  });

  it("Cliente ignora la descripción", () => {
    expect(buildEngagementName({ ...base, description: "algo" })).toBe("BANCO X S.A. · AUD · 31/12/2026");
  });

  it("la descripción se corta a 80 caracteres", () => {
    const name = buildEngagementName({ ...adm, funcion: 0, description: "x".repeat(120) })!;
    expect(name.endsWith(` · ${"x".repeat(80)}`)).toBe(true);
  });

  it.each([
    ["nombre con formato", "RUIZMIER PELAEZ S.R.L. · Administrativa · 30/09/2027 · Vacación", "Vacación"],
    ["nombre viejo a mano: se devuelve entero", "ADM GRAL Vacación", "ADM GRAL Vacación"],
    ["Cliente sin descripción", "BANCO X · AUD · 31/12/2026", "BANCO X · AUD · 31/12/2026"],
    ["vacío", "", ""],
    // Review greptile: la razón social puede traer " · "; se corta en el par función · fecha.
    [
      "razón social con ' · '",
      "EMPRESA · BOLIVIA · Administrativa · 31/12/2026 · Vacación",
      "Vacación",
    ],
    ["descripción con ' · '", "RUIZMIER · Capacitación · 30/09/2027 · Cursos · MGI", "Cursos · MGI"],
  ])("extractEngagementNameDescription: %s", (_label, name, expected) => {
    expect(extractEngagementNameDescription(name)).toBe(expected);
  });

  it("normaliza espacios de la razón social", () => {
    expect(buildEngagementName({ ...base, clientName: "  Banco   X  " })).toBe("BANCO X · AUD · 31/12/2026");
  });

  it.each([
    ["sin cliente", { ...base, clientName: undefined }],
    ["cliente en blanco", { ...base, clientName: "  " }],
    ["sin función", { ...base, funcion: undefined }],
    ["sin fecha de corte", { ...base, closingDate: null }],
    ["fecha inválida", { ...base, closingDate: new Date("x") }],
    ["Cliente sin abreviatura", { ...base, practicaAbbreviation: null }],
    ["función desconocida", { ...base, funcion: 9 }],
  ])("devuelve null si falta un dato (%s)", (_label, parts) => {
    expect(buildEngagementName(parts)).toBeNull();
  });

  it("corta una razón social larga sin perder práctica ni fecha", () => {
    const name = buildEngagementName({ ...base, clientName: "a".repeat(300) })!;
    expect(name).toHaveLength(ENGAGEMENT_NAME_MAX_LENGTH);
    expect(name.endsWith(" · AUD · 31/12/2026")).toBe(true);
  });

  it("vista parcial: cada parte aparece apenas tiene su dato, null la que falta", () => {
    const empty = { clientName: null, funcion: null, service: null, practicaAbbreviation: null, closingDate: null };
    expect(buildEngagementNamePreview(empty)).toEqual({ client: null, service: null, closingDate: null, description: undefined });
    expect(buildEngagementNamePreview({ ...empty, clientName: "Banco X" })).toMatchObject({
      client: "BANCO X",
      service: null,
      closingDate: null,
    });
    expect(
      buildEngagementNamePreview({ ...empty, clientName: "Banco X", funcion: 1, service: { name: "Audit Engagements Regulados Nuevos" } })
    ).toEqual({ client: "BANCO X", service: "AUD-RN", closingDate: null, description: undefined });
    expect(buildEngagementNamePreview({ ...empty, closingDate: dec31 })).toMatchObject({
      client: null,
      service: null,
      closingDate: "31/12/2026",
    });
    // No-Cliente: la descripción es una parte más (null mientras falta).
    expect(buildEngagementNamePreview({ ...empty, funcion: 0 })).toMatchObject({ service: "Administrativa", description: null });
    expect(buildEngagementNamePreview({ ...empty, funcion: 0, description: "Feriado" })).toMatchObject({ description: "Feriado" });
  });

  it("segmentos: la razón social aparte de los detalles, para recortar solo la primera en pantalla", () => {
    const segments = buildEngagementNameSegments(base)!;
    expect(segments).toEqual({ client: "BANCO X S.A.", details: ["AUD", "31/12/2026"] });
    expect(joinEngagementNameSegments(segments)).toBe(buildEngagementName(base));
  });
});
