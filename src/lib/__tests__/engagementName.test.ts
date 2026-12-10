import { describe, it, expect } from "vitest";
import {
  administrativeAreaOptions,
  buildEngagementName,
  buildEngagementNamePreview,
  buildEngagementNameSegments,
  parseAdministrativeName,
  joinEngagementNameSegments,
  engagementClientLabel,
  CLIENT_SHORT_NAME_MAX_LENGTH,
  ENGAGEMENT_NAME_MAX_LENGTH,
} from "../engagementName";

describe("engagementClientLabel (nombre corto, 2026-12-10)", () => {
  const legal = "Banco Nacional de Ejemplo S.A.";

  it("usa el nombre corto si tiene algo escrito, sin espacios en los bordes", () => {
    expect(engagementClientLabel({ short_name: "  Banco Ejemplo ", client_legal_name: legal })).toBe("Banco Ejemplo");
  });

  it.each([null, undefined, "", "   "])("nombre corto %j: usa la razón social", (short_name) => {
    expect(engagementClientLabel({ short_name, client_legal_name: legal })).toBe(legal);
  });

  it("sin cliente: undefined", () => {
    expect(engagementClientLabel(null)).toBeUndefined();
    expect(engagementClientLabel(undefined)).toBeUndefined();
  });

  it("arma el nombre del encargo en mayúsculas, con tildes", () => {
    const clientName = engagementClientLabel({ short_name: "Cámara Ñandú", client_legal_name: legal });
    expect(
      buildEngagementName({ clientName, funcion: 1, practicaAbbreviation: "AUD", closingDate: new Date(2026, 11, 31) })
    ).toBe("CÁMARA ÑANDÚ · AUD · 31/12/2026");
  });

  it("un nombre corto de 150 caracteres entra entero (no se recorta)", () => {
    const shortName = "X".repeat(CLIENT_SHORT_NAME_MAX_LENGTH);
    const name = buildEngagementName({
      clientName: engagementClientLabel({ short_name: shortName, client_legal_name: legal }),
      funcion: 1,
      service: { name: "Audit Engagements No Regulados Recurrente", code: "S04" },
      practicaAbbreviation: "AUD",
      closingDate: new Date(2026, 11, 31),
    });
    expect(name).toBe(`${shortName} · AUD-NR · 31/12/2026`);
    expect(name!.length).toBeLessThanOrEqual(ENGAGEMENT_NAME_MAX_LENGTH);
  });
});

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

  it("pasa a mayúsculas con tildes y eñes", () => {
    expect(
      buildEngagementName({ ...base, clientName: "Compañía Andina de Energía", closingDate: new Date(2027, 2, 31) })
    ).toBe("COMPAÑÍA ANDINA DE ENERGÍA · AUD · 31/03/2027");
  });

  // No-Cliente: "ADM <ÁREA> <Descripción>" (convención de la firma, 2026-12-08).
  const adm = { clientName: "Ruizmier Pelaez S.R.L.", practicaAbbreviation: "FIR", closingDate: new Date(2027, 8, 30) };

  it("Administrativa: ADM + área elegida + descripción; cliente y fecha no van", () => {
    expect(buildEngagementName({ ...adm, funcion: 0, area: "GRAL", description: "  Vacación " })).toBe("ADM GRAL Vacación");
    expect(buildEngagementName({ ...adm, funcion: 0, area: "TH", description: "Onboarding" })).toBe("ADM TH Onboarding");
  });

  it.each([
    [2, "ADM CAP Cursos MGI"],
    [3, "ADM CC Cursos MGI"],
  ])("funcion %i: área fija, aunque venga otra elegida", (funcion, expected) => {
    expect(buildEngagementName({ ...adm, funcion, area: "GRAL", description: "Cursos MGI" })).toBe(expected);
  });

  it.each([
    ["sin descripción", { area: "GRAL", description: undefined }],
    ["descripción en blanco", { area: "GRAL", description: "   " }],
    ["Administrativa sin área", { area: "", description: "Vacación" }],
  ])("no-Cliente %s: no hay nombre", (_label, extra) => {
    expect(buildEngagementName({ ...adm, funcion: 0, ...extra })).toBeNull();
  });

  it("Cliente ignora área y descripción", () => {
    expect(buildEngagementName({ ...base, area: "GRAL", description: "algo" })).toBe("BANCO X S.A. · AUD · 31/12/2026");
  });

  it("la descripción se corta a 80 caracteres", () => {
    expect(buildEngagementName({ ...adm, funcion: 0, area: "GRAL", description: "x".repeat(120) })).toBe(
      `ADM GRAL ${"x".repeat(80)}`
    );
  });

  it("áreas por función: Administrativa elige; Capacitación y Control de Calidad, fija", () => {
    expect(administrativeAreaOptions(0)).toEqual(["GRAL", "TH", "AUD", "RI", "SP"]);
    expect(administrativeAreaOptions(2)).toEqual(["CAP"]);
    expect(administrativeAreaOptions(3)).toEqual(["CC"]);
  });

  it.each([
    ["formato de la firma", "ADM GRAL Vacación", { area: "GRAL", description: "Vacación" }],
    ["área en minúsculas", "adm th Onboarding", { area: "TH", description: "Onboarding" }],
    ["con guion tras el área", "ADM TH - Bienestar en movimiento", { area: "TH", description: "- Bienestar en movimiento" }],
    ["RI viejo de Control de Calidad", "ADM RI Revisión de Documentos", { area: "RI", description: "Revisión de Documentos" }],
    ["área desconocida: entero como descripción", "ADM XYZ Algo", { area: null, description: "ADM XYZ Algo" }],
    ["nombre fuera de formato", "Administrativa Jauregui", { area: null, description: "Administrativa Jauregui" }],
    ["vacío", "", { area: null, description: "" }],
  ])("parseAdministrativeName: %s", (_label, name, expected) => {
    expect(parseAdministrativeName(name)).toEqual(expected);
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
    expect(buildEngagementNamePreview(empty)).toEqual({
      client: null,
      service: null,
      closingDate: null,
      area: null,
      description: null,
    });
    expect(buildEngagementNamePreview({ ...empty, clientName: "Banco X" })).toMatchObject({
      client: "BANCO X",
      service: null,
      closingDate: null,
    });
    expect(
      buildEngagementNamePreview({ ...empty, clientName: "Banco X", funcion: 1, service: { name: "Audit Engagements Regulados Nuevos" } })
    ).toMatchObject({ client: "BANCO X", service: "AUD-RN", closingDate: null });
    expect(buildEngagementNamePreview({ ...empty, closingDate: dec31 })).toMatchObject({
      client: null,
      service: null,
      closingDate: "31/12/2026",
    });
    // No-Cliente: área y descripción (null mientras faltan); el área fija aparece sola.
    expect(buildEngagementNamePreview({ ...empty, funcion: 0 })).toMatchObject({ area: null, description: null });
    expect(buildEngagementNamePreview({ ...empty, funcion: 2 })).toMatchObject({ area: "CAP", description: null });
    expect(buildEngagementNamePreview({ ...empty, funcion: 0, area: "TH", description: "Feriado" })).toMatchObject({
      area: "TH",
      description: "Feriado",
    });
  });

  it("segmentos: la razón social aparte de los detalles, para recortar solo la primera en pantalla", () => {
    const segments = buildEngagementNameSegments(base)!;
    expect(segments).toEqual({ client: "BANCO X S.A.", details: ["AUD", "31/12/2026"] });
    expect(joinEngagementNameSegments(segments)).toBe(buildEngagementName(base));
  });
});
