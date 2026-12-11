import { useBlocker } from "react-router-dom";
import { useEffect, useRef } from "react";
import { isNotificationRefresh } from "@/lib/notificationNavigation";

// O6 (notif): registro de pantallas con cambios sin guardar. Un remontaje por refresco de aviso no es una
// navegacion y el bloqueador no lo ve; `useNotificationRefreshKey` lo consulta antes de remontar.
let dirtyLockCount = 0;

/** `true` si alguna pantalla montada declara cambios sin guardar (`isDirty`). */
export function hasDirtyPageLock(): boolean {
  return dirtyLockCount > 0;
}

interface UsePageLeaveLockOptions {
  locked: boolean;
  isDirty?: boolean;
}

export function usePageLeaveLock({ locked, isDirty }: UsePageLeaveLockOptions) {
  const bypassRef = useRef(false);

  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !bypassRef.current &&
      ((locked && currentLocation.pathname !== nextLocation.pathname) ||
        // O6 (notif): un clic de aviso hacia ESTA pantalla la remonta y descartaria lo editado,
        // asi que con datos sin guardar se pide confirmacion como si fuera una salida.
        (!!isDirty && isNotificationRefresh(nextLocation.state)))
  );

  useEffect(() => {
    if (!isDirty) return;
    dirtyLockCount += 1;
    return () => {
      dirtyLockCount -= 1;
    };
  }, [isDirty]);

  // beforeunload for tab close/refresh
  useEffect(() => {
    if (!locked) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [locked]);

  const allowNextNavigation = () => {
    bypassRef.current = true;
    queueMicrotask(() => {
      bypassRef.current = false;
    });
  };

  return { blocker, allowNextNavigation, isDirty: isDirty ?? false };
}
