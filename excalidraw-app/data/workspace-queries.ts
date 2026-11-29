import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type QueryClient,
} from "@tanstack/react-query";
import { useMemo } from "react";

import {
  checkAuthStatus,
  fetchCloudFolders,
  fetchCloudScenePage,
  fetchCloudWorkspaceStats,
  type CloudFolder,
  type CloudScenePage,
  type CloudScenePageOptions,
  type CloudSceneSummary,
  type CloudWorkspaceStats,
} from "./cloudStorage";

export type WorkspaceSort = "updated" | "opened" | "created";

export type WorkspaceSceneOptions = {
  trash?: boolean;
  query?: string;
  tag?: string;
  folderId?: string | null;
  favorite?: boolean;
  opened?: boolean;
  sort?: WorkspaceSort;
};

export type NormalizedWorkspaceSceneOptions = {
  trash: boolean;
  query: string | null;
  tag: string | null;
  folderId: string | null;
  favorite: boolean;
  opened: boolean;
  sort: WorkspaceSort;
};

export type WorkspaceScenePageData = CloudScenePage & {
  options: NormalizedWorkspaceSceneOptions;
};

export type WorkspaceScenePagesData = InfiniteData<
  WorkspaceScenePageData,
  string | null
>;

export const normalizeWorkspaceSceneOptions = (
  options: WorkspaceSceneOptions,
): NormalizedWorkspaceSceneOptions => ({
  trash: options.trash ?? false,
  query: options.query?.trim() || null,
  tag: options.tag || null,
  folderId: options.folderId || null,
  favorite: options.favorite ?? false,
  opened: options.opened ?? false,
  sort: options.sort ?? "updated",
});

export const workspaceKeys = {
  all: ["workspace"] as const,
  scenes: ["workspace", "scenes"] as const,
  scenePage: (options: WorkspaceSceneOptions) =>
    [...workspaceKeys.scenes, normalizeWorkspaceSceneOptions(options)] as const,
  folders: ["workspace", "folders"] as const,
  stats: ["workspace", "stats"] as const,
  auth: ["auth", "status"] as const,
};

const mergeScenePages = (pages: WorkspaceScenePageData[]) => {
  const seen = new Set<string>();
  const items: CloudSceneSummary[] = [];
  for (const page of pages) {
    for (const scene of page.items) {
      if (!seen.has(scene.id)) {
        seen.add(scene.id);
        items.push(scene);
      }
    }
  }
  return items;
};

const EMPTY_PAGES: WorkspaceScenePageData[] = [];
const EMPTY_SCENES: CloudSceneSummary[] = [];

