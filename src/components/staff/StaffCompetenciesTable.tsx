import { useFieldArray, type UseFormReturn } from "react-hook-form";
import * as z from "zod";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormControl, FormField, FormItem, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { StaffSkillWithSkill } from "@/hooks/useEmsData";
import { useCreateStaffCompetency, useDeleteStaffCompetency, useUpdateStaffCompetency } from "@/hooks/mutations";
import { PROFICIENCY_LEVELS } from "@/integrations/supabase/customTypes";

/**
 * Tabla de skills (competencias) de una ficha de personal. La usan StaffForm (admin, ficha completa) y
 * StaffSkillsView (Talento Humano: tarjeta de solo lectura + skills editables). Ajuste TH skills, 2026-12-07.
 */

export const todayISO = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const createCompetenciesSchema = (t: TFunction) =>
  z.array(
    z.object({
      _key: z.string(),
      staff_skill_id: z.string().uuid().optional(),
      skill_id: z.string().min(1, t("staff.competencies.errors.required")),
      proficiency_level: z.enum(["Beginner", "Intermediate", "Advanced"]),
      last_evaluated_date: z.string()
        .min(1, t("staff.competencies.errors.dateRequired"))
        .refine((d) => d <= todayISO(), t("staff.competencies.errors.futureDate")),
    })
  ).superRefine((rows, ctx) => {
    const seen = new Set<string>();
    rows.forEach((row, i) => {
      if (row.skill_id && seen.has(row.skill_id)) {
        ctx.addIssue({ code: "custom", path: [i, "skill_id"], message: t("staff.competencies.errors.duplicate") });
      }
      if (row.skill_id) seen.add(row.skill_id);
    });
  }).default([]);

export type CompetencyRow = z.infer<ReturnType<typeof createCompetenciesSchema>>[number];
export type CompetenciesFormValues = { competencies: CompetencyRow[] };

/** Filas de la tabla a partir de las skills guardadas de la ficha. */
export const seedCompetencies = (staffSkills: StaffSkillWithSkill[] | undefined): CompetencyRow[] =>
  (staffSkills ?? []).map((ss) => ({
    _key: ss.staff_skill_id,
    staff_skill_id: ss.staff_skill_id,
    skill_id: ss.skill_id,
    proficiency_level: ss.proficiency_level as CompetencyRow["proficiency_level"],
    last_evaluated_date: ss.last_evaluated_date ?? "",
  }));

/**
 * Guarda las skills de una ficha existente por diferencia contra las originales (por skill_id):
 * borra las quitadas, actualiza nivel/fecha cambiados e inserta las nuevas. Lanza si alguna falla.
 *
 * `onApplied` recibe, después de CADA escritura exitosa, la lista de skills tal como quedó en la base. Quien
 * guarda una base propia (StaffSkillsView) la actualiza con eso: si una escritura posterior falla, el reintento
 * parte de lo ya guardado y no vuelve a insertar (unique staff_id+skill_id) ni a borrar lo que ya hizo.
 */
