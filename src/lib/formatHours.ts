// 261215-horas_usadas (plan_v2 §5, D16, D55 de decisiones §4.18): formato único de horas del
// Dashboard. Hasta dos decimales, sin ceros de relleno y con separador de miles siempre
// (`useGrouping: "always"`: es-BO no agrupa los números de cuatro cifras por defecto).
//
//   10 -> "10" · 10,5 -> "10,5" · 10,25 -> "10,25" · 1223,75 -> "1.223,75" (es)
//   10 -> "10" · 10.5 -> "10.5" · 10.25 -> "10.25" · 1223.75 -> "1,223.75" (en)

const FORMATTERS = new Map<string, Intl.NumberFormat>();

function formatterFor(lang: string): Intl.NumberFormat {
  const locale = lang?.toLowerCase().startsWith("es") ? "es-BO" : "en-US";
  let nf = FORMATTERS.get(locale);
  if (!nf) {
    nf = new Intl.NumberFormat(locale, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
      // El tipo de la librería TS aún no declara "always" (ES2023 Intl.NumberFormat v3).
      useGrouping: "always" as unknown as boolean,
    });
    FORMATTERS.set(locale, nf);
  }
  return nf;
}

export function formatHours(n: number | null | undefined, lang: string): string {
  const v = Number(n);
  return formatterFor(lang).format(Number.isFinite(v) ? v : 0);
}

/** Suma exacta de horas con hasta dos decimales: acumula en centésimas enteras para que
 * 0,1 + 0,2 no dé 0,30000000000000004. No redondea para mostrar (eso es de formatHours). */
export function sumHours(values: Array<number | null | undefined>): number {
  let cents = 0;
  for (const v of values) {
    const n = Number(v);
    if (Number.isFinite(n)) cents += Math.round(n * 100);
  }
  return cents / 100;
}
