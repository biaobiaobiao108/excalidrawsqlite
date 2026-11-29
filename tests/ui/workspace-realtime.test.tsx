import { afterEach, describe, expect, it, mock } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";

import * as actualCloudStorage from "../../excalidraw-app/data/cloudStorage";
import * as actualCloudSync from "../../excalidraw-app/data/cloudSync";
import type { CloudRealtimeEvent } from "../../excalidraw-app/data/cloudSync";
import {
  normalizeWorkspaceSceneOptions,
  workspaceKeys,
  type WorkspaceScenePagesData,
} from "../../excalidraw-app/data/workspace-queries";

let realtimeCallback: ((event: CloudRealtimeEvent) => void) | null = null;
let tabSyncCallback:
  ((message: { type: string; metadataChanged?: boolean }) => void) | null =
  null;

mock.module("../../excalidraw-app/data/cloudSync", () => ({
  ...actualCloudSync,
  subscribeCloudRealtime: (
    _sceneId: string | null,
    callback: (event: CloudRealtimeEvent) => void,
  ) => {
    realtimeCallback = callback;
    return () => {
      realtimeCallback = null;
    };
  },
  subscribeCloudTabSync: (
    callback: (message: { type: string; metadataChanged?: boolean }) => void,
  ) => {
    tabSyncCallback = callback;
    return () => {
      tabSyncCallback = null;
    };
  },
}));

mock.module("../../excalidraw-app/data/cloudStorage", () => ({
  ...actualCloudStorage,
  fetchCloudSceneSummary: async (id: string) => ({
    id,
    name: id,
    created_at: 0,
    updated_at: 0,
    revision: 1,
    tags: [],
    favorite: false,
    folder_id: null,
    folder_name: null,
    last_opened_at: null,
    thumbnail_file_id: "new-thumbnail",
  }),
}));

const { useWorkspaceRealtime } =
  await import("../../excalidraw-app/components/use-workspace-realtime");

const options = normalizeWorkspaceSceneOptions({ sort: "updated" });

const currentScene = {
  id: "a",
  name: "a",
  created_at: 0,
  updated_at: 0,
  revision: 1,
  tags: [],
  favorite: false,
  folder_id: null,
  folder_name: null,
  last_opened_at: null,
  thumbnail_file_id: "old-thumbnail",
};

const seedSceneCache = (queryClient: QueryClient) => {
  queryClient.setQueryData<WorkspaceScenePagesData>(
    workspaceKeys.scenePage({ sort: "updated" }),
    {
      pages: [
        {
          items: [currentScene],
          nextCursor: null,
          totalCount: 1,
          options,
        },
      ],
      pageParams: [null],
    },
  );
};

afterEach(() => {
  realtimeCallback = null;
  tabSyncCallback = null;
});

describe("workspace realtime", () => {
  it("patches a thumbnail event without refetching the whole page", async () => {
    const queryClient = new QueryClient();
    seedSceneCache(queryClient);
    const invalidate = mock(() => Promise.resolve());
    queryClient.invalidateQueries =
      invalidate as typeof queryClient.invalidateQueries;

    renderHook(() =>
      useWorkspaceRealtime({
        enabled: true,
        queryClient,
        pendingActionsRef: { current: new Set() },
        scenes: [currentScene],
        options,
      }),
    );
    await waitFor(() => expect(realtimeCallback).not.toBeNull());

    act(() => {
      realtimeCallback?.({
        type: "workspace_changed",
        updatedAt: Date.now(),
        sceneId: "a",
        changeKind: "thumbnail",
      });
    });

    await waitFor(() =>
      expect(
        queryClient.getQueryData<WorkspaceScenePagesData>(
          workspaceKeys.scenePage({ sort: "updated" }),
        )?.pages[0].items[0].thumbnail_file_id,
      ).toBe("new-thumbnail"),
    );
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("coalesces metadata changes into scene and metadata invalidation", async () => {
    const queryClient = new QueryClient();
    seedSceneCache(queryClient);
    const calls: unknown[] = [];
    queryClient.invalidateQueries = mock((filters?: unknown) => {
      calls.push(filters);
      return Promise.resolve();
    }) as typeof queryClient.invalidateQueries;

    renderHook(() =>
      useWorkspaceRealtime({
        enabled: true,
        queryClient,
        pendingActionsRef: { current: new Set() },
        scenes: [currentScene],
        options,
      }),
    );
    await waitFor(() => expect(realtimeCallback).not.toBeNull());

    act(() => {
      realtimeCallback?.({
        type: "workspace_changed",
        updatedAt: Date.now(),
        sceneId: "a",
        metadataChanged: true,
        changeKind: "metadata",
      });
    });

    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[0]).toEqual({ queryKey: workspaceKeys.scenes });
  });

  it("refreshes only scenes for a content-only cross-tab save", async () => {
    const queryClient = new QueryClient();
    seedSceneCache(queryClient);
    const calls: unknown[] = [];
    queryClient.invalidateQueries = mock((filters?: unknown) => {
      calls.push(filters);
      return Promise.resolve();
    }) as typeof queryClient.invalidateQueries;

    renderHook(() =>
      useWorkspaceRealtime({
        enabled: true,
        queryClient,
        pendingActionsRef: { current: new Set() },
        scenes: [currentScene],
        options,
      }),
    );
    await waitFor(() => expect(tabSyncCallback).not.toBeNull());

    act(() => {
      tabSyncCallback?.({ type: "scene_saved", metadataChanged: false });
    });

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ queryKey: workspaceKeys.scenes });
  });
});
