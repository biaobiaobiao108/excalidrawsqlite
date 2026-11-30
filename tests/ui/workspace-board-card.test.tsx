import { afterEach, describe, expect, it, mock } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { BoardCard } from "../../excalidraw-app/components/WorkspaceBoardCard";
import type { CloudSceneSummary } from "../../excalidraw-app/data/cloudStorage";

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
});
