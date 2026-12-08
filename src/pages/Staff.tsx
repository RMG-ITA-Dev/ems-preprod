import { useTranslation } from "react-i18next";
import { AppLayout } from "@/components/layout/AppLayout";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { useStaffFull, useEngagements, useCategories, useServices, StaffFull } from "@/hooks/useEmsData";
import { useCanSeeAllEngagements } from "@/hooks/useCanSeeAllEngagements";
import { DataTable, Column } from "@/components/data-table/DataTable";
import { useNavigate } from "react-router-dom";
import { Check, Lock } from "lucide-react";
import { useAuthorization } from "@/hooks/useAuthorization";

interface StaffRow extends StaffFull {
  auth_user_id: string | null;
}

const Staff = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // Use full staff data (admin-only) for admin view with PII fields
  // Acciones por permiso, no por el enum legacy. Hoy staff.create/update son
  // solo de admin en la matriz, así que el comportamiento no cambia; el
  // mecanismo sí, y deja de romperse si la matriz suma otro rol.
  const { can } = useAuthorization();
  const canCreateStaff = can("staff.create");
  const canEditStaff = can("staff.update");
  // Ajuste TH skills (2026-12-07): Talento Humano (competency.update) abre la ficha para ver los datos y cargar skills.
  const canOpenStaff = canEditStaff || can("competency.update");
  const { data: staff, isLoading } = useStaffFull();
  const { data: engagements } = useEngagements();
  // B3c: useEngagements() devuelve solo los encargos que la RLS deja ver; el conteo por persona solo es real si el
  // usuario los lee todos. Si no (hr_*, gerente, socio...), se muestra «-» en vez de un número parcial.
  const canSeeAllEngagements = useCanSeeAllEngagements();
  const { data: categories } = useCategories();
  const { data: practices } = useServices();

  const getInitials = (row: StaffFull) => {
    // Use stored initials if available, otherwise compute from names
    if (row.initials) return row.initials;
    return `${row.first_name[0]}${row.last_name[0]}`.toUpperCase();
  };

  const getEngagementCount = (staffId: string) => {
    return engagements?.filter((e) =>
      e.partner_id === staffId ||
      e.manager_id === staffId ||
      e.sqr_id === staffId ||
      e.encargado_id === staffId ||
      e.specialist_it_id === staffId ||
      e.specialist_tax_id === staffId
    ).length || 0;
  };

  const inactivePracticeIds = new Set(practices?.filter((practice) => practice.is_active === false)
    .map((practice) => practice.practica_id));
  const categoryOptions = (categories ?? [])
    .filter((category) => !inactivePracticeIds.has(category.practica_id))
    .map((category) => ({
      value: category.category_id,
      label: category.category_name,
    }));

  const columns: Column<StaffFull>[] = [
    {
      key: "name",
      label: t("staff.name"),
      sortable: true,
      mobilePriority: 'primary',
      render: (row) => (
        <div className="flex items-center gap-3">
          <Avatar className="h-8 w-8">
            <AvatarFallback className="bg-primary/10 text-primary text-xs font-medium">
              {getInitials(row)}
            </AvatarFallback>
          </Avatar>
          <span className="font-medium">
            {row.first_name} {row.last_name}
          </span>
        </div>
      ),
    },
    {
      key: "short_name",
      label: t("staff.shortName"),
      sortable: true,
      mobilePriority: 'secondary',
      render: (row) => <span className="text-muted-foreground">{row.short_name || "-"}</span>,
    },
    {
      key: "initials",
      label: t("staff.initials"),
      sortable: true,
      className: "w-20 text-center",
      render: (row) => <span className="font-mono">{row.initials || "-"}</span>,
    },
    {
      key: "email",
      label: t("staff.email"),
      sortable: true,
      mobilePriority: 'secondary',
      render: (row) => <span className="text-muted-foreground">{row.email || "-"}</span>,
    },
    {
      key: "category.category_name",
      label: t("staff.category"),
      sortable: true,
      filterKey: "category_id",
      mobilePriority: 'primary',
      render: (row) =>
        row.category ? (
          <Badge variant="outline">
            {row.category.category_name}
          </Badge>
        ) : (
          "-"
        ),
    },
    {
      key: "is_active",
      label: t("staff.status"),
      sortable: true,
      filterKey: "is_active",
      mobilePriority: 'primary',
      render: (row) => (
        <div className="flex items-center gap-2">
          <Badge
            variant="outline"
            className={row.is_active ? "bg-success/10 text-success border-success/20" : "bg-muted text-muted-foreground"}
          >
            {row.is_active ? t("status.active") : t("status.inactive")}
          </Badge>
          {(row as StaffRow).is_blocked && (
            <Badge variant="outline" className="bg-destructive/10 text-destructive border-destructive/20 gap-1">
              <Lock className="h-3 w-3" />
              {t("staff.blockedBadge")}
            </Badge>
          )}
        </div>
      ),
    },
    {
      key: "auth_linked",
      label: t("staff.auth"),
      className: "text-center w-20",
      mobilePriority: 'secondary',
      render: (row) =>
        (row as StaffRow).auth_user_id ? (
          <Check className="h-4 w-4 text-success mx-auto" />
        ) : (
          <span className="text-muted-foreground">-</span>
        ),
    },
    {
      key: "engagements",
      label: t("staff.engagements"),
      className: "text-center w-28",
      mobilePriority: 'secondary',
      render: (row) =>
        canSeeAllEngagements ? (
          <Badge variant="secondary">{getEngagementCount(row.staff_id)}</Badge>
        ) : (
          <span className="text-muted-foreground" title={t("staff.engagementsHidden")}>-</span>
        ),
    },
  ];

  return (
    <AppLayout title={t("nav.staff")}>
      <DataTable
        data={staff || []}
        columns={columns}
        searchPlaceholder={t("staff.searchPlaceholder")}
        searchKeys={["first_name", "last_name", "email", "short_name"]}
        isLoading={isLoading}
        newButtonLabel={canCreateStaff ? t("staff.newStaff") : undefined}
        onNewClick={canCreateStaff ? () => navigate("/staff/new") : undefined}
        onRowClick={canOpenStaff ? (row) => navigate(`/staff/${row.staff_id}`) : undefined}
        getRowId={(row) => row.staff_id}
        filters={[
          {
            key: "category_id",
            label: t("staff.category"),
            options: categoryOptions,
          },
        ]}
        statusFilter={{
          key: "is_active",
          options: [
            { value: "active", label: t("status.active") },
            { value: "inactive", label: t("status.inactive") },
          ],
        }}
      />
    </AppLayout>
  );
};

export default Staff;
