import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { Database } from "bun:sqlite";

import { fileExists, getFilePath, withStorageMutationLock } from "./files";
import { BACKUP_STAGING_DIR_PREFIX } from "./config";
import { randomHex } from "./crypto";
import { errorCode, HttpError } from "./errors";

import type { ServerRuntime } from "./types";

const activeBackups = new WeakSet<ServerRuntime>();
const TAR_BLOCK_SIZE = 512;
const textEncoder = new TextEncoder();
export const BACKUP_PREPARATION_TIMEOUT_MS = 5 * 60_000;
const backupSnapshotWorkerUrl = new URL(
  import.meta.url.endsWith(".ts")
    ? "./backup-snapshot-worker.ts"
    : "./backup-snapshot-worker.js",
  import.meta.url,
);

const writeAscii = (
  target: Uint8Array,
  offset: number,
  length: number,
  value: string,
) => {
  const bytes = textEncoder.encode(value);
  target.set(bytes.subarray(0, length), offset);
};

const writeOctal = (
  target: Uint8Array,
  offset: number,
  length: number,
  value: number,
) => {
  const encoded = Math.max(0, Math.floor(value)).toString(8);
  writeAscii(target, offset, length, encoded.padStart(length - 1, "0"));
  target[offset + length - 1] = 0;
};

const createTarHeader = (name: string, size: number, type: "file" | "pax") => {
  const header = new Uint8Array(TAR_BLOCK_SIZE);
  writeAscii(header, 0, 100, name);
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, Math.floor(Date.now() / 1000));
  header.fill(0x20, 148, 156);
  header[156] = type === "pax" ? 0x78 : 0x30;
  writeAscii(header, 257, 6, "ustar\0");
  writeAscii(header, 263, 2, "00");
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  writeAscii(header, 148, 6, checksum.toString(8).padStart(6, "0"));
  header[154] = 0;
  header[155] = 0x20;
  return header;
};

const MAX_TAR_OCTAL_SIZE = 0o77777777777;

const paxRecord = (key: "path" | "size", value: string) => {
  const body = `${key}=${value}\n`;
  const bodyByteLength = textEncoder.encode(body).byteLength;
  let recordLength = bodyByteLength + 2;
  while (String(recordLength).length + bodyByteLength + 1 !== recordLength) {
    recordLength = String(recordLength).length + bodyByteLength + 1;
  }
  return `${recordLength} ${body}`;
};

const paxData = (name: string, size: number) => {
  const pathRecord = name.length > 100 ? paxRecord("path", name) : "";
  const sizeRecord =
    size > MAX_TAR_OCTAL_SIZE ? paxRecord("size", String(size)) : "";
  return pathRecord || sizeRecord
    ? textEncoder.encode(pathRecord + sizeRecord)
    : null;
};

export const createTarFileHeader = (name: string, size: number) => {
  const pax = paxData(name, size);
  // PAX overrides the fixed header's 11 octal digits for large files.
  const header = createTarHeader(
    name.slice(-100),
    size > MAX_TAR_OCTAL_SIZE ? 0 : size,
    "file",
  );
  if (!pax) return header;
  const result = new Uint8Array(
    2 * TAR_BLOCK_SIZE + paddedTarSize(pax.byteLength),
  );
  result.set(createTarHeader("PaxHeader", pax.byteLength, "pax"));
  result.set(pax, TAR_BLOCK_SIZE);
  result.set(header, result.byteLength - TAR_BLOCK_SIZE);
  return result;
};

const paddedTarSize = (size: number) =>
  Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;

const tarEntrySize = (name: string, size: number) => {
  const paxSize = paxData(name, size)?.byteLength ?? 0;
  return (
    TAR_BLOCK_SIZE +
    (paxSize ? TAR_BLOCK_SIZE + paddedTarSize(paxSize) : 0) +
    paddedTarSize(size)
  );
};

type BackupFileRow = {
  id: string;
  storage_path: string | null;
  mime_type: string;
  byte_size: number;
  sha256: string;
  created_at: number;
  updated_at: number;
};

const BACKUP_FILES_QUERY = `SELECT id, storage_path, mime_type, byte_size, sha256,
  created_at, updated_at FROM files ORDER BY id`;

const serializeManifestFile = (row: BackupFileRow) => {
  const { id, storage_path, ...metadata } = row;
  return JSON.stringify({
    id,
    path: storage_path ? `files/${id}` : null,
    ...metadata,
  });
};

const manifestPrefix = (createdAt: string) =>
  `{"format":"excalidraw-full-backup","version":1,"createdAt":${JSON.stringify(createdAt)},"database":"excalidraw.db","filesDirectory":"files","files":[`;

