import type {
  ExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";

import {
  CloudApiError,
  CLOUD_READ_RETRIES,
  CLOUD_TRANSFER_TIMEOUT_MS,
  assertResponse,
  fetchJson,
  fetchWithTimeout,
  getHeaders,
} from "./cloudHttp";

const MAX_CACHED_CLOUD_SCENES = 2;
const cloudSceneCache = new Map<
  string,
  { data: CloudSceneData; etag: string | null }
>();

export interface CloudSceneSummary {
  id: string;
  name: string;
  created_at: number;
  updated_at: number;
  revision: number;
  size?: number;
  element_count?: number;
  tags: string[];
  favorite: boolean;
  folder_id: string | null;
  folder_name: string | null;
  last_opened_at: number | null;
  thumbnail_file_id: string | null;
  thumbnailVersion?: number;
  deleted_at?: number | null;
}

export type CloudSceneBatchEntry = Pick<CloudSceneSummary, "id" | "revision">;
export const CLOUD_SCENE_BATCH_SIZE = 500;

export interface CloudSceneData {
  id: string;
  name: string;
  elements: readonly OrderedExcalidrawElement[];
  appState: Record<string, unknown>;
  created_at: number;
  updated_at: number;
  revision: number;
  element_count?: number;
  tags: string[];
  favorite: boolean;
  folder_id: string | null;
  last_opened_at: number | null;
  thumbnail_file_id: string | null;
}

export interface CloudFolder {
  id: string;
  name: string;
  icon:
    | "folder"
    | "book"
    | "palette"
    | "lightbulb"
    | "layers"
    | "star"
    | "image"
    | "code"
    | "bookmark"
    | "file"
    | "tag"
    | "heart"
    | "compass"
    | "briefcase";
  color: string;
  created_at: number;
  updated_at: number;
  scene_count: number;
}
export type CloudScenePage = {
  items: CloudSceneSummary[];
  nextCursor: string | null;
  totalCount: number;
};

export type CloudWorkspaceStats = {
  sceneCount: number;
  favoriteCount: number;
  trashCount: number;
  trashCutoff: number;
  trashDigest: string;
  tags: string[];
};

export async function fetchCloudWorkspaceStats(
  signal?: AbortSignal,
): Promise<CloudWorkspaceStats> {
  return fetchJson<CloudWorkspaceStats>(
    "/api/workspace/stats",
    { headers: getHeaders(), signal },
    "获取画板统计失败",
    CLOUD_READ_RETRIES,
  );
}

export type CloudScenePageOptions = {
  trash?: boolean;
  cursor?: string | null;
  limit?: number;
  query?: string;
  tag?: string;
  folderId?: string | null;
  favorite?: boolean;
  opened?: boolean;
  sort?: "updated" | "opened" | "created";
  includeTotal?: boolean;
};

export async function fetchCloudScenePage(
  options: CloudScenePageOptions = {},
  fallback = options.trash ? "获取回收站画板失败" : "获取云端画板列表失败",
  signal?: AbortSignal,
): Promise<CloudScenePage> {
  const params = new URLSearchParams({
    limit: String(Math.min(100, Math.max(1, options.limit || 100))),
  });
  if (options.cursor) {
    params.set("cursor", options.cursor);
  }
  if (options.includeTotal === false) {
    params.set("include_total", "false");
  }
  if (options.query?.trim()) {
    params.set("q", options.query.trim());
  }
  if (options.tag) {
    params.set("tag", options.tag);
  }
  if (options.opened) {
    params.set("opened", "true");
  }
  if (options.folderId) {
    params.set("folder_id", options.folderId);
  }
  if (options.favorite) {
    params.set("favorite", "true");
  }
  if (options.sort && options.sort !== "updated") {
    params.set("sort", options.sort);
  }
  const page = await fetchJson<
    Omit<CloudScenePage, "totalCount"> & { totalCount: number | null }
  >(
    `${options.trash ? "/api/scenes/trash" : "/api/scenes"}?${params.toString()}`,
    { headers: getHeaders(), signal },
    fallback,
    CLOUD_READ_RETRIES,
  );
  // A refresh reuses its first page's count when subsequent pages omit it.
  return { ...page, totalCount: page.totalCount ?? 0 };
}

export async function fetchCloudScene(
  id: string,
  options: { forceRefresh?: boolean } = {},
): Promise<CloudSceneData> {
  if (options.forceRefresh) {
    cloudSceneCache.delete(id);
  }
  const cached = cloudSceneCache.get(id);
  const headers = cached?.etag
    ? getHeaders({ "If-None-Match": cached.etag })
    : getHeaders();
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetchWithTimeout(
        `/api/scenes/${encodeURIComponent(id)}`,
        { headers },
        "获取云端画板失败",
        // A board body can be several megabytes; the default deadline is tuned
        // for small JSON calls and would abort a slow but healthy download.
        CLOUD_TRANSFER_TIMEOUT_MS,
      );
      if (res.status === 304 && cached) {
        cloudSceneCache.delete(id);
        cloudSceneCache.set(id, cached);
        return cached.data;
      }
      await assertResponse(res, "获取云端画板失败");
      const data = (await res.json()) as CloudSceneData;
      const etag = res.headers.get("etag");
      cloudSceneCache.delete(id);
      cloudSceneCache.set(id, { data, etag });
      while (cloudSceneCache.size > MAX_CACHED_CLOUD_SCENES) {
        const oldestId = cloudSceneCache.keys().next().value;
        if (oldestId === undefined) {
          break;
        }
        cloudSceneCache.delete(oldestId);
      }
      return data;
    } catch (error) {
      const canRetry =
        error instanceof CloudApiError &&
        (error.status === 0 || error.status >= 500) &&
        attempt < CLOUD_READ_RETRIES;
      if (!canRetry) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
    }
  }
}

