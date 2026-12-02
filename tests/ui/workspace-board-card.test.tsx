import { afterEach, describe, expect, it, mock } from "bun:test";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import { BoardCard } from "../../excalidraw-app/components/WorkspaceBoardCard";
import type { CloudSceneSummary } from "../../excalidraw-app/data/cloudStorage";

const repairSceneThumbnail = mock(async () => "thumb-1");
mock.module("../../excalidraw-app/data/repairSceneThumbnail", () => ({
  repairSceneThumbnail,
}));

const scene = (overrides: Partial<CloudSceneSummary> = {}) =>
  ({
    id: "board-1",
    name: "画板",
    created_at: 0,
    updated_at: 1,
    revision: 1,
    element_count: 100,
    tags: [],
    favorite: false,
    folder_id: null,
    folder_name: null,
    last_opened_at: null,
    thumbnail_file_id: "thumb-1",
    ...overrides,
  }) satisfies CloudSceneSummary;

afterEach(cleanup);

const renderCard = (overrides: Partial<CloudSceneSummary> = {}) => {
  const onOpen = mock();
  render(
    <BoardCard
      scene={scene(overrides)}
      onOpen={onOpen}
      onToggleFavorite={() => {}}
      onOpenContextMenu={() => {}}
      onToggleSelection={() => {}}
      hasSelectionActive={false}
    />,
  );
  return onOpen;
};

describe("workspace board card thumbnails", () => {
  it("keeps preview images out of the navigation path", () => {
    const onOpen = renderCard();
    const image = screen.getByRole("img", {
      name: "画板 预览",
    }) as HTMLImageElement;

    expect(image.getAttribute("loading")).toBe("lazy");
    expect(image.getAttribute("fetchpriority")).toBe("low");
    expect(image.getAttribute("width")).toBe("640");
    expect(image.getAttribute("height")).toBe("400");

    fireEvent.click(
      screen.getAllByRole("button", { name: "打开画板“画板”" })[0],
    );

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0]).toMatchObject({ id: "board-1" });
    expect(onOpen.mock.calls[0][1]).toBe(false);
  });

  it("still opens the board after the preview fails", () => {
    const onOpen = renderCard();
    fireEvent.error(screen.getByRole("img", { name: "画板 预览" }));

    expect(screen.getByText("预览暂不可用")).toBeTruthy();
    fireEvent.click(
      screen.getAllByRole("button", { name: "打开画板“画板”" })[0],
    );
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("limits repair to once per revision, including after a thumbnail update", async () => {
    const OriginalObserver = globalThis.IntersectionObserver;
    const observed = mock();
    globalThis.IntersectionObserver = class extends OriginalObserver {
      constructor(private readonly callback: IntersectionObserverCallback) {
        super(callback);
      }

      override observe(target: Element) {
        observed(target);
        queueMicrotask(() =>
          this.callback(
            [{ target, isIntersecting: true } as IntersectionObserverEntry],
            this,
          ),
        );
      }
    };
    try {
      const card = (overrides: Partial<CloudSceneSummary> = {}) => (
        <BoardCard
          scene={scene(overrides)}
          onOpen={() => {}}
          onToggleFavorite={() => {}}
          onOpenContextMenu={() => {}}
          onToggleSelection={() => {}}
          hasSelectionActive={false}
        />
      );
      const { rerender } = render(card());
      const preview = () => screen.getByRole("img", { name: "画板 预览" });
      fireEvent.error(preview());

      await waitFor(() =>
        expect(preview().getAttribute("src")).toContain("repair=1"),
      );
      expect(repairSceneThumbnail).toHaveBeenCalledTimes(1);
      fireEvent.error(preview());
      expect(screen.getByText("预览暂不可用")).toBeTruthy();

      rerender(card({ thumbnailVersion: 2 }));
      expect(preview().getAttribute("src")).toContain("&t=2");
      fireEvent.error(preview());
      expect(screen.getByText("预览暂不可用")).toBeTruthy();
      expect(observed).toHaveBeenCalledTimes(1);

      rerender(card({ revision: 2, thumbnailVersion: 2 }));
      fireEvent.error(preview());
      await waitFor(() =>
        expect(preview().getAttribute("src")).toContain("repair=2"),
      );
      expect(repairSceneThumbnail).toHaveBeenCalledTimes(2);
    } finally {
      globalThis.IntersectionObserver = OriginalObserver;
    }
  });
});

it("opens the active and trashed board action menus with keyboard shortcuts", () => {
  const onOpen = mock();
  const onOpenContextMenu = mock();
  for (const deleted_at of [null, 1]) {
    const { unmount } = render(
      <BoardCard
        scene={scene({ deleted_at })}
        isTrash={deleted_at !== null}
        onOpen={onOpen}
        onToggleFavorite={() => {}}
        onOpenContextMenu={onOpenContextMenu}
        onToggleSelection={() => {}}
        hasSelectionActive={false}
      />,
    );
    const card = screen.getByRole("article");
    fireEvent.keyDown(card, { key: "F10" });
    fireEvent.keyDown(card, { key: "F10", shiftKey: true });
    fireEvent.keyDown(card, { key: "ContextMenu" });
    unmount();
  }
  expect(onOpenContextMenu).toHaveBeenCalledTimes(4);
  expect(onOpen).not.toHaveBeenCalled();
});
