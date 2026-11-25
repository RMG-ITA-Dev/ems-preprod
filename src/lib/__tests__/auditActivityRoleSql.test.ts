import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * BUG 1113-235: actividades de Auditoría según el rol del usuario. Fija la definición en la migración cero
 * (Supabase desde cero) y que el script para pegar en el Supabase de prueba replique lo mismo.
 */

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf-8");
const cero02 = read("supabase/migrations/20251204000002_cero_02_functions_tables_views.sql");
const cero04 = read("supabase/migrations/20251204000004_cero_04_triggers_fks.sql");
const cero06 = read("supabase/migrations/20251204000006_cero_06_grants.sql");
const cero11 = read("supabase/migrations/20251204001002_cero_11_seed_practicas.sql");

function fnBody(sql: string, signature: string): string {
  const start = sql.indexOf(`CREATE FUNCTION public.${signature}`);
  expect(start).toBeGreaterThan(-1);
  const end = sql.indexOf("$$;", sql.indexOf("AS $$", start));
  return sql.slice(start, end);
}

describe("1113-235: activity_codes.specialty", () => {
  it("columna nullable con CHECK ita/tax", () => {
    const start = cero02.indexOf("CREATE TABLE public.activity_codes");
    const table = cero02.slice(start, cero02.indexOf(");", start));
    expect(table).toMatch(/specialty text,/);
    expect(table).toMatch(
      /CONSTRAINT activity_codes_specialty_check CHECK \(\(\(specialty IS NULL\) OR \(specialty = ANY \(ARRAY\['ita'::text, 'tax'::text\]\)\)\)\)/,
    );
  });

  it("la semilla marca AUD-A5 = ita y AUD-A6 = tax, solo en la práctica AUD", () => {
    expect(cero11).toMatch(/SET specialty = v\.specialty/);
    expect(cero11).toMatch(/\('AUD-A5', 'ita'\), \('AUD-A6', 'tax'\)/);
    expect(cero11).toMatch(/p\.abbreviation = 'AUD'/);
  });
});

describe("1113-235: regla y trigger", () => {
  it("audit_activity_allowed_for_role: admin todas, ita_* → ita, tax_* → tax, resto → NULL", () => {
    const body = fnBody(cero02, "audit_activity_allowed_for_role(p_specialty text, p_role_key text)");
    expect(body).toMatch(/COALESCE\(p_role_key = 'admin', false\)/);
    expect(body).toMatch(/p_specialty IS NOT DISTINCT FROM/);
    expect(body).toMatch(/LIKE 'ita\\_%' THEN 'ita'/);
    expect(body).toMatch(/LIKE 'tax\\_%' THEN 'tax'/);
    expect(body).not.toMatch(/is_admin\(\)/);
  });

  it("enforce_audit_activity_role: rol del dueño (staff_id), no del que edita; solo Auditoría de cliente", () => {
    const body = fnBody(cero02, "enforce_audit_activity_role()");
    expect(body).toMatch(/SECURITY DEFINER/);
    expect(body).toMatch(/LEFT JOIN public\.user_roles ur ON ur\.user_id = s\.auth_user_id/);
    expect(body).toMatch(/WHERE s\.staff_id = NEW\.staff_id/);
    expect(body).not.toMatch(/current_role_key\(\)/);
    expect(body).toMatch(/v_funcion IS DISTINCT FROM 1 OR v_practica IS DISTINCT FROM 1/);
    expect(body).toMatch(/RAISE EXCEPTION 'AUDIT_ACTIVITY_ROLE_MISMATCH'/);
  });

  it("conserva históricos: un UPDATE sin cambio de actividad/encargo/staff no se revalida", () => {
    const body = fnBody(cero02, "enforce_audit_activity_role()");
    expect(body).toMatch(/NEW\.activity_id\s+IS NOT DISTINCT FROM OLD\.activity_id/);
    expect(body).toMatch(/NEW\.engagement_id IS NOT DISTINCT FROM OLD\.engagement_id/);
    expect(body).toMatch(/NEW\.staff_id\s+IS NOT DISTINCT FROM OLD\.staff_id/);
  });

  it("misma exención de la carga histórica del ETL que enforce_holiday_blocking", () => {
    const body = fnBody(cero02, "enforce_audit_activity_role()");
    expect(body).toMatch(
      /TG_OP = 'INSERT' AND session_user = 'postgres' AND current_setting\('etl\.f3_historical_hours', true\) = 'on'/,
    );
  });

  it("trigger en time_entries y en timer_entries, solo INSERT o cambio de actividad/encargo/staff", () => {
    for (const table of ["time_entries", "timer_entries"]) {
      expect(cero04).toContain(
        `CREATE TRIGGER trg_enforce_audit_activity_role BEFORE INSERT OR UPDATE OF activity_id, engagement_id, staff_id ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.enforce_audit_activity_role();`,
      );
    }
  });

  it("grants: nada para anon; la función de trigger no la llama nadie", () => {
    expect(cero06).toContain(
      "REVOKE ALL ON FUNCTION public.audit_activity_allowed_for_role(p_specialty text, p_role_key text) FROM PUBLIC, anon;",
    );
    expect(cero06).toContain("REVOKE ALL ON FUNCTION public.enforce_audit_activity_role() FROM PUBLIC, anon, authenticated;");
    expect(cero06).not.toMatch(/GRANT [A-Z, ]+ ON FUNCTION public\.(audit_activity_allowed_for_role|enforce_audit_activity_role)\([^)]*\) TO [a-z_, ]*anon/);
  });
});