export async function fetchCloudSceneSummary(
  id: string,
): Promise<CloudSceneSummary> {
  return fetchJson(
    `/api/scenes/${encodeURIComponent(id)}/summary`,
    { headers: getHeaders() },
    "获取云端画板摘要失败",
    CLOUD_READ_RETRIES,
  );
}

export async function createCloudScene(data: {
  id?: string;
  idempotencyKey?: string;
  name?: string;
  elements?: readonly ExcalidrawElement[];
  appState?: Record<string, unknown>;
  tags?: string[];
  favorite?: boolean;
  folder_id?: string | null;
}): Promise<CloudSceneSummary> {
  return fetchJson(
    "/api/scenes",
    {
      method: "POST",
      headers: getHeaders(),
      body: JSON.stringify(data),
    },
    "创建云端画板失败",
  );
}

export async function updateCloudSceneMetadata(
  id: string,
  data: {
    name?: string;
    tags?: string[];
    favorite?: boolean;
    folder_id?: string | null;
    baseRevision?: number;
  },
): Promise<CloudSceneSummary> {
  return fetchJson(
    `/api/scenes/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: getHeaders(),
      body: JSON.stringify(data),
    },
    "更新画板信息失败",
  );
}

export async function markCloudSceneOpened(id: string): Promise<{
  success: boolean;
  id: string;
  lastOpenedAt: number;
}> {
  return fetchJson(
    `/api/scenes/${encodeURIComponent(id)}/open`,
    {
      method: "POST",
      headers: getHeaders(),
    },
    "更新最近打开时间失败",
  );
}

export async function saveCloudSceneThumbnail(
  id: string,
  blob: Blob | null,
  thumbnailVersion?: number,
  expectedRevision?: number,
  force = false,
): Promise<{
  success: boolean;
  id: string;
  thumbnail_file_id: string | null;
  stale?: boolean;
}> {
  const headers: Record<string, string> = {};
  if (Number.isFinite(thumbnailVersion)) {
    headers["X-Thumbnail-Version"] = String(thumbnailVersion);
  }
  const params = new URLSearchParams();
  if (expectedRevision !== undefined) {
    params.set("revision", String(expectedRevision));
  }
  if (force) {
    params.set("force", "true");
  }
  const query = params.toString();
  const url = `/api/scenes/${encodeURIComponent(id)}/thumbnail${query ? `?${query}` : ""}`;

  if (blob === null) {
    const res = await fetchWithTimeout(
      url,
      {
        method: "DELETE",
        headers,
      },
      "清除画板缩略图失败",
    );
    await assertResponse(res, "清除画板缩略图失败");
    return (await res.json()) as {
      success: boolean;
      id: string;
      thumbnail_file_id: null;
      stale?: boolean;
    };
  }

  headers["Content-Type"] = blob.type || "image/jpeg";
  const res = await fetchWithTimeout(
    url,
    {
      method: "PUT",
      headers,
      body: blob,
    },
    "保存画板缩略图失败",
  );
  await assertResponse(res, "保存画板缩略图失败");
  return (await res.json()) as {
    success: boolean;
    id: string;
    thumbnail_file_id: string;
    stale?: boolean;
  };
}

export async function fetchCloudFolders(
  signal?: AbortSignal,
): Promise<CloudFolder[]> {
  return fetchJson(
    "/api/folders",
    { headers: getHeaders(), signal },
    "获取文件夹列表失败",
    CLOUD_READ_RETRIES,
  );
}

export async function createCloudFolder(
  name: string,
  appearance: Pick<CloudFolder, "icon" | "color">,
): Promise<CloudFolder> {
  return fetchJson(
    "/api/folders",
    {
      method: "POST",
      headers: getHeaders(),
      body: JSON.stringify({ name, ...appearance }),
    },
    "创建文件夹失败",
  );
}

export async function renameCloudFolder(
  id: string,
  name: string,
  appearance: Pick<CloudFolder, "icon" | "color">,
): Promise<CloudFolder> {
  return fetchJson(
    `/api/folders/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: getHeaders(),
      body: JSON.stringify({ name, ...appearance }),
    },
    "重命名文件夹失败",
  );
}

