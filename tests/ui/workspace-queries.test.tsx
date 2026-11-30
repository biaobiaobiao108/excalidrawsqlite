import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";

import {
  normalizeWorkspaceSceneOptions,
  removeScenesFromWorkspaceCache,
  updateSceneInWorkspaceCache,
  useWorkspaceScenePage,
  workspaceKeys,
  type WorkspaceSceneOptions,
  type WorkspaceScenePageData,
  type WorkspaceScenePagesData,
} from "../../excalidraw-app/data/workspace-queries";
import type { CloudSceneSummary } from "../../excalidraw-app/data/cloudStorage";
import { createQueryWrapper } from "./test-utils";

const originalFetch = globalThis.fetch;

const scene = (id: string, overrides: Partial<CloudSceneSummary> = {}) => ({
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
  thumbnail_file_id: null,
  ...overrides,
});

const page = (
  options: WorkspaceScenePageData["options"],
  items: CloudSceneSummary[],
  nextCursor: string | null,
  totalCount: number,
): WorkspaceScenePageData => ({ items, nextCursor, totalCount, options });

const pages = (first: WorkspaceScenePageData): WorkspaceScenePagesData => ({
  pages: [first],
  pageParams: [null],
});

beforeEach(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    const cursor = url.searchParams.get("cursor");
    if (!cursor) {
      return new Response(
        JSON.stringify({
          items: [scene("first")],
          nextCursor: "next",
          totalCount: 2,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        items: [scene("second")],
        nextCursor: null,
        totalCount: 0,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("workspace scene query", () => {
  it("loads cursor pages and keeps the first page total", async () => {
    const { Wrapper } = createQueryWrapper();
    const { result } = renderHook(
      () => useWorkspaceScenePage({ sort: "updated" }),
      { wrapper: Wrapper },
    );

    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.scenes).toHaveLength(1));
    expect(result.current.totalCount).toBe(2);
    expect(result.current.hasMore).toBe(true);

    await act(async () => {
      await result.current.query.fetchNextPage();
    });

    await waitFor(() => expect(result.current.scenes).toHaveLength(2));
    expect(result.current.scenes.map((item) => item.id)).toEqual([
      "first",
      "second",
    ]);
    expect(result.current.totalCount).toBe(2);
    expect(result.current.hasMore).toBe(false);
  });

  it("merges a 100-board page and the remaining tail", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      const cursor = url.searchParams.get("cursor");
      const items = cursor
        ? Array.from({ length: 5 }, (_, index) => scene(`tail-${index}`))
        : Array.from({ length: 100 }, (_, index) => scene(`board-${index}`));
      return new Response(
        JSON.stringify({
          items,
          nextCursor: cursor ? null : "tail",
          totalCount: cursor ? 0 : 105,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const { Wrapper } = createQueryWrapper();
    const { result } = renderHook(
      () => useWorkspaceScenePage({ sort: "updated" }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.scenes).toHaveLength(100));
    await act(async () => {
      await result.current.query.fetchNextPage();
    });
    await waitFor(() => expect(result.current.scenes).toHaveLength(105));

    expect(new Set(result.current.scenes.map((item) => item.id)).size).toBe(
      105,
    );
    expect(result.current.totalCount).toBe(105);
    expect(result.current.hasMore).toBe(false);
  });

  it("keeps loaded pages when loading more fails and retries the same cursor", async () => {
    let failNextPage = true;
    const cursors: Array<string | null> = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      const cursor = url.searchParams.get("cursor");
      cursors.push(cursor);
      if (!cursor) {
        return Response.json({
          items: [scene("first")],
          nextCursor: "next",
          totalCount: 2,
        });
      }
      if (failNextPage) {
        return Response.json(
          { error: "服务暂不可用" },
          { status: 503, headers: { "content-type": "application/json" } },
        );
      }
      return Response.json({
        items: [scene("second")],
        nextCursor: null,
        totalCount: 2,
      });
    }) as typeof fetch;

    const { Wrapper } = createQueryWrapper();
    const { result } = renderHook(
      () => useWorkspaceScenePage({ sort: "updated" }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.scenes).toHaveLength(1));
    await act(async () => {
      const failedPageResult = await result.current.query.fetchNextPage();
      expect(failedPageResult.isError).toBe(true);
    });
    await waitFor(() => expect(result.current.query.isError).toBe(true));
    expect(result.current.query.isFetchNextPageError).toBe(true);

    expect(result.current.scenes.map((item) => item.id)).toEqual(["first"]);
    expect(result.current.totalCount).toBe(2);
    expect(result.current.hasMore).toBe(true);

    failNextPage = false;
    await act(async () => {
      await result.current.query.fetchNextPage();
    });

    await waitFor(() => expect(result.current.scenes).toHaveLength(2));
    expect(result.current.scenes.map((item) => item.id)).toEqual([
      "first",
      "second",
    ]);
    expect(cursors[0]).toBeNull();
    expect(cursors.slice(1).every((cursor) => cursor === "next")).toBe(true);
  });

  it("starts from an empty page when the first request fails", async () => {
    globalThis.fetch = (async () =>
      Response.json(
        { error: "服务暂不可用" },
        { status: 503, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    const { Wrapper } = createQueryWrapper();
    const { result } = renderHook(
      () => useWorkspaceScenePage({ sort: "updated" }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.query.isError).toBe(true));
    expect(result.current.scenes).toEqual([]);
    expect(result.current.totalCount).toBe(0);
    expect(result.current.hasMore).toBe(false);
  });
});

describe("workspace cache", () => {
  const options: WorkspaceSceneOptions = {
    favorite: true,
    sort: "updated" as const,
  };
  const normalizedOptions = normalizeWorkspaceSceneOptions(options);
  const trashOptions: WorkspaceSceneOptions = {
    ...options,
    trash: true,
    favorite: false,
  };
  const normalizedTrashOptions = normalizeWorkspaceSceneOptions(trashOptions);

  it("updates a scene and removes it when it no longer matches the query", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<WorkspaceScenePagesData>(
      workspaceKeys.scenePage(options),
      pages(
        page(
          normalizedOptions,
          [scene("a", { favorite: true }), scene("b")],
          null,
          2,
        ),
      ),
    );
    queryClient.setQueryData<WorkspaceScenePagesData>(
      workspaceKeys.scenePage(trashOptions),
      pages(page(normalizedTrashOptions, [scene("trash")], null, 1)),
    );

    updateSceneInWorkspaceCache(queryClient, "a", (item) => ({
      ...item,
      favorite: false,
    }));
    updateSceneInWorkspaceCache(queryClient, "a", (_item, pageOptions) =>
      pageOptions.favorite ? null : _item,
    );

    const updated = queryClient.getQueryData<WorkspaceScenePagesData>(
      workspaceKeys.scenePage(options),
    );
    expect(updated?.pages[0].items.map((item) => item.id)).toEqual(["b"]);
    expect(updated?.pages[0].totalCount).toBe(1);
  });

  it("removes selected scenes across scene and trash caches", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<WorkspaceScenePagesData>(
      workspaceKeys.scenePage(options),
      pages(page(normalizedOptions, [scene("a"), scene("b")], null, 2)),
    );
    queryClient.setQueryData<WorkspaceScenePagesData>(
      workspaceKeys.scenePage(trashOptions),
      pages(page(normalizedTrashOptions, [scene("c")], null, 1)),
    );

    removeScenesFromWorkspaceCache(queryClient, new Set(["a", "c"]));

    expect(
      queryClient
        .getQueryData<WorkspaceScenePagesData>(workspaceKeys.scenePage(options))
        ?.pages[0].items.map((item) => item.id),
    ).toEqual(["b"]);
    expect(
      queryClient.getQueryData<WorkspaceScenePagesData>(
        workspaceKeys.scenePage(trashOptions),
      )?.pages[0].items,
    ).toEqual([]);
  });
});
