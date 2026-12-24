import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";

/**
 * 0602-136 (retargeted por la migración cero, plan §2.5.d): assertions estructurales sobre
 * la tabla `public.servicios`, sus policies, FKs y el RPC de creación de encargos, ahora
 * contra los archivos consolidados. La aserción sobre el CONTENIDO del seed original (46
 * filas) se retiró — el catálogo real vigente son las 29 filas de
 * bugs/migracion_cero/practicas.md ("servicios" tras el rename de Fase 3), que llegan en
 * Fase 4 como datos, no como parte de esta migración de esquema.
 */

const sql = readFileSync(
  resolve(process.cwd(), "supabase/migrations/20251204000002_cero_02_functions_tables_views.sql"),
  "utf-8",
);
const constraintsSql = readFileSync(
  resolve(process.cwd(), "supabase/migrations/20251204000003_cero_03_constraints_indexes.sql"),
  "utf-8",
);
const fksSql = readFileSync(
  resolve(process.cwd(), "supabase/migrations/20251204000004_cero_04_triggers_fks.sql"),
  "utf-8",
);
const policiesSql = readFileSync(
  resolve(process.cwd(), "supabase/migrations/20251204000005_cero_05_rls_policies.sql"),
  "utf-8",
);
const serviceSeedSql = readFileSync(
  resolve(process.cwd(), "supabase/migrations/20251204001003_cero_12_seed_servicios.sql"),
  "utf-8",
);

describe("servicios table (migración cero, consolidado)", () => {
  it("creates the public.servicios table", () => {
    expect(sql).toContain("CREATE TABLE public.servicios");
  });

  it("code has a length CHECK between 1 and 10", () => {
    const tableBlock = sql.slice(
      sql.indexOf("CREATE TABLE public.servicios"),
      sql.indexOf(");", sql.indexOf("CREATE TABLE public.servicios")),
    );
    expect(tableBlock).toContain("code character varying(10) NOT NULL");
    expect(tableBlock).toMatch(
      /CONSTRAINT servicios_code_check CHECK \(\(\(char_length\(TRIM\(BOTH FROM code\)\) >= 1\) AND \(char_length\(TRIM\(BOTH FROM code\)\) <= 10\)\)\)/,
    );
  });

  it("has a case-insensitive unique index on code", () => {
    expect(constraintsSql).toContain(
      "CREATE UNIQUE INDEX idx_servicios_code_unique ON public.servicios USING btree (lower(TRIM(BOTH FROM code)));",
    );
  });

  it("seeds zero-padded sequential service codes for lexical ordering", () => {
    const codes = [...serviceSeedSql.matchAll(/\('S(\d{2})',\s*trim\(/g)].map((match) => match[1]);
    expect(codes).toEqual(Array.from({ length: 29 }, (_, index) => String(index + 1).padStart(2, "0")));
  });

  it("practica_id is a nullable FK to practicas (independent table)", () => {
    const tableBlock = sql.slice(
      sql.indexOf("CREATE TABLE public.servicios"),
      sql.indexOf(");", sql.indexOf("CREATE TABLE public.servicios")),
    );
    expect(tableBlock).toContain("practica_id uuid,");
    expect(fksSql).toContain(
      "ADD CONSTRAINT servicios_practica_id_fkey FOREIGN KEY (practica_id) REFERENCES public.practicas(practica_id) ON DELETE SET NULL;",
    );
  });

  it("INSERT/UPDATE policies reference is_admin()", () => {
    const block = policiesSql.slice(
      policiesSql.indexOf('"Admins can insert servicios"'),
      policiesSql.indexOf('"Admins can update servicios"') + 200,
    );
    expect(block).toContain("public.is_admin()");
  });

  it("has no DELETE policy on servicios (deactivate-only design)", () => {
    expect(policiesSql).not.toMatch(/ON public\.servicios FOR DELETE/);
  });

  it("SELECT policy is open to authenticated", () => {
    expect(policiesSql).toContain(
      'CREATE POLICY "Authenticated users can read servicios" ON public.servicios FOR SELECT TO authenticated USING (true);',
    );
  });

  it("engagements.taxonomy_id is a nullable FK to servicios", () => {
    expect(fksSql).toContain(
      "ADD CONSTRAINT engagements_taxonomy_id_fkey FOREIGN KEY (taxonomy_id) REFERENCES public.servicios(taxonomy_id);",
    );
  });

  it("create_engagement_with_code takes p_taxonomy_id with a default of NULL", () => {
    // 2026-12-22: p_contract_date va despues, tambien con DEFAULT NULL.
    expect(sql).toContain("p_taxonomy_id uuid DEFAULT NULL::uuid, p_contract_date date DEFAULT NULL::date) RETURNS public.engagements");
  });

  it("RPC validates the taxonomy is active when provided", () => {
    expect(sql).toContain("SELECT 1 FROM public.servicios WHERE taxonomy_id = p_taxonomy_id AND is_active");
  });
});
