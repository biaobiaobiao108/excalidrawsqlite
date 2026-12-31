import { afterEach, describe, expect, it } from "bun:test";
import { cleanup, act, fireEvent, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  CaptureUpdateAction,
  Excalidraw,
  ExcalidrawAPIProvider,
  useExcalidrawAPI,
} from "@excalidraw/excalidraw";
import { newElement } from "../../packages/element/src/newElement";

afterEach(cleanup);

// happy-dom has no FontFace implementation; the editor only needs load() to
// resolve so font registration does not reject the mount.
class FontFaceStub {
  load() {
    return Promise.resolve(this);
  }
}
(globalThis as Record<string, unknown>).FontFace = FontFaceStub;
Object.defineProperty(document, "fonts", {
  value: {
    add() {},
    load: () => Promise.resolve([]),
    check: () => true,
    has: () => false,
    delete: () => true,
  },
  configurable: true,
});

let capturedApi: ReturnType<typeof useExcalidrawAPI> = null;
const CaptureApi = () => {
  capturedApi = useExcalidrawAPI();
  return null;
};

const renderEditor = async (
  user: ReturnType<typeof userEvent.setup>,
  elements: ReturnType<typeof newElement>[],
) => {
  render(
    <ExcalidrawAPIProvider>
      <CaptureApi />
      <Excalidraw
        initialData={{
          elements,
          appState: { viewBackgroundColor: "#ffffff" },
        }}
      />
    </ExcalidrawAPIProvider>,
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  const container = document.querySelector(
    ".excalidraw-container",
  ) as HTMLElement;
  await user.click(container);
  return { api: capturedApi, container };
};

describe("editor interactions", () => {
  it("undoes and redoes an API scene update", async () => {
    const user = userEvent.setup();
    const rect = newElement({
      type: "rectangle",
      x: 10,
      y: 10,
      width: 100,
      height: 80,
    });
    const { api, container } = await renderEditor(user, [rect]);
    expect(api?.getSceneElements().map((element) => element.id)).toEqual([
      rect.id,
    ]);

    await act(async () => {
      const ellipse = newElement({
        type: "ellipse",
        x: 200,
        y: 200,
        width: 50,
        height: 50,
      });
      api?.updateScene({
        elements: [...(api?.getSceneElementsIncludingDeleted() ?? []), ellipse],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
    });
    expect(api?.getSceneElementsIncludingDeleted()).toHaveLength(2);

    fireEvent.keyDown(container, { key: "z", ctrlKey: true });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(api?.getSceneElements().map((element) => element.id)).toEqual([
      rect.id,
    ]);

    fireEvent.keyDown(container, { key: "Z", ctrlKey: true, shiftKey: true });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(api?.getSceneElements()).toHaveLength(2);
  });

  it("selects all elements and deletes the selection", async () => {
    const user = userEvent.setup();
    const first = newElement({
      type: "rectangle",
      x: 0,
      y: 0,
      width: 10,
      height: 10,
    });
    const second = newElement({
      type: "ellipse",
      x: 50,
      y: 50,
      width: 10,
      height: 10,
    });
    const { api, container } = await renderEditor(user, [first, second]);

    fireEvent.keyDown(container, { key: "a", ctrlKey: true });
    expect(
      Object.keys(api?.getAppState().selectedElementIds ?? {}),
    ).toHaveLength(2);

    fireEvent.keyDown(container, { key: "Backspace" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(api?.getSceneElements()).toHaveLength(0);
    expect(
      api
        ?.getSceneElementsIncludingDeleted()
        .every((element) => element.isDeleted),
    ).toBe(true);
  });

  it("mounts a 1000-element board and selects every element", async () => {
    const user = userEvent.setup();
    const elements = Array.from({ length: 1000 }, (_, index) =>
      newElement({
        type: "rectangle",
        x: index * 20,
        y: 0,
        width: 10,
        height: 10,
      }),
    );
    const { api, container } = await renderEditor(user, elements);
    expect(api?.getSceneElements()).toHaveLength(1000);

    fireEvent.keyDown(container, { key: "a", ctrlKey: true });
    expect(
      Object.keys(api?.getAppState().selectedElementIds ?? {}),
    ).toHaveLength(1000);
  });
});
