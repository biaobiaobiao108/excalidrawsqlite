import { useCallback, useEffect, useRef, useState } from "react";

import {
  applyBoardSelectionClick,
  pruneBoardSelection,
  type BoardSelectionClick,
  type BoardSelectionState,
} from "./board-list-selection";

export const useWorkspaceSelection = (orderedIds: string[]) => {
  const [selection, setSelection] = useState<BoardSelectionState>(() => ({
    ids: new Set(),
    anchorId: null,
  }));
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const updateSelection = useCallback((next: BoardSelectionState) => {
    const normalized = { ids: new Set(next.ids), anchorId: next.anchorId };
    selectionRef.current = normalized;
    setSelection(normalized);
  }, []);

  const clearSelection = useCallback(() => {
    updateSelection({ ids: new Set(), anchorId: null });
  }, [updateSelection]);

  const toggleSelection = useCallback(
    (id: string, modifiers: Omit<BoardSelectionClick, "id"> = {}) => {
      updateSelection(
        applyBoardSelectionClick(selectionRef.current, orderedIds, {
          ...modifiers,
          id,
        }),
      );
    },
    [orderedIds, updateSelection],
  );

  const removeFromSelection = useCallback(
    (ids: string[]) => {
      const current = selectionRef.current;
      const nextIds = new Set(current.ids);
      ids.forEach((id) => nextIds.delete(id));
      const anchorId =
        current.anchorId && nextIds.has(current.anchorId)
          ? current.anchorId
          : nextIds.values().next().value || null;
      updateSelection({ ids: nextIds, anchorId });
    },
    [updateSelection],
  );

  useEffect(() => {
    const current = selectionRef.current;
    const next = pruneBoardSelection(current, orderedIds);
    if (
      current.anchorId !== next.anchorId ||
      current.ids.size !== next.ids.size ||
      [...current.ids].some((id) => !next.ids.has(id))
    ) {
      updateSelection(next);
    }
  }, [orderedIds, updateSelection]);

  return {
    selection,
    selectionRef,
    selectedIds: selection.ids,
    updateSelection,
    clearSelection,
    toggleSelection,
    removeFromSelection,
  };
};
