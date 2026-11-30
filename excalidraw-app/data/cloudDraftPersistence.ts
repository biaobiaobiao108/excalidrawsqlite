import { createStore, get, promisifyRequest } from "idb-keyval";

import {
  isCloudSaveSnapshot,
  matchesPersistedCloudSnapshot,
  type CloudDraftSummary,
  type CloudSavePersistence,
  type CloudSaveSnapshot,
} from "./cloudSaveTypes";

const cloudSaveStore = createStore("cloud-save-db", "pending-scenes");
// Use a separate key for each document editing this board. Existing records
// keyed by a plain board ID can still be recovered.
export const getDraftKey = (sceneId: string, draftOwner?: string) =>
  draftOwner ? `${sceneId}:${draftOwner}` : sceneId;

export const getSnapshotKey = (snapshot: CloudSaveSnapshot) =>
  getDraftKey(snapshot.sceneId, snapshot.draftOwner);

const describeDraft = (snapshot: CloudSaveSnapshot): CloudDraftSummary => ({
  key: getSnapshotKey(snapshot),
  name: snapshot.name,
  persistenceId: snapshot.persistenceId,
  updatedAt: snapshot.draftUpdatedAt,
  elementCount: snapshot.elements.length,
});

const DRAFT_SUMMARY_PREFIX = ":summary:";
export const getDraftSceneId = (key: string) => key.split(":", 1)[0];
export const getDraftLockName = (key: string) => `excalidraw-draft:${key}`;

export const getDraftLocks = () => globalThis.navigator?.locks;
export const canDiscardOtherCloudDrafts = () => Boolean(getDraftLocks());
type HeldDraftLock = {
  promise: Promise<boolean>;
  release: () => void;
};

const heldDraftLocks = new Map<string, HeldDraftLock>();
export const getHeldDraftLock = (name: string) =>
  heldDraftLocks.get(name)?.promise;
export const isHeldDraftLock = (name: string) => heldDraftLocks.has(name);

export const holdDraftLock = (key: string) => {
  const locks = getDraftLocks();
  if (!locks) return Promise.resolve(false);
  const name = getDraftLockName(key);
  const held = heldDraftLocks.get(name);
  if (held) return held.promise;
  let release!: () => void;
  const releasePromise = new Promise<void>((resolve) => {
    release = resolve;
  });
  const acquired = new Promise<boolean>((resolve, reject) => {
    void locks
      .request(name, { ifAvailable: true }, (lock) => {
        resolve(Boolean(lock));
        // Keep ownership across editor mounts until the queue releases the
        // board or the document closes.
        if (lock) return releasePromise;
      })
      .catch(reject);
  });
  heldDraftLocks.set(name, { promise: acquired, release });
  const forget = () => heldDraftLocks.delete(name);
  void acquired.then((locked) => {
    if (!locked) forget();
  }, forget);
  return acquired;
};

export const releaseDraftLock = (key: string) => {
  const name = getDraftLockName(key);
  const held = heldDraftLocks.get(name);
  if (!held) return;
  heldDraftLocks.delete(name);
  held.release();
};

const memoryPendingSnapshots = new Map<string, CloudSaveSnapshot>();
const memoryCloudSavePersistence: CloudSavePersistence = {
  list: async () => [...memoryPendingSnapshots.values()].map(describeDraft),
  load: async (key) => memoryPendingSnapshots.get(key),
  save: async (snapshot) => {
    memoryPendingSnapshots.set(getSnapshotKey(snapshot), snapshot);
  },
  remove: async (sceneId, expectedSnapshot) => {
    const key = getDraftKey(sceneId, expectedSnapshot?.draftOwner);
    if (
      !expectedSnapshot ||
      matchesPersistedCloudSnapshot(
        memoryPendingSnapshots.get(key),
        expectedSnapshot,
      )
    ) {
      memoryPendingSnapshots.delete(key);
    }
  },
};

const indexedDbCloudSavePersistence: CloudSavePersistence = {
  list: async () => {
    const [draftKeys, summaries] = await cloudSaveStore("readonly", (store) =>
      Promise.all([
        promisifyRequest(store.getAllKeys()),
        promisifyRequest<CloudDraftSummary[]>(
          store.getAll(
            IDBKeyRange.bound(
              DRAFT_SUMMARY_PREFIX,
              `${DRAFT_SUMMARY_PREFIX}\uffff`,
            ),
          ),
        ),
      ]),
    );
    const summariesByKey = new Map(
      summaries.map((summary) => [summary.key, summary]),
    );
    return draftKeys.flatMap((key) =>
      typeof key === "string" && !key.startsWith(DRAFT_SUMMARY_PREFIX)
        ? [summariesByKey.get(key) ?? { key, name: getDraftSceneId(key) }]
        : [],
    );
  },
  load: (key) => get(key, cloudSaveStore),
  save: async (snapshot) => {
    const summary = describeDraft(snapshot);
    await cloudSaveStore("readwrite", (store) => {
      store.put(snapshot, summary.key);
      store.put(summary, DRAFT_SUMMARY_PREFIX + summary.key);
      return promisifyRequest(store.transaction);
    });
  },
  remove: async (sceneId, expectedSnapshot) => {
    // Compare and delete inside one transaction. Another tab may have written
    // a newer edit while this editor's network request was in flight.
    await cloudSaveStore("readwrite", (store) => {
      const key = expectedSnapshot ? getSnapshotKey(expectedSnapshot) : sceneId;
      const request = store.get(key);
      request.onsuccess = () => {
        if (
          !expectedSnapshot ||
          matchesPersistedCloudSnapshot(request.result, expectedSnapshot)
        ) {
          store.delete(key);
          store.delete(DRAFT_SUMMARY_PREFIX + key);
        }
      };
      return promisifyRequest(store.transaction);
    });
  },
};

