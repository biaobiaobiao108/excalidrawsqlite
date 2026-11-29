/**
 * This file deals with saving data state (appState, elements, images, ...)
 * locally to the browser.
 *
 * Notes:
 *
 * - DataState refers to full state of the app: appState, elements, images,
 *   though some state is saved separately (library) for one reason or another.
 *   We also save different data to different storage (localStorage, indexedDB).
 */

import { clearAppStateForLocalStorage } from "@excalidraw/excalidraw/appState";
import {
  CANVAS_SEARCH_TAB,
  DEFAULT_SIDEBAR,
  debounce,
} from "@excalidraw/common";
import { createStore, getMany, set, setMany, get, update } from "idb-keyval";

import { getNonDeletedElements } from "@excalidraw/element";

import type { LibraryPersistedData } from "@excalidraw/excalidraw/data/library";
import type { ImportedDataState } from "@excalidraw/excalidraw/data/types";
import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
} from "@excalidraw/excalidraw/types";

import { appJotaiStore, atom } from "../app-jotai";
import { SAVE_TO_LOCAL_STORAGE_TIMEOUT, STORAGE_KEYS } from "../app_constants";

import { FileManager } from "./FileManager";
import { FileStatusStore } from "./fileStatusStore";
import { updateBrowserStateVersion } from "./tabSync";

const filesStore = createStore("files-db", "files-store");

export const localStorageQuotaExceededAtom = atom(false);

class LocalFileManager extends FileManager {
  clearObsoleteFiles = async (opts: { currentFileIds: FileId[] }) => {
    const currentFileIds = new Set(opts.currentFileIds);
    await filesStore("readwrite", (store) => {
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const imageData = cursor.value as BinaryFileData;
        if (
          (!imageData.lastRetrieved ||
            Date.now() - imageData.lastRetrieved > 24 * 3600 * 1000) &&
          !currentFileIds.has(cursor.primaryKey as FileId)
        ) {
          cursor.delete();
        }
        cursor.continue();
      };
      return new Promise<void>((resolve, reject) => {
        store.transaction.oncomplete = () => resolve();
        store.transaction.onabort = () => reject(store.transaction.error);
        store.transaction.onerror = () => reject(store.transaction.error);
      });
    });
  };
}

const saveDataStateToLocalStorage = (
  elements: readonly ExcalidrawElement[],
  appState: AppState,
  isCloudScene = false,
) => {
  if (isCloudScene) {
    // In cloud SQLite mode, persistence is managed by SQLite and tab sync by BroadcastChannel.
    // Avoid serializing diagram elements into 5MB localStorage to eliminate quota errors and tab corruption.
    return;
  }
  const localStorageQuotaExceeded = appJotaiStore.get(
    localStorageQuotaExceededAtom,
  );
  try {
    const _appState = clearAppStateForLocalStorage(appState);

    if (
      _appState.openSidebar?.name === DEFAULT_SIDEBAR.name &&
      _appState.openSidebar.tab === CANVAS_SEARCH_TAB
    ) {
      _appState.openSidebar = null;
    }

    localStorage.setItem(
      STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS,
      JSON.stringify(getNonDeletedElements(elements)),
    );
    localStorage.setItem(
      STORAGE_KEYS.LOCAL_STORAGE_APP_STATE,
      JSON.stringify(_appState),
    );
    updateBrowserStateVersion(STORAGE_KEYS.VERSION_DATA_STATE);
    if (localStorageQuotaExceeded) {
      appJotaiStore.set(localStorageQuotaExceededAtom, false);
    }
  } catch (error: any) {
    // Unable to access window.localStorage
    console.error(error);
    if (isQuotaExceededError(error) && !localStorageQuotaExceeded) {
      appJotaiStore.set(localStorageQuotaExceededAtom, true);
    }
  }
};

const isQuotaExceededError = (error: any) => {
  return error instanceof DOMException && error.name === "QuotaExceededError";
};

export class LocalData {
  private static lastSavedFiles: BinaryFiles | null = null;

  private static _save = debounce(
    async (
      elements: readonly ExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles,
      onFilesSaved: () => void,
      isCloudScene = false,
    ) => {
      saveDataStateToLocalStorage(elements, appState, isCloudScene);

      if (this.lastSavedFiles !== files) {
        await this.fileStorage.saveFiles({
          elements,
          files,
        });
        this.lastSavedFiles = files;
      }
      onFilesSaved();
    },
    SAVE_TO_LOCAL_STORAGE_TIMEOUT,
  );

  /** Saves DataState, including files. Bails if saving is paused */
  static save = (
    elements: readonly ExcalidrawElement[],
    appState: AppState,
    files: BinaryFiles,
    onFilesSaved: () => void,
    isCloudScene = false,
  ) => {
    // we need to make the `isSavePaused` check synchronously (undebounced)
    if (!this.isSavePaused()) {
      this._save(elements, appState, files, onFilesSaved, isCloudScene);
    }
  };

  static flushSave = () => {
    this._save.flush();
  };

