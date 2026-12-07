import { useEffect, useMemo, useRef } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { AlertTriangle, Briefcase, CalendarDays, IdCard, Info, Lock, Mail, type LucideIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Form } from "@/components/ui/form";
import { LoadingButton } from "@/components/ui/loading-button";
import { useActiveSkills, useServices, useSocieties, type StaffFull } from "@/hooks/useEmsData";
import { formatFullDate, fromISODateString } from "@/lib/timesheetUtils";
import {
  StaffCompetenciesTable,
  createCompetenciesSchema,
  seedCompetencies,
  useSyncStaffCompetencies,
  type CompetenciesFormValues,
} from "@/components/staff/StaffCompetenciesTable";

/**
 * Ajuste TH skills (2026-12-07, docs/plan-th-skills-personal.md): ficha de personal para quien carga skills
 * (competency.update) pero no edita la ficha (sin staff.update), o sea Talento Humano. Muestra los mismos datos
 * que el formulario de admin en una tarjeta de solo lectura y, debajo, la tabla de skills editable. Guardar toca
 * solo staff_skills. Con la persona inactiva, todo es de solo lectura.
 */

interface StaffSkillsViewProps {
  staff: StaffFull;
  onDirtyChange?: (dirty: boolean) => void;
  onCancel: () => void;
  onSaveSuccess: () => void;
}

interface InfoItem {
  label: string;
  value: string | null | undefined;
}

