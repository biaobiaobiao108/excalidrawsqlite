import type { BinaryFileData, BinaryFiles } from "@excalidraw/excalidraw/types";
import type { FileId } from "@excalidraw/element/types";
import { getDeviceMemoryTier } from "@excalidraw/common";

import {
  CloudApiError,
  CLOUD_TRANSFER_TIMEOUT_MS,
  assertResponse,
  createAbortError,
  fetchWithTimeout,
} from "./cloudHttp";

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

export const clearCloudFileCache = () => {
  cloudFileEtags.clear();
};
