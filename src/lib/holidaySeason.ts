/*
 * Temporada navideña del login: del 1 de diciembre al 6 de enero (Reyes), con la fecha local del
 * navegador. Fuera de ese rango todo lo navideño (nieve y saludo) desaparece solo.
 *
 * Vive aparte del fondo de partículas: Auth.tsx la usa directo y ese módulo se carga lazy con
 * tsParticles; importarla desde ahí metería la librería en el bundle principal.
 */
export function isHolidaySeason(date: Date): boolean {
  const month = date.getMonth();
  return month === 11 || (month === 0 && date.getDate() <= 6);
}
