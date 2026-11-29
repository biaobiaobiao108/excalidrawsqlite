import type { BinaryFileData, BinaryFiles } from "@excalidraw/excalidraw/types";
import type { FileId } from "@excalidraw/element/types";
import { getDeviceMemoryTier } from "@excalidraw/common";

const CLOUD_API_TIMEOUT_MS = 10_000;
// Deadlines for responses whose body can be megabytes (a whole board, an
// image). The default 10s is tuned for small JSON calls and would abort a slow
// but healthy transfer.
const CLOUD_TRANSFER_TIMEOUT_MS = 60_000;
// Full backups include disk snapshots and every attachment. Allow slow exports
// a bounded 30-minute window, including response body transfer.
const CLOUD_BACKUP_TIMEOUT_MS = 30 * 60_000;
const CLOUD_READ_RETRIES = 2;

const uploadedCloudFileHashes = new WeakMap<object, string>();
const uploadedCloudFileDataUrls = new WeakMap<object, string>();
const cloudFileEtags = new Map<string, string>();
// Bind validators to the bytes actually held by an editor, not just the file
// ID: another tab may already have uploaded different bytes under that ID.
const downloadedCloudFileEtags = new WeakMap<
  BinaryFileData,
  { dataURL: string; etag: string }
>();
const MAX_CLOUD_FILE_METADATA = 512;
const MAX_CACHED_CLOUD_SCENES = 2;
const cloudSceneCache = new Map<
  string,
  { data: CloudSceneData; etag: string | null }
>();

const getCloudFileConcurrency = (estimatedBytes = 0) => {
  const deviceMemory =
    typeof navigator === "undefined"
      ? undefined
      : (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const deviceConcurrency =
    getDeviceMemoryTier(deviceMemory, userAgent) === "standard" ? 4 : 2;
  if (estimatedBytes >= 32 * 1024 * 1024) {
    return 1;
  }
  if (estimatedBytes >= 8 * 1024 * 1024) {
    return Math.min(2, deviceConcurrency);
  }
  return deviceConcurrency;
};

type CloudFileDownloadWaiter = {
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};

const cloudFileDownloadWaiters: CloudFileDownloadWaiter[] = [];
let activeCloudFileDownloads = 0;

const createAbortError = () =>
  new DOMException("The operation was aborted", "AbortError");

const drainCloudFileDownloadWaiters = () => {
  while (
    activeCloudFileDownloads < getCloudFileConcurrency() &&
    cloudFileDownloadWaiters.length
  ) {
    const waiter = cloudFileDownloadWaiters.shift()!;
    waiter.signal?.removeEventListener("abort", waiter.onAbort!);
    if (waiter.signal?.aborted) {
      waiter.reject(createAbortError());
      continue;
    }
    activeCloudFileDownloads++;
    let released = false;
    waiter.resolve(() => {
      if (released) {
        return;
      }
      released = true;
      activeCloudFileDownloads--;
      drainCloudFileDownloadWaiters();
    });
  }
};

const acquireCloudFileDownloadSlot = (signal?: AbortSignal) =>
  new Promise<() => void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const waiter: CloudFileDownloadWaiter = { resolve, reject, signal };
    waiter.onAbort = () => {
      const index = cloudFileDownloadWaiters.indexOf(waiter);
      if (index >= 0) {
        cloudFileDownloadWaiters.splice(index, 1);
      }
      signal?.removeEventListener("abort", waiter.onAbort!);
      reject(createAbortError());
      drainCloudFileDownloadWaiters();
    };
    signal?.addEventListener("abort", waiter.onAbort, { once: true });
    cloudFileDownloadWaiters.push(waiter);
    drainCloudFileDownloadWaiters();
  });