  static isSavePaused = () => {
    return document.hidden;
  };

  // ---------------------------------------------------------------------------

  static fileStorage = new LocalFileManager({
    onFileStatusChange: FileStatusStore.updateStatuses.bind(FileStatusStore),
    getFiles(ids) {
      return getMany(ids, filesStore).then(
        async (filesData: (BinaryFileData | undefined)[]) => {
          const loadedFiles: BinaryFileData[] = [];
          const erroredFiles = new Map<FileId, true>();

          const filesToSave: [FileId, BinaryFileData][] = [];

          filesData.forEach((data, index) => {
            const id = ids[index];
            if (data) {
              const _data: BinaryFileData = {
                ...data,
                lastRetrieved: Date.now(),
              };
              filesToSave.push([id, _data]);
              loadedFiles.push(_data);
            } else {
              erroredFiles.set(id, true);
            }
          });

          // save loaded files back to storage with updated `lastRetrieved`
          void setMany(filesToSave, filesStore).catch((error) => {
            console.warn(error);
          });

          return { loadedFiles, erroredFiles };
        },
      );
    },
    async saveFiles({ addedFiles }) {
      const savedFiles = new Map<FileId, BinaryFileData>();
      const erroredFiles = new Map<FileId, BinaryFileData>();

      // before we use `storage` event synchronization, let's update the flag
      // optimistically. Hopefully nothing fails, and an IDB read executed
      // before an IDB write finishes will read the latest value.
      updateBrowserStateVersion(STORAGE_KEYS.VERSION_FILES);

      await Promise.all(
        [...addedFiles].map(async ([id, fileData]) => {
          try {
            await set(id, fileData, filesStore);
            savedFiles.set(id, fileData);
          } catch (error: any) {
            console.error(error);
            erroredFiles.set(id, fileData);
          }
        }),
      );

      return { savedFiles, erroredFiles };
    },
  });
}
const LIBRARY_SYNC_CHANNEL_NAME = "excalidraw-library-sync";
const librarySyncSender = Math.random().toString(36).slice(2);

const subscribeLibrarySync = (onUpdate: () => void) => {
  if (typeof BroadcastChannel === "undefined") {
    return () => {};
  }
  try {
    const channel = new BroadcastChannel(LIBRARY_SYNC_CHANNEL_NAME);
    channel.onmessage = (event) => {
      if (event.data?.sender !== librarySyncSender) {
        onUpdate();
      }
    };
    return () => {
      channel.close();
    };
  } catch {
    return () => {};
  }
};

const notifyLibrarySync = () => {
  if (typeof BroadcastChannel === "undefined") {
    return;
  }
  try {
    const channel = new BroadcastChannel(LIBRARY_SYNC_CHANNEL_NAME);
    channel.postMessage({ sender: librarySyncSender });
    channel.close();
  } catch {
    // Ignore when BroadcastChannel is restricted.
  }
};

export class LibraryIndexedDBAdapter {
  static subscribe = subscribeLibrarySync;

  /** IndexedDB database and store name */
  private static idb_name = STORAGE_KEYS.IDB_LIBRARY;
  /** library data store key */
  private static key = "libraryData";

  private static store = createStore(
    `${LibraryIndexedDBAdapter.idb_name}-db`,
    `${LibraryIndexedDBAdapter.idb_name}-store`,
  );

  static async load() {
    const IDBData = await get<LibraryPersistedData>(
      LibraryIndexedDBAdapter.key,
      LibraryIndexedDBAdapter.store,
    );

    return IDBData || null;
  }

  static async save(data: LibraryPersistedData): Promise<void> {
    await set(LibraryIndexedDBAdapter.key, data, LibraryIndexedDBAdapter.store);
    notifyLibrarySync();
  }

  static async update(
    apply: (previous: LibraryPersistedData | null) => LibraryPersistedData,
  ): Promise<LibraryPersistedData> {
    let saved!: LibraryPersistedData;
    let changed = false;
    await update<LibraryPersistedData>(
      LibraryIndexedDBAdapter.key,
      (previous) => {
        saved = apply(previous ?? null);
        changed = saved !== previous;
        return saved;
      },
      LibraryIndexedDBAdapter.store,
    );
    if (changed) {
      notifyLibrarySync();
    }
    return saved;
  }
}

/** LS Adapter used only for migrating LS library data
 * to indexedDB */
export class LibraryLocalStorageMigrationAdapter {
  static load() {
    try {
      const LSData = localStorage.getItem(
        STORAGE_KEYS.__LEGACY_LOCAL_STORAGE_LIBRARY,
      );
      if (LSData != null) {
        const libraryItems: ImportedDataState["libraryItems"] =
          JSON.parse(LSData);
        if (libraryItems) {
          return { libraryItems };
        }
      }
    } catch {
      return null;
    }
    return null;
  }
  static clear() {
    try {
      localStorage.removeItem(STORAGE_KEYS.__LEGACY_LOCAL_STORAGE_LIBRARY);
    } catch {
      // Ignore storage access errors in restricted browser contexts.
    }
  }
}
