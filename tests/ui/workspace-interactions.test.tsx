import { describe, expect, it } from "bun:test";
import { act, renderHook } from "@testing-library/react";

import { useWorkspacePendingActions } from "../../excalidraw-app/components/use-workspace-pending-actions";
import { useWorkspaceSelection } from "../../excalidraw-app/components/use-workspace-selection";

describe("workspace selection hook", () => {
  it("supports modifier toggles and shift ranges", () => {
    const { result } = renderHook(() =>
      useWorkspaceSelection(["a", "b", "c", "d"]),
    );

    act(() => result.current.toggleSelection("b", { ctrlKey: true }));
    expect([...result.current.selectedIds]).toEqual(["b"]);

    act(() => result.current.toggleSelection("d", { shiftKey: true }));
    expect([...result.current.selectedIds]).toEqual(["b", "c", "d"]);

    act(() => result.current.toggleSelection("c", { metaKey: true }));
    expect([...result.current.selectedIds]).toEqual(["b", "d"]);
  });

  it("prunes removed boards and repairs the anchor", () => {
    const { result, rerender } = renderHook(
      ({ ids }: { ids: string[] }) => useWorkspaceSelection(ids),
      { initialProps: { ids: ["a", "b", "c"] } },
    );

    act(() => result.current.toggleSelection("c", { ctrlKey: true }));
    rerender({ ids: ["a", "c"] });

    expect([...result.current.selectedIds]).toEqual(["c"]);
  });
});

describe("workspace pending actions", () => {
  it("blocks duplicate scene actions until the first one finishes", () => {
    const { result } = renderHook(() => useWorkspacePendingActions());

    act(() => {
      expect(result.current.beginSceneAction("a", "scene:a:save")).toBe(true);
      expect(result.current.beginSceneAction("a", "scene:a:delete")).toBe(
        false,
      );
    });
    expect(result.current.isSceneActionPending("a")).toBe(true);

    act(() => result.current.finishPendingAction("scene:a:save"));
    expect(result.current.isSceneActionPending("a")).toBe(false);
  });

  it("blocks batch actions that overlap selected scenes", () => {
    const { result } = renderHook(() => useWorkspacePendingActions());

    act(() => {
      result.current.beginSceneAction("a", "scene:a:save");
    });
    act(() => {
      expect(result.current.beginBatchAction(["a", "b"], "batch:trash")).toBe(
        false,
      );
      expect(result.current.beginBatchAction(["b", "c"], "batch:trash")).toBe(
        true,
      );
    });
  });
});