function InfoGroup({ icon: Icon, title, items }: { icon: LucideIcon; title: string; items: InfoItem[] }) {
  const { t } = useTranslation();
  return (
    <div className="rounded-lg border border-border bg-background/50 p-4 space-y-3">
      <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Icon className="h-4 w-4 text-info" />
        {title}
      </div>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
        {items.map((item) => (
          <div key={item.label} className="flex flex-col min-w-0">
            <dt className="text-xs text-muted-foreground">{item.label}</dt>
            <dd className="text-sm break-words">{item.value || t("common.notAvailable")}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const formatDate = (iso: string | null | undefined) => (iso ? formatFullDate(fromISODateString(iso)) : null);

export function StaffSkillsView({ staff, onDirtyChange, onCancel, onSaveSuccess }: StaffSkillsViewProps) {
  const { t } = useTranslation();
  const { data: societies } = useSocieties();
  const { data: services } = useServices();
  const { data: activeSkills } = useActiveSkills();
  const { sync, isPending } = useSyncStaffCompetencies();
  const readOnly = !staff.is_active;

  const form = useForm<CompetenciesFormValues>({
    resolver: zodResolver(z.object({ competencies: createCompetenciesSchema(t) })),
    defaultValues: { competencies: seedCompetencies(staff.staff_skills) },
  });

  // Review (Greptile/Codex): las skills que se compararán al guardar son las MISMAS con las que se sembraron las
  // filas que el usuario ve (`baselineSkills`), no las últimas que trajo staff_full. Si no, una skill asignada por
  // otra persona que llega en un refetch (y nunca se mostró) entraba en la lista de borrado.
  //   * Otro staff_id, o mismo staff_id sin cambios del usuario: se resiembra con los datos nuevos y su base.
  //   * Mismo staff_id con cambios sin guardar: se conservan las filas editadas y su base original; lo que llegó
  //     en el refetch no se borra porque no está en la base.
  const baselineSkills = useRef(staff.staff_skills ?? []);
  const hydratedStaffId = useRef(staff.staff_id);
  useEffect(() => {
    const sameRecord = hydratedStaffId.current === staff.staff_id;
    if (sameRecord && (form.formState.isDirty || (staff.staff_skills ?? []) === baselineSkills.current)) return;
    hydratedStaffId.current = staff.staff_id;
    baselineSkills.current = staff.staff_skills ?? [];
    form.reset({ competencies: seedCompetencies(staff.staff_skills) });
  }, [staff, form]);

  const isDirty = form.formState.isDirty;
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const societyName = useMemo(
    () => societies?.find((s) => s.society_id === staff.society_id)?.name,
    [societies, staff.society_id]
  );
  const practiceName = useMemo(
    () => services?.find((s) => s.practica_id === staff.practica_id)?.name,
    [services, staff.practica_id]
  );
  const fullName = `${staff.first_name} ${staff.last_name}`.trim();
  const initials =
    staff.initials ||
    `${staff.first_name?.[0] ?? ""}${staff.last_name?.[0] ?? ""}`.toUpperCase();

  const onSubmit = async (data: CompetenciesFormValues) => {
    try {
      // Review (Greptile/Codex): cada escritura exitosa entra a la base; un reintento tras una falla parcial
      // solo hace lo que falta.
      await sync(staff.staff_id, baselineSkills.current, data.competencies ?? [], (current) => {
        baselineSkills.current = current;
      });
    } catch (err) {
      console.error("[StaffSkillsView] Competency save failed:", err);
      toast.error(t("staff.competencies.errors.partialSave"));
      return;
    }
    toast.success(t("staff.skillsView.saved"));
    form.reset(data);
    onSaveSuccess();
  };

  return (
    <div className="space-y-6">
      <h1 className="text-lg font-semibold">{t("staff.skillsView.title")}</h1>

      {/* Tarjeta de la persona: solo lectura */}
      <div className="bg-card rounded-xl border border-border p-6 space-y-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <div
            aria-hidden="true"
            className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xl font-semibold text-primary"
          >
            {initials}
          </div>
          <div className="min-w-0 space-y-1.5">
            <p className="text-xl font-semibold leading-tight break-words">{fullName}</p>
            {staff.short_name && <p className="text-sm text-muted-foreground">{staff.short_name}</p>}
            <div className="flex flex-wrap items-center gap-2">
              {staff.category && <Badge variant="outline">{staff.category.category_name}</Badge>}
              <Badge
                variant="outline"
                className={staff.is_active ? "bg-success/10 text-success border-success/20" : "bg-muted text-muted-foreground"}
              >
                {staff.is_active ? t("status.active") : t("status.inactive")}
              </Badge>
              {staff.is_blocked && (
                <Badge variant="outline" className="bg-destructive/10 text-destructive border-destructive/20 gap-1">
                  <Lock className="h-3 w-3" />
                  {t("staff.blockedBadge")}
                </Badge>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <InfoGroup
            icon={Mail}
            title={t("staff.skillsView.contact")}
            items={[
              { label: t("staff.email"), value: staff.email },
              { label: t("staff.city"), value: staff.city },
              { label: t("staff.initials"), value: staff.initials },
            ]}
          />
          <InfoGroup
            icon={Briefcase}
            title={t("staff.skillsView.organization")}
            items={[
              { label: t("staff.society"), value: societyName },
              { label: t("staff.practice"), value: practiceName },
              { label: t("staff.category"), value: staff.category?.category_name },
            ]}
          />
          <InfoGroup
            icon={IdCard}
            title={t("staff.skillsView.identification")}
            items={[
              { label: t("staff.idNumber"), value: staff.id_number },
              { label: t("staff.audRegNumber"), value: staff.aud_reg_number },
            ]}
          />
          <InfoGroup
            icon={CalendarDays}
            title={t("staff.skillsView.dates")}
            items={[
              { label: t("staff.hireDate"), value: formatDate(staff.hire_date) },
              { label: t("staff.terminationDate"), value: formatDate(staff.termination_date) },
            ]}
          />
        </div>

        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Info className="h-3.5 w-3.5" />
          {t("staff.skillsView.readOnlyHint")}
        </p>
      </div>

      {/* Skills: editables salvo persona inactiva */}
      <div className="bg-card rounded-xl border border-border p-6">
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <h3 className="font-medium text-lg">{t("staff.competencies.title")}</h3>
            {readOnly && (
              <Alert>
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>{t("staff.skillsView.inactiveNotice")}</AlertDescription>
              </Alert>
            )}
            <StaffCompetenciesTable
              form={form}
              activeSkills={activeSkills}
              staffSkills={staff.staff_skills}
              readOnly={readOnly}
            />
            <div className="flex flex-col-reverse sm:flex-row justify-end gap-3 sm:gap-4 pt-2">
              <Button type="button" variant="cancel" onClick={onCancel} className="w-full sm:w-auto min-h-[44px] sm:min-h-0">
                {readOnly ? t("common.back") : t("common.cancel")}
              </Button>
              {!readOnly && (
                <LoadingButton
                  type="submit"
                  variant="default"
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-0"
                  loading={isPending}
                  disabled={!isDirty}
                >
                  {t("common.saveChanges")}
                </LoadingButton>
              )}
            </div>
          </form>
        </Form>
      </div>
    </div>
  );
}
