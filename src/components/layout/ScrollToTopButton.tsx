import { ArrowUp } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { scrollToTop } from "@/lib/scrollToTop";

interface ScrollToTopButtonProps {
  visible: boolean;
  className?: string;
}

/**
 * Acción "Volver arriba" del header sticky. Comparte el slot central con el logo/la marca:
 * oculto usa `invisible` (visibility: hidden), que lo saca del orden de tabulación y del árbol
 * de accesibilidad sin manejar aria-hidden ni tabIndex a mano. Desde xl muestra el texto.
 */
export function ScrollToTopButton({ visible, className }: ScrollToTopButtonProps) {
  const { t } = useTranslation();
  const label = t("common.backToTop");

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-label={label}
          onClick={scrollToTop}
          data-visible={visible}
          className={cn(
            "h-11 w-11 rounded-full p-0 md:h-10 md:w-10 xl:w-auto xl:px-4",
            "transition-[opacity,visibility] duration-150 motion-reduce:transition-none",
            visible ? "visible opacity-100" : "invisible opacity-0",
            className,
          )}
        >
          <ArrowUp aria-hidden="true" />
          <span className="hidden xl:inline">{label}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent className="xl:hidden">{label}</TooltipContent>
    </Tooltip>
  );
}