const manifestSuffix = "]}";

const writeTarManifest = async (
  writer: ReturnType<ReturnType<typeof Bun.file>["writer"]>,
  query: ReturnType<Database["query"]>,
  prefix: string,
  expectedSize: number,
  signal?: AbortSignal,
) => {
  await writer.write(createTarFileHeader("manifest.json", expectedSize));
  let written = 0;
  const writeText = async (value: string) => {
    signal?.throwIfAborted();
    const bytes = textEncoder.encode(value);
    written += bytes.byteLength;
    if (written > expectedSize) {
      throw new Error("备份清单大小在写入期间发生变化");
    }
    await writer.write(bytes);
  };
  await writeText(prefix);
  let first = true;
  for (const row of query.iterate() as Iterable<BackupFileRow>) {
    await writeText(`${first ? "" : ","}${serializeManifestFile(row)}`);
    first = false;
  }
  await writeText(manifestSuffix);
  if (written !== expectedSize) {
    throw new Error("备份清单大小在写入期间发生变化");
  }
  await writePadding(writer, written);
};

const ensureBackupWithinLimit = (size: number, maxBytes: number) => {
  if (!Number.isSafeInteger(size) || size > maxBytes) {
    throw new HttpError(413, "BACKUP_TOO_LARGE", "备份内容超过大小限制");
  }
};

const writePadding = async (
  writer: ReturnType<ReturnType<typeof Bun.file>["writer"]>,
  size: number,
) => {
  const padding = (TAR_BLOCK_SIZE - (size % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;
  if (padding) {
    await writer.write(new Uint8Array(padding));
  }
};

const writeTarFile = async (
  writer: ReturnType<ReturnType<typeof Bun.file>["writer"]>,
  name: string,
  filePath: string,
  size: number,
  signal?: AbortSignal,
  expectedHash?: string,
) => {
  signal?.throwIfAborted();
  await writer.write(createTarFileHeader(name, size));
  const reader = Bun.file(filePath).stream().getReader();
  const hasher =
    expectedHash === undefined ? null : new Bun.CryptoHasher("sha256");
  let written = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const result = await reader.read();
      if (result.done) {
        break;
      }
      written += result.value.byteLength;
      if (written > size) {
        throw new Error(`备份文件大小在读取期间发生变化：${name}`);
      }
      hasher?.update(result.value);
      await writer.write(result.value);
    }
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (written !== size) {
    throw new Error(`备份文件大小在读取期间发生变化：${name}`);
  }
  if (hasher && hasher.digest("hex") !== expectedHash) {
    throw new HttpError(
      500,
      "BACKUP_ATTACHMENT_MISMATCH",
      `备份附件校验失败：${name}`,
    );
  }
  await writePadding(writer, size);
};

export const acquireBackupLock = (runtime: ServerRuntime) => {
  if (activeBackups.has(runtime)) {
    throw new HttpError(429, "BACKUP_BUSY", "已有备份任务正在进行，请稍后重试");
  }
  activeBackups.add(runtime);
  let released = false;
  return () => {
    if (!released) {
      released = true;
      activeBackups.delete(runtime);
    }
  };
};

export const withBackupLock = async <T>(
  runtime: ServerRuntime,
  task: () => Promise<T>,
) => {
  const release = acquireBackupLock(runtime);
  try {
    return await task();
  } finally {
    release();
  }
};

const registerBackupArtifact = (runtime: ServerRuntime, filePath: string) => {
  const resolved = path.resolve(filePath);
  runtime.activeBackupArtifacts.add(resolved);
  return () => runtime.activeBackupArtifacts.delete(resolved);
};

/**
 * Freeze the attachments referenced by the database snapshot before the
 * archive is written.
 *
 * Hard links make the bytes immutable from the archive writer's point of view:
 * uploading a replacement attachment renames a new inode over the original
 * path, and garbage collection only unlinks it, so the link keeps pointing at
 * the version the snapshot describes. Linking is O(number of files) instead of
 * O(bytes), which lets `createFullBackup` release the storage mutation lock
 * before streaming the archive.
 */
const stageAttachments = async (
  runtime: ServerRuntime,
  stageDir: string,
  filesQuery: ReturnType<Database["query"]>,
  signal?: AbortSignal,
) => {
  await fs.promises.mkdir(stageDir, { recursive: true });
  let batch: Promise<void>[] = [];
  const finishBatch = async () => {
    const results = await Promise.allSettled(batch);
    batch = [];
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  };
  try {
    for (const row of filesQuery.iterate() as Iterable<BackupFileRow>) {
      signal?.throwIfAborted();
      if (!row.storage_path) {
        continue;
      }
      batch.push(
        (async () => {
          const source = getFilePath(runtime, row.id);
          if (!(await fileExists(source))) {
            throw new Error(`附件文件缺失：${row.id}`);
          }
          if (Bun.file(source).size !== row.byte_size) {
            throw new Error(`附件大小与数据库记录不一致：${row.id}`);
          }
          const target = path.join(stageDir, row.id);
          try {
            await fs.promises.link(source, target);
          } catch (error) {
            if (errorCode(error) !== "EEXIST") {
              // Preserve a consistent snapshot on filesystems without hard links.
              await fs.promises.copyFile(source, target);
            }
          }
          const size = Bun.file(target).size;
          if (size !== row.byte_size) {
            throw new Error(`附件大小与数据库记录不一致：${row.id}`);
          }
        })(),
      );
      if (batch.length >= 8) await finishBatch();
    }
  } finally {
    // Drain all started filesystem operations before releasing the lock, even
    // if iteration or staging failed.
    await finishBatch();
  }
};

const removeBackupArtifact = async (
  runtime: ServerRuntime,
  filePath: string,
) => {
  const resolved = path.resolve(filePath);
  try {
    await fs.promises.rm(resolved, { force: true });
  } finally {
    runtime.activeBackupArtifacts.delete(resolved);
  }
};

const writeDatabaseSnapshot = async (
  dbPath: string,
  destination: string,
  maxBytes: number,
  signal: AbortSignal,
) => {
  signal.throwIfAborted();
  const worker = new Worker(backupSnapshotWorkerUrl);
  let onAbort: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      worker.once(
        "message",
        (message: {
          ok: boolean;
          code?: "BACKUP_TOO_LARGE" | "BACKUP_SNAPSHOT_FAILED";
          message?: string;
        }) => {
          if (message.ok) resolve();
          else if (message.code === "BACKUP_TOO_LARGE") {
            reject(
              new HttpError(413, "BACKUP_TOO_LARGE", "备份内容超过大小限制"),
            );
          } else {
            reject(new Error(message.message || "数据库快照 Worker 执行失败"));
          }
        },
      );
      worker.once("error", reject);
      worker.once("exit", (code) =>
        reject(new Error(`数据库快照 Worker 提前退出（${code}）`)),
      );
      worker.postMessage({ dbPath, destination, maxBytes });
    });
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    await worker.terminate();
  }
};

