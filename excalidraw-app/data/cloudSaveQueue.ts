import type { NonDeletedExcalidrawElement } from "@excalidraw/element/types";

import {
  CloudApiError,
  fetchCloudScene,
  saveCloudScene,
  saveFilesToCloud,
} from "./cloudStorage";
import {
  canDiscardOtherCloudDrafts,
  forgetPreviousDraftOwner,
  getDefaultCloudSavePersistence,
  getDraftKey,
  getDraftLockName,
  getDraftLocks,
  getDraftSceneId,
  getHeldDraftLock,
  getPreviousDraftOwner,
  getSnapshotKey,
  holdDraftLock,
  isHeldDraftLock,
  loadSessionSnapshotRecovery,
  rememberDraftOwner,
  releaseDraftLock,
  removeSessionSnapshotRecovery,
  writeSessionSnapshotRecovery,
} from "./cloudDraftPersistence";
import {
  cloneCloudSaveSnapshot,
  isCloudSaveSnapshot,
  mergeRecoveredSnapshotFiles,
  remapCloudSnapshotFiles,
  type CloudDraftSummary,
  type CloudSavePersistence,
  type CloudSaveSnapshot,
  type CloudSaveStatus,
} from "./cloudSaveTypes";
import { broadcastCloudSync, CLOUD_SYNC_CLIENT_ID } from "./cloudTabSync";

type QueueCallbacks = {
  onAuthRequired: (sceneId: string) => void;
  onConflict: (sceneId: string, snapshot: CloudSaveSnapshot) => void;
  onSceneUnavailable?: (sceneId: string, snapshot: CloudSaveSnapshot) => void;
  onError: (error: Error) => void;
  onStatusChange?: (sceneId: string, status: CloudSaveStatus) => void;
  onDrained?: (sceneId: string) => void;
  /** Receives only snapshots confirmed by the server, with their committed revision. */
  onSnapshotSaved?: (snapshot: CloudSaveSnapshot, revision: number) => void;
};

type BlockReason = "auth" | "conflict" | "deleted";

type CloudSaveDependencies = {
  fetchCloudScene: typeof fetchCloudScene;
  saveCloudScene: typeof saveCloudScene;
  saveFilesToCloud: typeof saveFilesToCloud;
  persistence: CloudSavePersistence;
};

type CloudSavePersistenceOperation = {
  generation: number;
  snapshot: CloudSaveSnapshot | null;
  expectedSnapshot?: CloudSaveSnapshot;
};

type CloudSavePersistenceWriter = {
  desired: CloudSavePersistenceOperation | null;
  running: boolean;
  promise: Promise<void>;
};

const RETRY_DELAYS_MS = [500, 1000, 2000];
const AUTO_SAVE_DELAY_MS = 30_000;

const sleep = (duration: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, duration));

export class CloudSaveQueue {
  private readonly pending = new Map<string, CloudSaveSnapshot>();
  private readonly restoring = new Map<string, Promise<void>>();
  private readonly recoveredDrafts = new Map<string, CloudSaveSnapshot>();
  private readonly conflicts = new Map<string, CloudSaveSnapshot>();
  private readonly revisions = new Map<string, number>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly blocked = new Map<string, BlockReason>();
  private readonly disposed = new Set<string>();
  private readonly statuses = new Map<string, CloudSaveStatus>();
  private readonly persistenceWriters = new Map<
    string,
    CloudSavePersistenceWriter
  >();
  private readonly persistenceErrors = new Map<string, Error>();
  private readonly generations = new Map<string, number>();
  private readonly draftLockKeys = new Set<string>();
  private isSaving = false;
  private isDisposed = false;
  private activeSceneId: string | null = null;
  private activeSnapshot: CloudSaveSnapshot | null = null;
  private activeFlushPromise: Promise<void> | null = null;
  private readonly dependencies: CloudSaveDependencies;
  private readonly hasDurableSnapshotPersistence: boolean;

  constructor(
    private readonly callbacks: QueueCallbacks,
    dependencies: Partial<CloudSaveDependencies> = {},
  ) {
    this.dependencies = {
      fetchCloudScene,
      saveCloudScene,
      saveFilesToCloud: (files, options) =>
        saveFilesToCloud(files, { ...options, preserveExisting: true }),
      persistence: getDefaultCloudSavePersistence(),
      ...dependencies,
    };
    this.hasDurableSnapshotPersistence =
      dependencies.persistence !== undefined ||
      typeof indexedDB !== "undefined";
  }