export const getDefaultCloudSavePersistence = () =>
  typeof indexedDB === "undefined"
    ? memoryCloudSavePersistence
    : indexedDbCloudSavePersistence;

const SESSION_RECOVERY_KEY_PREFIX = "excalidraw_cloud_save_recovery_v1:";
const DRAFT_OWNER_KEY_PREFIX = "excalidraw_cloud_draft_owner:";
const MAX_SESSION_RECOVERY_SNAPSHOT_CHARS = 2 * 1024 * 1024;

const getSessionRecoveryKey = (sceneId: string) =>
  `${SESSION_RECOVERY_KEY_PREFIX}${encodeURIComponent(sceneId)}`;

export const getPreviousDraftOwner = (sceneId: string) => {
  try {
    return window.sessionStorage.getItem(DRAFT_OWNER_KEY_PREFIX + sceneId);
  } catch {
    return null;
  }
};

export const forgetPreviousDraftOwner = (snapshot: CloudSaveSnapshot) => {
  if (getPreviousDraftOwner(snapshot.sceneId) !== snapshot.draftOwner) return;
  try {
    window.sessionStorage.removeItem(DRAFT_OWNER_KEY_PREFIX + snapshot.sceneId);
  } catch {
    // Storage may be unavailable in this document.
  }
};

export const rememberDraftOwner = (snapshot: CloudSaveSnapshot) => {
  if (!snapshot.draftOwner) return;
  try {
    window.sessionStorage.setItem(
      DRAFT_OWNER_KEY_PREFIX + snapshot.sceneId,
      snapshot.draftOwner,
    );
  } catch {
    // A separate recovery action remains available when storage is restricted.
  }
};

export const writeSessionSnapshotRecovery = (snapshot: CloudSaveSnapshot) => {
  try {
    const storage = window.sessionStorage;
    const key = getSessionRecoveryKey(snapshot.sceneId);
    const existing = storage.getItem(key);
    if (existing) {
      try {
        const parsed: unknown = JSON.parse(existing);
        if (
          isCloudSaveSnapshot(parsed) &&
          snapshot.persistenceId &&
          parsed.persistenceId === snapshot.persistenceId
        ) {
          return true;
        }
      } catch {
        // Replace malformed recovery data with the latest known snapshot.
      }
    }
    let serialized = JSON.stringify(snapshot);
    if (serialized.length > MAX_SESSION_RECOVERY_SNAPSHOT_CHARS) {
      // Images are persisted separately in IndexedDB/cloud storage; strip
      // embedded file payloads first so structure and text edits survive reload.
      const compactSnapshot: CloudSaveSnapshot = {
        ...snapshot,
        files: {},
        filesStripped: true,
      };
      serialized = JSON.stringify(compactSnapshot);
      if (serialized.length > MAX_SESSION_RECOVERY_SNAPSHOT_CHARS) {
        storage.removeItem(key);
        return false;
      }
    }
    storage.setItem(key, serialized);
    return true;
  } catch {
    // sessionStorage may be disabled or full; the in-memory queue still owns it.
    return false;
  }
};

export const removeSessionSnapshotRecovery = (
  sceneId: string,
  expectedSnapshot?: CloudSaveSnapshot,
) => {
  try {
    const storage = window.sessionStorage;
    const key = getSessionRecoveryKey(sceneId);
    if (expectedSnapshot) {
      const serialized = storage.getItem(key);
      if (!serialized) {
        return;
      }
      const parsed: unknown = JSON.parse(serialized);
      if (
        !isCloudSaveSnapshot(parsed) ||
        !matchesPersistedCloudSnapshot(parsed, expectedSnapshot)
      ) {
        return;
      }
    }
    storage.removeItem(key);
  } catch {
    // The IndexedDB copy remains the durable source when available.
  }
};

export const loadSessionSnapshotRecovery = (sceneId: string) => {
  try {
    const serialized = window.sessionStorage.getItem(
      getSessionRecoveryKey(sceneId),
    );
    const parsed: unknown = serialized ? JSON.parse(serialized) : null;
    return isCloudSaveSnapshot(parsed) && parsed.sceneId === sceneId
      ? parsed
      : undefined;
  } catch {
    // An inaccessible or malformed fallback does not affect IndexedDB.
    return undefined;
  }
};
