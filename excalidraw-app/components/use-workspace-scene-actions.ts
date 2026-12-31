import type { QueryClient } from "@tanstack/react-query";

import {
  clearCloudTrash,
  createCloudFolder,
  createCloudScene,
  deleteCloudFolder,
  deleteCloudScene,
  permanentlyDeleteCloudScenes,
  renameCloudFolder,
  restoreCloudScene,
  restoreCloudScenes,
  trashCloudScenes,
  updateCloudSceneMetadata,
  getCloudErrorCode,
  type CloudFolder,
  type CloudSceneSummary,
  type CloudWorkspaceStats,
} from "../data/cloudStorage";
import {
  invalidateWorkspaceScenes,
  mapScenesInWorkspaceCache,
  removeScenesFromWorkspaceCache,
  updateSceneInWorkspaceCache,
  updateWorkspaceFoldersCache,
  updateWorkspaceStatsCache,
  type NormalizedWorkspaceSceneOptions,
} from "../data/workspace-queries";
import {
  runCloudSceneBatch,
  type SceneBatchResult,
  type BoardView,
} from "./workspace-home-model";
import type {
  ConfirmDialogState,
  FolderDialogState,
  SceneMetadataDialogState,
} from "./workspace-types";

type WorkspaceSceneActionsDeps = {
  queryClient: QueryClient;
  selectedFolderId: string | null;
  setSelectedFolderId: (id: string | null) => void;
  metadataDialog: SceneMetadataDialogState | null;
  setMetadataDialog: (dialog: SceneMetadataDialogState | null) => void;
  folderDialog: FolderDialogState | null;
  setFolderDialog: (dialog: FolderDialogState | null) => void;
  setConfirmDialog: (dialog: ConfirmDialogState | null) => void;
  setError: (error: string) => void;
  workspaceStats: CloudWorkspaceStats | null;
  view: BoardView;
  displayedPageOptions: NormalizedWorkspaceSceneOptions;
  beginPendingAction: (action: string) => boolean;
  beginSceneAction: (sceneId: string, action: string) => boolean;
  beginBatchAction: (sceneIds: string[], action: string) => boolean;
  finishPendingAction: (action: string) => void;
  hasBatchActionPending: boolean;
  isActionPending: (action: string) => boolean;
  pendingActionsRef: { current: ReadonlySet<string> };
  removeSceneIdsFromSelection: (ids: string[]) => void;
  requireAuthentication: () => void;
  navigateToScene: (scene: CloudSceneSummary) => void;
  notifyWorkspaceChanged: (refresh?: boolean) => void;
  refreshWorkspace: () => void;
  handleRequestError: (error: unknown, fallback: string) => void;
};

