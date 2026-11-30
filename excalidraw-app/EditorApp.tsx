import {
  Excalidraw,
  CaptureUpdateAction,
  ExcalidrawAPIProvider,
  useExcalidrawAPI,
} from "@excalidraw/excalidraw";
import { useQuery } from "@tanstack/react-query";
import { ErrorDialog } from "@excalidraw/excalidraw/components/ErrorDialog";
import { debounce, resolvablePromise, isDevEnv } from "@excalidraw/common";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { t } from "@excalidraw/excalidraw/i18n";

import { isElementLink } from "@excalidraw/element";
import {
  restoreAppState,
  restoreElements,
} from "@excalidraw/excalidraw/data/restore";
import { newElementWith } from "@excalidraw/element";
import { isInitializedImageElement } from "@excalidraw/element";
import { useHandleLibrary } from "@excalidraw/excalidraw/data/library";

import type {
  FileId,
  NonDeletedExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawInitialDataState,
  UIAppState,
  ExcalidrawProps,
} from "@excalidraw/excalidraw/types";
import type { ResolutionType } from "@excalidraw/common/utility-types";
import type { ResolvablePromise } from "@excalidraw/common/utils";

import CustomStats from "./CustomStats";
import { useAtomValue } from "./app-jotai";
import { AppFooter } from "./components/AppFooter";
import { AppMainMenu } from "./components/AppMainMenu";
import { AppWelcomeScreen } from "./components/AppWelcomeScreen";
import {
  checkAuthStatus,
  saveFilesToCloud,
  fetchCloudScene,
  fetchCloudScenePage,
  fetchCloudFiles,
  createCloudScene,
  markCloudSceneOpened,
  saveCloudSceneThumbnail,
} from "./data/cloudStorage";

import type { CloudSceneData } from "./data/cloudStorage";

import { updateStaleImageStatuses } from "./data/FileManager";
import { FileStatusStore } from "./data/fileStatusStore";
import { prepareCloudSaveSnapshot } from "./data/prepareCloudSaveSnapshot";

import {
  LibraryIndexedDBAdapter,
  LibraryLocalStorageMigrationAdapter,
  LocalData,
  localStorageQuotaExceededAtom,
} from "./data/LocalData";
import { useHandleAppTheme } from "./useHandleAppTheme";
import { useAppLangCode } from "./app-language/language-state";
import DebugCanvas, {
  debugRenderer,
  isVisualDebuggerEnabled,
  loadSavedDebugState,
} from "./components/DebugCanvas";
import { createSceneThumbnail } from "./data/sceneThumbnail";
import {
  LatestThumbnailSaveQueue,
  type ThumbnailSnapshot,
} from "./data/thumbnailSaveQueue";

import { EditorTopRightUI } from "./components/EditorTopRightUI";
import { EditorCommandPalette } from "./components/EditorCommandPalette";
import { AppSidebar } from "./components/AppSidebar";
import { LazyOverwriteConfirmDialog } from "./components/LazyOverwriteConfirmDialog";
import { useEditorLifecycleSync } from "./data/useEditorLifecycleSync";
import {
  clearObsoleteLocalFiles,
  getCloudFileIds,
  initializeScene,
} from "./data/editorSceneInit";
import {
  CloudSaveQueue,
  canDiscardOtherCloudDrafts,
  getCloudPersistenceSignature,
  getCloudSceneLoadSignatures,
  getCloudSceneRecoveryData,
  remapSceneFileIds,
  subscribeCloudRealtime,
  subscribeCloudTabSync,
  type CloudDraftSummary,
  type CloudSaveStatus,
} from "./data/cloudSync";

import type { CloudSaveSnapshot } from "./data/cloudSync";
import { createCloudSceneRefreshGuard } from "./data/cloudSceneRefresh";
import { loadEditorFontStyles } from "./data/editorFontStyles";
import { useEditorSession } from "./editor/use-editor-session";

const EMPTY_DRAFTS: CloudDraftSummary[] = [];

const LazyAuthDialog = lazy(async () => {
  const { AuthDialog } = await import("./components/AuthDialog");
  return { default: AuthDialog };
});

const LazyCloudConflictDialog = lazy(async () => {
  const { CloudConflictDialog } =
    await import("./components/CloudConflictDialog");
  return { default: CloudConflictDialog };
});

const LazyCloudSceneDeletedDialog = lazy(async () => {
  const { CloudSceneDeletedDialog } =
    await import("./components/CloudSceneDeletedDialog");
  return { default: CloudSceneDeletedDialog };
});

window.EXCALIDRAW_THROTTLE_RENDER = true;

let isSelfEmbedding = false;

if (window.self !== window.top) {
  try {
    const parentUrl = new URL(document.referrer);
    const currentUrl = new URL(window.location.href);
    if (parentUrl.origin === currentUrl.origin) {
      isSelfEmbedding = true;
    }
  } catch (error) {
    // ignore
  }
}