export function useSyncStaffCompetencies() {
  const createCompetency = useCreateStaffCompetency();
  const updateCompetency = useUpdateStaffCompetency();
  const deleteCompetency = useDeleteStaffCompetency();

  const sync = async (
    staffId: string,
    originals: StaffSkillWithSkill[],
    submitted: CompetencyRow[],
    onApplied?: (current: StaffSkillWithSkill[]) => void,
  ) => {
    let current = [...originals];
    const toDelete = originals.filter((o) => !submitted.some((s) => s.skill_id === o.skill_id));
    const toUpdate = submitted.filter((s) =>
      originals.some(
        (o) =>
          o.skill_id === s.skill_id &&
          (o.proficiency_level !== s.proficiency_level || o.last_evaluated_date !== s.last_evaluated_date)
      )
    );
    const toInsert = submitted.filter((s) => !originals.some((o) => o.skill_id === s.skill_id));

    for (const row of toDelete) {
      await deleteCompetency.mutateAsync(row.staff_skill_id);
      current = current.filter((c) => c.staff_skill_id !== row.staff_skill_id);
      onApplied?.(current);
    }
    for (const row of toUpdate) {
      const orig = originals.find((o) => o.skill_id === row.skill_id)!;
      await updateCompetency.mutateAsync({
        id: orig.staff_skill_id,
        data: { proficiency_level: row.proficiency_level, last_evaluated_date: row.last_evaluated_date },
      });
      current = current.map((c) =>
        c.staff_skill_id === orig.staff_skill_id
          ? { ...c, proficiency_level: row.proficiency_level, last_evaluated_date: row.last_evaluated_date }
          : c
      );
      onApplied?.(current);
    }
    for (const row of toInsert) {
      const inserted = (await createCompetency.mutateAsync({
        staff_id: staffId,
        skill_id: row.skill_id,
        proficiency_level: row.proficiency_level,
        last_evaluated_date: row.last_evaluated_date || null,
      })) as { staff_skill_id?: string } | undefined;
      current = [
        ...current,
        {
          staff_skill_id: inserted?.staff_skill_id ?? "",
          skill_id: row.skill_id,
          proficiency_level: row.proficiency_level,
          last_evaluated_date: row.last_evaluated_date || null,
        } as StaffSkillWithSkill,
      ];
      onApplied?.(current);
    }
  };

  return {
    sync,
    createCompetency,
    isPending: createCompetency.isPending || updateCompetency.isPending || deleteCompetency.isPending,
  };
}

interface StaffCompetenciesTableProps {
  form: UseFormReturn<CompetenciesFormValues>;
  activeSkills: { skill_id: string; name: string; category: string }[] | undefined;
  /** Skills guardadas de la ficha: dan el nombre de una skill ya asignada que hoy está inactiva. */
  staffSkills?: StaffSkillWithSkill[];
  readOnly?: boolean;
}

