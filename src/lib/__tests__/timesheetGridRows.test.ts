import { describe, it, expect } from "vitest";
import { buildGridRows, cellKeyOf, mergeGridRows, PLACEHOLDER_ROW_PREFIX, type GridRow } from "@/lib/timesheetGridRows";

// Autoguardado de la Hoja: una recarga del servidor no debe borrar lo que el usuario tiene en pantalla.

const MON = "2026-11-23";
const TUE = "2026-11-24";
const DATES = [MON, TUE, "2026-11-25", "2026-11-26", "2026-11-27"];

const entry = (eng: string, act: string, date: string, hours: number, id: string) => ({
  engagement_id: eng,
  activity_id: act,
  date_worked: date,
  hours_logged: hours,
  time_id: id,
});

const draft = (uid: string, eng: string, act: string, hours: GridRow["hours"] = {}): GridRow => ({
  uid,
  id: eng && act ? `${eng}-${act}` : uid,
  engagementId: eng,
  activityId: act,
  hours,
  entryIds: {},
});

describe("buildGridRows", () => {
  it("una fila por (encargo, actividad), con uid estable igual al par", () => {
    const rows = buildGridRows([entry("e1", "a1", MON, 8, "t1"), entry("e1", "a1", TUE, 4, "t2")], false);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ uid: "e1-a1", id: "e1-a1", hours: { [MON]: 8, [TUE]: 4 }, entryIds: { [MON]: "t1", [TUE]: "t2" } });
  });

  it("sin horas agrega la fila vacía automática, salvo semana aprobada", () => {
    expect(buildGridRows([], false)[0].uid.startsWith(PLACEHOLDER_ROW_PREFIX)).toBe(true);
    expect(buildGridRows([], true)).toEqual([]);
  });
});

describe("mergeGridRows", () => {
  it("BUG autoguardado: la recarga por el guardado de la fila 1 NO borra la fila 2 nueva con horas pendientes", () => {
    const row1 = buildGridRows([entry("e1", "a1", MON, 8, "t1")], false)[0];
    const row2 = draft("new-1", "e2", "a2", { [TUE]: 3 });
    const server = buildGridRows([entry("e1", "a1", MON, 8, "t1")], false);

    const merged = mergeGridRows([row1, row2], server, new Set([cellKeyOf("new-1", TUE)]), DATES);

    expect(merged.map((r) => r.uid)).toEqual(["e1-a1", "new-1"]);
    expect(merged[1].hours[TUE]).toBe(3);
  });

  it("una fila nueva todavía sin horas también se conserva", () => {
    const row1 = buildGridRows([entry("e1", "a1", MON, 8, "t1")], false)[0];
    const merged = mergeGridRows([row1, draft("new-1", "e2", "")], [row1], new Set(), DATES);
    expect(merged.map((r) => r.uid)).toEqual(["e1-a1", "new-1"]);
  });

  it("en una fila guardada, la celda pendiente conserva lo escrito y el resto toma el valor del servidor", () => {
    const local: GridRow = { ...buildGridRows([entry("e1", "a1", MON, 8, "t1")], false)[0] };
    local.hours = { [MON]: 8, [TUE]: 5 }; // TUE escrito, aún sin guardar
    const server = buildGridRows([entry("e1", "a1", MON, 7, "t1")], false); // MON cambió en el servidor

    const [merged] = mergeGridRows([local], server, new Set([cellKeyOf("e1-a1", TUE)]), DATES);
    expect(merged.hours).toEqual({ [MON]: 7, [TUE]: 5 });
  });

  it("una celda pendiente vaciada no reaparece con el valor viejo del servidor", () => {
    const local: GridRow = { ...buildGridRows([entry("e1", "a1", MON, 8, "t1")], false)[0], hours: {} };
    const [merged] = mergeGridRows([local], buildGridRows([entry("e1", "a1", MON, 8, "t1")], false), new Set([cellKeyOf("e1-a1", MON)]), DATES);
    expect(merged.hours[MON]).toBeUndefined();
  });

  it("conserva el id local de una celda en curso si la recarga todavía no ve su INSERT", () => {
    const local: GridRow = { ...draft("e1-a1", "e1", "a1", { [MON]: 8, [TUE]: 2 }), entryIds: { [MON]: "t1", [TUE]: "t-new" } };
    const [merged] = mergeGridRows([local], buildGridRows([entry("e1", "a1", MON, 8, "t1")], false), new Set([cellKeyOf("e1-a1", TUE)]), DATES);
    expect(merged.entryIds[TUE]).toBe("t-new");
  });

  it("una fila nueva que ya se guardó pasa a ser la del servidor sin cambiar de uid", () => {
    const row2 = draft("new-1", "e2", "a2", { [TUE]: 3 });
    const merged = mergeGridRows([row2], buildGridRows([entry("e2", "a2", TUE, 3, "t9")], false), new Set(), DATES);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ uid: "new-1", id: "e2-a2", entryIds: { [TUE]: "t9" } });
  });

  it("una fila guardada que el servidor ya no trae (se borró) se quita, salvo que tenga celdas pendientes", () => {
    const saved = buildGridRows([entry("e1", "a1", MON, 8, "t1")], false)[0];
    const placeholderServer = buildGridRows([], false);
    expect(mergeGridRows([saved], placeholderServer, new Set(), DATES).every((r) => !r.engagementId)).toBe(true);

    const kept = mergeGridRows([saved], placeholderServer, new Set([cellKeyOf("e1-a1", MON)]), DATES);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ uid: "e1-a1", entryIds: {} });
  });

  it("agrega al final las filas nuevas del servidor (p. ej. tras copiar la semana) y descarta la fila vacía automática", () => {
    const placeholder = buildGridRows([], false)[0];
    const server = buildGridRows([entry("e1", "a1", MON, 0, "t1"), entry("e3", "a3", MON, 0, "t3")], false);
    const merged = mergeGridRows([placeholder], server, new Set(), DATES);
    expect(merged.map((r) => r.uid)).toEqual(["e1-a1", "e3-a3"]);
  });

  it("sin filas de ningún lado conserva la fila vacía que ya estaba (no cambia su uid)", () => {
    const placeholder = buildGridRows([], false)[0];
    const merged = mergeGridRows([placeholder], buildGridRows([], false), new Set(), DATES);
    expect(merged).toEqual([placeholder]);
  });

  it("respeta el orden de la pantalla", () => {
    const a = buildGridRows([entry("e1", "a1", MON, 1, "t1")], false)[0];
    const b = buildGridRows([entry("e2", "a2", MON, 1, "t2")], false)[0];
    const server = buildGridRows([entry("e2", "a2", MON, 1, "t2"), entry("e1", "a1", MON, 1, "t1")], false);
    expect(mergeGridRows([a, b], server, new Set(), DATES).map((r) => r.uid)).toEqual(["e1-a1", "e2-a2"]);
  });
});
