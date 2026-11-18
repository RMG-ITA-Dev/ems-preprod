// Review de Codex (PR #428, 18/11/2026): el CSV administrativo tiene dos contratos según el manifiesto.
//   · Manifiestos que NO declaran f3.administrativeByPracticeFunction (los anteriores al 18/11/2026): 16 columnas y carga 0/0 de siempre.
//   · Manifiesto v2 y siguientes (lo declaran): 18 columnas, con práctica y función EMS obligatorias.
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ADMINISTRATIVE_HEADERS, ADMINISTRATIVE_HEADERS_V1, administrativeClassificationCounts, administrativeHeadersFor, readInput, validateAdministrativeEngagements } from "../fase3-input.mjs";
import { buildAdministrativeEngagementPayloads } from "../fase3-transform.mjs";
import { loadSnapshotManifest } from "../snapshot-manifest.mjs";

const legacyManifest = loadSnapshotManifest("TimeControlDB_20261106_1600_d41_legacy_total_v1");
const currentManifest = loadSnapshotManifest("TimeControlDB_20261106_1600_d41_legacy_total_v2");
const base = { legacy_fiscal_year: "2027", legacy_active_flag: "1", legacy_internal_client_id: "62", legacy_partner_profile_id: "68", legacy_approver_profile_id: "94", legacy_engagement_name: "Administrativo" };
const csv = (headers: string[], rows: Record<string, string>[]) => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "etl-adm-")), "administrativas.csv");
  writeFileSync(file, [headers.join(","), ...rows.map((r) => headers.map((h) => r[h] ?? "").join(","))].join("\n") + "\n", "utf8");
  return file;
};

describe("ETL fase 3: contrato del CSV administrativo según el manifiesto", () => {
  it("el contrato anterior tiene 16 columnas; el vigente agrega práctica y función EMS al final", () => {
    expect(ADMINISTRATIVE_HEADERS_V1).toHaveLength(16);
    expect(ADMINISTRATIVE_HEADERS).toEqual([...ADMINISTRATIVE_HEADERS_V1, "ems_practice_code", "ems_function_code"]);
    expect(legacyManifest.f3.administrativeByPracticeFunction).toBeUndefined();
    expect(currentManifest.f3.administrativeByPracticeFunction).toBeTruthy();
    expect(administrativeHeadersFor(legacyManifest)).toBe(ADMINISTRATIVE_HEADERS_V1);
    expect(administrativeHeadersFor(currentManifest)).toBe(ADMINISTRATIVE_HEADERS);
    expect(administrativeHeadersFor(null)).toBe(ADMINISTRATIVE_HEADERS);
  });

  it("un manifiesto anterior sigue leyendo su CSV original de 16 columnas, y rechaza el de 18", () => {
    const old16 = csv(ADMINISTRATIVE_HEADERS_V1, [{ ...base, legacy_cot: "ADM-1" }, { ...base, legacy_cot: "ADM-2" }]);
    const rows = readInput(old16, "administrativeEngagements", { manifest: legacyManifest });
    expect(rows).toHaveLength(2);
    expect("ems_practice_code" in rows[0]).toBe(false);
    const new18 = csv(ADMINISTRATIVE_HEADERS, [{ ...base, legacy_cot: "ADM-1", ems_practice_code: "0", ems_function_code: "0" }]);
    expect(() => readInput(new18, "administrativeEngagements", { manifest: legacyManifest })).toThrow();
  });

  it("el manifiesto vigente exige las 18 columnas y rechaza el CSV de 16", () => {
    const new18 = csv(ADMINISTRATIVE_HEADERS, [{ ...base, legacy_cot: "ADM-1", ems_practice_code: "6", ems_function_code: "2" }]);
    const rows = readInput(new18, "administrativeEngagements", { manifest: currentManifest });
    expect(rows[0]).toMatchObject({ ems_practice_code: "6", ems_function_code: "2" });
    const old16 = csv(ADMINISTRATIVE_HEADERS_V1, [{ ...base, legacy_cot: "ADM-1" }]);
    expect(() => readInput(old16, "administrativeEngagements", { manifest: currentManifest })).toThrow();
    // Sin manifiesto (herramientas de reporte) se asume el contrato vigente.
    expect(() => readInput(old16, "administrativeEngagements")).toThrow();
    expect(readInput(new18, "administrativeEngagements")).toHaveLength(1);
  });

  it("sin las columnas ems_* se valida como antes y todas cuentan como 0/0; con ellas se siguen rechazando los valores inválidos", () => {
    const legacyRows = readInput(csv(ADMINISTRATIVE_HEADERS_V1, [{ ...base, legacy_cot: "ADM-1" }, { ...base, legacy_cot: "ADM-2" }]), "administrativeEngagements", { manifest: legacyManifest });
    expect(() => validateAdministrativeEngagements(legacyRows)).not.toThrow();
    expect(administrativeClassificationCounts(legacyRows)).toEqual({ "0/0": 2 });
    const classified = (practice: string, fn: string) => readInput(csv(ADMINISTRATIVE_HEADERS, [{ ...base, legacy_cot: "ADM-1", ems_practice_code: practice, ems_function_code: fn }]), "administrativeEngagements", { manifest: currentManifest });
    expect(() => validateAdministrativeEngagements(classified("6", "2"))).not.toThrow();
    expect(() => validateAdministrativeEngagements(classified("9", "0"))).toThrow(/práctica EMS inválida/);
    expect(() => validateAdministrativeEngagements(classified("0", "1"))).toThrow(/función EMS inválida/);
    expect(() => validateAdministrativeEngagements(classified("", "0"))).toThrow(/práctica EMS inválida/); // una celda vacía no es un 0
  });

  it("la carga usa 0/0 si el CSV no trae práctica ni función, y los del CSV si los trae", () => {
    const partner = "5e410000-0000-4000-8000-000000000004";
    const manager = "5e410000-0000-4000-8000-000000000003";
    const maps = { staff: { "legacy:4": partner, "legacy:3": manager }, societyKeyByStaffId: { [partner]: "Pelaez" }, officeByStaffId: { [partner]: 1 }, societies: { Pelaez: "soc" }, internalClients: { Pelaez: "cli" } };
    const row = { legacy_cot: "2027.10.101", legacy_engagement_name: "Administrativo", legacy_partner_profile_id: "4", legacy_approver_profile_id: "3", legacy_created_date: "2026-09-28" };
    const [legacy] = buildAdministrativeEngagementPayloads([row], maps);
    expect(legacy).toMatchObject({ practice: 0, function: 0 });
    const [classified] = buildAdministrativeEngagementPayloads([{ ...row, ems_practice_code: "6", ems_function_code: "2" }], maps);
    expect(classified).toMatchObject({ practice: 6, function: 2 });
  });
});
