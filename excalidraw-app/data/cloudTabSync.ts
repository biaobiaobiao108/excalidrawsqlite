export type CloudTabSyncMessage =
  | {
      type: "scene_saved";
      sceneId: string;
      revision: number;
      metadataChanged?: boolean;
    }
  | { type: "scene_renamed"; sceneId: string; name: string; revision: number }
  | { type: "scene_deleted"; sceneId: string }
  | { type: "workspace_changed" };

const CLOUD_SYNC_CHANNEL_NAME = "excalidraw_cloud_tab_sync";
const CLOUD_SYNC_STORAGE_KEY = "excalidraw_cloud_tab_sync_message";
export const CLOUD_SYNC_CLIENT_ID =
  typeof window !== "undefined" &&
  typeof window.crypto?.randomUUID === "function"
    ? window.crypto.randomUUID()
    : `${Date.now()}_${Math.random()}`;

let cloudSyncPublisher: BroadcastChannel | null = null;

type CloudTabSyncEnvelope = CloudTabSyncMessage & { sourceId?: string };

const parseCloudTabSyncMessage = (
  value: unknown,
): CloudTabSyncEnvelope | null => {
  if (!value || typeof value !== "object" || !("type" in value)) {
    return null;
  }
  return value as CloudTabSyncEnvelope;
};

const getCloudSyncPublisher = () => {
  if (!cloudSyncPublisher) {
    cloudSyncPublisher = new BroadcastChannel(CLOUD_SYNC_CHANNEL_NAME);
  }
  return cloudSyncPublisher;
};

export const broadcastCloudSync = (message: CloudTabSyncMessage) => {
  const payload: CloudTabSyncEnvelope = {
    ...message,
    sourceId: CLOUD_SYNC_CLIENT_ID,
  };
  if (message.type === "workspace_changed" && typeof window !== "undefined") {
    try {
      window.localStorage.setItem(
        CLOUD_SYNC_STORAGE_KEY,
        JSON.stringify({
          ...payload,
          nonce: `${Date.now()}_${Math.random()}`,
        }),
      );
      return;
    } catch {
      // Continue with BroadcastChannel when storage is unavailable.
    }
  }
  if (typeof BroadcastChannel !== "undefined") {
    try {
      getCloudSyncPublisher().postMessage(payload);
    } catch {
      // BroadcastChannel might be unavailable or restricted in sandboxed environments
      cloudSyncPublisher?.close();
      cloudSyncPublisher = null;
    }
  }
};

export const broadcastWorkspaceChanged = () => {
  broadcastCloudSync({ type: "workspace_changed" });
};

export const subscribeCloudTabSync = (
  callback: (message: CloudTabSyncMessage) => void,
) => {
  if (typeof window === "undefined") {
    return () => {};
  }
  let channel: BroadcastChannel | null = null;
  let channelListener: ((event: MessageEvent) => void) | null = null;
  try {
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(CLOUD_SYNC_CHANNEL_NAME);
      channelListener = (event: MessageEvent) => {
        const message = parseCloudTabSyncMessage(event.data);
        if (message && message.sourceId !== CLOUD_SYNC_CLIENT_ID) {
          callback(message);
        }
      };
      channel.addEventListener("message", channelListener);
    }
  } catch {
    channel?.close();
    channel = null;
    channelListener = null;
  }

  const storageListener = (event: StorageEvent) => {
    if (event.key !== CLOUD_SYNC_STORAGE_KEY || !event.newValue) {
      return;
    }
    try {
      const message = parseCloudTabSyncMessage(JSON.parse(event.newValue));
      if (message && message.sourceId !== CLOUD_SYNC_CLIENT_ID) {
        callback(message);
      }
    } catch {
      // Ignore malformed cross-tab payloads.
    }
  };
  window.addEventListener("storage", storageListener);
  return () => {
    if (channel && channelListener) {
      channel.removeEventListener("message", channelListener);
    }
    channel?.close();
    window.removeEventListener("storage", storageListener);
  };
};