const withCloudFileDownloadSlot = async <T>(
  signal: AbortSignal,
  operation: () => Promise<T>,
) => {
  const release = await acquireCloudFileDownloadSlot(signal);
  try {
    if (signal.aborted) {
      throw createAbortError();
    }
    return await operation();
  } finally {
    release();
  }
};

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
  elements: readonly any[];
  appState: Record<string, any>;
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

export class CloudApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
  ) {
    super(message);
    this.name = "CloudApiError";
  }
}

const getHeaders = (extraHeaders: Record<string, string> = {}) => ({
  "Content-Type": "application/json",
  ...extraHeaders,
});

export const fetchWithTimeout = async (
  input: RequestInfo | URL,
  init: RequestInit,
  fallback: string,
  timeoutMs = CLOUD_API_TIMEOUT_MS,
) => {
  const controller = new AbortController();
  const callerSignal = init.signal;
  const abortFromCaller = () => controller.abort();
  if (callerSignal?.aborted) {
    controller.abort();
  } else {
    callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
  }
  let timedOut = false;
  let responseBody: ReadableStream<Uint8Array> | null = null;
  let rejectTimeout!: (reason: CloudApiError) => void;
  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });
  void timeoutPromise.catch(() => {});
  const clearTimeoutIfNeeded = () => {
    clearTimeout(timeout);
    callerSignal?.removeEventListener("abort", abortFromCaller);
  };
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
    void responseBody?.cancel().catch(() => {});
    clearTimeoutIfNeeded();
    rejectTimeout(
      new CloudApiError(`${fallback}（请求超时）`, 0, "NETWORK_TIMEOUT"),
    );
  }, timeoutMs);
  try {
    const response = await Promise.race([
      fetch(input, {
        // Cloud API calls may pass through a same-origin reverse proxy or a
        // separately hosted development server. Include the session cookie in
        // both cases, while the server still controls cross-origin access.
        credentials: "include",
        cache: "no-store",
        ...init,
        signal: controller.signal,
      }),
      timeoutPromise,
    ]);
    responseBody = response.body;
    if (!response.body || response.status === 204 || response.status === 304) {
      clearTimeoutIfNeeded();
    }
    return new Proxy(response, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (
          ["arrayBuffer", "blob", "formData", "json", "text"].includes(
            String(property),
          ) &&
          typeof value === "function"
        ) {
          return async (...args: unknown[]) => {
            try {
              return await Promise.race([
                value.apply(target, args),
                timeoutPromise,
              ]);
            } catch (error: any) {
              if (callerSignal?.aborted) {
                throw createAbortError();
              }
              if (
                error instanceof CloudApiError &&
                error.code === "NETWORK_TIMEOUT"
              ) {
                throw error;
              }
              if (timedOut || error?.name === "AbortError") {
                throw new CloudApiError(
                  `${fallback}（请求超时）`,
                  0,
                  "NETWORK_TIMEOUT",
                );
              }
              throw error;
            } finally {
              clearTimeoutIfNeeded();
            }
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  } catch (error: any) {
    clearTimeoutIfNeeded();
    if (callerSignal?.aborted) {
      throw createAbortError();
    }
    if (error instanceof CloudApiError && error.code === "NETWORK_TIMEOUT") {
      throw error;
    }
    if (timedOut || error?.name === "AbortError") {
      throw new CloudApiError(`${fallback}（请求超时）`, 0, "NETWORK_TIMEOUT");
    }
    throw new CloudApiError(fallback, 0, "NETWORK_ERROR");
  }
};

const parseError = async (res: Response, fallback: string) => {
  try {
    const body = (await res.json()) as { error?: string; code?: string };
    return new CloudApiError(
      body.error || fallback,
      res.status,
      body.code || "HTTP_ERROR",
    );
  } catch (error) {
    if (error instanceof CloudApiError && error.code === "NETWORK_TIMEOUT") {
      return error;
    }
    return new CloudApiError(fallback, res.status, "HTTP_ERROR");
  }
};

const assertResponse = async (res: Response, fallback: string) => {
  if (!res.ok) {
    throw await parseError(res, fallback);
  }
};

const fetchJson = async <T>(
  input: RequestInfo | URL,
  init: RequestInit,
  fallback: string,
  retries = 0,
) => {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetchWithTimeout(input, init, fallback);
      await assertResponse(res, fallback);
      return (await res.json()) as T;
    } catch (error) {
      const canRetry =
        error instanceof CloudApiError &&
        (error.status === 0 || error.status >= 500) &&
        attempt < retries;
      if (!canRetry) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
    }
  }
};

