import { describe, expect, it, mock } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";

import * as actualCloudStorage from "../../excalidraw-app/data/cloudStorage";
import * as actualSceneThumbnail from "../../excalidraw-app/data/sceneThumbnail";

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

const createStarted = deferred<void>();
const finishCreate = deferred<Blob | null>();
const savedSceneIds: string[] = [];

mock.module("../../excalidraw-app/data/sceneThumbnail", () => ({
  ...actualSceneThumbnail,
  createSceneThumbnail: async () => {
    createStarted.resolve();
    return finishCreate.promise;
  },
}));

mock.module("../../excalidraw-app/data/cloudStorage", () => ({
  ...actualCloudStorage,
  saveCloudSceneThumbnail: async (sceneId: string) => {
    savedSceneIds.push(sceneId);
    return {
      success: true,
      id: sceneId,
      thumbnail_file_id: null,
    };
  },
}));

const { useEditorThumbnailSave } =
  await import("../../excalidraw-app/editor/useEditorThumbnailSave");

describe("editor thumbnail save", () => {
  it("finishes a background thumbnail after the editor unmounts", async () => {
    const { result, unmount } = renderHook(() => useEditorThumbnailSave());

    act(() => {
      result.current.enqueueSavedThumbnail(
        {
          sceneId: "scene",
          name: "Scene",
          elements: [],
          appState: { viewBackgroundColor: "#ffffff", gridSize: 20 },
          files: {},
        },
        1,
      );
      result.current.flushThumbnailInBackground();
    });

    await createStarted.promise;
    unmount();
    finishCreate.resolve(null);

    await waitFor(() => expect(savedSceneIds).toEqual(["scene"]));
  });
});