const ExcalidrawWrapper = (props: {
  onNavigateHome?: () => void;
  initialCloudScene?: CloudSceneData | null;
}) => {
  const { initialCloudScene, onNavigateHome } = props;
  const excalidrawAPI = useExcalidrawAPI();
  const { controller: editorSession, snapshot: editorSessionSnapshot } =
    useEditorSession();

  const { editorTheme, appTheme, setAppTheme } = useHandleAppTheme();

  const [langCode, setLangCode] = useAppLangCode();

  // initial state
  // ---------------------------------------------------------------------------

  const initialStatePromiseRef = useRef<{
    promise: ResolvablePromise<ExcalidrawInitialDataState | null>;
  }>({ promise: null! });
  if (!initialStatePromiseRef.current.promise) {
    initialStatePromiseRef.current.promise =
      resolvablePromise<ExcalidrawInitialDataState | null>();
  }

  const debugCanvasRef = useRef<HTMLCanvasElement>(null);

  useHandleLibrary({
    excalidrawAPI,
    adapter: LibraryIndexedDBAdapter,
    // TODO maybe remove this in several months (shipped: 24-03-11)
    migrationAdapter: LibraryLocalStorageMigrationAdapter,
  });

  useEffect(() => {
    if (!window.name || window.name === "_excalidraw") {
      window.name = `_excalidraw_${Math.random().toString(36).slice(2, 10)}`;
    }
  }, []);

  const [, forceRefresh] = useState(false);

  useEffect(() => {
    if (isDevEnv()) {
      const debugState = loadSavedDebugState();

      if (debugState.enabled && !window.visualDebug) {
        window.visualDebug = {
          data: [],
        };
      } else {
        delete window.visualDebug;
      }
      forceRefresh((prev) => !prev);
    }
  }, [excalidrawAPI]);

  // Cloud Whiteboard (SQLite) State & Handlers
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const authSceneIdsRef = useRef(new Set<string>());
  const [showOtherDrafts, setShowOtherDrafts] = useState(false);
  const [selectedDraftId, setSelectedDraftId] = useState("");
  const currentSceneId = editorSessionSnapshot.context.sceneId;
  const cloudBootstrapError = editorSessionSnapshot.context.bootstrapError;
  const errorMessage = editorSessionSnapshot.context.error;
  const deletedRecoveryVersion =
    editorSessionSnapshot.context.deletedRecoveryVersion;
  const isRecoveringDeletedScene = editorSessionSnapshot.context.recovering;
  const cloudConflicts = editorSessionSnapshot.context.conflicts;
  const isCloudConflictDismissed =
    editorSessionSnapshot.context.conflictDismissed;
  const cloudSaveStatus = editorSessionSnapshot.context.saveStatus;
  const setCloudSaveStatus = useCallback(
    (status: CloudSaveStatus) => {
      editorSession.setSaveStatus(status);
    },
    [editorSession],
  );
  const setErrorMessage = useCallback(
    (message: string) => {
      editorSession.setError(message);
    },
    [editorSession],
  );
  const setIsCloudConflictDismissed = useCallback(
    (dismissed: boolean) => {
      editorSession.dismissConflict(dismissed);
    },
    [editorSession],
  );
  const cloudPersistenceSignatureRef = useRef<string | null>(null);
  const cloudPersistenceDirtyRef = useRef(true);
  const savedStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const isApplyingCloudSceneRef = useRef(false);
  const cloudSceneLoadingRef = useRef<{
    generation: number;
    sceneId: string;
    edited: boolean;
  } | null>(null);
  const persistenceSceneIdRef = useRef<string | null>(null);
  const onCloudSaveDrainedRef = useRef<((sceneId: string) => void) | null>(
    null,
  );
  const cloudFileLoadControllerRef = useRef<AbortController | null>(null);
  const cloudSceneViewportTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const thumbnailVersionRef = useRef(0);
  const thumbnailSaveQueue = useMemo(
    () => new LatestThumbnailSaveQueue<ThumbnailSnapshot>(),
    [],
  );
  const authWaitersRef = useRef<Array<(authenticated: boolean) => void>>([]);
  const initialSceneDataRef = useRef<ResolutionType<
    typeof initializeScene
  > | null>(null);
  const initialSceneInitializedRef = useRef(false);
  const initialSceneImagesLoadedRef = useRef(false);

  const reloadSceneFonts = useCallback(
    (loadId?: number) => {
      const api = excalidrawAPI;
      if (!api || api.isDestroyed) {
        return;
      }
      void loadEditorFontStyles()
        .then(() => {
          if (
            api.isDestroyed ||
            (loadId !== undefined && !editorSession.isCurrentApply(loadId))
          ) {
            return;
          }
          return api.reloadSceneFonts();
        })
        .catch((error) => console.warn("加载编辑器字体失败", error));
    },
    [editorSession, excalidrawAPI],
  );

  useEffect(() => {
    reloadSceneFonts();
  }, [reloadSceneFonts]);

  const syncPersistenceScene = useCallback(
    (sceneId: string | null) => {
      if (persistenceSceneIdRef.current === sceneId) {
        return;
      }
      persistenceSceneIdRef.current = sceneId;
      cloudPersistenceSignatureRef.current = null;
      cloudPersistenceDirtyRef.current = true;
      if (savedStatusTimerRef.current) {
        clearTimeout(savedStatusTimerRef.current);
        savedStatusTimerRef.current = null;
      }
      setCloudSaveStatus("idle");
    },
    [setCloudSaveStatus],
  );

  const showSavedStatus = useCallback(
    (sceneId: string) => {
      if (editorSession.getSceneId() !== sceneId) {
        return;
      }
      setCloudSaveStatus("saved");
      if (savedStatusTimerRef.current) {
        clearTimeout(savedStatusTimerRef.current);
      }
      savedStatusTimerRef.current = setTimeout(() => {
        if (editorSession.getSceneId() === sceneId) {
          setCloudSaveStatus("idle");
        }
        savedStatusTimerRef.current = null;
      }, 2000);
    },
    [editorSession, setCloudSaveStatus],
  );

  const saveThumbnailDebounced = useMemo(
    () =>
      debounce(
        (snapshot: ThumbnailSnapshot) =>
          thumbnailSaveQueue.schedule(
            snapshot,
            createSceneThumbnail,
            (sceneId, blob) =>
              saveCloudSceneThumbnail(
                sceneId,
                blob,
                snapshot.thumbnailVersion,
                snapshot.revision,
              ),
            (error) => console.warn("画板缩略图保存失败", error),
          ),
        1500,
      ),
    [thumbnailSaveQueue],
  );

  const cloudSaveQueue = useMemo(
    () =>
      new CloudSaveQueue({
        onDrained: (sceneId) => onCloudSaveDrainedRef.current?.(sceneId),
        onSnapshotSaved: (snapshot, revision) => {
          const thumbnailVersion = Math.max(
            Date.now(),
            thumbnailVersionRef.current + 1,
          );
          thumbnailVersionRef.current = thumbnailVersion;
          saveThumbnailDebounced({ ...snapshot, revision, thumbnailVersion });
        },
        onAuthRequired: (sceneId) => {
          authSceneIdsRef.current.add(sceneId);
          setIsAuthOpen(true);
        },
        onConflict: (sceneId, snapshot) => {
          editorSession.addConflict(sceneId, snapshot);
        },
        onSceneUnavailable: () => {
          editorSession.bumpDeletedRecoveryVersion();
        },
        onError: (error) => {
          setCloudSaveStatus("error");
          console.error("云端自动保存失败", error);
        },
        onStatusChange: (sceneId, status) => {
          if (editorSession.getSceneId() === sceneId) {
            setCloudSaveStatus(status);
            if (status === "saved") {
              showSavedStatus(sceneId);
            }
          }
        },
      }),
    [
      editorSession,
      saveThumbnailDebounced,
      setCloudSaveStatus,
      showSavedStatus,
    ],
  );
  const deletedRecoveries = useMemo(() => {
    void deletedRecoveryVersion;
    return cloudSaveQueue.getUnavailableScenes();
  }, [cloudSaveQueue, deletedRecoveryVersion]);
  const otherDraftsQuery = useQuery({
    queryKey: ["editor", "otherDrafts", currentSceneId],
    queryFn: () => cloudSaveQueue.listOtherDrafts(),
    enabled: Boolean(currentSceneId),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const otherDrafts = otherDraftsQuery.data ?? EMPTY_DRAFTS;
  const otherDraft =
    otherDrafts.find((draft) => draft.key === selectedDraftId) ??
    otherDrafts[0];
  const refetchOtherDrafts = otherDraftsQuery.refetch;
  const refreshOtherDrafts = useCallback(async () => {
    const result = await refetchOtherDrafts();
    return result.data ?? [];
  }, [refetchOtherDrafts]);

  useEffect(() => {
    if (!currentSceneId) return;
    const refresh = () => {
      if (document.hidden) return;
      void refreshOtherDrafts().catch((error) =>
        console.warn("读取本地草稿列表失败", error),
      );
    };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [currentSceneId, refreshOtherDrafts]);

  const openOtherDrafts = useCallback(async () => {
    try {
      setShowOtherDrafts((await refreshOtherDrafts()).length > 0);
    } catch (error: any) {
      setErrorMessage(error?.message || "读取本地草稿列表失败");
    }
  }, [refreshOtherDrafts, setErrorMessage]);

  useEffect(() => {
    cloudSaveQueue.activate();
    return () => cloudSaveQueue.dispose();
  }, [cloudSaveQueue]);

  useEffect(
    () => () => {
      cloudFileLoadControllerRef.current?.abort();
      cloudFileLoadControllerRef.current = null;
      if (savedStatusTimerRef.current) {
        clearTimeout(savedStatusTimerRef.current);
        savedStatusTimerRef.current = null;
      }
      if (cloudSceneViewportTimerRef.current) {
        clearTimeout(cloudSceneViewportTimerRef.current);
        cloudSceneViewportTimerRef.current = null;
      }
      saveThumbnailDebounced.cancel();
      thumbnailSaveQueue.cancel();
    },
    [saveThumbnailDebounced, thumbnailSaveQueue],
  );

  useEffect(() => {
    const retryCloudSave = () => {
      cloudSaveQueue.retryPending();
      const sceneId = editorSession.getSceneId();
      if (sceneId) {
        void cloudSaveQueue.flush(sceneId);
      }
    };
    window.addEventListener("online", retryCloudSave);
    return () => window.removeEventListener("online", retryCloudSave);
  }, [cloudSaveQueue, editorSession]);

  const loadCloudFilesIntoScene = useCallback(
    async (
      elements: readonly any[],
      sceneId?: string,
      loadId = editorSession.getApplyGeneration(),
      revalidate = true,
    ) => {
      if (!excalidrawAPI) {
        return;
      }
      cloudFileLoadControllerRef.current?.abort();
      cloudFileLoadControllerRef.current = null;
      const sceneFileIds = getCloudFileIds(elements);
      const existingFiles = excalidrawAPI.getFiles();
      const fileIds = sceneFileIds.filter(
        (fileId) => revalidate || !existingFiles[fileId]?.dataURL,
      );
      if (!fileIds.length) {
        clearObsoleteLocalFiles(sceneFileIds);
        return;
      }
      const loadToken = FileStatusStore.beginLoading(fileIds);
      const loadController = new AbortController();
      cloudFileLoadControllerRef.current = loadController;
      try {
        const { loadedFiles, erroredFiles } = await fetchCloudFiles(fileIds, {
          signal: loadController.signal,
          existingFiles,
        });
        if (
          (sceneId &&
            editorSession.getSceneId() &&
            editorSession.getSceneId() !== sceneId) ||
          !editorSession.isCurrentApply(loadId)
        ) {
          FileStatusStore.cancelLoading(loadToken);
          return;
        }
        // A local import can replace an attachment while its remote version
        // is loading. Keep that edit rather than applying the older response.
        const currentFiles = excalidrawAPI.getFiles();
        excalidrawAPI.addFiles(
          loadedFiles.filter(
            (file) => currentFiles[file.id] === existingFiles[file.id],
          ),
          { replace: true },
        );
        updateStaleImageStatuses({
          excalidrawAPI,
          erroredFiles,
          elements: excalidrawAPI.getSceneElementsIncludingDeleted(),
        });
        FileStatusStore.finishLoading(loadToken, [
          ...loadedFiles.map(
            (file) => [file.id, "loaded"] as [FileId, "loaded"],
          ),
          ...[...erroredFiles.keys()].map(
            (id) => [id, "error"] as [FileId, "error"],
          ),
        ]);
        clearObsoleteLocalFiles(sceneFileIds);
      } catch (error: any) {
        const isStale = Boolean(
          (sceneId &&
            editorSession.getSceneId() &&
            editorSession.getSceneId() !== sceneId) ||
          !editorSession.isCurrentApply(loadId),
        );
        if (
          !isStale &&
          !loadController.signal.aborted &&
          error?.status === 401
        ) {
          const blockedSceneId = sceneId || editorSession.getSceneId();
          if (blockedSceneId) {
            authSceneIdsRef.current.add(blockedSceneId);
          }
          setIsAuthOpen(true);
        }
        if (isStale || loadController.signal.aborted) {
          FileStatusStore.cancelLoading(loadToken);
        } else {
          FileStatusStore.finishLoading(
            loadToken,
            fileIds.map((id) => [id, "error"] as [FileId, "error"]),
          );
        }
      } finally {
        if (cloudFileLoadControllerRef.current === loadController) {
          cloudFileLoadControllerRef.current = null;
        }
      }
    },
    [editorSession, excalidrawAPI],
  );

  const enqueueCloudSceneSnapshot = useCallback(
    (
      sceneId: string,
      elements: readonly OrderedExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles,
    ) => {
      const referencedFiles: BinaryFiles = {};
      const fileIds = getCloudFileIds(elements);
      for (const fileId of fileIds) {
        const file = files[fileId];
        if (file) {
          referencedFiles[fileId] = file;
        }
      }
      const name = excalidrawAPI?.getName() || "未命名白板";
      const persistedAppState = {
        viewBackgroundColor: appState.viewBackgroundColor,
        gridSize: appState.gridSize,
      };
      const persistedElements = elements.filter(
        (element: any) => element?.isDeleted !== true,
      );
      const signature = getCloudPersistenceSignature(
        name,
        persistedElements,
        persistedAppState,
        referencedFiles,
        fileIds,
      );
      if (signature === cloudPersistenceSignatureRef.current) {
        cloudPersistenceDirtyRef.current = false;
        return;
      }

      cloudPersistenceSignatureRef.current = signature;
      cloudPersistenceDirtyRef.current = false;
      cloudSaveQueue.enqueue({
        sceneId,
        name,
        elements: persistedElements,
        appState: persistedAppState,
        files: referencedFiles,
      });
    },
    [cloudSaveQueue, excalidrawAPI],
  );

  const loadSelectedCloudScene = useCallback(
    async (
      sceneId: string,
      updateUrl = true,
      prefetchedCloudScene?: CloudSceneData,
      onConflictReload?: (revision: number) => void,
    ) => {
      const openingScene = editorSession.getSceneId() !== sceneId;
      const requestGeneration = editorSession.beginLoad(sceneId);
      const canApplyRefresh =
        excalidrawAPI &&
        editorSession.getSceneId() === sceneId &&
        !onConflictReload
          ? createCloudSceneRefreshGuard(() => {
              const appState = excalidrawAPI.getAppState();
              return {
                sceneId: editorSession.getSceneId(),
                revision: cloudSaveQueue.getRevision(sceneId),
                // Attachment hydration can change the file cache without editing the canvas.
                signature: getCloudPersistenceSignature(
                  excalidrawAPI.getName() || "未命名白板",
                  excalidrawAPI
                    .getSceneElements()
                    .filter((element) => !element.isDeleted),
                  {
                    viewBackgroundColor: appState.viewBackgroundColor,
                    gridSize: appState.gridSize,
                  },
                  {},
                  [],
                ),
                hasPending:
                  cloudSaveQueue.hasPending(sceneId) ||
                  Boolean(cloudSceneLoadingRef.current?.edited),
              };
            })
          : null;
      if (openingScene) await cloudSaveQueue.restoreScene(sceneId);
      const recoveredSnapshot = openingScene
        ? cloudSaveQueue.getPendingSnapshot(sceneId)
        : null;
      const remoteData =
        prefetchedCloudScene?.id === sceneId
          ? prefetchedCloudScene
          : await fetchCloudScene(sceneId);
      // The pending local edit is the scene the user must continue editing.
      // Loading only the server baseline would let the next edit overwrite
      // the recovered save, even after that save succeeds.
      const cloudData = getCloudSceneRecoveryData(
        remoteData,
        recoveredSnapshot,
      );
      if (!excalidrawAPI || excalidrawAPI.isDestroyed) {
        throw new Error("编辑器尚未初始化");
      }
      if (!editorSession.isCurrentLoad(sceneId, requestGeneration)) {
        return cloudData;
      }
      // An edit can start and even finish saving while the fetch is in flight.
      // Keep that canvas and its queue revision rather than applying stale data.
      if (canApplyRefresh && !canApplyRefresh()) {
        editorSession.cancelLoad(requestGeneration);
        return cloudData;
      }

      const elements = restoreElements(cloudData.elements, null, {
        repairBindings: true,
        deleteInvisibleElements: true,
      });
      const restoredAppState = restoreAppState(
        { ...cloudData.appState, name: cloudData.name },
        excalidrawAPI.getAppState(),
      );

      // Applying the scene advances the generation so hydration work from the
      // previous canvas cannot write into the new one.
      const applyGeneration = editorSession.finishLoad(
        sceneId,
        requestGeneration,
      );
      if (applyGeneration === null) {
        return cloudData;
      }
      if (cloudSceneViewportTimerRef.current) {
        clearTimeout(cloudSceneViewportTimerRef.current);
        cloudSceneViewportTimerRef.current = null;
      }
      editorSession.clearBootstrapError();
      if (updateUrl) {
        window.history.replaceState(
          {},
          "",
          `${window.location.pathname}?id=${encodeURIComponent(sceneId)}`,
        );
      }

      isApplyingCloudSceneRef.current = true;
      cloudSaveQueue.setRevision(
        sceneId,
        recoveredSnapshot?.baseRevision ?? cloudData.revision,
      );
      syncPersistenceScene(sceneId);
      if (openingScene && cloudSaveQueue.reopenScene(sceneId)) {
        editorSession.bumpDeletedRecoveryVersion();
      }
      cloudSceneLoadingRef.current = {
        generation: applyGeneration,
        sceneId,
        edited: false,
      };
      let editedDuringLoad: boolean;
      try {
        excalidrawAPI.updateScene({
          elements,
          appState: restoredAppState,
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        reloadSceneFonts(applyGeneration);
        onConflictReload?.(remoteData.revision);
        if (recoveredSnapshot) {
          excalidrawAPI.addFiles(Object.values(recoveredSnapshot.files), {
            replace: true,
          });
        }
        // Recovered files are unsaved local edits, so only fetch missing files.
        await loadCloudFilesIntoScene(
          elements,
          sceneId,
          applyGeneration,
          !recoveredSnapshot,
        );
        editedDuringLoad = Boolean(
          cloudSceneLoadingRef.current?.generation === applyGeneration &&
          cloudSceneLoadingRef.current.edited,
        );
        if (
          editorSession.isCurrentApply(applyGeneration) &&
          cloudData.elements.length
        ) {
          cloudSceneViewportTimerRef.current = setTimeout(() => {
            cloudSceneViewportTimerRef.current = null;
            if (
              editorSession.isCurrentApply(applyGeneration) &&
              editorSession.getSceneId() === sceneId &&
              !excalidrawAPI.isDestroyed
            ) {
              excalidrawAPI.setViewport({
                target: cloudData.elements,
                fit: "scale-down",
                animation: true,
              });
            }
          }, 50);
        }
      } finally {
        if (editorSession.isCurrentApply(applyGeneration)) {
          isApplyingCloudSceneRef.current = false;
          cloudSceneLoadingRef.current = null;
        }
      }
      if (!editorSession.isCurrentApply(applyGeneration)) {
        return cloudData;
      }
      if (openingScene) {
        void markCloudSceneOpened(sceneId).catch((error) => {
          console.warn("最近打开时间更新失败", error);
        });
      }
      const currentElements = excalidrawAPI.getSceneElementsIncludingDeleted();
      const currentAppState = excalidrawAPI.getAppState();
      const currentFiles = excalidrawAPI.getFiles();
      const { baselineSignature, hasChanges } = getCloudSceneLoadSignatures(
        {
          name: cloudData.name,
          elements: elements.filter(
            (element: any) => element?.isDeleted !== true,
          ),
          appState: {
            viewBackgroundColor: restoredAppState.viewBackgroundColor,
            gridSize: restoredAppState.gridSize,
          },
          // Loading can add the remote files while the user is editing. Use
          // the same completed file set for both signatures so hydration alone
          // does not look like an edit.
          files: currentFiles,
        },
        {
          name: excalidrawAPI.getName() || "未命名白板",
          elements: currentElements.filter(
            (element: any) => element?.isDeleted !== true,
          ),
          appState: {
            viewBackgroundColor: currentAppState.viewBackgroundColor,
            gridSize: currentAppState.gridSize,
          },
          files: currentFiles,
        },
        editedDuringLoad,
      );
      cloudPersistenceSignatureRef.current = baselineSignature;
      cloudPersistenceDirtyRef.current = false;
      if (editedDuringLoad && hasChanges) {
        cloudPersistenceDirtyRef.current = true;
        enqueueCloudSceneSnapshot(
          sceneId,
          currentElements,
          currentAppState,
          currentFiles,
        );
      }
      return cloudData;
    },
    [
      cloudSaveQueue,
      excalidrawAPI,
      enqueueCloudSceneSnapshot,
      loadCloudFilesIntoScene,
      reloadSceneFonts,
      editorSession,
      syncPersistenceScene,
    ],
  );

  const createCurrentCloudSnapshot = useCallback(() => {
    const sceneId = editorSession.getSceneId();
    if (!sceneId || !excalidrawAPI) {
      return null;
    }
    const elements = excalidrawAPI.getSceneElementsIncludingDeleted();
    const appState = excalidrawAPI.getAppState();
    const allFiles = excalidrawAPI.getFiles();
    const files: BinaryFiles = {};
    for (const fileId of getCloudFileIds(elements)) {
      const file = allFiles[fileId];
      if (file) {
        files[fileId] = file;
      }
    }
    return {
      sceneId,
      name: excalidrawAPI.getName() || "未命名白板",
      elements,
      appState: {
        viewBackgroundColor: appState.viewBackgroundColor,
        gridSize: appState.gridSize,
      },
      files,
    } as CloudSaveSnapshot;
  }, [editorSession, excalidrawAPI]);

  const saveCurrentCloudScene = useCallback(async () => {
    const snapshot = createCurrentCloudSnapshot();
    if (!snapshot || !excalidrawAPI) {
      return false;
    }
    const applyGeneration = editorSession.getApplyGeneration();
    try {
      const persistedSnapshot = await prepareCloudSaveSnapshot(
        createCurrentCloudSnapshot,
        () =>
          editorSession.getSceneId() === snapshot.sceneId &&
          editorSession.isCurrentApply(applyGeneration),
      );
      const signature = getCloudPersistenceSignature(
        persistedSnapshot.name,
        persistedSnapshot.elements,
        persistedSnapshot.appState,
        persistedSnapshot.files,
      );
      // Explicit save/navigation also flushes recovered or queued edits, but
      // opening and leaving an unchanged board must not increment its revision.
      if (signature !== cloudPersistenceSignatureRef.current) {
        cloudSaveQueue.enqueue(persistedSnapshot);
      }
      const status = await cloudSaveQueue.flush(persistedSnapshot.sceneId);
      if (
        status === "saved" ||
        (status === "idle" &&
          !cloudSaveQueue.hasPending(persistedSnapshot.sceneId))
      ) {
        showSavedStatus(persistedSnapshot.sceneId);
        const currentSnapshot = createCurrentCloudSnapshot();
        // A later edit may have been queued while flush awaited the network.
        // Do not replace its baseline or clear its dirty flag with this save.
        if (
          currentSnapshot?.sceneId === snapshot.sceneId &&
          editorSession.isCurrentApply(applyGeneration) &&
          getCloudPersistenceSignature(
            currentSnapshot.name,
            currentSnapshot.elements.filter((element) => !element.isDeleted),
            currentSnapshot.appState,
            currentSnapshot.files,
          ) === signature
        ) {
          cloudPersistenceSignatureRef.current = signature;
          cloudPersistenceDirtyRef.current = false;
        }
        // Saving the body schedules its preview with the committed revision.
        // Flush that debounce afterwards so navigation retains the latest preview.
        await saveThumbnailDebounced.flush();
        await thumbnailSaveQueue.flush();
        return true;
      }
      return false;
    } catch (error: any) {
      setCloudSaveStatus("error");
      setErrorMessage(error?.message || "保存云端画板失败");
      return false;
    }
  }, [
    cloudSaveQueue,
    createCurrentCloudSnapshot,
    editorSession,
    excalidrawAPI,
    saveThumbnailDebounced,
    setCloudSaveStatus,
    setErrorMessage,
    showSavedStatus,
    thumbnailSaveQueue,
  ]);

  const bootstrapCloud = useCallback(() => {
    return editorSession
      .runBootstrap(async () => {
        if (!excalidrawAPI) {
          return;
        }

        editorSession.clearBootstrapError();
        await initialStatePromiseRef.current.promise;
        const status = await checkAuthStatus();
        if (status.authRequired && !status.authenticated) {
          setIsAuthOpen(true);
          return;
        }

        const requestedId = new URLSearchParams(window.location.search).get(
          "id",
        );
        if (requestedId) {
          try {
            await loadSelectedCloudScene(
              requestedId,
              false,
              initialSceneDataRef.current?.cloudScene,
            );
            cloudSaveQueue.resumePending();
            return;
          } catch (error: any) {
            if (error?.status !== 400 && error?.status !== 404) {
              throw error;
            }
            window.history.replaceState({}, "", window.location.pathname);
          }
        }

        const page = await fetchCloudScenePage({ limit: 1 });
        let scene = page.items[0];
        if (!scene) {
          const elements = excalidrawAPI.getSceneElementsIncludingDeleted();
          const files: BinaryFiles = {};
          for (const fileId of getCloudFileIds(elements)) {
            const file = excalidrawAPI.getFiles()[fileId];
            if (file) {
              files[fileId] = file;
            }
          }
          const replacements = await saveFilesToCloud(files, {
            preserveExisting: true,
          });
          scene = await createCloudScene({
            name: excalidrawAPI.getName() || "我的画板",
            elements: remapSceneFileIds(elements, replacements),
            appState: {
              viewBackgroundColor:
                excalidrawAPI.getAppState().viewBackgroundColor,
              gridSize: excalidrawAPI.getAppState().gridSize,
            },
          });
        }
        await loadSelectedCloudScene(scene.id);
        cloudSaveQueue.resumePending();
      })
      .catch((error: any) => {
        if (error?.status === 401) {
          setIsAuthOpen(true);
        } else {
          editorSession.setBootstrapError(
            error?.message || "初始化云端画板失败",
          );
        }
      });
  }, [cloudSaveQueue, editorSession, excalidrawAPI, loadSelectedCloudScene]);

  useEffect(() => {
    if (!excalidrawAPI) {
      return;
    }
    void bootstrapCloud();
  }, [bootstrapCloud, excalidrawAPI]);

  const handleSceneDeleted = useCallback(
    async (sceneId: string) => {
      const recovery = cloudSaveQueue.preserveForRecovery(sceneId);
      if (recovery) {
        editorSession.bumpDeletedRecoveryVersion();
      } else {
        cloudSaveQueue.cancel(sceneId);
      }
      if (editorSession.getSceneId() !== sceneId) {
        return;
      }
      editorSession.markDeleted(sceneId);
      cloudFileLoadControllerRef.current?.abort();
      cloudSceneLoadingRef.current = null;
      isApplyingCloudSceneRef.current = false;
      syncPersistenceScene(null);
      window.history.replaceState({}, "", window.location.pathname);
      try {
        const page = await fetchCloudScenePage({ limit: 1 });
        const nextScene =
          page.items[0] || (await createCloudScene({ name: "我的画板" }));
        await loadSelectedCloudScene(nextScene.id);
        cloudSaveQueue.resumePending();
      } catch (error: any) {
        if (error?.status === 401) {
          setIsAuthOpen(true);
        } else {
          setErrorMessage(error?.message || "删除画板后切换失败");
        }
      }
    },
    [
      cloudSaveQueue,
      editorSession,
      loadSelectedCloudScene,
      setErrorMessage,
      syncPersistenceScene,
    ],
  );

  const resolveCloudConflict = useCallback(
    async (keepLocal: boolean) => {
      const cloudConflict = cloudConflicts[0];
      if (
        !cloudConflict ||
        editorSession.getSnapshot().context.resolvingConflict
      ) {
        return;
      }
      editorSession.setResolvingConflict(true);
      try {
        const { sceneId } = cloudConflict;
        const remote = await fetchCloudScene(sceneId, { forceRefresh: true });
        if (!keepLocal && editorSession.getSceneId() === sceneId) {
          let applied = false;
          await loadSelectedCloudScene(sceneId, false, remote, (revision) => {
            cloudSaveQueue.resolveConflict(sceneId, revision, false);
            applied = true;
          });
          if (!applied) return;
        } else {
          cloudSaveQueue.resolveConflict(sceneId, remote.revision, keepLocal);
        }
        editorSession.resolveConflict(cloudConflict.sceneId);
      } catch (error: any) {
        if (error?.status === 401) {
          authSceneIdsRef.current.add(cloudConflict.sceneId);
          setIsAuthOpen(true);
        } else if (error?.status === 404) {
          void handleSceneDeleted(cloudConflict.sceneId);
          editorSession.resolveConflict(cloudConflict.sceneId);
        } else {
          setErrorMessage(error?.message || "处理云端冲突失败");
        }
      } finally {
        editorSession.setResolvingConflict(false);
      }
    },
    [
      cloudConflicts,
      cloudSaveQueue,
      editorSession,
      handleSceneDeleted,
      loadSelectedCloudScene,
      setErrorMessage,
    ],
  );

  const recoverDeletedScene = useCallback(async () => {
    const deleted = deletedRecoveries[0];
    if (
      (!deleted && !otherDraft) ||
      editorSession.getSnapshot().context.recovering
    ) {
      return;
    }
    editorSession.startRecovery();
    try {
      const draft = deleted
        ? cloudSaveQueue.getPendingSnapshot(deleted.sceneId)
        : await cloudSaveQueue.readOtherDraft(otherDraft!.key);
      if (!draft) return;
      const replacements = await saveFilesToCloud(draft.files, {
        forceUpload: true,
        preserveExisting: true,
      });
      const scene = await createCloudScene({
        name: `${draft.name}（恢复）`.slice(0, 120),
        elements: remapSceneFileIds(draft.elements, replacements),
        appState: draft.appState,
        ...(draft.persistenceId
          ? { idempotencyKey: `draft-${draft.persistenceId}` }
          : {}),
      });
      if (deleted) {
        cloudSaveQueue.cancel(deleted.sceneId);
        editorSession.bumpDeletedRecoveryVersion();
        await loadSelectedCloudScene(scene.id);
      } else {
        setShowOtherDrafts(false);
        excalidrawAPI?.setToast({ message: "草稿已恢复为新画板" });
        await cloudSaveQueue.forgetOtherDraft(otherDraft!, draft);
        await refreshOtherDrafts();
      }
    } catch (error: any) {
      setErrorMessage(error?.message || "恢复本地草稿失败");
    } finally {
      editorSession.finishRecovery();
    }
  }, [
    cloudSaveQueue,
    deletedRecoveries,
    editorSession,
    excalidrawAPI,
    loadSelectedCloudScene,
    otherDraft,
    refreshOtherDrafts,
    setErrorMessage,
  ]);

  const discardDeletedSceneRecovery = useCallback(() => {
    const recovery = deletedRecoveries[0];
    if (!recovery || editorSession.getSnapshot().context.recovering) {
      return;
    }
    cloudSaveQueue.cancel(recovery.sceneId);
    editorSession.bumpDeletedRecoveryVersion();
    if (editorSession.getSceneId() === recovery.sceneId) {
      void handleSceneDeleted(recovery.sceneId);
    }
  }, [cloudSaveQueue, deletedRecoveries, editorSession, handleSceneDeleted]);

  useEffect(() => {
    const sceneId = currentSceneId;
    if (!sceneId) {
      return;
    }

    let latestRemoteRevision = 0;
    let closed = false;
    let refreshing = false;
    let refreshAgain = false;
    const isCurrent = () => !closed && editorSession.getSceneId() === sceneId;

    const refreshIfNeeded = () => {
      if (
        !isCurrent() ||
        cloudSaveQueue.hasPending(sceneId) ||
        latestRemoteRevision <= (cloudSaveQueue.getRevision(sceneId) ?? 0)
      ) {
        return;
      }
      if (refreshing) {
        refreshAgain = true;
        return;
      }
      refreshing = true;
      void loadSelectedCloudScene(sceneId, false)
        .catch((error: any) => {
          if (!isCurrent()) return;
          if (error?.status === 401) {
            authSceneIdsRef.current.add(sceneId);
            setIsAuthOpen(true);
          } else if (error?.status === 404) {
            void handleSceneDeleted(sceneId);
          } else {
            setErrorMessage(error?.message || "同步远端画板失败");
          }
        })
        .finally(() => {
          refreshing = false;
          if (refreshAgain) {
            refreshAgain = false;
            refreshIfNeeded();
          }
        });
    };

    const recordRemoteRevision = (revision: number) => {
      if (!Number.isSafeInteger(revision)) return;
      latestRemoteRevision = Math.max(latestRemoteRevision, revision);
      refreshIfNeeded();
    };

    onCloudSaveDrainedRef.current = (savedSceneId) => {
      if (savedSceneId === sceneId) refreshIfNeeded();
    };
    const unsubscribeTab = subscribeCloudTabSync((message) => {
      if (
        !isCurrent() ||
        !("sceneId" in message) ||
        message.sceneId !== sceneId
      ) {
        return;
      }
      if (message.type === "scene_saved" || message.type === "scene_renamed") {
        recordRemoteRevision(message.revision);
      } else if (message.type === "scene_deleted") {
        void handleSceneDeleted(sceneId);
      }
    });
    const unsubscribeRealtime = subscribeCloudRealtime(sceneId, (event) => {
      if (
        !isCurrent() ||
        event.type !== "scene_changed" ||
        event.sceneId !== sceneId
      ) {
        return;
      }
      if (event.changeKind === "deleted") {
        void handleSceneDeleted(sceneId);
      } else if (event.changeKind !== "thumbnail") {
        recordRemoteRevision(event.revision);
      }
    });

    return () => {
      closed = true;
      onCloudSaveDrainedRef.current = null;
      unsubscribeRealtime();
      unsubscribeTab();
    };
  }, [
    cloudSaveQueue,
    currentSceneId,
    editorSession,
    handleSceneDeleted,
    loadSelectedCloudScene,
    setErrorMessage,
  ]);

  useEffect(() => {
    if (
      typeof navigator !== "undefined" &&
      navigator.storage &&
      typeof navigator.storage.estimate === "function"
    ) {
      navigator.storage
        .estimate()
        .then((estimate) => {
          if (estimate.quota && estimate.usage) {
            const percentUsed = (estimate.usage / estimate.quota) * 100;
            if (percentUsed > 85) {
              console.warn(
                `[Storage] 浏览器存储空间使用率已达 ${percentUsed.toFixed(
                  1,
                )}%，建议通过云端 SQLite 管理并保存画板。`,
              );
            }
          }
        })
        .catch(() => {});
    }
  }, []);

  // ---------------------------------------------------------------------------
  // Hoisted loadImages
  // ---------------------------------------------------------------------------
  const loadImages = useCallback(
    (data: ResolutionType<typeof initializeScene>, isInitialLoad = false) => {
      if (!data.scene || !excalidrawAPI || data.cloudScene) {
        return;
      }

      const fileIds: FileId[] = [];
      for (const element of data.scene.elements || []) {
        if (isInitializedImageElement(element)) {
          fileIds.push(element.fileId);
        }
      }

      if (isInitialLoad) {
        if (fileIds.length) {
          LocalData.fileStorage
            .getFiles(fileIds)
            .then(async ({ loadedFiles, erroredFiles }) => {
              if (excalidrawAPI.isDestroyed) {
                return;
              }
              if (loadedFiles.length) {
                excalidrawAPI.addFiles(loadedFiles);
              }
              updateStaleImageStatuses({
                excalidrawAPI,
                erroredFiles,
                elements: excalidrawAPI.getSceneElementsIncludingDeleted(),
              });
            })
            .catch((error) => {
              console.warn("加载本地附件失败", error);
            });
        }
        // on fresh load, clear unused files from IDB (from previous
        // session)
        LocalData.fileStorage
          .clearObsoleteFiles({
            currentFileIds: fileIds,
          })
          .catch((error) => {
            console.warn("清理过期本地附件失败", error);
          });
      }
    },
    [excalidrawAPI],
  );

  useEffect(() => {
    if (initialSceneInitializedRef.current) {
      return;
    }
    initialSceneInitializedRef.current = true;

    initializeScene(initialCloudScene)
      .then((data) => {
        initialSceneDataRef.current = data;
        initialStatePromiseRef.current.promise.resolve(data.scene);
      })
      .catch((error) => {
        console.error("Failed to initialize the local scene:", error);
        initialStatePromiseRef.current.promise.resolve(null);
      });
  }, [initialCloudScene]);

  useEffect(() => {
    if (
      !excalidrawAPI ||
      !initialSceneDataRef.current ||
      initialSceneImagesLoadedRef.current
    ) {
      return;
    }
    initialSceneImagesLoadedRef.current = true;
    loadImages(initialSceneDataRef.current, /* isInitialLoad */ true);
  }, [excalidrawAPI, loadImages]);

  const { onExport } = useEditorLifecycleSync({
    excalidrawAPI,
    getCurrentSceneId: editorSession.getSceneId,
    cloudSaveQueue,
    setLangCode,
  });

  const onIncrement: ExcalidrawProps["onIncrement"] = useCallback((event) => {
    if (event.type === "durable") {
      cloudPersistenceDirtyRef.current = true;
      // Hydration uses CaptureUpdateAction.NEVER (ephemeral). Only a durable
      // local edit should cause the loaded remote scene to be saved again.
      if (cloudSceneLoadingRef.current) {
        cloudSceneLoadingRef.current.edited = true;
      }
    }
  }, []);

  const onChange = (
    elements: readonly OrderedExcalidrawElement[],
    appState: AppState,
    files: BinaryFiles,
  ) => {
    const isCloudScene = Boolean(editorSession.getSceneId());
    if (!LocalData.isSavePaused()) {
      LocalData.save(
        elements,
        appState,
        files,
        () => {
          if (excalidrawAPI && !excalidrawAPI.isDestroyed) {
            let didChange = false;

            const elements = excalidrawAPI
              .getSceneElementsIncludingDeleted()
              .map((element) => {
                if (
                  LocalData.fileStorage.shouldUpdateImageElementStatus(element)
                ) {
                  const newElement = newElementWith(element, {
                    status: "saved",
                  });
                  if (newElement !== element) {
                    didChange = true;
                  }
                  return newElement;
                }
                return element;
              });

            if (didChange) {
              excalidrawAPI.updateScene({
                elements,
                captureUpdate: CaptureUpdateAction.NEVER,
              });
            }
          }
        },
        isCloudScene,
      );
    }

    const activeSceneId = editorSession.getSceneId();
    if (
      activeSceneId &&
      !isApplyingCloudSceneRef.current &&
      cloudPersistenceDirtyRef.current
    ) {
      enqueueCloudSceneSnapshot(activeSceneId, elements, appState, files);
    }

    // Render the debug scene if the debug canvas is available
    if (debugCanvasRef.current && excalidrawAPI) {
      debugRenderer(
        debugCanvasRef.current,
        appState,
        elements,
        window.devicePixelRatio,
      );
    }
  };

  const renderCustomStats = (
    elements: readonly NonDeletedExcalidrawElement[],
    appState: UIAppState,
  ) => {
    return (
      <CustomStats
        setToast={(message) => excalidrawAPI!.setToast({ message })}
        appState={appState}
        elements={elements}
      />
    );
  };

  const localStorageQuotaExceeded = useAtomValue(localStorageQuotaExceededAtom);

  const navigateHomeAfterSave = useCallback(async () => {
    const sceneId = editorSession.getSceneId();
    if (sceneId) {
      const saved = await saveCurrentCloudScene();
      if (!saved) {
        const persistError = cloudSaveQueue.getPersistenceError(sceneId);
        const shouldLeave = window.confirm(
          persistError
            ? "云端保存失败，且本地数据库写入也失败。已尝试保留会话恢复副本；离开仍可能丢失更改，仍要返回主页吗？"
            : "云端保存未完成。最新更改已暂存在本机，联网后会继续重试；仍要返回主页吗？",
        );
        if (!shouldLeave) {
          return;
        }
      }
    }
    if (onNavigateHome) {
      onNavigateHome();
      return;
    }
    window.location.assign(window.location.pathname);
  }, [cloudSaveQueue, editorSession, onNavigateHome, saveCurrentCloudScene]);

  // browsers generally prevent infinite self-embedding, there are
  // cases where it still happens, and while we disallow self-embedding
  // by not whitelisting our own origin, this serves as an additional guard
  if (isSelfEmbedding) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          textAlign: "center",
          height: "100%",
        }}
      >
        <h1>I'm not a pretzel!</h1>
      </div>
    );
  }

  const libraryReturnUrl = currentSceneId
    ? `${window.location.origin}${window.location.pathname}?id=${encodeURIComponent(currentSceneId)}`
    : `${window.location.origin}${window.location.pathname}${window.location.search}`;

  return (
    <div style={{ height: "100%" }} className="excalidraw-app">
      <Excalidraw
        onChange={onChange}
        onIncrement={onIncrement}
        onExport={onExport}
        initialData={initialStatePromiseRef.current.promise}
        libraryReturnUrl={libraryReturnUrl}
        UIOptions={{
          canvasActions: {
            toggleTheme: true,
          },
        }}
        langCode={langCode}
        renderCustomStats={renderCustomStats}
        detectScroll={false}
        handleKeyboardGlobally={true}
        autoFocus={true}
        aiEnabled={false}
        theme={editorTheme}
        onThemeChange={setAppTheme}
        renderTopRightUI={(isMobile) => (
          <EditorTopRightUI
            isMobile={isMobile}
            currentSceneId={currentSceneId}
            cloudSaveStatus={cloudSaveStatus}
            hasOtherDraft={Boolean(otherDraft)}
            onSave={() => void saveCurrentCloudScene()}
            onOpenDrafts={() => void openOtherDrafts()}
            onOpenConflict={() => setIsCloudConflictDismissed(false)}
            onNavigateHome={() => void navigateHomeAfterSave()}
          />
        )}
        onLinkOpen={(element, event) => {
          if (element.link && isElementLink(element.link)) {
            event.preventDefault();
            excalidrawAPI?.setViewport({
              target: element.link,
              fit: "scale-down",
              animation: true,
            });
          }
        }}
      >
        <AppMainMenu
          theme={appTheme}
          refresh={() => forceRefresh((prev) => !prev)}
          onOpenCloudScenes={() => void navigateHomeAfterSave()}
        />
        <AppWelcomeScreen />
        <LazyOverwriteConfirmDialog />
        <Suspense fallback={null}>
          <LazyAuthDialog
            isOpen={isAuthOpen}
            closable={true}
            onSuccess={() => {
              setIsAuthOpen(false);
              const authWaiters = authWaitersRef.current.splice(0);
              authWaiters.forEach((resolve) => resolve(true));
              const blockedSceneIds = [...authSceneIdsRef.current];
              authSceneIdsRef.current.clear();
              blockedSceneIds.forEach((sceneId) =>
                cloudSaveQueue.resumeAfterAuth(sceneId),
              );
              if (!authWaiters.length) {
                void bootstrapCloud();
              }
            }}
            onClose={() => {
              setIsAuthOpen(false);
              const authWaiters = authWaitersRef.current.splice(0);
              authWaiters.forEach((resolve) => resolve(false));
              const blockedSceneIds = [...authSceneIdsRef.current];
              authSceneIdsRef.current.clear();
              blockedSceneIds.forEach((sceneId) =>
                cloudSaveQueue.releaseAuthBlock(sceneId),
              );
            }}
          />
        </Suspense>
        {deletedRecoveries.length > 0 && !isAuthOpen && (
          <Suspense fallback={null}>
            <LazyCloudSceneDeletedDialog
              isOpen
              sceneName={deletedRecoveries[0]?.name || "未命名白板"}
              isRecovering={isRecoveringDeletedScene}
              onRecover={recoverDeletedScene}
              onDiscard={discardDeletedSceneRecovery}
            />
          </Suspense>
        )}
        {otherDraft &&
          showOtherDrafts &&
          !isAuthOpen &&
          !deletedRecoveries.length && (
            <Suspense fallback={null}>
              <LazyCloudSceneDeletedDialog
                isOpen
                sceneName={otherDraft.name}
                isRecovering={isRecoveringDeletedScene}
                onRecover={recoverDeletedScene}
                onDismiss={() => setShowOtherDrafts(false)}
                draftPicker={
                  otherDrafts.length > 1 && (
                    <select
                      className="cloud-draft-picker"
                      aria-label="选择本地草稿"
                      value={otherDraft.key}
                      disabled={isRecoveringDeletedScene}
                      onChange={(event) =>
                        setSelectedDraftId(event.target.value)
                      }
                    >
                      {otherDrafts.map((draft, index) => (
                        <option key={draft.key} value={draft.key}>
                          {draft.name}
                          {" · "}
                          {draft.updatedAt
                            ? new Date(draft.updatedAt).toLocaleString()
                            : `草稿 ${index + 1}`}
                          {draft.elementCount === undefined
                            ? ""
                            : ` · ${draft.elementCount} 个图元`}
                        </option>
                      ))}
                    </select>
                  )
                }
                onDiscard={
                  canDiscardOtherCloudDrafts()
                    ? async () => {
                        try {
                          await cloudSaveQueue.forgetOtherDraft(otherDraft);
                          setShowOtherDrafts(false);
                          await refreshOtherDrafts();
                        } catch (error: any) {
                          setErrorMessage(error?.message || "丢弃草稿失败");
                        }
                      }
                    : undefined
                }
              />
            </Suspense>
          )}
        <Suspense fallback={null}>
          <LazyCloudConflictDialog
            isOpen={
              cloudConflicts.length > 0 &&
              !isCloudConflictDismissed &&
              !isAuthOpen &&
              deletedRecoveries.length === 0
            }
            onDismiss={() => setIsCloudConflictDismissed(true)}
            onReload={() => resolveCloudConflict(false)}
            onOverwrite={() => resolveCloudConflict(true)}
          />
        </Suspense>
        <AppFooter onChange={() => excalidrawAPI?.refresh()} />
        {!currentSceneId && localStorageQuotaExceeded && (
          <div className="alert alert--danger">
            {t("alerts.localStorageQuotaExceeded")}
          </div>
        )}

        <AppSidebar />

        {cloudBootstrapError && (
          <ErrorDialog onClose={() => editorSession.clearBootstrapError()}>
            <div>{cloudBootstrapError}</div>
            <button
              type="button"
              onClick={() => {
                editorSession.clearBootstrapError();
                void bootstrapCloud();
              }}
            >
              重试
            </button>
          </ErrorDialog>
        )}
        {errorMessage && (
          <ErrorDialog onClose={() => editorSession.clearError()}>
            {errorMessage}
          </ErrorDialog>
        )}

        <EditorCommandPalette
          onNavigateHome={() => void navigateHomeAfterSave()}
        />
        {isVisualDebuggerEnabled() && excalidrawAPI && (
          <DebugCanvas
            appState={excalidrawAPI.getAppState()}
            scale={window.devicePixelRatio}
            ref={debugCanvasRef}
          />
        )}
      </Excalidraw>
    </div>
  );
};

export type EditorAppProps = {
  onNavigateHome?: () => void;
};

export const EditorApp = ({ onNavigateHome }: EditorAppProps) => (
  <ExcalidrawAPIProvider>
    <ExcalidrawWrapper onNavigateHome={onNavigateHome} />
  </ExcalidrawAPIProvider>
);

export default EditorApp;