const dataUrlToBlob = (dataURL: string, mimeType: string) => {
  const commaIndex = dataURL.indexOf(",");
  if (!dataURL.startsWith("data:") || commaIndex < 0) {
    throw new CloudApiError("图片数据格式无效", 0, "INVALID_FILE_DATA");
  }
  const encoded = dataURL.slice(commaIndex + 1);
  const typedArrayFromBase64 = (
    Uint8Array as typeof Uint8Array & {
      fromBase64?: (value: string) => Uint8Array;
    }
  ).fromBase64;
  const bytes = typedArrayFromBase64
    ? typedArrayFromBase64(encoded)
    : (() => {
        const binary = atob(encoded);
        const fallbackBytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index++) {
          fallbackBytes[index] = binary.charCodeAt(index);
        }
        return fallbackBytes;
      })();
  return new Blob([bytes], { type: mimeType });
};

const sha256Hex = async (blob: Blob): Promise<string | null> => {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    return null;
  }
  try {
    const digest = await subtle.digest("SHA-256", await blob.arrayBuffer());
    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    // The digest is only an upload de-duplication optimization. In insecure
    // contexts WebCrypto may be unavailable, but the file upload can proceed.
    return null;
  }
};

const rememberCloudFileHash = (file: object, hash: string) => {
  uploadedCloudFileHashes.set(file, hash);
};

const rememberCloudFileEtag = (id: string, etag: string) => {
  cloudFileEtags.delete(id);
  cloudFileEtags.set(id, etag);
  while (cloudFileEtags.size > MAX_CLOUD_FILE_METADATA) {
    const oldestId = cloudFileEtags.keys().next().value;
    if (oldestId === undefined) {
      break;
    }
    cloudFileEtags.delete(oldestId);
  }
};

const blobToDataURL = (blob: Blob, signal?: AbortSignal) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const cleanup = () => signal?.removeEventListener("abort", abortReader);
    const abortReader = () => {
      if (reader.readyState === FileReader.LOADING) {
        reader.abort();
      } else {
        cleanup();
        reject(createAbortError());
      }
    };
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    signal?.addEventListener("abort", abortReader, { once: true });
    reader.onload = () => {
      cleanup();
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new CloudApiError("图片数据格式无效", 0, "INVALID_FILE_DATA"));
      }
    };
    reader.onerror = () => {
      cleanup();
      reject(new CloudApiError("图片数据读取失败", 0, "INVALID_FILE_DATA"));
    };
    reader.onabort = () => {
      cleanup();
      reject(createAbortError());
    };
    try {
      reader.readAsDataURL(blob);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });

const runWithConcurrency = async <T>(
  items: readonly T[],
  worker: (item: T) => Promise<void>,
  concurrency = 4,
) => {
  let nextIndex = 0;
  const run = async () => {
    while (nextIndex < items.length) {
      const item = items[nextIndex++];
      await worker(item);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, run),
  );
};

export async function checkAuthStatus(): Promise<{
  authRequired: boolean;
  authenticated: boolean;
}> {
  return fetchJson(
    "/api/auth/status",
    { headers: getHeaders() },
    "无法检查访问授权状态",
    CLOUD_READ_RETRIES,
  );
}

