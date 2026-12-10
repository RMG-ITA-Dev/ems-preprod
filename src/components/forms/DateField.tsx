import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CalendarIcon } from "lucide-react";
import { format, parseISO } from "date-fns";
import { enUS, es } from "date-fns/locale";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

interface DateFieldProps {
  /** Fecha en yyyy-MM-dd, o "" si no hay. */
  value: string;
  /** Recibe yyyy-MM-dd en hora local (un toISOString la correría de día), o "" al limpiarla. */
  onChange: (value: string) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
  testId?: string;
  /** Primer / último día elegible (yyyy-MM-dd, inclusivos). Sin ellos no hay límite. */
  minDate?: string;
  maxDate?: string;
  /** Volver a hacer clic en el día ya elegido lo limpia (como borrar un <input type="date">). */
  allowClear?: boolean;
  /** Texto cuando no hay fecha; por defecto `common.pickDate`. */
  placeholder?: string;
}

/**
 * Campo de fecha con formato fijo DD/MM/YYYY.
 *
 * Reemplaza al `<input type="date">` nativo, que se pinta con el idioma del NAVEGADOR (en uno en
 * inglés, mm/dd/aaaa) sin importar el `lang` del campo, y por eso el mismo formulario se leía
 * distinto según quién lo abriera. Mismo patrón Popover + Calendar que el resto del repo, con la
 * misma interfaz de valor que el nativo ("yyyy-MM-dd" o ""), así que los llamadores no cambian
 * lo que guardan.
 */
export function DateField({
  value,
  onChange,
  disabled,
  id,
  className,
  testId,
  minDate,
  maxDate,
  allowClear = false,
  placeholder,
}: DateFieldProps) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const locale = i18n.language?.startsWith("en") ? enUS : es;
  const selected = value ? parseISO(value) : undefined;
  const matchers = [
    ...(maxDate ? [{ after: parseISO(maxDate) }] : []),
    ...(minDate ? [{ before: parseISO(minDate) }] : []),
  ];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          data-testid={testId}
          className={cn(
            "h-10 w-full justify-start px-3 text-left font-normal",
            !selected && "text-muted-foreground",
            className,
          )}
        >
          <CalendarIcon className="mr-2 h-4 w-4 shrink-0" />
          {selected ? format(selected, "dd/MM/yyyy") : (placeholder ?? t("common.pickDate"))}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          // Siempre 6 semanas: sin esto el calendario cambia de alto según el mes y el popover
          // salta de lugar al pasar de uno a otro.
          fixedWeeks
          locale={locale}
          selected={selected}
          defaultMonth={selected}
          disabled={matchers.length > 0 ? matchers : undefined}
          onSelect={(date) => {
            // Sin `required`, react-day-picker devuelve undefined al volver a elegir el día ya
            // seleccionado. Solo se limpia si el campo lo permite.
            if (!date) {
              if (allowClear) {
                setOpen(false);
                onChange("");
              }
              return;
            }
            setOpen(false);
            onChange(format(date, "yyyy-MM-dd"));
          }}
          initialFocus
        />
      </PopoverContent>
    </Popover>
  );
}
