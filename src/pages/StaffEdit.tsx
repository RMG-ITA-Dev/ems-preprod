import { useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { AppLayout } from "@/components/layout/AppLayout";
import { StaffForm } from "@/components/forms/StaffForm";
import { useStaffFull } from "@/hooks/useEmsData";
import { Skeleton } from "@/components/ui/skeleton";
import { usePageLeaveLock } from "@/hooks/usePageLeaveLock";
import { LeavePageDialog } from "@/components/ui/leave-page-dialog";
import { StaffSkillsView } from "@/components/staff/StaffSkillsView";
import { useAuthorization } from "@/hooks/useAuthorization";

const StaffEdit = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { data: staffList, isLoading } = useStaffFull();
  const [isDirty, setIsDirty] = useState(false);
  const { blocker, allowNextNavigation } = usePageLeaveLock({ locked: true, isDirty });

  const staff = staffList?.find((s) => s.staff_id === id);
  // Ajuste TH skills (2026-12-07): quien edita la ficha (staff.update, admin) ve el formulario de siempre. Quien
  // solo carga skills (competency.update sin staff.update: Talento Humano) ve la tarjeta de solo lectura + skills.
  const { can } = useAuthorization();
  const skillsOnly = !can("staff.update") && can("competency.update");

  const handleCancel = () => {
    allowNextNavigation();
    navigate("/staff");
  };

  const handleSaveSuccess = () => {
    allowNextNavigation();
    navigate("/staff");
  };

  if (isLoading) {
    return (
      <AppLayout title="Staff" focusMode>
        <div className="space-y-6">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-96 w-full" />
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout title="Staff" focusMode>
      {skillsOnly && staff ? (
        <StaffSkillsView
          staff={staff}
          onDirtyChange={setIsDirty}
          onCancel={handleCancel}
          onSaveSuccess={handleSaveSuccess}
        />
      ) : (
        <StaffForm
          staff={staff}
          onDirtyChange={setIsDirty}
          onCancel={handleCancel}
          onSaveSuccess={handleSaveSuccess}
        />
      )}
      <LeavePageDialog blocker={blocker} isDirty={isDirty} />
    </AppLayout>
  );
};

export default StaffEdit;