export const createDatabaseSnapshot = async (
  runtime: ServerRuntime,
  timestamp: string,
  signal = AbortSignal.timeout(BACKUP_PREPARATION_TIMEOUT_MS),
) => {
  const tempBackupFile = path.join(
    path.dirname(runtime.dbPath),
    `excalidraw-backup-${timestamp}-${randomHex(4)}.db`,
  );
  const tempBackupPath = `${tempBackupFile}.${randomHex(8)}.tmp`;
  const unregisterTemp = registerBackupArtifact(runtime, tempBackupPath);
  const unregisterFinal = registerBackupArtifact(runtime, tempBackupFile);
  try {
    await writeDatabaseSnapshot(
      runtime.dbPath,
      tempBackupPath,
      runtime.config.maxBackupBytes,
      signal,
    );
    signal.throwIfAborted();
    if (Bun.file(tempBackupPath).size > runtime.config.maxBackupBytes) {
      throw new HttpError(413, "BACKUP_TOO_LARGE", "备份内容超过大小限制");
    }
    await fs.promises.rename(tempBackupPath, tempBackupFile);
    unregisterTemp();
    return {
      tempBackupFile,
      cleanup: () => removeBackupArtifact(runtime, tempBackupFile),
    };
  } catch (error) {
    await fs.promises.rm(tempBackupPath, { force: true }).catch(() => {});
    await fs.promises.rm(tempBackupFile, { force: true }).catch(() => {});
    unregisterTemp();
    unregisterFinal();
    throw error;
  }
};