  /** Restore only the board about to be opened. */
  restoreScene(sceneId: string) {
    const restoring = this.restoring.get(sceneId);
    if (restoring) return restoring;
    const load = this.restorePersistedSnapshot(sceneId).finally(() => {
      this.restoring.delete(sceneId);
    });
    this.restoring.set(sceneId, load);
    return load;
  }

  /** Re-enable writes only after the server confirms that the board exists. */
  reopenScene(sceneId: string) {
    this.disposed.delete(sceneId);
    if (this.blocked.get(sceneId) !== "deleted") return false;
    const snapshot = this.pending.get(sceneId)!;
    this.blocked.set(sceneId, "conflict");
    this.conflicts.set(sceneId, snapshot);
    this.setStatus(sceneId, "conflict");
    this.callbacks.onConflict(sceneId, snapshot);
    return true;
  }

  /** Retry recovered or previously failed snapshots after connectivity/auth is available. */
  resumePending() {
    if (this.isDisposed) {
      return;
    }
    for (const sceneId of this.pending.keys()) {
      if (!this.blocked.has(sceneId)) {
        this.setStatus(sceneId, "pending");
        this.schedule(sceneId, 0);
      }
    }
  }

  retryPending() {
    this.resumePending();
  }

  getPersistenceError(sceneId: string) {
    return this.persistenceErrors.get(sceneId) || null;
  }

  hasPending(sceneId: string) {
    return (
      this.pending.has(sceneId) ||
      this.conflicts.has(sceneId) ||
      this.activeSnapshot?.sceneId === sceneId
    );
  }

  getPendingSnapshot(sceneId: string) {
    const snapshot =
      this.pending.get(sceneId) ||
      this.conflicts.get(sceneId) ||
      (this.activeSceneId === sceneId ? this.activeSnapshot : null);
    return snapshot ? cloneCloudSaveSnapshot(snapshot) : null;
  }

  async listOtherDrafts() {
    const [drafts, locks] = await Promise.all([
      this.dependencies.persistence.list(),
      getDraftLocks()?.query(),
    ]);
    const held = new Set(locks?.held?.map(({ name }) => name));
    return drafts.filter(({ key }) => {
      const lockName = getDraftLockName(key);
      return (
        !this.isDraftInUse(key) &&
        (!held.has(lockName) || isHeldDraftLock(lockName))
      );
    });
  }

  private isDraftInUse(key: string) {
    const sceneId = getDraftSceneId(key);
    return (
      this.restoring.has(sceneId) ||
      [
        this.pending.get(sceneId),
        this.conflicts.get(sceneId),
        this.recoveredDrafts.get(sceneId),
        this.activeSnapshot,
      ].some((snapshot) => snapshot && getSnapshotKey(snapshot) === key)
    );
  }

  async readOtherDraft(key: string) {
    return this.withOtherDraftLock(key, async () => {
      const snapshot = await this.dependencies.persistence.load(key);
      if (!isCloudSaveSnapshot(snapshot) || getSnapshotKey(snapshot) !== key) {
        throw new Error("这份草稿已处理，请重新打开草稿列表");
      }
      return snapshot;
    });
  }

  async forgetOtherDraft(
    draft: CloudDraftSummary,
    expected?: CloudSaveSnapshot,
  ) {
    if (!canDiscardOtherCloudDrafts()) return;
    const { key, persistenceId } = draft;
    await this.withOtherDraftLock(key, async () => {
      const snapshot =
        expected ?? (await this.dependencies.persistence.load(key));
      if (isCloudSaveSnapshot(snapshot) && getSnapshotKey(snapshot) === key) {
        if (
          !expected &&
          persistenceId &&
          persistenceId !== snapshot.persistenceId
        ) {
          throw new Error("这份草稿已更新，请重新打开草稿列表");
        }
        await this.dependencies.persistence.remove(snapshot.sceneId, snapshot);
        removeSessionSnapshotRecovery(snapshot.sceneId, snapshot);
      }
    });
  }

  private async withOtherDraftLock<T>(key: string, run: () => Promise<T>) {
    const runDraft = () => {
      if (this.isDraftInUse(key)) {
        throw new Error("这份草稿已在当前编辑器中打开");
      }
      return run();
    };
    const locks = getDraftLocks();
    const lockName = getDraftLockName(key);
    if (!locks || (await getHeldDraftLock(lockName))) return runDraft();
    return locks.request(lockName, { ifAvailable: true }, (lock) => {
      if (!lock) throw new Error("这份草稿正在其他标签页中使用");
      return runDraft();
    });
  }