export async function deleteCloudFolder(id: string): Promise<boolean> {
  const result = await fetchJson<{ success: boolean }>(
    `/api/folders/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
      headers: getHeaders(),
    },
    "删除文件夹失败",
  );
  return result.success;
}

export async function saveCloudScene(
  id: string,
  data: {
    name?: string;
    elements?: readonly ExcalidrawElement[];
    appState?: Record<string, unknown>;
    baseRevision?: number;
  },
): Promise<{
  success: boolean;
  id: string;
  updated_at: number;
  revision: number;
  metadataChanged?: boolean;
}> {
  return fetchJson(
    `/api/scenes/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      headers: getHeaders(),
      body: JSON.stringify(data),
    },
    "保存云端画板失败",
  );
}

export async function renameCloudScene(
  id: string,
  name: string,
  baseRevision?: number,
): Promise<{
  success: boolean;
  id: string;
  updated_at: number;
  revision: number;
}> {
  return fetchJson(
    `/api/scenes/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: getHeaders(),
      body: JSON.stringify({ name, baseRevision }),
    },
    "重命名云端画板失败",
  );
}

export async function restoreCloudScene(id: string): Promise<boolean> {
  const result = await fetchJson<{
    success: boolean;
    id: string;
    restored: boolean;
  }>(
    `/api/scenes/${encodeURIComponent(id)}/restore`,
    {
      method: "POST",
      headers: getHeaders(),
    },
    "还原画板失败",
  );
  return result.success;
}

export async function deleteCloudScene(
  id: string,
  permanent = false,
  revision?: number,
): Promise<boolean> {
  if (permanent && revision === undefined) {
    throw new Error("彻底删除画板需要修订号");
  }
  const query = permanent ? `?permanent=true&revision=${revision}` : "";
  const result = await fetchJson<{ success: boolean }>(
    `/api/scenes/${encodeURIComponent(id)}${query}`,
    {
      method: "DELETE",
      headers: getHeaders(),
    },
    permanent ? "彻底删除画板失败" : "删除画板失败",
  );
  return result.success;
}

export async function trashCloudScenes(
  scenes: CloudSceneBatchEntry[],
): Promise<string[]> {
  const result = await fetchJson<{ success: boolean; ids: string[] }>(
    "/api/scenes/batch",
    {
      method: "PATCH",
      headers: getHeaders(),
      body: JSON.stringify({ scenes }),
    },
    "批量移至回收站失败",
  );
  return result.ids;
}

export async function restoreCloudScenes(
  scenes: CloudSceneBatchEntry[],
): Promise<string[]> {
  const result = await fetchJson<{ success: boolean; ids: string[] }>(
    "/api/scenes/batch",
    {
      method: "PATCH",
      headers: getHeaders(),
      body: JSON.stringify({ scenes, deleted: false }),
    },
    "批量还原画板失败",
  );
  return result.ids;
}

export async function permanentlyDeleteCloudScenes(
  scenes: CloudSceneBatchEntry[],
): Promise<string[]> {
  const result = await fetchJson<{ success: boolean; ids: string[] }>(
    "/api/scenes/batch",
    {
      method: "DELETE",
      headers: getHeaders(),
      body: JSON.stringify({ scenes }),
    },
    "批量彻底删除画板失败",
  );
  return result.ids;
}

export async function clearCloudTrash(
  trashCutoff: number,
  expectedCount: number,
  digest: string,
): Promise<{
  success: boolean;
  deletedCount: number;
}> {
  const params = new URLSearchParams({
    before: String(trashCutoff),
    expectedCount: String(expectedCount),
    digest,
  });
  return fetchJson<{ success: boolean; deletedCount: number }>(
    `/api/scenes/trash?${params}`,
    {
      method: "DELETE",
      headers: getHeaders(),
    },
    "清空回收站失败",
  );
}

export const clearCloudSceneCache = () => {
  cloudSceneCache.clear();
};