export const useWorkspaceScenePage = (
  options: WorkspaceSceneOptions,
  enabled = true,
) => {
  const query = useInfiniteQuery({
    queryKey: workspaceKeys.scenePage(options),
    queryFn: async ({ pageParam, signal }) => {
      const pageOptions: CloudScenePageOptions = {
        ...options,
        cursor: pageParam,
        includeTotal: pageParam ? false : undefined,
      };
      const page = await fetchCloudScenePage(pageOptions, undefined, signal);
      return {
        ...page,
        options: normalizeWorkspaceSceneOptions(options),
      };
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled,
    staleTime: 0,
    placeholderData: keepPreviousData,
  });

  const pages = query.data?.pages ?? EMPTY_PAGES;
  const useErrorFallback =
    query.isError && (query.isPlaceholderData || !query.data);
  const normalizedOptions = normalizeWorkspaceSceneOptions(options);
  const scenes = useMemo(
    () => (useErrorFallback ? EMPTY_SCENES : mergeScenePages(pages)),
    [pages, useErrorFallback],
  );
  return {
    query,
    pages,
    scenes,
    displayedOptions: useErrorFallback ? normalizedOptions : pages[0]?.options,
    totalCount: useErrorFallback ? 0 : (pages[0]?.totalCount ?? 0),
    hasMore: useErrorFallback ? false : query.hasNextPage,
    loading: enabled && query.isPending,
    pageTransitionPending: query.isPlaceholderData,
    loadingMore: query.isFetchingNextPage,
  };
};

export const useWorkspaceFolders = (enabled = true) =>
  useQuery({
    queryKey: workspaceKeys.folders,
    queryFn: ({ signal }) => fetchCloudFolders(signal),
    enabled,
    staleTime: 0,
  });

export const useWorkspaceStats = (enabled = true) =>
  useQuery({
    queryKey: workspaceKeys.stats,
    queryFn: ({ signal }) => fetchCloudWorkspaceStats(signal),
    enabled,
    staleTime: 0,
  });

export const useCloudAuthStatus = () =>
  useQuery({
    queryKey: workspaceKeys.auth,
    queryFn: checkAuthStatus,
    staleTime: 0,
    gcTime: 30_000,
  });

type SceneCacheUpdate = (
  scene: CloudSceneSummary,
  options: NormalizedWorkspaceSceneOptions,
) => CloudSceneSummary | null;

const updatePageItems = (
  data: WorkspaceScenePagesData | undefined,
  update: (page: WorkspaceScenePageData) => WorkspaceScenePageData,
) =>
  data
    ? {
        ...data,
        pages: data.pages.map(update),
      }
    : data;

export const updateSceneInWorkspaceCache = (
  queryClient: QueryClient,
  sceneId: string,
  update: SceneCacheUpdate,
) => {
  mapScenesInWorkspaceCache(queryClient, (scene, options) =>
    scene.id === sceneId ? update(scene, options) : scene,
  );
};

export const mapScenesInWorkspaceCache = (
  queryClient: QueryClient,
  update: SceneCacheUpdate,
) => {
  queryClient.setQueriesData<WorkspaceScenePagesData>(
    { queryKey: workspaceKeys.scenes },
    (data) =>
      updatePageItems(data, (page) => {
        let changed = false;
        const items = page.items.flatMap((scene) => {
          const next = update(scene, page.options);
          if (next !== scene) {
            changed = true;
          }
          if (!next) {
            return [];
          }
          return [next];
        });
        if (!changed) {
          return page;
        }
        return {
          ...page,
          items,
          totalCount: Math.max(
            0,
            page.totalCount - (page.items.length - items.length),
          ),
        };
      }),
  );
};

export const removeScenesFromWorkspaceCache = (
  queryClient: QueryClient,
  sceneIds: ReadonlySet<string>,
) => {
  if (!sceneIds.size) {
    return;
  }
  queryClient.setQueriesData<WorkspaceScenePagesData>(
    { queryKey: workspaceKeys.scenes },
    (data) =>
      updatePageItems(data, (page) => {
        let removed = 0;
        const items = page.items.filter((scene) => {
          if (!sceneIds.has(scene.id)) {
            return true;
          }
          removed += 1;
          return false;
        });
        if (!removed) {
          return { ...page, items };
        }
        return {
          ...page,
          items,
          totalCount: Math.max(0, page.totalCount - removed),
        };
      }),
  );
};

export const clearWorkspaceTrashCache = (queryClient: QueryClient) => {
  queryClient.setQueriesData<WorkspaceScenePagesData>(
    { queryKey: workspaceKeys.scenes },
    (data) => {
      if (!data?.pages[0]?.options.trash) {
        return data;
      }
      return {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          items: [],
          nextCursor: null,
          totalCount: 0,
        })),
      };
    },
  );
};

export const updateWorkspaceStatsCache = (
  queryClient: QueryClient,
  update: (stats: CloudWorkspaceStats) => CloudWorkspaceStats,
) => {
  queryClient.setQueryData<CloudWorkspaceStats>(workspaceKeys.stats, (stats) =>
    stats ? update(stats) : stats,
  );
};

export const updateWorkspaceFoldersCache = (
  queryClient: QueryClient,
  update: (folders: CloudFolder[]) => CloudFolder[],
) => {
  queryClient.setQueryData<CloudFolder[]>(workspaceKeys.folders, (folders) =>
    folders ? update(folders) : folders,
  );
};

export const invalidateWorkspaceScenes = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: workspaceKeys.scenes });

export const invalidateWorkspaceMetadata = (queryClient: QueryClient) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: workspaceKeys.folders }),
    queryClient.invalidateQueries({ queryKey: workspaceKeys.stats }),
  ]);

export const invalidateAllWorkspace = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