export const createFullBackup = async (
  runtime: ServerRuntime,
  timestamp: string,
  signal = AbortSignal.timeout(BACKUP_PREPARATION_TIMEOUT_MS),
) => {
  const stagingDir = path.join(
    path.dirname(runtime.dbPath),
    `${BACKUP_STAGING_DIR_PREFIX}${timestamp}-${randomHex(4)}`,
  );
  const unregisterStagingDir = registerBackupArtifact(runtime, stagingDir);
  let snapshot: Awaited<ReturnType<typeof createDatabaseSnapshot>> | undefined;
  let snapshotDb: Database | undefined;
  try {
    const prefix = manifestPrefix(new Date().toISOString());
    // Freeze attachment mutations until the snapshot and its attachments agree.
    // The database copy runs in a worker, so unrelated requests remain responsive.
    const { manifestSize, databaseSize } = await withStorageMutationLock(
      runtime,
      async () => {
        snapshot = await createDatabaseSnapshot(runtime, timestamp, signal);
        snapshotDb = new Database(snapshot.tempBackupFile, {
          readonly: true,
        });
        const filesQuery = snapshotDb.query(BACKUP_FILES_QUERY);
        const databaseSize = Bun.file(snapshot.tempBackupFile).size;
        let archiveBytes =
          TAR_BLOCK_SIZE * 2 + tarEntrySize("excalidraw.db", databaseSize);
        let manifestSize = textEncoder.encode(
          prefix + manifestSuffix,
        ).byteLength;
        let separatorBytes = 0;
        for (const row of filesQuery.iterate() as Iterable<BackupFileRow>) {
          signal.throwIfAborted();
          manifestSize +=
            separatorBytes +
            textEncoder.encode(serializeManifestFile(row)).byteLength;
          separatorBytes = 1;
          if (row.storage_path) {
            archiveBytes += tarEntrySize(`files/${row.id}`, row.byte_size);
          }
          ensureBackupWithinLimit(
            archiveBytes + tarEntrySize("manifest.json", manifestSize),
            runtime.config.maxBackupBytes,
          );
        }
        ensureBackupWithinLimit(
          archiveBytes + tarEntrySize("manifest.json", manifestSize),
          runtime.config.maxBackupBytes,
        );
        await stageAttachments(runtime, stagingDir, filesQuery, signal);
        return { manifestSize, databaseSize };
      },
      signal,
    );
    if (!snapshot || !snapshotDb) {
      throw new Error("备份快照未准备完成");
    }

    // Phase 2 (unlocked): stream the archive from the staged attachments.
    const filesQuery = snapshotDb.query(BACKUP_FILES_QUERY);
    const archivePath = path.join(
      path.dirname(runtime.dbPath),
      `excalidraw-full-backup-${timestamp}-${randomHex(4)}.tar`,
    );
    const tempArchivePath = `${archivePath}.${randomHex(8)}.tmp`;
    const unregisterTemp = registerBackupArtifact(runtime, tempArchivePath);
    const unregisterFinal = registerBackupArtifact(runtime, archivePath);
    let archiveWriter:
      ReturnType<ReturnType<typeof Bun.file>["writer"]> | undefined;
    try {
      const writer = Bun.file(tempArchivePath).writer({
        highWaterMark: 64 * 1024,
      });
      archiveWriter = writer;
      await writeTarFile(
        writer,
        "excalidraw.db",
        snapshot.tempBackupFile,
        databaseSize,
        signal,
      );
      await writeTarManifest(writer, filesQuery, prefix, manifestSize, signal);

      for (const row of filesQuery.iterate() as Iterable<BackupFileRow>) {
        if (!row.storage_path) continue;
        await writeTarFile(
          writer,
          `files/${row.id}`,
          path.join(stagingDir, row.id),
          row.byte_size,
          signal,
          row.sha256,
        );
      }
      await writer.write(new Uint8Array(TAR_BLOCK_SIZE * 2));
      await writer.end();
      signal.throwIfAborted();
      await fs.promises.rename(tempArchivePath, archivePath);
      unregisterTemp();
    } catch (error) {
      await Promise.resolve(archiveWriter?.end()).catch(() => {});
      await fs.promises.rm(tempArchivePath, { force: true }).catch(() => {});
      await fs.promises.rm(archivePath, { force: true }).catch(() => {});
      unregisterTemp();
      unregisterFinal();
      throw error;
    }

    const archiveFile = Bun.file(archivePath);
    if (archiveFile.size > runtime.config.maxBackupBytes) {
      await removeBackupArtifact(runtime, archivePath).catch(() => {});
      throw new HttpError(413, "BACKUP_TOO_LARGE", "备份内容超过大小限制");
    }
    return {
      archivePath,
      size: archiveFile.size,
      cleanup: () => removeBackupArtifact(runtime, archivePath),
    };
  } finally {
    snapshotDb?.close();
    await snapshot?.cleanup().catch(() => {});
    await fs.promises
      .rm(stagingDir, { recursive: true, force: true })
      .catch(() => {});
    unregisterStagingDir();
  }
};
