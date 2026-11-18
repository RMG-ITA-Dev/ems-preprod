import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { LoadingButton } from "@/components/ui/loading-button";
import { Input } from "@/components/ui/input";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetFooter,
} from "@/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Industry } from "@/hooks/useEmsData";
import { useCreateIndustry, useUpdateIndustry, useDeleteIndustry } from "@/hooks/mutations";
import { Trash2 } from "lucide-react";
import { getFiscalYearOptions, formatFiscalYearEnd } from "@/lib/fiscalYearDisplay";

// Get standardized fiscal year options (stored in English, displayed localized)
const fiscalYearOptions = getFiscalYearOptions();

// 1028-218: `status` es la columna text de la ETL fase 1 (CHECK active|inactive), no un booleano.
const formSchema = z.object({
  industry_name: z.string().min(1, "Industry name is required"),
  fiscal_year_end: z.string().min(1, "Fiscal year-end is required"),
  status: z.enum(["active", "inactive"]),
});

type FormData = z.infer<typeof formSchema>;

interface IndustryFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  industry?: Industry | null;
}

export function IndustryForm({ open, onOpenChange, industry }: IndustryFormProps) {
  const { t, i18n } = useTranslation();
  const isEdit = !!industry;
  const createMutation = useCreateIndustry();
  const updateMutation = useUpdateIndustry();
  const deleteMutation = useDeleteIndustry();

  const form = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      industry_name: "",
      fiscal_year_end: "",
      status: "active",
    },
  });

  useEffect(() => {
    if (open) {
      form.reset({
        industry_name: industry?.industry_name || "",
        fiscal_year_end: industry?.fiscal_year_end || "",
        // Hidratar con el valor guardado: forzar "active" reactivaría una inactiva al
        // guardar un cambio de nombre. Un status ausente equivale al default de la DB.
        status: industry?.status ?? "active",
      });
    }
  }, [open, industry, form]);

  const onSubmit = async (data: FormData) => {
    const payload = {
      industry_name: data.industry_name,
      fiscal_year_end: data.fiscal_year_end,
      status: data.status,
    };
    if (isEdit && industry) {
      await updateMutation.mutateAsync({ id: industry.industry_id, data: payload });
    } else {
      await createMutation.mutateAsync(payload);
    }
    onOpenChange(false);
    form.reset();
  };

  // 1116-236: el diálogo de eliminación es controlado para que, si la industria tiene clientes
  // (FK 23503), no se cierre y cambie a la vista "bloqueado" con la opción de inactivarla.
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteBlocked, setDeleteBlocked] = useState(false);
  const isInactive = industry?.status === "inactive";

  const handleDeleteDialogOpenChange = (nextOpen: boolean) => {
    setDeleteDialogOpen(nextOpen);
    if (!nextOpen) setDeleteBlocked(false);
  };

  const handleDelete = async () => {
    if (!industry) return;
    try {
      await deleteMutation.mutateAsync(industry.industry_id);
      handleDeleteDialogOpenChange(false);
      onOpenChange(false);
    } catch (error) {
      if ((error as { code?: string })?.code === "23503") {
        setDeleteBlocked(true);
      } else {
        // El hook ya mostró el toast genérico; el Sheet queda abierto.
        handleDeleteDialogOpenChange(false);
      }
    }
  };

  // Solo cambia el estado: no envía cambios del formulario que no se hayan guardado.
  const handleInactivate = async () => {
    if (!industry) return;
    try {
      await updateMutation.mutateAsync({ id: industry.industry_id, data: { status: "inactive" } });
      handleDeleteDialogOpenChange(false);
      onOpenChange(false);
    } catch {
      // El hook muestra el toast genérico; el diálogo queda abierto.
    }
  };

  const isHighSeason = form.watch("fiscal_year_end")?.includes("December");

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{isEdit ? t("industry.editIndustry") : t("industry.newIndustry")}</SheetTitle>
        </SheetHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6 mt-6">
            <FormField
              control={form.control}
              name="industry_name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("industry.name")} *</FormLabel>
                  <FormControl>
                    <Input placeholder={t("industry.placeholder")} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="fiscal_year_end"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("industry.fiscalYearEnd")} *</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder={t("industry.selectFiscalYear")} />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {fiscalYearOptions.map((opt) => (
                        <SelectItem key={opt} value={opt}>
                          {formatFiscalYearEnd(opt, i18n.language)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            {form.watch("fiscal_year_end") && (
              <div className="p-3 bg-muted rounded-lg">
                <p className="text-sm text-muted-foreground">
                  {t("industry.defaultSeason")}:{" "}
                  <span className={isHighSeason ? "text-accent font-medium" : "text-foreground"}>
                    {isHighSeason ? t("industry.highSeason") : t("industry.lowSeason")}
                  </span>
                </p>
              </div>
            )}

            <FormField
              control={form.control}
              name="status"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("common.status")} *</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="active">{t("status.active")}</SelectItem>
                      <SelectItem value="inactive">{t("status.inactive")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <SheetFooter className="flex flex-col-reverse sm:flex-row gap-2 pt-4">
              <Button type="button" variant="cancel" onClick={() => onOpenChange(false)} className="w-full sm:w-auto min-h-[44px] sm:min-h-0">
                {t("common.cancel")}
              </Button>
              {isEdit && (
                <AlertDialog open={deleteDialogOpen} onOpenChange={handleDeleteDialogOpenChange}>
                  <AlertDialogTrigger asChild>
                    <Button type="button" variant="destructive" className="w-full sm:w-auto min-h-[44px] sm:min-h-0">
                      <Trash2 className="h-4 w-4" />
                      {t("common.delete")}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    {deleteBlocked ? (
                      <>
                        <AlertDialogHeader>
                          <AlertDialogTitle>{t("industry.deleteBlockedTitle")}</AlertDialogTitle>
                          <AlertDialogDescription>
                            {t(isInactive ? "industry.deleteBlockedInactive" : "industry.deleteBlockedActive", {
                              name: industry?.industry_name,
                            })}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>{t("common.close")}</AlertDialogCancel>
                          {!isInactive && (
                            <AlertDialogAction
                              onClick={(e) => {
                                e.preventDefault();
                                handleInactivate();
                              }}
                              disabled={updateMutation.isPending}
                            >
                              {t("industry.inactivateAction")}
                            </AlertDialogAction>
                          )}
                        </AlertDialogFooter>
                      </>
                    ) : (
                      <>
                        <AlertDialogHeader>
                          <AlertDialogTitle>{t("industry.deleteIndustry")}</AlertDialogTitle>
                          <AlertDialogDescription>
                            {t("common.confirmDelete", { name: industry?.industry_name })} {t("common.deleteWarning")}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                          <AlertDialogAction
                            onClick={(e) => {
                              e.preventDefault();
                              handleDelete();
                            }}
                            disabled={deleteMutation.isPending}
                            className="bg-destructive/70 text-destructive-foreground hover:bg-destructive"
                          >
                            {t("common.delete")}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </>
                    )}
                  </AlertDialogContent>
                </AlertDialog>
              )}
              <LoadingButton
                type="submit"
                className="w-full sm:w-auto min-h-[44px] sm:min-h-0"
                loading={createMutation.isPending || updateMutation.isPending}
              >
                {isEdit ? t("common.saveChanges") : t("industry.createIndustry")}
              </LoadingButton>
            </SheetFooter>
          </form>
        </Form>
      </SheetContent>
    </Sheet>
  );
}