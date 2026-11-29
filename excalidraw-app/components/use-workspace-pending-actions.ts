import { useCallback, useMemo, useRef, useState } from "react";

export const useWorkspacePendingActions = () => {
  const [pendingActions, setPendingActions] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const pendingActionsRef = useRef<ReadonlySet<string>>(new Set());

  const targets = useMemo(() => {
    const scenes = new Set<string>();
    const folders = new Set<string>();
    let batch = false;
    for (const action of pendingActions) {
      const [scope, target] = action.split(":", 3);
      if (scope === "scene" && target) scenes.add(target);
      else if (scope === "folder" && target) folders.add(target);
      else if (scope === "batch") batch = true;
    }
    return { scenes, folders, batch };
  }, [pendingActions]);

  const beginPendingAction = useCallback((action: string) => {
    if (pendingActionsRef.current.has(action)) {
      return false;
    }
    const next = new Set(pendingActionsRef.current);
    next.add(action);
    pendingActionsRef.current = next;
    setPendingActions(next);
    return true;
  }, []);

  const finishPendingAction = useCallback((action: string) => {
    if (!pendingActionsRef.current.has(action)) {
      return;
    }
    const next = new Set(pendingActionsRef.current);
    next.delete(action);
    pendingActionsRef.current = next;
    setPendingActions(next);
  }, []);

  const beginSceneAction = useCallback(
    (sceneId: string, action: string) => {
      const prefix = `scene:${sceneId}:`;
      if (
        Array.from(pendingActionsRef.current).some((pending) =>
          pending.startsWith(prefix),
        )
      ) {
        return false;
      }
      return beginPendingAction(action);
    },
    [beginPendingAction],
  );

  const beginBatchAction = useCallback(
    (sceneIds: string[], action: string) => {
      const scenePrefixes = sceneIds.map((sceneId) => `scene:${sceneId}:`);
      const blocked = Array.from(pendingActionsRef.current).some(
        (pending) =>
          pending.startsWith("batch:") ||
          scenePrefixes.some((prefix) => pending.startsWith(prefix)),
      );
      return blocked ? false : beginPendingAction(action);
    },
    [beginPendingAction],
  );

  const isActionPending = useCallback(
    (action: string) => pendingActions.has(action),
    [pendingActions],
  );
  const isSceneActionPending = useCallback(
    (sceneId: string) => targets.scenes.has(sceneId),
    [targets.scenes],
  );
  const isFolderActionPending = useCallback(
    (folderId: string) => targets.folders.has(folderId),
    [targets.folders],
  );

  return {
    pendingActions,
    pendingActionsRef,
    hasBatchActionPending: targets.batch,
    beginPendingAction,
    finishPendingAction,
    beginSceneAction,
    beginBatchAction,
    isActionPending,
    isSceneActionPending,
    isFolderActionPending,
  };
};
