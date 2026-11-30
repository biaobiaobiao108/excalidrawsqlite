import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { EditorSessionController } from "./editor-session-controller";

export const useEditorSession = () => {
  const controller = useMemo(() => new EditorSessionController(), []);
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // StrictMode replays setup/cleanup before the microtask runs. Only
      // dispose when the component really stayed unmounted.
      queueMicrotask(() => {
        if (!mountedRef.current) {
          controller.dispose();
        }
      });
    };
  }, [controller]);

  return { controller, snapshot };
};