export async function verifyAuthPassword(password: string): Promise<boolean> {
  try {
    const res = await fetchWithTimeout(
      "/api/auth/verify",
      {
        method: "POST",
        headers: getHeaders(),
        body: JSON.stringify({ password }),
      },
      "认证服务不可用",
    );
    if (res.status === 401) {
      return false;
    }
    await assertResponse(res, "认证失败");
    await res.json();
    return true;
  } catch (error) {
    if (error instanceof CloudApiError && error.status === 401) {
      return false;
    }
    throw error;
  }
}

const cloudLogoutListeners = new Set<() => void>();

export function onCloudLogout(listener: () => void): () => void {
  cloudLogoutListeners.add(listener);
  return () => {
    cloudLogoutListeners.delete(listener);
  };
}

export async function logoutCloudSession(): Promise<void> {
  const res = await fetchWithTimeout(
    "/api/auth/logout",
    {
      method: "POST",
      headers: getHeaders(),
    },
    "退出授权失败",
  );
  await assertResponse(res, "退出授权失败");
  cloudSceneCache.clear();
  cloudFileEtags.clear();
  for (const listener of cloudLogoutListeners) {
    listener();
  }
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
  elements?: readonly any[];
  appState?: any;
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
  const url = `/api/scenes/${encodeURIComponent(id)}/thumbnail${expectedRevision === undefined ? "" : `?revision=${expectedRevision}`}`;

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
    elements?: readonly any[];
    appState?: any;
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
): Promise<{
  success: boolean;
  deletedCount: number;
}> {
  const params = new URLSearchParams({
    before: String(trashCutoff),
    expectedCount: String(expectedCount),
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

export async function saveFilesToCloud(
  files: BinaryFiles,
  options: { forceUpload?: boolean; preserveExisting?: boolean } = {},
): Promise<Map<FileId, FileId> | void> {
  const replacements = new Map<FileId, FileId>();
  const entries = Object.values(files || {});
  const estimatedBytes = entries.reduce(
    (total, file) => total + Math.ceil(file.dataURL.length * 0.75),
    0,
  );
  await runWithConcurrency(
    entries,
    async (file) => {
      const blob = dataUrlToBlob(file.dataURL, file.mimeType);
      const digest = await sha256Hex(blob);
      if (
        !options.forceUpload &&
        ((digest && uploadedCloudFileHashes.get(file) === digest) ||
          (!digest && uploadedCloudFileDataUrls.get(file) === file.dataURL))
      ) {
        return;
      }
      const knownEtag = cloudFileEtags.get(file.id);
      if (!options.forceUpload && digest && knownEtag === `"${digest}"`) {
        rememberCloudFileHash(file, digest);
        uploadedCloudFileDataUrls.set(file, file.dataURL);
        return;
      }
      const res = await fetchWithTimeout(
        `/api/files/${encodeURIComponent(file.id)}`,
        {
          method: "PUT",
          headers: {
            Accept: "application/json",
            "Content-Type": file.mimeType,
            ...(options.preserveExisting
              ? { "X-Preserve-File-Id": "true" }
              : {}),
          },
          body: blob,
        },
        "保存云端图片失败",
      );
      await assertResponse(res, "保存云端图片失败");
      // The acknowledgement is tiny, but leaving it unread keeps the request
      // timeout armed for the whole window and holds the keep-alive connection.
      const storedId = options.preserveExisting
        ? ((await res.json()) as { file: { id: FileId } }).file.id
        : (await res.arrayBuffer(), file.id);
      if (storedId !== file.id) replacements.set(file.id, storedId);
      const etag = res.headers.get("etag");
      if (etag) {
        rememberCloudFileEtag(storedId, etag);
        if (storedId === file.id) {
          downloadedCloudFileEtags.set(file, {
            dataURL: file.dataURL,
            etag,
          });
        }
      }
      if (storedId === file.id) {
        if (digest) rememberCloudFileHash(file, digest);
        uploadedCloudFileDataUrls.set(file, file.dataURL);
      }
    },
    getCloudFileConcurrency(estimatedBytes),
  );
  if (replacements.size) return replacements;
}

export async function fetchCloudFiles(
  fileIds: readonly FileId[],
  options: { signal?: AbortSignal; existingFiles?: BinaryFiles } = {},
): Promise<{
  loadedFiles: BinaryFileData[];
  erroredFiles: Map<FileId, true>;
}> {
  const uniqueIds = [...new Set(fileIds)];
  const loadedFiles: BinaryFileData[] = [];
  const erroredFiles = new Map<FileId, true>();
  const controller = new AbortController();
  const callerSignal = options.signal;
  let unauthorizedError: CloudApiError | null = null;
  const abortFromCaller = () => controller.abort();
  if (callerSignal?.aborted) {
    controller.abort();
  } else {
    callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
  }
  try {
    await runWithConcurrency(
      uniqueIds,
      async (id) => {
        try {
          await withCloudFileDownloadSlot(controller.signal, async () => {
            const existing = options.existingFiles?.[id];
            const validator =
              existing && downloadedCloudFileEtags.get(existing);
            const etag =
              validator?.dataURL === existing?.dataURL
                ? validator?.etag
                : undefined;
            const res = await fetchWithTimeout(
              `/api/files/${encodeURIComponent(id)}`,
              {
                headers: {
                  Accept: "application/octet-stream",
                  ...(etag ? { "If-None-Match": etag } : {}),
                },
                signal: controller.signal,
              },
              "加载云端图片失败",
              CLOUD_TRANSFER_TIMEOUT_MS,
            );
            if (res.status === 304 && existing && etag) {
              await res.arrayBuffer();
              loadedFiles.push(existing);
              return;
            }
            await assertResponse(res, "加载云端图片失败");
            const contentType =
              res.headers.get("content-type")?.split(";")[0].trim() ||
              "application/octet-stream";
            const dataURL = await blobToDataURL(
              await res.blob(),
              controller.signal,
            );
            const responseEtag = res.headers.get("etag");
            if (responseEtag) {
              rememberCloudFileEtag(id, responseEtag);
            }
            const file: BinaryFileData = {
              id,
              mimeType: contentType as BinaryFileData["mimeType"],
              dataURL: dataURL as BinaryFileData["dataURL"],
              created:
                Number(res.headers.get("X-File-Created-At")) || Date.now(),
            };
            if (responseEtag) {
              downloadedCloudFileEtags.set(file, {
                dataURL,
                etag: responseEtag,
              });
            }
            loadedFiles.push(file);
          });
        } catch (error) {
          if (
            !callerSignal?.aborted &&
            error instanceof CloudApiError &&
            error.status === 401
          ) {
            unauthorizedError = error;
            controller.abort();
            throw error;
          }
          if (controller.signal.aborted) {
            throw createAbortError();
          }
          erroredFiles.set(id, true);
        }
      },
      getCloudFileConcurrency(),
    );
    return { loadedFiles, erroredFiles };
  } catch (error) {
    throw unauthorizedError || error;
  } finally {
    callerSignal?.removeEventListener("abort", abortFromCaller);
  }
}

export async function downloadCloudBackup(): Promise<Blob> {
  const res = await fetchWithTimeout(
    "/api/backup/snapshot",
    { headers: { Accept: "application/x-sqlite3" } },
    "下载云端数据库备份失败",
    CLOUD_BACKUP_TIMEOUT_MS,
  );
  await assertResponse(res, "下载云端数据库备份失败");
  return res.blob();
}

export async function downloadCloudFullBackup(): Promise<Blob> {
  const res = await fetchWithTimeout(
    "/api/backup/full",
    { headers: { Accept: "application/x-tar" } },
    "下载云端完整备份失败",
    CLOUD_BACKUP_TIMEOUT_MS,
  );
  await assertResponse(res, "下载云端完整备份失败");
  return res.blob();
}
