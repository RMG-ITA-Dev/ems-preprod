import { useBlocker } from "react-router-dom";
import { useEffect, useRef } from "react";
import { isNotificationRefresh } from "@/lib/notificationNavigation";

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