export const useWorkspaceSceneActions = ({
  queryClient,
  selectedFolderId,
  setSelectedFolderId,
  metadataDialog,
  setMetadataDialog,
  folderDialog,
  setFolderDialog,
  setConfirmDialog,
  setError,
  workspaceStats,
  view,
  displayedPageOptions,
  beginPendingAction,
  beginSceneAction,
  beginBatchAction,
  finishPendingAction,
  hasBatchActionPending,
  isActionPending,
  pendingActionsRef,
  removeSceneIdsFromSelection,
  requireAuthentication,
  navigateToScene,
  notifyWorkspaceChanged,
  refreshWorkspace,
  handleRequestError,
}: WorkspaceSceneActionsDeps) => {
  const handleCreateScene = async (
    targetFolderId?: string | null,
    sceneName?: string,
  ) => {
    const action = "scene:create";
    if (!beginPendingAction(action)) {
      return;
    }
    const folderId =
      targetFolderId !== undefined ? targetFolderId : selectedFolderId;
    setError("");
    try {
      const scene = await createCloudScene({
        name: sceneName?.trim() || "未命名白板",
        folder_id: folderId,
        appState: { viewBackgroundColor: "#fbfaf7" },
      });
      notifyWorkspaceChanged(true);
      navigateToScene(scene);
    } catch (requestError) {
      handleRequestError(requestError, "创建画板失败");
    } finally {
      finishPendingAction(action);
    }
  };

  const handleToggleFavorite = async (scene: CloudSceneSummary) => {
    const action = `scene:${scene.id}:favorite`;
    if (!beginSceneAction(scene.id, action)) {
      return;
    }
    const nextFavorite = !scene.favorite;
    const favoriteDelta = nextFavorite ? 1 : -1;
    updateWorkspaceStatsCache(queryClient, (current) => ({
      ...current,
      favoriteCount: Math.max(0, current.favoriteCount + favoriteDelta),
    }));
    updateSceneInWorkspaceCache(queryClient, scene.id, (item, options) =>
      options.favorite && !nextFavorite
        ? null
        : { ...item, favorite: nextFavorite },
    );
    try {
      const updated = await updateCloudSceneMetadata(scene.id, {
        favorite: nextFavorite,
        baseRevision: scene.revision,
      });
      updateSceneInWorkspaceCache(queryClient, scene.id, (_item, options) =>
        options.favorite && !updated.favorite ? null : updated,
      );
      notifyWorkspaceChanged();
    } catch (requestError) {
      updateWorkspaceStatsCache(queryClient, (current) => ({
        ...current,
        favoriteCount: Math.max(0, current.favoriteCount - favoriteDelta),
      }));
      updateSceneInWorkspaceCache(queryClient, scene.id, () => scene);
      void invalidateWorkspaceScenes(queryClient);
      handleRequestError(requestError, "更新收藏状态失败");
    } finally {
      finishPendingAction(action);
    }
  };

  const handleSaveMetadata = async () => {
    if (!metadataDialog) {
      return;
    }
    const action = `scene:${metadataDialog.scene.id}:metadata`;
    if (!beginSceneAction(metadataDialog.scene.id, action)) {
      return;
    }
    const tags = metadataDialog.tags
      .split(/[,，]/)
      .map((tag) => tag.trim())
      .filter(Boolean)
      .filter((tag, index, list) => list.indexOf(tag) === index);
    setError("");
    try {
      const updated = await updateCloudSceneMetadata(metadataDialog.scene.id, {
        name: metadataDialog.title.trim() || "未命名白板",
        tags,
        folder_id: metadataDialog.folderId || null,
        baseRevision: metadataDialog.scene.revision,
      });
      updateSceneInWorkspaceCache(queryClient, updated.id, () => updated);
      setMetadataDialog(null);
      notifyWorkspaceChanged();
      if (
        displayedPageOptions.query ||
        displayedPageOptions.tag ||
        displayedPageOptions.folderId
      ) {
        void invalidateWorkspaceScenes(queryClient);
      }
    } catch (requestError) {
      handleRequestError(requestError, "保存画板信息失败");
    } finally {
      finishPendingAction(action);
    }
  };

  // Moving boards to trash is recoverable, but batch/single entry points
  // share one confirm step so a mistaken click never removes boards
  // silently. Permanent deletion keeps its own danger-styled dialog.
  const confirmMoveToTrash = (
    targets: CloudSceneSummary[],
    run: () => Promise<void>,
  ) => {
    setConfirmDialog({
      title:
        targets.length > 1
          ? `移入回收站所选 ${targets.length} 个画板`
          : "移入回收站",
      message:
        targets.length > 1
          ? `确定要移入回收站所选 ${targets.length} 个画板吗？可随时从回收站还原。`
          : `确定要移入回收站画板“${targets[0]?.name}”吗？可随时从回收站还原。`,
      confirmLabel: "移入回收站",
      onConfirm: run,
    });
  };

  const handleDeleteScene = async (scene: CloudSceneSummary) => {
    if (view === "trash") {
      setConfirmDialog({
        title: "彻底删除画板",
        message: `确定要彻底删除画板“${scene.name}”吗？该操作无法恢复。`,
        confirmLabel: "彻底删除",
        confirmVariant: "danger",
        onConfirm: async () => {
          const action = `scene:${scene.id}:delete`;
          if (!beginSceneAction(scene.id, action)) {
            return;
          }
          try {
            await deleteCloudScene(scene.id, true, scene.revision);
            removeScenesFromWorkspaceCache(queryClient, new Set([scene.id]));
            updateWorkspaceStatsCache(queryClient, (current) => ({
              ...current,
              trashCount: Math.max(0, current.trashCount - 1),
            }));
            notifyWorkspaceChanged();
          } catch (requestError) {
            handleRequestError(requestError, "彻底删除画板失败");
          } finally {
            finishPendingAction(action);
          }
        },
      });
      return;
    }

    confirmMoveToTrash([scene], async () => {
      const action = `scene:${scene.id}:delete`;
      if (!beginSceneAction(scene.id, action)) {
        return;
      }
      try {
        await deleteCloudScene(scene.id, false);
        removeScenesFromWorkspaceCache(queryClient, new Set([scene.id]));
        notifyWorkspaceChanged(true);
      } catch (requestError) {
        handleRequestError(requestError, "删除画板失败");
      } finally {
        finishPendingAction(action);
      }
    });
  };

  const handleEmptyTrash = () => {
    const action = "trash:clear";
    if (
      !workspaceStats?.trashCount ||
      !Number.isSafeInteger(workspaceStats.trashCutoff) ||
      !workspaceStats.trashDigest ||
      hasBatchActionPending ||
      isActionPending(action)
    ) {
      return;
    }
    setConfirmDialog({
      title: "清空回收站",
      message: `确定要清空回收站中的所有画板（共 ${workspaceStats.trashCount} 个）吗？此操作将永久删除这些画板且无法恢复。`,
      confirmLabel: "清空回收站",
      confirmVariant: "danger",
      onConfirm: async () => {
        if (!beginPendingAction(action)) {
          return;
        }
        try {
          await clearCloudTrash(
            workspaceStats.trashCutoff,
            workspaceStats.trashCount,
            workspaceStats.trashDigest,
          );
          notifyWorkspaceChanged(true);
        } catch (requestError) {
          if (getCloudErrorCode(requestError) === "TRASH_CHANGED") {
            setError("回收站内容已发生变化，请重新确认");
            refreshWorkspace();
          } else {
            handleRequestError(requestError, "清空回收站失败");
          }
        } finally {
          finishPendingAction(action);
        }
      },
    });
  };

  const handleRestoreScene = async (scene: CloudSceneSummary) => {
    const action = `scene:${scene.id}:restore`;
    if (!beginSceneAction(scene.id, action)) {
      return;
    }
    setError("");
    try {
      await restoreCloudScene(scene.id);
      removeScenesFromWorkspaceCache(queryClient, new Set([scene.id]));
      updateWorkspaceStatsCache(queryClient, (current) => ({
        ...current,
        trashCount: Math.max(0, current.trashCount - 1),
      }));
      notifyWorkspaceChanged(true);
    } catch (requestError) {
      handleRequestError(requestError, "还原画板失败");
    } finally {
      finishPendingAction(action);
    }
  };

  const reportSceneBatchFailures = (
    results: SceneBatchResult[],
    action: string,
  ) => {
    const completed = results.filter((result) => result.ok);
    const failed = results.filter((result) => !result.ok);
    if (!failed.length) {
      setError("");
      return completed.map((result) => result.scene);
    }
    const firstError = failed[0]?.error as { message?: string } | undefined;
    if (
      failed.some((result) => {
        const batchError = result.error as
          { status?: number; code?: string } | undefined;
        return (
          batchError?.status === 401 || batchError?.code === "AUTH_REQUIRED"
        );
      })
    ) {
      requireAuthentication();
      setError("");
      return completed.map((result) => result.scene);
    }
    setError(
      `${completed.length ? `已${action} ${completed.length} 个画板；` : ""}${
        failed.length
      } 个失败：${firstError?.message || "请刷新列表后重试。"}`,
    );
    return completed.map((result) => result.scene);
  };

  const handleBatchMoveToTrash = (targets: CloudSceneSummary[]) => {
    if (
      !targets.length ||
      Array.from(pendingActionsRef.current).some(
        (pending) =>
          pending.startsWith("batch:") ||
          targets.some((scene) => pending.startsWith(`scene:${scene.id}:`)),
      )
    ) {
      return;
    }
    confirmMoveToTrash(targets, async () => {
      const action = "batch:trash";
      if (
        !beginBatchAction(
          targets.map((scene) => scene.id),
          action,
        )
      ) {
        return;
      }
      setError("");
      try {
        const results = await runCloudSceneBatch(targets, trashCloudScenes);
        const completed = reportSceneBatchFailures(results, "移入回收站");
        if (!completed.length) {
          return;
        }
        const completedIds = new Set(completed.map((scene) => scene.id));
        removeScenesFromWorkspaceCache(queryClient, completedIds);
        removeSceneIdsFromSelection([...completedIds]);
        notifyWorkspaceChanged(true);
      } finally {
        finishPendingAction(action);
      }
    });
  };

  const handleBatchRestore = async (targets: CloudSceneSummary[]) => {
    const action = "batch:restore";
    if (
      !targets.length ||
      !beginBatchAction(
        targets.map((scene) => scene.id),
        action,
      )
    ) {
      return;
    }
    setError("");
    try {
      const results = await runCloudSceneBatch(targets, restoreCloudScenes);
      const completed = reportSceneBatchFailures(results, "还原");
      if (!completed.length) {
        return;
      }
      const completedIds = new Set(completed.map((scene) => scene.id));
      removeScenesFromWorkspaceCache(queryClient, completedIds);
      updateWorkspaceStatsCache(queryClient, (current) => ({
        ...current,
        trashCount: Math.max(0, current.trashCount - completedIds.size),
      }));
      removeSceneIdsFromSelection([...completedIds]);
      notifyWorkspaceChanged(true);
    } finally {
      finishPendingAction(action);
    }
  };

  const handleBatchPermanentDelete = (targets: CloudSceneSummary[]) => {
    if (
      !targets.length ||
      Array.from(pendingActionsRef.current).some(
        (pending) =>
          pending.startsWith("batch:") ||
          targets.some((scene) => pending.startsWith(`scene:${scene.id}:`)),
      )
    ) {
      return;
    }
    setConfirmDialog({
      title: "彻底删除所选画板",
      message: `确定要彻底删除所选 ${targets.length} 个画板吗？该操作无法恢复。`,
      confirmLabel: "彻底删除",
      confirmVariant: "danger",
      onConfirm: async () => {
        const action = "batch:permanent-delete";
        if (
          !beginBatchAction(
            targets.map((scene) => scene.id),
            action,
          )
        ) {
          return;
        }
        setError("");
        try {
          const results = await runCloudSceneBatch(
            targets,
            permanentlyDeleteCloudScenes,
          );
          const completed = reportSceneBatchFailures(results, "彻底删除");
          if (!completed.length) {
            return;
          }
          const completedIds = new Set(completed.map((scene) => scene.id));
          removeScenesFromWorkspaceCache(queryClient, completedIds);
          updateWorkspaceStatsCache(queryClient, (current) => ({
            ...current,
            trashCount: Math.max(0, current.trashCount - completedIds.size),
          }));
          removeSceneIdsFromSelection([...completedIds]);
          notifyWorkspaceChanged();
        } finally {
          finishPendingAction(action);
        }
      },
    });
  };

  const handleSaveFolder = async () => {
    if (!folderDialog || !folderDialog.name.trim()) {
      return;
    }
    const action = `folder:${folderDialog.id || "new"}:save`;
    if (!beginPendingAction(action)) {
      return;
    }
    try {
      if (folderDialog.id) {
        const updated = await renameCloudFolder(
          folderDialog.id,
          folderDialog.name.trim(),
          { icon: folderDialog.icon, color: folderDialog.color },
        );
        updateWorkspaceFoldersCache(queryClient, (current) =>
          current.map((folder) =>
            folder.id === updated.id ? { ...folder, ...updated } : folder,
          ),
        );
        mapScenesInWorkspaceCache(queryClient, (scene) =>
          scene.folder_id === updated.id
            ? { ...scene, folder_name: updated.name }
            : scene,
        );
        notifyWorkspaceChanged();
      } else {
        const created = await createCloudFolder(folderDialog.name.trim(), {
          icon: folderDialog.icon,
          color: folderDialog.color,
        });
        updateWorkspaceFoldersCache(queryClient, (current) => [
          ...current,
          created,
        ]);
        notifyWorkspaceChanged();
      }
      setFolderDialog(null);
    } catch (requestError) {
      handleRequestError(requestError, "保存文件夹失败");
    } finally {
      finishPendingAction(action);
    }
  };

  const handleDeleteFolder = (folder: CloudFolder) => {
    setConfirmDialog({
      title: "删除文件夹",
      message: `确定要删除文件夹“${folder.name}”吗？其中的画板会被移动到根目录。`,
      confirmLabel: "删除文件夹",
      confirmVariant: "danger",
      onConfirm: async () => {
        const action = `folder:${folder.id}:delete`;
        if (!beginPendingAction(action)) {
          return;
        }
        try {
          await deleteCloudFolder(folder.id);
          updateWorkspaceFoldersCache(queryClient, (current) =>
            current.filter((item) => item.id !== folder.id),
          );
          mapScenesInWorkspaceCache(queryClient, (scene) =>
            scene.folder_id === folder.id
              ? { ...scene, folder_id: null, folder_name: null }
              : scene,
          );
          notifyWorkspaceChanged(true);
          if (selectedFolderId === folder.id) {
            setSelectedFolderId(null);
          }
        } catch (requestError) {
          handleRequestError(requestError, "删除文件夹失败");
        } finally {
          finishPendingAction(action);
        }
      },
    });
  };

  return {
    handleCreateScene,
    handleToggleFavorite,
    handleSaveMetadata,
    handleDeleteScene,
    handleEmptyTrash,
    handleRestoreScene,
    handleBatchMoveToTrash,
    handleBatchRestore,
    handleBatchPermanentDelete,
    handleSaveFolder,
    handleDeleteFolder,
  };
};
