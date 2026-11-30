import { clearCloudFileCache } from "./cloudFiles";
import {
  CloudApiError,
  CLOUD_READ_RETRIES,
  assertResponse,
  fetchJson,
  fetchWithTimeout,
  getHeaders,
} from "./cloudHttp";
import { clearCloudSceneCache } from "./cloudScenes";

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
  clearCloudSceneCache();
  clearCloudFileCache();
  for (const listener of cloudLogoutListeners) {
    listener();
  }
}