export function StaffCompetenciesTable({ form, activeSkills, staffSkills, readOnly = false }: StaffCompetenciesTableProps) {
  const { t } = useTranslation();
  const { fields, append, remove } = useFieldArray({ control: form.control, name: "competencies" });
  // Con todas las competencias activas del catálogo ya asignadas no hay qué agregar: el botón se deshabilita y el
  // desplegable vacío lo explica (antes se veía una caja en blanco).
  const watchedCompetencies = form.watch("competencies");
  const assignedSkillIds = new Set((watchedCompetencies ?? []).map((c) => c.skill_id).filter(Boolean));
  const allSkillsAssigned =
    activeSkills !== undefined && activeSkills.every((s) => assignedSkillIds.has(s.skill_id));

  return (
    <div className="border border-border rounded-lg overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="bg-muted/50 border-b border-border">
              <th className="text-left p-2 font-semibold text-xs text-muted-foreground border-r border-border min-w-[240px]">
                {t("staff.competencies.name")} *
              </th>
              <th className="text-left p-2 font-semibold text-xs text-muted-foreground border-r border-border w-36">
                {t("staff.competencies.level")} *
              </th>
              <th className="text-left p-2 font-semibold text-xs text-muted-foreground border-r border-border w-44">
                {t("staff.competencies.verifiedDate")} *
              </th>
              {!readOnly && <th className="w-12 p-2" />}
            </tr>
          </thead>
          <tbody>
            {fields.length === 0 && (
              <tr>
                <td colSpan={readOnly ? 3 : 4} className="p-4 text-center text-sm text-muted-foreground border-b border-border">
                  {t("staff.competencies.empty")}
                </td>
              </tr>
            )}

            {fields.map((field, index) => {
              const usedSkillIds = new Set(
                form.getValues("competencies")
                  .filter((_, i) => i !== index)
                  .map((c) => c.skill_id)
                  .filter(Boolean)
              );

              const currentSkillId = field.skill_id;
              const currentSkillIsInactive =
                currentSkillId &&
                activeSkills &&
                !activeSkills.some((s) => s.skill_id === currentSkillId);
              const inactiveSkillName =
                currentSkillIsInactive && staffSkills
                  ? staffSkills.find((ss) => ss.skill_id === currentSkillId)?.skill?.name
                  : undefined;

              return (
                <tr key={field.id} className="border-b border-border hover:bg-muted/30">
                  <td className="p-2 border-r border-border align-top">
                    <FormField
                      control={form.control}
                      name={`competencies.${index}.skill_id`}
                      render={({ field: f }) => (
                        <FormItem>
                          <Select onValueChange={f.onChange} value={f.value} disabled={readOnly}>
                            <FormControl>
                              <SelectTrigger className="border-0 bg-transparent focus:ring-1 h-9 shadow-none">
                                <SelectValue placeholder={t("staff.competencies.errors.required")} />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {currentSkillIsInactive && inactiveSkillName && (
                                <SelectItem value={currentSkillId!}>{inactiveSkillName}</SelectItem>
                              )}
                              {!(currentSkillIsInactive && inactiveSkillName) &&
                                (activeSkills ?? []).every((s) => usedSkillIds.has(s.skill_id)) && (
                                  <p className="px-2 py-3 text-sm text-muted-foreground">
                                    {t("staff.competencies.noneAvailable")}
                                  </p>
                                )}
                              {(activeSkills ?? [])
                                .filter((s) => !usedSkillIds.has(s.skill_id))
                                .map((s) => {
                                  const catKey = `skill.categories.${s.category}`;
                                  const catLabel = t(catKey, { defaultValue: s.category });
                                  return (
                                    <SelectItem key={s.skill_id} value={s.skill_id}>
                                      {s.name} — {catLabel}
                                    </SelectItem>
                                  );
                                })}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </td>

                  <td className="p-2 border-r border-border align-top">
                    <FormField
                      control={form.control}
                      name={`competencies.${index}.proficiency_level`}
                      render={({ field: f }) => (
                        <FormItem>
                          <Select onValueChange={f.onChange} value={f.value} disabled={readOnly}>
                            <FormControl>
                              <SelectTrigger className="border-0 bg-transparent focus:ring-1 h-9 shadow-none">
                                <SelectValue />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {PROFICIENCY_LEVELS.map((level) => (
                                <SelectItem key={level} value={level}>
                                  {t(`staff.competencies.levels.${level.toLowerCase()}`)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </td>

                  <td className="p-2 border-r border-border align-top">
                    <FormField
                      control={form.control}
                      name={`competencies.${index}.last_evaluated_date`}
                      render={({ field: f }) => (
                        <FormItem>
                          <FormControl>
                            <Input
                              type="date"
                              max={todayISO()}
                              disabled={readOnly}
                              className="border-0 bg-transparent focus:bg-background focus:ring-1 h-9 shadow-none"
                              {...f}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </td>

                  {!readOnly && (
                    <td className="p-2 text-center align-middle">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        onClick={() => remove(index)}
                        aria-label={t("staff.competencies.remove")}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </td>
                  )}
                </tr>
              );
            })}

            {!readOnly && (
              <tr>
                <td colSpan={4} className="p-0">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-full text-muted-foreground hover:text-foreground rounded-none h-10"
                    disabled={allSkillsAssigned}
                    title={allSkillsAssigned ? t("staff.competencies.noneAvailable") : undefined}
                    onClick={() =>
                      append({
                        _key: crypto.randomUUID(),
                        staff_skill_id: undefined,
                        skill_id: "",
                        proficiency_level: "Beginner",
                        last_evaluated_date: todayISO(),
                      })
                    }
                  >
                    <Plus className="h-4 w-4 mr-2" />
                    {t("staff.competencies.addButton")}
                  </Button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
