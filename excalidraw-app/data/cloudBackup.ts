import {
  CLOUD_BACKUP_TIMEOUT_MS,
  assertResponse,
  fetchWithTimeout,
} from "./cloudHttp";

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
