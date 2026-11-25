import { useEffect, useMemo } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslation } from "react-i18next";
import * as z from "zod";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { buildContactDraftSchema, type ContactDraft } from "./clientContacts";

interface ClientContactDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** El contacto a editar; sin él, el diálogo agrega uno nuevo. */
  contact?: ContactDraft | null;
  /** Tipo con que arranca un contacto nuevo (la lista sugiere el que falta). */
  defaultType?: ContactDraft["contact_type"];
  onAccept: (contact: Pick<ContactDraft, "contact_type" | "full_name" | "email" | "phone">) => void;
}

const EMPTY = { contact_type: "general" as const, full_name: "", email: "", phone: "" };

// 1116-237: alta o edición de UN contacto de la ficha de cliente. Solo cambia el borrador: el contacto se guarda
// con la ficha, en la misma transacción (save_client_with_contacts).
//
// Sin <form>: el diálogo va en un portal pero sigue dentro del árbol de React de la ficha, y un submit de un
// <form> anidado burbujearía hasta el onSubmit de la ficha y la guardaría. El botón Aceptar valida con
// handleSubmit a mano.
export function ClientContactDialog({ open, onOpenChange, contact, defaultType = "general", onAccept }: ClientContactDialogProps) {
  const { t } = useTranslation();
  const schema = useMemo(() => buildContactDraftSchema(t), [t]);
  const form = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: EMPTY });

  useEffect(() => {
    if (!open) return;
    form.reset(
      contact
        ? {
            contact_type: contact.contact_type,
            full_name: contact.full_name,
            email: contact.email ?? "",
            phone: contact.phone ?? "",
          }
        : { ...EMPTY, contact_type: defaultType },
    );
  }, [open, contact, defaultType, form]);

  const accept = form.handleSubmit((values) => {
    onAccept({
      contact_type: values.contact_type,
      full_name: values.full_name.trim(),
      email: values.email.trim(),
      phone: (values.phone ?? "").trim(),
    });
    onOpenChange(false);
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{contact ? t("client.contacts.dialogEditTitle") : t("client.contacts.dialogAddTitle")}</DialogTitle>
          <DialogDescription>{t("client.contacts.dialogDescription")}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <div
            className="space-y-3"
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
                e.preventDefault();
                void accept();
              }
            }}
          >
            <FormField
              control={form.control}
              name="contact_type"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("client.contacts.type")} *</FormLabel>
                  <Select value={field.value} onValueChange={(v) => v && field.onChange(v)}>
                    <FormControl>
                      <SelectTrigger aria-label={t("client.contacts.type")}>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="general">{t("client.contacts.typeGeneral")}</SelectItem>
                      <SelectItem value="cobranza">{t("client.contacts.typeCobranza")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="full_name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("client.contacts.name")} *</FormLabel>
                  <FormControl>
                    <Input placeholder={t("client.placeholderContactName")} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("client.contacts.email")} *</FormLabel>
                  <FormControl>
                    <Input type="email" placeholder={t("client.placeholderEmail")} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="phone"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("client.contacts.phone")}</FormLabel>
                  <FormControl>
                    <Input inputMode="tel" placeholder="+591 12345678" {...field} value={field.value ?? ""} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
        </Form>
        <DialogFooter className="flex-col-reverse gap-2 sm:flex-row">
          <Button type="button" variant="cancel" className="min-h-[44px] sm:min-h-0" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" className="min-h-[44px] sm:min-h-0" onClick={() => void accept()}>
            {t("client.contacts.accept")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
