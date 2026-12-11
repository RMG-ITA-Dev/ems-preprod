/**
 * O6 (notif): clic en un aviso cuyo destino es la pantalla en la que ya se esta.
 *
 * Un `<Link>` hacia la ruta actual no vuelve a pedir datos ni remonta la pantalla, asi que el
 * aviso "te rechazaron tus horas" no hacia nada estando en la hoja de tiempo. La solucion es
 * navegar a la misma ruta con un nonce en `location.state`: `useNotificationRefreshKey` lo
 * detecta (invalida la cache y remonta la pantalla) y `usePageLeaveLock` lo trata como una
 * salida cuando hay datos sin guardar. Estas funciones son puras para poder probarlas sin render.
 */

/** Clave del nonce dentro de `location.state`. */
export const NOTIF_REFRESH_STATE_KEY = "notifRefresh";

const pathnameOf = (route: string): string => {
  const path = route.split(/[?#]/)[0] ?? "";
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
};

/** ¿El destino del aviso es la pantalla actual? Compara solo el pathname (el query no cuenta). */
export function isSameScreen(currentPathname: string, route: string): boolean {
  return pathnameOf(currentPathname) === pathnameOf(route);
}

/** `state` de navegacion con un nonce nuevo (cada clic es un refresco distinto). */
export function notificationRefreshState(): { notifRefresh: string } {
  const nonce =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`;
  return { [NOTIF_REFRESH_STATE_KEY]: nonce } as { notifRefresh: string };
}

/** El nonce de refresco que trae un `location.state`, o `null` si no trae ninguno. */
export function notificationRefreshNonce(state: unknown): string | null {
  if (typeof state !== "object" || state === null) return null;
  const nonce = (state as Record<string, unknown>)[NOTIF_REFRESH_STATE_KEY];
  return typeof nonce === "string" && nonce ? nonce : null;
}

/** ¿Este `location.state` viene de un clic de aviso hacia la pantalla actual? */
export function isNotificationRefresh(state: unknown): boolean {
  return notificationRefreshNonce(state) !== null;
}
