// Regenera los archivos dorados de la suite T7 desde la fixture sintética:  node scripts/etl/__tests__/fixtures/write-ajuste-golden.mjs
// T5 comprueba que lo versionado coincide con lo que genera el código actual (si el generador cambia, hay que regenerarlos y revisar el diff).
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixture } from "./ajuste-contractual-fixture.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
export const GOLDEN_DIR = path.join(ROOT, "supabase/tests/fixtures/etl-ajuste-contractual");

export function goldenFiles() {
  const f = buildFixture();
  const files = { "fixture.sql": f.fixtureSql, "cleanup.sql": f.cleanupSql, "esperado.csv": f.csvFull };
  for (const [lot, body] of Object.entries(f.bodies)) files[`${lot}.sql`] = body;
  for (const [lot, csv] of Object.entries(f.csvByLot)) if (csv.split("\n").length > 2) files[`${lot}.esperado.csv`] = csv;
  return { files, fixture: f };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(GOLDEN_DIR, { recursive: true });
  const { files } = goldenFiles();
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(GOLDEN_DIR, name), text);
  console.log(`escritos ${Object.keys(files).length} archivos en ${path.relative(ROOT, GOLDEN_DIR)}`);
}