  getUnavailableScenes() {
    return [...this.blocked]
      .filter(([, reason]) => reason === "deleted")
      .flatMap(([sceneId]) => {
        const snapshot = this.pending.get(sceneId);
        return snapshot ? [{ sceneId, name: snapshot.name }] : [];
      });
  }

  getStatus(sceneId: string): CloudSaveStatus {
    return this.statuses.get(sceneId) || "idle";
  }

  getMemoryStats() {
    const snapshots = new Set([
      ...this.pending.values(),
      ...this.conflicts.values(),
      ...(this.activeSnapshot ? [this.activeSnapshot] : []),
    ]);
    let filesBytes = 0;
    let elementCount = 0;
    for (const snapshot of snapshots) {
      elementCount += snapshot.elements.length;
      for (const file of Object.values(snapshot.files)) {
        filesBytes += file.dataURL.length * 2;
      }
    }
    return {
      snapshotCount: snapshots.size,
      elementCount,
      filesBytes,
      saving: this.isSaving,
    };
  }

  setRevision(sceneId: string, revision: number) {
    this.revisions.set(sceneId, revision);
  }

  getRevision(sceneId: string) {
    return this.revisions.get(sceneId);
  }

  enqueue(snapshot: CloudSaveSnapshot) {
    if (this.isDisposed || this.disposed.has(snapshot.sceneId)) {
      return;
    }
    const queuedSnapshot = cloneCloudSaveSnapshot({
      ...snapshot,
      draftOwner: CLOUD_SYNC_CLIENT_ID,
      draftUpdatedAt: Date.now(),
      persistenceId:
        globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random()}`,
      baseRevision:
        snapshot.baseRevision ?? this.revisions.get(snapshot.sceneId),
    });
    this.pending.set(snapshot.sceneId, queuedSnapshot);
    void this.persistSnapshot(queuedSnapshot, true);
    if (
      this.activeSnapshot?.sceneId !== snapshot.sceneId &&
      !this.blocked.has(snapshot.sceneId)
    ) {
      // A blocked scene will not flush, so advertising "pending" would tell the
      // user the edit is on its way when it is actually sitting still.
      this.setStatus(snapshot.sceneId, "pending");
    }
    this.schedule(snapshot.sceneId);
  }

  cancel(sceneId: string) {
    const snapshot =
      this.pending.get(sceneId) ||
      this.conflicts.get(sceneId) ||
      (this.activeSceneId === sceneId ? this.activeSnapshot : null);
    const timer = this.timers.get(sceneId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(sceneId);
    }
    this.pending.delete(sceneId);
    this.conflicts.delete(sceneId);
    this.blocked.delete(sceneId);
    this.revisions.delete(sceneId);
    this.disposed.add(sceneId);
    if (this.activeSceneId === sceneId) this.activeSnapshot = null;
    this.releaseDraftLocks(sceneId);
    removeSessionSnapshotRecovery(sceneId);
    if (snapshot) {
      void this.removePersistedSnapshot(sceneId, snapshot);
      void this.removeRecoveredDraft(sceneId, snapshot);
    }
    this.setStatus(sceneId, "idle");
  }

  /** Keep a deleted scene's latest local edit available for recovery as a new board. */
  preserveForRecovery(sceneId: string) {
    const snapshot =
      this.pending.get(sceneId) ||
      this.conflicts.get(sceneId) ||
      (this.activeSceneId === sceneId ? this.activeSnapshot : null);
    if (!snapshot) {
      return false;
    }
    const timer = this.timers.get(sceneId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(sceneId);
    }
    this.pending.set(sceneId, snapshot);
    this.conflicts.delete(sceneId);
    this.blocked.set(sceneId, "deleted");
    if (this.activeSceneId === sceneId) this.activeSnapshot = null;
    this.setStatus(sceneId, "error");
    void this.persistSnapshot(snapshot);
    return true;
  }

  resumeAfterAuth(sceneId: string) {
    if (this.blocked.get(sceneId) === "auth") {
      this.blocked.delete(sceneId);
      this.setStatus(sceneId, "pending");
      this.schedule(sceneId, 0);
    }
  }

  /**
   * The user dismissed the sign-in prompt without authenticating. Keep the
   * snapshot queued, but release the block: otherwise nothing will ever flush
   * this scene again and every later edit fails silently.
   */
  releaseAuthBlock(sceneId: string) {
    if (this.blocked.get(sceneId) === "auth") {
      this.blocked.delete(sceneId);
      if (this.pending.has(sceneId)) {
        this.setStatus(sceneId, "error");
      }
    }
  }

  resolveConflict(sceneId: string, revision: number, keepLocal: boolean) {
    if (this.disposed.has(sceneId)) {
      return;
    }
    const snapshot = this.pending.get(sceneId) || this.conflicts.get(sceneId);
    this.pending.delete(sceneId);
    this.conflicts.delete(sceneId);
    this.blocked.delete(sceneId);
    this.revisions.set(sceneId, revision);
    if (keepLocal && snapshot) {
      const updatedSnapshot = { ...snapshot, baseRevision: revision };
      this.pending.set(sceneId, updatedSnapshot);
      void this.persistSnapshot(updatedSnapshot);
      this.setStatus(sceneId, "pending");
      this.schedule(sceneId, 0);
    } else {
      if (snapshot) {
        void this.removePersistedSnapshot(sceneId, snapshot);
        void this.removeRecoveredDraft(sceneId, snapshot);
      }
      this.setStatus(sceneId, "idle");
      if (!this.isDisposed && !this.hasPending(sceneId)) {
        this.callbacks.onDrained?.(sceneId);
      }
    }
  }

  /**
   * Wait until the selected scene has no pending save left, or until it is
   * blocked by authentication/conflict handling. Failed network saves stay in
   * the queue and can be retried by calling this method again.
   */
  async flush(sceneId?: string): Promise<CloudSaveStatus> {
    if (sceneId) await this.restoring.get(sceneId);
    if (sceneId) {
      const timer = this.timers.get(sceneId);
      if (timer) {
        clearTimeout(timer);
        this.timers.delete(sceneId);
      }
    } else {
      for (const timer of this.timers.values()) {
        clearTimeout(timer);
      }
      this.timers.clear();
    }

    while (true) {
      if (this.isDisposed) {
        return sceneId ? this.getStatus(sceneId) : "idle";
      }
      if (this.activeFlushPromise) {
        await this.activeFlushPromise;
        // Another waiter may have started the next save while this call was
        // suspended. Recheck ownership before selecting or publishing a flush.
        continue;
      }

      const targetSceneId = sceneId
        ? this.pending.has(sceneId)
          ? sceneId
          : null
        : [...this.pending.keys()].find(
            (pendingSceneId) =>
              !this.blocked.has(pendingSceneId) &&
              this.getStatus(pendingSceneId) !== "error",
          ) || null;
      if (!targetSceneId) {
        return sceneId ? this.getStatus(sceneId) : "idle";
      }

      const flushPromise = this.flushScene(targetSceneId);
      this.activeFlushPromise = flushPromise;
      try {
        await flushPromise;
      } finally {
        if (this.activeFlushPromise === flushPromise) {
          this.activeFlushPromise = null;
        }
      }

      if (
        (sceneId &&
          (!this.pending.has(sceneId) ||
            this.blocked.has(sceneId) ||
            this.getStatus(sceneId) === "error")) ||
        (!sceneId && this.pending.size === 0)
      ) {
        return this.getStatus(sceneId || targetSceneId);
      }
    }
  }

  flushAll(): Promise<CloudSaveStatus> {
    return this.flush();
  }

  /** React StrictMode replays setup/cleanup with the same queue instance. */
  activate() {
    this.isDisposed = false;
  }

  dispose() {
    if (
      this.activeSceneId &&
      this.activeSnapshot &&
      !this.pending.has(this.activeSceneId)
    ) {
      this.pending.set(this.activeSceneId, this.activeSnapshot);
    }
    this.protectPendingSnapshotsForUnload();
    this.releaseDraftLocks();
    this.isDisposed = true;
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    // Pending snapshots are already persisted in IndexedDB. Do not start a
    // fire-and-forget network flush from React cleanup; the next editor
    // instance restores and retries them after authentication is available.
  }

  private releaseDraftLocks(sceneId?: string) {
    for (const key of [...this.draftLockKeys]) {
      if (sceneId && getDraftSceneId(key) !== sceneId) continue;
      this.draftLockKeys.delete(key);
      releaseDraftLock(key);
    }
  }

  /**
   * Keep an unload-time recovery copy when IndexedDB has not confirmed the
   * current snapshot. This is synchronous and bounded so beforeunload/pagehide
   * can protect snapshots that would otherwise exist only in this tab's heap.
   */
  protectPendingSnapshotsForUnload(force = false) {
    const snapshots = new Map<string, CloudSaveSnapshot>();
    if (this.activeSceneId && this.activeSnapshot) {
      snapshots.set(this.activeSceneId, this.activeSnapshot);
    }
    for (const [sceneId, snapshot] of this.conflicts) {
      snapshots.set(sceneId, snapshot);
    }
    for (const [sceneId, snapshot] of this.pending) {
      snapshots.set(sceneId, snapshot);
    }
    for (const [sceneId, snapshot] of snapshots) {
      const writer = this.persistenceWriters.get(sceneId);
      if (
        force ||
        !this.hasDurableSnapshotPersistence ||
        writer?.running ||
        this.persistenceErrors.has(sceneId)
      ) {
        if (writeSessionSnapshotRecovery(snapshot))
          rememberDraftOwner(snapshot);
      }
    }
  }

  private schedule(sceneId: string, delay = AUTO_SAVE_DELAY_MS) {
    if (
      this.isDisposed ||
      this.disposed.has(sceneId) ||
      this.blocked.has(sceneId) ||
      this.timers.has(sceneId)
    ) {
      return;
    }
    this.timers.set(
      sceneId,
      setTimeout(() => {
        this.timers.delete(sceneId);
        void this.flush(sceneId);
      }, delay),
    );
  }

  private setStatus(sceneId: string, status: CloudSaveStatus) {
    if (this.statuses.get(sceneId) === status) {
      return;
    }
    this.statuses.set(sceneId, status);
    if (!this.isDisposed) {
      this.callbacks.onStatusChange?.(sceneId, status);
    }
  }

  private async flushScene(sceneId: string) {
    if (
      this.isDisposed ||
      this.isSaving ||
      this.disposed.has(sceneId) ||
      this.blocked.has(sceneId)
    ) {
      return;
    }
    const snapshot = this.pending.get(sceneId);
    if (!snapshot) {
      return;
    }
    this.pending.delete(sceneId);
    this.isSaving = true;
    this.activeSceneId = sceneId;
    this.activeSnapshot = snapshot;
    this.setStatus(sceneId, "saving");
    // Reopening a restored board must not re-enable its cancelled request.
    const isCurrentSave = () =>
      !this.isDisposed && this.activeSnapshot === snapshot;

    try {
      await this.waitForPersistence(sceneId);
      // A snapshot restored after reload may already be committed on the
      // server: the previous page's unload flush can land even though its
      // response was lost. Check before submitting so recovery does not
      // spend a 409 round trip, and route genuinely divergent content
      // straight to conflict handling.
      const recovered = this.recoveredDrafts.get(sceneId);
      if (
        recovered &&
        snapshot.baseRevision !== undefined &&
        snapshot.baseRevision === recovered.baseRevision
      ) {
        try {
          const remote = await this.dependencies.fetchCloudScene(sceneId, {
            forceRefresh: true,
          });
          if (!isCurrentSave()) {
            return;
          }
          if (remote.revision !== snapshot.baseRevision) {
            if (this.snapshotMatchesScene(snapshot, remote)) {
              await this.markSnapshotSaved(
                sceneId,
                snapshot,
                remote.revision,
                snapshot,
                true,
              );
              return;
            }
            this.conflicts.set(sceneId, snapshot);
            this.blocked.set(sceneId, "conflict");
            this.setStatus(sceneId, "conflict");
            this.callbacks.onConflict(sceneId, snapshot);
            return;
          }
        } catch {
          // Fall through to the normal save attempt below.
        }
      }
      let forceUpload = false;
      for (let attempt = 0; attempt < RETRY_DELAYS_MS.length; attempt++) {
        let sentSnapshot = snapshot;
        try {
          if (!isCurrentSave()) {
            return;
          }
          const replacements = await this.dependencies.saveFilesToCloud(
            snapshot.files,
            forceUpload ? { forceUpload: true } : undefined,
          );
          if (replacements?.size) {
            sentSnapshot = remapCloudSnapshotFiles(snapshot, replacements);
          }
          if (!isCurrentSave()) {
            return;
          }
          const saved = await this.dependencies.saveCloudScene(sceneId, {
            name: snapshot.name,
            elements:
              sentSnapshot.elements as readonly NonDeletedExcalidrawElement[],
            appState: snapshot.appState,
            baseRevision: snapshot.baseRevision,
          });
          if (!isCurrentSave()) {
            return;
          }
          await this.markSnapshotSaved(
            sceneId,
            snapshot,
            saved.revision,
            sentSnapshot,
            saved.metadataChanged,
          );
          break;
        } catch (error) {
          if (!isCurrentSave()) {
            return;
          }
          if (error instanceof CloudApiError && error.status === 401) {
            if (!this.pending.has(sceneId)) {
              this.pending.set(sceneId, snapshot);
            }
            this.blocked.set(sceneId, "auth");
            this.setStatus(sceneId, "auth");
            this.callbacks.onAuthRequired(sceneId);
            return;
          }
          if (error instanceof CloudApiError && error.status === 404) {
            if (!this.pending.has(sceneId)) {
              this.pending.set(sceneId, snapshot);
            }
            const recoverySnapshot = this.pending.get(sceneId)!;
            this.blocked.set(sceneId, "deleted");
            this.setStatus(sceneId, "error");
            void this.persistSnapshot(recoverySnapshot);
            this.callbacks.onSceneUnavailable?.(
              sceneId,
              cloneCloudSaveSnapshot(recoverySnapshot),
            );
            return;
          }
          if (error instanceof CloudApiError && error.status === 409) {
            try {
              const remote = await this.dependencies.fetchCloudScene(sceneId, {
                forceRefresh: true,
              });
              if (!isCurrentSave()) return;
              if (this.snapshotMatchesScene(sentSnapshot, remote)) {
                await this.markSnapshotSaved(
                  sceneId,
                  snapshot,
                  remote.revision,
                  sentSnapshot,
                  true,
                );
                break;
              }
            } catch {
              // Leave the snapshot in the queue and use normal conflict handling.
            }
            if (!isCurrentSave()) return;
            this.conflicts.set(sceneId, snapshot);
            this.blocked.set(sceneId, "conflict");
            this.setStatus(sceneId, "conflict");
            this.callbacks.onConflict(sceneId, snapshot);
            return;
          }
          if (
            error instanceof CloudApiError &&
            error.status === 422 &&
            error.code === "MISSING_FILE" &&
            attempt < RETRY_DELAYS_MS.length - 1
          ) {
            // Upload caches describe a past server state. GC can reclaim an
            // image while it remains available locally for undo/recovery.
            // The rejected scene write has not committed; retry its original
            // revision after renewing every attachment, within this budget.
            forceUpload = true;
            continue;
          }
          if (attempt === RETRY_DELAYS_MS.length - 1) {
            if (!this.pending.has(sceneId)) {
              this.pending.set(sceneId, snapshot);
            }
            this.setStatus(sceneId, "error");
            this.callbacks.onError(
              this.persistenceErrors.get(sceneId) ||
                (error instanceof Error ? error : new Error("云端保存失败")),
            );
            return;
          }
          const retryAfterMs =
            error instanceof CloudApiError ? error.retryAfterMs : undefined;
          await sleep(
            retryAfterMs === undefined
              ? RETRY_DELAYS_MS[attempt]
              : Math.min(retryAfterMs, 60_000),
          );
        }
      }
    } finally {
      this.isSaving = false;
      this.activeSceneId = null;
      this.activeSnapshot = null;
      if (
        !this.isDisposed &&
        !this.disposed.has(sceneId) &&
        !this.hasPending(sceneId)
      ) {
        this.callbacks.onDrained?.(sceneId);
      }
      for (const pendingSceneId of this.pending.keys()) {
        if (
          !this.isDisposed &&
          !this.blocked.has(pendingSceneId) &&
          this.getStatus(pendingSceneId) !== "error"
        ) {
          this.setStatus(pendingSceneId, "pending");
          this.schedule(pendingSceneId, 0);
        }
      }
    }
  }

  private async restorePersistedSnapshot(sceneId: string) {
    if (this.hasPending(sceneId)) return;
    const ownKey = getDraftKey(sceneId, CLOUD_SYNC_CLIENT_ID);
    const previousOwner = getPreviousDraftOwner(sceneId);
    const fallback = loadSessionSnapshotRecovery(sceneId);
    const locksAvailable = canDiscardOtherCloudDrafts();
    const sharedStorageWithoutLocks =
      !locksAvailable && typeof indexedDB !== "undefined";
    const candidates = new Set([ownKey]);
    if (previousOwner) candidates.add(getDraftKey(sceneId, previousOwner));
    if (fallback) candidates.add(getSnapshotKey(fallback));
    if (!sharedStorageWithoutLocks) candidates.add(sceneId);
    try {
      for (const key of candidates) {
        const session =
          fallback && getSnapshotKey(fallback) === key ? fallback : undefined;
        let saved = await this.dependencies.persistence
          .load(key)
          .catch((error: unknown) => {
            this.callbacks.onError(
              error instanceof Error
                ? error
                : new Error("恢复本地云端保存失败"),
            );
            return undefined;
          });
        if (!saved && !session) continue;
        if (key !== ownKey && locksAvailable) {
          if (!(await holdDraftLock(key))) continue;
          this.draftLockKeys.add(key);
          saved = await this.dependencies.persistence.load(key);
        }
        const snapshot =
          session &&
          (session.draftUpdatedAt ?? 0) >= (saved?.draftUpdatedAt ?? 0)
            ? session
            : saved;
        if (!isCloudSaveSnapshot(snapshot) || getSnapshotKey(snapshot) !== key)
          continue;
        if (
          this.hasPending(sceneId) ||
          this.isDisposed ||
          this.disposed.has(sceneId)
        )
          return;
        const restoredSnapshot = mergeRecoveredSnapshotFiles(snapshot, saved);
        const restored = cloneCloudSaveSnapshot(
          key !== ownKey && sharedStorageWithoutLocks
            ? { ...restoredSnapshot, draftOwner: CLOUD_SYNC_CLIENT_ID }
            : restoredSnapshot,
        );
        this.pending.set(sceneId, restored);
        this.recoveredDrafts.set(sceneId, snapshot);
        this.setStatus(sceneId, "pending");
        return;
      }
    } catch (error) {
      const normalized =
        error instanceof Error ? error : new Error("恢复本地云端保存失败");
      this.callbacks.onError(normalized);
    }
  }

  private snapshotMatchesScene(
    snapshot: CloudSaveSnapshot,
    remote: Awaited<ReturnType<typeof fetchCloudScene>>,
  ) {
    return (
      remote.name === snapshot.name &&
      remote.appState.viewBackgroundColor ===
        snapshot.appState.viewBackgroundColor &&
      remote.appState.gridSize === snapshot.appState.gridSize &&
      this.elementsEqual(remote.elements, snapshot.elements)
    );
  }

  // Structural equality with the same semantics as the previous
  // sorted-key serialization (undefined-valued keys ignored, array order
  // significant) without materializing two whole-scene strings or sorting
  // every element's keys.
  private elementsEqual(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (
      typeof left === "number" &&
      typeof right === "number" &&
      Number.isNaN(left) &&
      Number.isNaN(right)
    )
      return true;
    if (Array.isArray(left) && Array.isArray(right)) {
      if (left.length !== right.length) return false;
      for (let i = 0; i < left.length; i++) {
        if (!this.elementsEqual(left[i], right[i])) return false;
      }
      return true;
    }
    if (
      left &&
      right &&
      typeof left === "object" &&
      typeof right === "object" &&
      !Array.isArray(left) &&
      !Array.isArray(right)
    ) {
      const leftRecord = left as Record<string, unknown>;
      const rightRecord = right as Record<string, unknown>;
      let leftCount = 0;
      for (const key of Object.keys(leftRecord)) {
        if (leftRecord[key] === undefined) continue;
        leftCount++;
        if (
          !(key in rightRecord) ||
          rightRecord[key] === undefined ||
          !this.elementsEqual(leftRecord[key], rightRecord[key])
        )
          return false;
      }
      let rightCount = 0;
      for (const key of Object.keys(rightRecord)) {
        if (rightRecord[key] !== undefined) rightCount++;
      }
      return leftCount === rightCount;
    }
    return false;
  }

  private async markSnapshotSaved(
    sceneId: string,
    snapshot: CloudSaveSnapshot,
    revision: number,
    sentSnapshot = snapshot,
    metadataChanged = false,
  ) {
    this.revisions.set(sceneId, revision);
    const nextSnapshot = this.pending.get(sceneId);
    const followUpSnapshot =
      nextSnapshot?.persistenceId === snapshot.persistenceId
        ? null
        : nextSnapshot;
    if (
      followUpSnapshot &&
      followUpSnapshot.baseRevision === snapshot.baseRevision
    ) {
      const updatedSnapshot = { ...followUpSnapshot, baseRevision: revision };
      this.pending.set(sceneId, updatedSnapshot);
      await this.persistSnapshot(updatedSnapshot);
    } else if (!followUpSnapshot) {
      if (nextSnapshot) {
        this.pending.delete(sceneId);
      }
      removeSessionSnapshotRecovery(sceneId);
      await this.removePersistedSnapshot(sceneId, snapshot);
    }
    if (this.activeSnapshot !== snapshot) return;
    await this.removeRecoveredDraft(sceneId, snapshot, true);
    if (this.activeSnapshot !== snapshot) return;
    broadcastCloudSync({
      type: "scene_saved",
      sceneId,
      revision,
      metadataChanged,
    });
    this.setStatus(sceneId, followUpSnapshot ? "pending" : "saved");
    if (!this.isDisposed && !this.disposed.has(sceneId)) {
      try {
        this.callbacks.onSnapshotSaved?.(sentSnapshot, revision);
      } catch (error) {
        // Auxiliary preview work must never retry a committed scene write.
        console.warn("画板保存后回调失败", error);
      }
    }
  }

  private bumpGeneration(sceneId: string) {
    const generation = (this.generations.get(sceneId) || 0) + 1;
    this.generations.set(sceneId, generation);
    return generation;
  }

  private async removeRecoveredDraft(
    sceneId: string,
    snapshot: CloudSaveSnapshot,
    saved = false,
  ) {
    const recovered = this.recoveredDrafts.get(sceneId);
    this.recoveredDrafts.delete(sceneId);
    if (recovered && getSnapshotKey(recovered) !== getSnapshotKey(snapshot)) {
      if (!saved && !getDraftLocks() && typeof indexedDB !== "undefined") {
        forgetPreviousDraftOwner(recovered);
        return;
      }
      await this.dependencies.persistence
        .remove(sceneId, recovered)
        .catch((error) => console.warn("清理已处理的旧草稿失败", error));
    }
  }

  private persistSnapshot(snapshot: CloudSaveSnapshot, alreadyCloned = false) {
    const generation = this.bumpGeneration(snapshot.sceneId);
    const persistedSnapshot = alreadyCloned
      ? snapshot
      : cloneCloudSaveSnapshot(snapshot);
    return this.queuePersistenceWrite(snapshot.sceneId, {
      generation,
      snapshot: persistedSnapshot,
    });
  }

  private removePersistedSnapshot(
    sceneId: string,
    expectedSnapshot?: CloudSaveSnapshot,
  ) {
    removeSessionSnapshotRecovery(sceneId, expectedSnapshot);
    const generation = this.bumpGeneration(sceneId);
    return this.queuePersistenceWrite(sceneId, {
      generation,
      snapshot: null,
      expectedSnapshot,
    });
  }

  private queuePersistenceWrite(
    sceneId: string,
    operation: CloudSavePersistenceOperation,
  ) {
    let writer = this.persistenceWriters.get(sceneId);
    if (!writer) {
      writer = {
        desired: null,
        running: false,
        promise: Promise.resolve(),
      };
      this.persistenceWriters.set(sceneId, writer);
    }
    // Keep just one not-yet-written operation per scene. A newer snapshot
    // replaces an older queued clone while an IndexedDB transaction is active.
    writer.desired = operation;
    if (!writer.running) {
      writer.running = true;
      writer.promise = this.drainPersistenceWrites(sceneId, writer);
    }
    return writer.promise;
  }

  private async waitForPersistence(sceneId: string) {
    while (true) {
      const writer = this.persistenceWriters.get(sceneId);
      if (!writer) {
        return;
      }
      await writer.promise;
    }
  }

  private async drainPersistenceWrites(
    sceneId: string,
    writer: CloudSavePersistenceWriter,
  ) {
    while (writer.desired) {
      const operation = writer.desired;
      writer.desired = null;
      if ((this.generations.get(sceneId) || 0) !== operation.generation) {
        continue;
      }
      try {
        if (operation.snapshot) {
          const lockKey = getSnapshotKey(operation.snapshot);
          if (getDraftLocks() && !(await holdDraftLock(lockKey))) {
            throw new Error("无法取得本地草稿的写入权限");
          }
          this.draftLockKeys.add(lockKey);
          await this.dependencies.persistence.save(operation.snapshot);
          rememberDraftOwner(operation.snapshot);
          const latestSnapshot = this.pending.get(sceneId);
          if (
            this.hasDurableSnapshotPersistence &&
            (!latestSnapshot ||
              latestSnapshot.persistenceId === operation.snapshot.persistenceId)
          ) {
            removeSessionSnapshotRecovery(sceneId);
          }
        } else {
          await this.dependencies.persistence.remove(
            sceneId,
            operation.expectedSnapshot,
          );
          removeSessionSnapshotRecovery(sceneId, operation.expectedSnapshot);
        }
        this.persistenceErrors.delete(sceneId);
      } catch (error) {
        const normalized =
          error instanceof Error
            ? error
            : new Error("更新本地云端保存快照失败");
        this.persistenceErrors.set(sceneId, normalized);
        if (operation.snapshot) {
          writeSessionSnapshotRecovery(operation.snapshot);
        }
        this.callbacks.onError(normalized);
      }
    }
    writer.running = false;
    if (this.persistenceWriters.get(sceneId) === writer && !writer.desired) {
      this.persistenceWriters.delete(sceneId);
    }
  }
}
