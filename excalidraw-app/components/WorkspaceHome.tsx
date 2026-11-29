import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useQueryClient } from "@tanstack/react-query";
import { isDarwin } from "@excalidraw/common";

import {
  clearCloudTrash,
  createCloudFolder,
  createCloudScene,
  deleteCloudFolder,
  deleteCloudScene,
  permanentlyDeleteCloudScenes,
  renameCloudFolder,
  restoreCloudScenes,
  restoreCloudScene,
  trashCloudScenes,
  updateCloudSceneMetadata,
  type CloudFolder,
  type CloudSceneSummary,
} from "../data/cloudStorage";
import { broadcastWorkspaceChanged } from "../data/cloudSync";
import { onAuthRequired } from "../data/cloud-auth-events";
import {
  clearWorkspaceTrashCache,
  invalidateAllWorkspace,
  invalidateWorkspaceMetadata,
  invalidateWorkspaceScenes,
  mapScenesInWorkspaceCache,
  normalizeWorkspaceSceneOptions,
  removeScenesFromWorkspaceCache,
  updateSceneInWorkspaceCache,
  updateWorkspaceFoldersCache,
  updateWorkspaceStatsCache,
  useCloudAuthStatus,
  useWorkspaceFolders,
  useWorkspaceScenePage,
  useWorkspaceStats,
  workspaceKeys,
  type NormalizedWorkspaceSceneOptions,
} from "../data/workspace-queries";

import { CustomSelect } from "./CustomSelect";
import { BoardCard } from "./WorkspaceBoardCard";
import { WorkspaceHomeOverlays } from "./WorkspaceHomeOverlays";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { EmptyTrashIcon, ExcalidrawMark, TrashIcon } from "./WorkspaceIcons";
import { parseWorkspaceSearchQuery } from "./workspace-search";
import {
  getBackgroundContextMenuItems,
  getBoardContextMenuItems,
  getFolderContextMenuItems,
} from "./workspace-context-menu-items";
import {
  BOARD_GRID_COLUMNS,
  BOARD_GRID_ESTIMATED_ROW_HEIGHT,
  BOARD_GRID_INITIAL_GAP,
  BOARD_GRID_VIRTUALIZATION_THRESHOLD,
  BOARD_GRID_VIRTUAL_OVERSCAN_ROWS,
  SORT_OPTIONS,
  getBoardGridFocusableElements,
  getOwnerWindow,
  migrateLocalScene,
  runCloudSceneBatch,
  sortScenes,
  type BoardView,
  type PendingBoardGridFocus,
  type SceneBatchResult,
  type SortMode,
} from "./workspace-home-model";
import { useDebouncedValue } from "./use-debounced-value";
import { useWorkspacePendingActions } from "./use-workspace-pending-actions";
import { useWorkspaceRealtime } from "./use-workspace-realtime";
import { useWorkspaceSelection } from "./use-workspace-selection";
import {
  DEFAULT_FOLDER_APPEARANCE,
  type ConfirmDialogState,
  type FolderDialogState,
  type SceneMetadataDialogState,
  type WorkspaceContextMenuItem,
  type WorkspaceContextMenuState,
} from "./workspace-types";

import "./WorkspaceHome.scss";

const EMPTY_SCENE_PAGE_OPTIONS: NormalizedWorkspaceSceneOptions = {
  trash: false,
  query: null,
  tag: null,
  folderId: null,
  favorite: false,
  opened: false,
  sort: "updated",
};

const EMPTY_FOLDERS: CloudFolder[] = [];

export const WorkspaceHome = ({
  onSelectScene,
  onPreloadScene,
}: {
  onSelectScene?: (sceneId: string) => void;
  onPreloadScene?: () => void;
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const workspaceNavRef = useRef<HTMLElement | null>(null);
  const boardGridRef = useRef<HTMLDivElement>(null);
  const pendingBoardGridFocusRef = useRef<PendingBoardGridFocus | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [boardGridMetrics, setBoardGridMetrics] = useState({
    rowGap: BOARD_GRID_INITIAL_GAP,
    scrollMargin: 0,
    columns: BOARD_GRID_COLUMNS,
  });
  const [workspaceNavOverflow, setWorkspaceNavOverflow] = useState({
    left: false,
    right: false,
  });
  const [view, setView] = useState<BoardView>("all");
  const [sort, setSort] = useState<SortMode>("updated");
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 180);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [authOpen, setAuthOpen] = useState(false);
  const [realtimeAuthorized, setRealtimeAuthorized] = useState(false);
  const [metadataDialog, setMetadataDialog] =
    useState<SceneMetadataDialogState | null>(null);
  const [folderDialog, setFolderDialog] = useState<FolderDialogState | null>(
    null,
  );
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(
    null,
  );
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [mobileFoldersOpen, setMobileFoldersOpen] = useState(false);
  const [contextMenu, setContextMenu] =
    useState<WorkspaceContextMenuState | null>(null);
  const queryClient = useQueryClient();
  const {
    pendingActions,
    pendingActionsRef,
    hasBatchActionPending,
    beginPendingAction,
    finishPendingAction,
    beginSceneAction,
    beginBatchAction,
    isActionPending,
    isSceneActionPending,
    isFolderActionPending,
  } = useWorkspacePendingActions();
  const requireAuthentication = useCallback(() => {
    setRealtimeAuthorized(false);
    setAuthOpen(true);
  }, []);
  const handleRequestError = useCallback(
    (requestError: any, fallback: string) => {
      if (
        requestError?.status === 401 ||
        requestError?.code === "AUTH_REQUIRED"
      ) {
        requireAuthentication();
      } else {
        setError(requestError?.message || fallback);
      }
    },
    [requireAuthentication],
  );
  const pageQueryKey = [
    view,
    sort,
    searchQuery.trim(),
    selectedFolderId || "",
  ].join("|");
  const pageOptions = {
    trash: view === "trash",
    ...parseWorkspaceSearchQuery(debouncedSearchQuery),
    folderId: view === "trash" ? undefined : selectedFolderId,
    favorite: view === "favorites",
    opened: view === "recent",
    sort: view === "recent" ? "opened" : sort,
  } satisfies Parameters<typeof useWorkspaceScenePage>[0];
  const authQuery = useCloudAuthStatus();
  const authBlocked = Boolean(
    authQuery.data?.authRequired && !authQuery.data.authenticated,
  );
  const queriesEnabled = !authQuery.isPending && !authBlocked;
  const scenePage = useWorkspaceScenePage(pageOptions, queriesEnabled);
  const foldersQuery = useWorkspaceFolders(queriesEnabled);
  const statsQuery = useWorkspaceStats(queriesEnabled);
  const normalizedPageOptions = normalizeWorkspaceSceneOptions(pageOptions);
  const displayedPageOptions =
    scenePage.displayedOptions ?? EMPTY_SCENE_PAGE_OPTIONS;
  const scenes = scenePage.scenes;
  const folders = foldersQuery.data ?? EMPTY_FOLDERS;
  const workspaceStats = statsQuery.data ?? null;
  const pageTotalCount = scenePage.totalCount;
  const loading = authQuery.isPending || scenePage.loading;
  const pageTransitionPending = scenePage.pageTransitionPending;
  const loadingMore = scenePage.loadingMore;
  const hasDisplayedFilters = Boolean(
    displayedPageOptions.query ||
    displayedPageOptions.tag ||
    displayedPageOptions.folderId,
  );

  const searchWorkspace = useCallback((query: string) => {
    setView("all");
    setSelectedFolderId(null);
    setSearchQuery(query);
  }, []);

  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const showContextMenu = useCallback(
    (
      event: React.MouseEvent<HTMLElement>,
      items: WorkspaceContextMenuItem[],
    ) => {
      event.preventDefault();
      event.stopPropagation();
      const target =
        event.target instanceof Element ? event.target : event.currentTarget;
      const keyboardTriggered = event.type === "click" && event.detail === 0;
      const triggerBounds = event.currentTarget.getBoundingClientRect();
      setContextMenu({
        x: keyboardTriggered ? triggerBounds.left : event.clientX,
        y: keyboardTriggered ? triggerBounds.bottom : event.clientY,
        items,
        returnFocusTo:
          event.currentTarget instanceof HTMLElement
            ? event.currentTarget
            : undefined,
        portalTarget:
          target.closest<HTMLElement>('dialog, [role="dialog"]') ||
          event.currentTarget.ownerDocument.body,
      });
    },
    [],
  );

  const refreshWorkspace = useCallback(() => {
    void invalidateAllWorkspace(queryClient);
  }, [queryClient]);

  const loadMoreScenes = useCallback(async () => {
    if (loadingMore || !scenePage.hasMore) {
      return;
    }
    try {
      await scenePage.query.fetchNextPage();
      setRealtimeAuthorized(true);
    } catch (requestError) {
      handleRequestError(requestError, "加载更多画板失败");
    }
  }, [handleRequestError, loadingMore, scenePage.hasMore, scenePage.query]);

  useEffect(() => {
    if (authBlocked) {
      requireAuthentication();
    }
  }, [authBlocked, requireAuthentication]);

  useEffect(
    () => onAuthRequired(requireAuthentication),
    [requireAuthentication],
  );

  useEffect(() => {
    const queryError = scenePage.query.error;
    if (!queryError) {
      return;
    }
    handleRequestError(queryError, "加载画板首页失败");
  }, [handleRequestError, scenePage.query.error]);

  useEffect(() => {
    if (scenePage.query.isSuccess) {
      setError("");
      if (!authBlocked) {
        setRealtimeAuthorized(true);
      }
    }
  }, [authBlocked, scenePage.query.dataUpdatedAt, scenePage.query.isSuccess]);

  useEffect(() => {
    if (!workspaceStats) {
      return;
    }
    if (
      selectedFolderId &&
      !folders.some((folder) => folder.id === selectedFolderId)
    ) {
      setSelectedFolderId(null);
    }
  }, [workspaceStats, folders, selectedFolderId]);

  const migrationCheckedRef = useRef(false);
  useEffect(() => {
    if (
      migrationCheckedRef.current ||
      !queriesEnabled ||
      !workspaceStats ||
      !scenePage.query.isSuccess
    ) {
      return;
    }
    migrationCheckedRef.current = true;
    if (workspaceStats.sceneCount !== 0 || workspaceStats.trashCount !== 0) {
      return;
    }
    let cancelled = false;
    void migrateLocalScene()
      .then((scene) => {
        if (!cancelled && scene) {
          void invalidateAllWorkspace(queryClient);
        }
      })
      .catch((migrationError) => {
        console.warn("迁移本地画板失败", migrationError);
      });
    return () => {
      cancelled = true;
    };
  }, [queriesEnabled, queryClient, scenePage.query.isSuccess, workspaceStats]);

  useWorkspaceRealtime({
    enabled: realtimeAuthorized,
    queryClient,
    pendingActionsRef,
    scenes,
    options: normalizedPageOptions,
  });

  useEffect(() => {
    const ownerWindow = getOwnerWindow(rootRef.current);
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      const isCommandPaletteShortcut =
        event.key === "/" &&
        (isDarwin
          ? event.metaKey && !event.ctrlKey && !event.altKey
          : event.altKey && !event.ctrlKey && !event.metaKey);
      if (isCommandPaletteShortcut) {
        event.preventDefault();
        event.stopPropagation();
        setCommandPaletteOpen((prev) => !prev);
        return;
      }

      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    ownerWindow.addEventListener("keydown", handleGlobalKeyDown);
    return () => {
      ownerWindow.removeEventListener("keydown", handleGlobalKeyDown);
    };
  }, []);

  const folderSceneCounts = useMemo(
    () => new Map(folders.map((folder) => [folder.id, folder.scene_count])),
    [folders],
  );
  const foldersById = useMemo(
    () => new Map(folders.map((folder) => [folder.id, folder])),
    [folders],
  );

  const updateWorkspaceNavOverflow = useCallback(() => {
    const nav = workspaceNavRef.current;
    if (!nav) {
      return;
    }
    const next = {
      left: nav.scrollLeft > 1,
      right: nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1,
    };
    setWorkspaceNavOverflow((current) =>
      current.left === next.left && current.right === next.right
        ? current
        : next,
    );
  }, []);

  useLayoutEffect(() => {
    const nav = workspaceNavRef.current;
    if (!nav) {
      return;
    }
    updateWorkspaceNavOverflow();
    const observer = new ResizeObserver(updateWorkspaceNavOverflow);
    observer.observe(nav);
    nav
      .querySelectorAll("button")
      .forEach((button) => observer.observe(button));
    nav.addEventListener("scroll", updateWorkspaceNavOverflow, {
      passive: true,
    });
    const ownerWindow = nav.ownerDocument.defaultView;
    ownerWindow?.addEventListener("resize", updateWorkspaceNavOverflow);
    return () => {
      observer.disconnect();
      nav.removeEventListener("scroll", updateWorkspaceNavOverflow);
      ownerWindow?.removeEventListener("resize", updateWorkspaceNavOverflow);
    };
  }, [updateWorkspaceNavOverflow, workspaceStats]);

  const filteredScenes = useMemo(() => {
    const options = displayedPageOptions;
    const normalizedQuery = (options.query || "").toLowerCase();
    const filtered = scenes.filter((scene) => {
      if (options.opened && !scene.last_opened_at) {
        return false;
      }
      if (options.favorite && !scene.favorite) {
        return false;
      }
      if (
        !options.trash &&
        options.folderId &&
        scene.folder_id !== options.folderId
      ) {
        return false;
      }
      if (!normalizedQuery) {
        return true;
      }
      const searchable = [scene.name, scene.folder_name || "", ...scene.tags]
        .join(" ")
        .toLowerCase();
      return searchable.includes(normalizedQuery);
    });
    return sortScenes(filtered, options.sort || "updated");
  }, [scenes, displayedPageOptions]);

  const filteredSceneIds = useMemo(
    () => filteredScenes.map((scene) => scene.id),
    [filteredScenes],
  );
  const {
    selectionRef: sceneSelectionRef,
    selectedIds: selectedSceneIds,
    clearSelection: clearSceneSelection,
    toggleSelection: handleToggleSceneSelection,
    removeFromSelection: removeSceneIdsFromSelection,
  } = useWorkspaceSelection(filteredSceneIds);

  useEffect(() => {
    clearSceneSelection();
    closeContextMenu();
  }, [clearSceneSelection, closeContextMenu, pageQueryKey]);

  const selectedScenes = useMemo(
    () => filteredScenes.filter((scene) => selectedSceneIds.has(scene.id)),
    [filteredScenes, selectedSceneIds],
  );
  const batchActionsDisabled =
    hasBatchActionPending ||
    selectedScenes.some((scene) => isSceneActionPending(scene.id));

  const updateBoardGridMetrics = useCallback(() => {
    const root = rootRef.current;
    const grid = boardGridRef.current;
    const ownerWindow = root?.ownerDocument.defaultView;
    if (!root || !grid || !ownerWindow) {
      return;
    }

    const style = ownerWindow.getComputedStyle(grid);
    const rowGap = Number.parseFloat(style.rowGap) || 0;
    const rootRect = root.getBoundingClientRect();
    const gridRect = grid.getBoundingClientRect();
    const scrollMargin = Math.max(
      0,
      gridRect.top - rootRect.top - root.clientTop + root.scrollTop,
    );

    const templateColumns = style.gridTemplateColumns
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const columns = Math.max(
      1,
      templateColumns.length ||
        (gridRect.width <= 640
          ? 1
          : gridRect.width <= 1100
            ? 2
            : BOARD_GRID_COLUMNS),
    );

    setBoardGridMetrics((current) => {
      if (
        Math.abs(current.rowGap - rowGap) < 0.1 &&
        Math.abs(current.scrollMargin - scrollMargin) < 0.5 &&
        current.columns === columns
      ) {
        return current;
      }
      return { rowGap, scrollMargin, columns };
    });
  }, []);

  const hasMoreScenes = Boolean(!pageTransitionPending && scenePage.hasMore);

  const shouldVirtualizeBoardGrid =
    filteredScenes.length > BOARD_GRID_VIRTUALIZATION_THRESHOLD;
  const boardGridColumns = boardGridMetrics.columns;
  const boardGridRowCount = Math.ceil(filteredScenes.length / boardGridColumns);
  const getBoardGridRowKey = useCallback(
    (index: number) =>
      `${boardGridColumns}:${filteredScenes[index * boardGridColumns]?.id || index}`,
    [boardGridColumns, filteredScenes],
  );
  const boardGridVirtualizer = useVirtualizer({
    count: shouldVirtualizeBoardGrid ? boardGridRowCount : 0,
    getScrollElement: () => rootRef.current,
    estimateSize: () => BOARD_GRID_ESTIMATED_ROW_HEIGHT,
    getItemKey: getBoardGridRowKey,
    overscan: BOARD_GRID_VIRTUAL_OVERSCAN_ROWS,
    gap: boardGridMetrics.rowGap,
    scrollMargin: boardGridMetrics.scrollMargin,
  });

  const handleBoardGridKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (!shouldVirtualizeBoardGrid || event.key !== "Tab") {
        return;
      }

      const grid = boardGridRef.current;
      const activeElement = grid?.ownerDocument.activeElement;
      const activeRow =
        activeElement instanceof HTMLElement
          ? activeElement.closest<HTMLElement>(".board-grid-virtual-row")
          : null;
      if (!grid || !activeRow) {
        return;
      }

      const focusableElements = getBoardGridFocusableElements(activeRow);
      const activeIndex = focusableElements.indexOf(
        activeElement as HTMLElement,
      );
      const direction: 1 | -1 = event.shiftKey ? -1 : 1;
      const atRowBoundary =
        direction === 1
          ? activeIndex === focusableElements.length - 1
          : activeIndex === 0;
      const rowIndex = Number(activeRow.dataset.index);
      const targetRowIndex = rowIndex + direction;

      if (
        activeIndex < 0 ||
        !atRowBoundary ||
        targetRowIndex < 0 ||
        targetRowIndex >= boardGridRowCount
      ) {
        return;
      }

      event.preventDefault();
      pendingBoardGridFocusRef.current = {
        rowIndex: targetRowIndex,
        direction,
      };

      const focusTargetRow = () => {
        const targetRow = grid.querySelector<HTMLElement>(
          `[data-index="${targetRowIndex}"]`,
        );
        if (!targetRow) {
          return false;
        }
        const targetElements = getBoardGridFocusableElements(targetRow);
        const targetElement =
          direction === 1 ? targetElements[0] : targetElements.at(-1);
        if (!targetElement) {
          return false;
        }
        pendingBoardGridFocusRef.current = null;
        targetElement.focus();
        return true;
      };

      if (!focusTargetRow()) {
        boardGridVirtualizer.scrollToIndex(targetRowIndex, { align: "auto" });
      }
    },
    [boardGridRowCount, boardGridVirtualizer, shouldVirtualizeBoardGrid],
  );

  useLayoutEffect(() => {
    const root = rootRef.current;
    const grid = boardGridRef.current;
    if (!root || !grid) {
      return;
    }

    updateBoardGridMetrics();
    const resizeObserver = new ResizeObserver(updateBoardGridMetrics);
    resizeObserver.observe(root);
    resizeObserver.observe(grid);
    const ownerWindow = root.ownerDocument.defaultView;
    ownerWindow?.addEventListener("resize", updateBoardGridMetrics, {
      passive: true,
    });

    return () => {
      resizeObserver.disconnect();
      ownerWindow?.removeEventListener("resize", updateBoardGridMetrics);
    };
  }, [
    error,
    filteredScenes.length,
    loading,
    pageQueryKey,
    searchQuery,
    selectedFolderId,
    sort,
    shouldVirtualizeBoardGrid,
    updateBoardGridMetrics,
    view,
  ]);

  useLayoutEffect(() => {
    const pendingFocus = pendingBoardGridFocusRef.current;
    if (!pendingFocus || !shouldVirtualizeBoardGrid) {
      return;
    }

    const grid = boardGridRef.current;
    const targetRow = grid?.querySelector<HTMLElement>(
      `[data-index="${pendingFocus.rowIndex}"]`,
    );
    if (!targetRow) {
      return;
    }

    const focusableElements = getBoardGridFocusableElements(targetRow);
    const targetElement =
      pendingFocus.direction === 1
        ? focusableElements[0]
        : focusableElements.at(-1);
    if (targetElement) {
      pendingBoardGridFocusRef.current = null;
      targetElement.focus();
    }
  });

  const navigateToScene = useCallback(
    (scene: CloudSceneSummary, newTab = false) => {
      const ownerWindow = getOwnerWindow(rootRef.current);
      const url = new URL(ownerWindow.location.href);
      url.search = `?id=${encodeURIComponent(scene.id)}`;
      url.hash = "";

      if (newTab) {
        ownerWindow.open(
          `${url.pathname}${url.search}`,
          "_blank",
          "noopener,noreferrer",
        );
        return;
      }

      if (onSelectScene) {
        onSelectScene(scene.id);
        return;
      }
      ownerWindow.location.assign(`${url.pathname}${url.search}`);
    },
    [onSelectScene],
  );

  const notifyWorkspaceChanged = useCallback(
    (reloadScenes = false) => {
      broadcastWorkspaceChanged();
      void invalidateWorkspaceMetadata(queryClient);
      if (reloadScenes) {
        void invalidateWorkspaceScenes(queryClient);
      }
    },
    [queryClient],
  );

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
    } catch (requestError: any) {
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
    } catch (requestError: any) {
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
    } catch (requestError: any) {
      handleRequestError(requestError, "保存画板信息失败");
    } finally {
      finishPendingAction(action);
    }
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
          } catch (requestError: any) {
            handleRequestError(requestError, "彻底删除画板失败");
          } finally {
            finishPendingAction(action);
          }
        },
      });
      return;
    }

    const action = `scene:${scene.id}:delete`;
    if (!beginSceneAction(scene.id, action)) {
      return;
    }
    try {
      await deleteCloudScene(scene.id, false);
      removeScenesFromWorkspaceCache(queryClient, new Set([scene.id]));
      notifyWorkspaceChanged(true);
    } catch (requestError: any) {
      handleRequestError(requestError, "删除画板失败");
    } finally {
      finishPendingAction(action);
    }
  };

  const handleEmptyTrash = () => {
    const action = "trash:clear";
    if (
      !workspaceStats?.trashCount ||
      !Number.isSafeInteger(workspaceStats.trashCutoff) ||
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
          );
          clearWorkspaceTrashCache(queryClient);
          updateWorkspaceStatsCache(queryClient, (current) => ({
            ...current,
            trashCount: 0,
          }));
          notifyWorkspaceChanged();
        } catch (requestError: any) {
          if (requestError?.code === "TRASH_CHANGED") {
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
    } catch (requestError: any) {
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

  const handleBatchMoveToTrash = async (targets: CloudSceneSummary[]) => {
    const action = "batch:trash";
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
    } catch (requestError: any) {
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
        } catch (requestError: any) {
          handleRequestError(requestError, "删除文件夹失败");
        } finally {
          finishPendingAction(action);
        }
      },
    });
  };

  const openMetadataDialog = (scene: CloudSceneSummary) => {
    setMetadataDialog({
      scene,
      title: scene.name,
      tags: scene.tags.join(", "),
      folderId: scene.folder_id || "",
    });
  };

  const openFolderDialog = (folder?: CloudFolder) => {
    setFolderDialog({
      id: folder?.id || null,
      name: folder?.name || "",
      icon: folder?.icon || DEFAULT_FOLDER_APPEARANCE.icon,
      color: folder?.color || DEFAULT_FOLDER_APPEARANCE.color,
    });
  };

  const openFolderContextMenu = (
    folder: CloudFolder,
    event: React.MouseEvent<HTMLElement>,
  ) => {
    showContextMenu(
      event,
      getFolderContextMenuItems({
        createPending: isActionPending("scene:create"),
        folderPending: isFolderActionPending(folder.id),
        onOpen: () => {
          setSelectedFolderId(folder.id);
          setView("all");
        },
        onCreateBoard: () => void handleCreateScene(folder.id),
        onEdit: () => openFolderDialog(folder),
        onDelete: () => handleDeleteFolder(folder),
      }),
    );
  };

  const openBoardContextMenu = (
    scene: CloudSceneSummary,
    event: React.MouseEvent<HTMLElement>,
  ) => {
    const isSelected = selectedSceneIds.has(scene.id);
    const selectedCount = selectedScenes.length;
    showContextMenu(
      event,
      getBoardContextMenuItems(scene, {
        isTrashView: view === "trash",
        isSelected,
        selectedCount,
        scenePending: isSceneActionPending(scene.id),
        batchPending:
          hasBatchActionPending ||
          selectedScenes.some((selected) => isSceneActionPending(selected.id)),
        onOpen: () => {
          clearSceneSelection();
          navigateToScene(scene);
        },
        onToggleSelection: () =>
          handleToggleSceneSelection(scene.id, { ctrlKey: true }),
        onClearSelection: clearSceneSelection,
        onRestore: () => void handleRestoreScene(scene),
        onBatchRestore: () => void handleBatchRestore(selectedScenes),
        onPermanentDelete: () => handleDeleteScene(scene),
        onBatchPermanentDelete: () =>
          handleBatchPermanentDelete(selectedScenes),
        onToggleFavorite: () => void handleToggleFavorite(scene),
        onEditMetadata: () => openMetadataDialog(scene),
        onMoveToTrash: () => handleDeleteScene(scene),
        onBatchMoveToTrash: () => void handleBatchMoveToTrash(selectedScenes),
      }),
    );
  };

  const openBackgroundContextMenu = (
    event: React.MouseEvent<HTMLDivElement>,
  ) => {
    event.preventDefault();
    if (!(event.target instanceof Element)) {
      return;
    }
    const items = getBackgroundContextMenuItems({
      target: event.target,
      currentTarget: event.currentTarget,
      searchInput: searchInputRef.current,
      searchQuery,
      view,
      selectedFolderId,
      selectedSceneCount: selectedSceneIds.size,
      trashCount: workspaceStats?.trashCount || 0,
      pageTransitionPending,
      loading,
      createPending: isActionPending("scene:create"),
      trashClearPending: isActionPending("trash:clear"),
      batchPending: hasBatchActionPending,
      onOpenView: (nextView) => {
        setView(nextView);
        setSelectedFolderId(null);
      },
      onOpenCommandPalette: () => setCommandPaletteOpen(true),
      onEmptyTrash: handleEmptyTrash,
      onCreateScene: (folderId) => void handleCreateScene(folderId),
      onOpenFolderDialog: () => openFolderDialog(),
      onFocusSearch: () => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      },
      onClearSearch: () => setSearchQuery(""),
      onClearFilters: () => {
        setSearchQuery("");
        setSelectedFolderId(null);
      },
      onReturnToAll: () => {
        setView("all");
        setSelectedFolderId(null);
        setSearchQuery("");
      },
      onClearSelection: clearSceneSelection,
      onReload: refreshWorkspace,
    });
    if (items) {
      showContextMenu(event, items);
    }
  };

  const boardActionsRef = useRef({
    handleToggleFavorite,
    openBoardContextMenu,
  });
  useLayoutEffect(() => {
    boardActionsRef.current = {
      handleToggleFavorite,
      openBoardContextMenu,
    };
  });
  const boardActions = useMemo(
    () => ({
      toggleFavorite: (scene: CloudSceneSummary) =>
        boardActionsRef.current.handleToggleFavorite(scene),
      contextMenu: (
        scene: CloudSceneSummary,
        event: React.MouseEvent<HTMLElement>,
      ) => boardActionsRef.current.openBoardContextMenu(scene, event),
    }),
    [],
  );

  const renderBoardCard = (scene: CloudSceneSummary, eager = false) => (
    <BoardCard
      key={scene.id}
      scene={scene}
      eager={eager}
      isTrash={!!displayedPageOptions.trash}
      onOpen={navigateToScene}
      onPreload={onPreloadScene}
      onToggleFavorite={boardActions.toggleFavorite}
      onOpenContextMenu={boardActions.contextMenu}
      onToggleSelection={handleToggleSceneSelection}
      hasSelectionActive={selectedSceneIds.size > 0}
      isSelected={selectedSceneIds.has(scene.id)}
      folderAppearance={
        scene.folder_id
          ? foldersById.get(scene.folder_id) || DEFAULT_FOLDER_APPEARANCE
          : DEFAULT_FOLDER_APPEARANCE
      }
      actionPending={isSceneActionPending(scene.id)}
    />
  );

  return (
    <div
      className="workspace-home"
      ref={rootRef}
      onContextMenu={openBackgroundContextMenu}
      onKeyDownCapture={(event) => {
        if (
          event.key !== "Escape" ||
          !sceneSelectionRef.current.ids.size ||
          !(event.target instanceof Node) ||
          !event.currentTarget.contains(event.target)
        ) {
          return;
        }
        event.preventDefault();
        clearSceneSelection();
      }}
    >
      <div className="workspace-layout">
        <WorkspaceSidebar
          view={view}
          selectedFolderId={selectedFolderId}
          searchQuery={searchQuery}
          searchInputRef={searchInputRef}
          workspaceNavRef={workspaceNavRef}
          workspaceNavOverflow={workspaceNavOverflow}
          folders={folders}
          folderSceneCounts={folderSceneCounts}
          workspaceStats={workspaceStats}
          mobileFoldersOpen={mobileFoldersOpen}
          createPending={isActionPending("scene:create")}
          onBrandNavigate={
            onSelectScene
              ? () => {
                  setView("all");
                  setSelectedFolderId(null);
                  setSearchQuery("");
                }
              : undefined
          }
          onCreateScene={() => void handleCreateScene()}
          onSearchChange={setSearchQuery}
          onChangeView={(nextView) => {
            setView(nextView);
            setSelectedFolderId(null);
          }}
          onSelectFolder={(folderId) => {
            setSelectedFolderId(folderId);
            setView("all");
          }}
          onToggleMobileFolders={() => setMobileFoldersOpen((open) => !open)}
          onOpenFolderDialog={() => openFolderDialog()}
          onOpenFolderContextMenu={openFolderContextMenu}
        />

        <main
          className="workspace-main"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="workspace-main-heading">
            <div>
              <h1>{view === "trash" ? "回收站" : "我的画板"}</h1>
            </div>
            {view === "trash" && (
              <button
                type="button"
                className="empty-trash-button"
                disabled={
                  !workspaceStats?.trashCount ||
                  isActionPending("trash:clear") ||
                  hasBatchActionPending
                }
                onClick={handleEmptyTrash}
                aria-label="清空回收站"
                title="清空回收站"
              >
                <TrashIcon />
              </button>
            )}
          </div>

          {error && (
            <div className="workspace-error" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="workspace-error-retry"
                onClick={refreshWorkspace}
              >
                重试
              </button>
            </div>
          )}

          <section className="all-boards-section">
            <div className="section-heading all-boards-heading">
              <div className="section-heading-title">
                <h2>
                  {view === "trash"
                    ? "已删除画板"
                    : selectedFolderId
                      ? folders.find((folder) => folder.id === selectedFolderId)
                          ?.name
                      : view === "favorites"
                        ? "收藏"
                        : view === "recent"
                          ? "最近打开"
                          : "所有画板"}
                </h2>
                <span>
                  {pageTransitionPending || loading ? "…" : pageTotalCount}
                </span>
              </div>
              <div className="section-tools">
                {folders.length > 0 && view !== "trash" && (
                  <CustomSelect
                    className="workspace-select-folder"
                    value={selectedFolderId || ""}
                    onChange={(folderId) =>
                      setSelectedFolderId(folderId || null)
                    }
                    ariaLabel="按文件夹筛选"
                    options={[
                      {
                        value: "",
                        label: `所有文件夹 (${workspaceStats?.sceneCount ?? "…"})`,
                      },
                      ...folders.map((folder) => ({
                        value: folder.id,
                        label: `${folder.name} (${folderSceneCounts.get(folder.id) || 0})`,
                      })),
                    ]}
                  />
                )}
                <CustomSelect
                  className="workspace-select-sort"
                  value={sort}
                  onChange={(nextSort) => setSort(nextSort as SortMode)}
                  ariaLabel="排序方式"
                  options={SORT_OPTIONS}
                />
              </div>
            </div>

            <div
              aria-busy={pageTransitionPending || loading}
              inert={pageTransitionPending && !loading}
            >
              {loading ? (
                <div className="workspace-empty-state loading-state">
                  正在加载画板...
                </div>
              ) : filteredScenes.length === 0 ? (
                <div className="workspace-empty-state">
                  <div className="empty-state-icon">
                    {displayedPageOptions.trash ? (
                      <EmptyTrashIcon />
                    ) : (
                      <ExcalidrawMark />
                    )}
                  </div>
                  <h3>
                    {displayedPageOptions.trash
                      ? "回收站为空"
                      : hasDisplayedFilters
                        ? "没有找到匹配的画板"
                        : "还没有画板"}
                  </h3>
                  <p>
                    {displayedPageOptions.trash
                      ? "删除的画板会暂存在这里，方便随时还原。"
                      : hasDisplayedFilters
                        ? "试试更换关键词或筛选条件。"
                        : "创建一个画板，把下一个想法画出来。"}
                  </p>
                  {!hasDisplayedFilters && !displayedPageOptions.trash && (
                    <button
                      className="primary-button"
                      type="button"
                      onClick={() => void handleCreateScene()}
                    >
                      新建第一个画板
                    </button>
                  )}
                </div>
              ) : shouldVirtualizeBoardGrid ? (
                <div
                  ref={boardGridRef}
                  className="board-grid board-grid-virtualized"
                  style={{ height: boardGridVirtualizer.getTotalSize() }}
                  onKeyDown={handleBoardGridKeyDown}
                >
                  {boardGridVirtualizer.getVirtualItems().map((virtualRow) => {
                    const startIndex = virtualRow.index * boardGridColumns;
                    const scrollElement = rootRef.current;
                    const isRowVisible =
                      scrollElement !== null &&
                      virtualRow.start <
                        scrollElement.scrollTop + scrollElement.clientHeight &&
                      virtualRow.end > scrollElement.scrollTop;
                    return (
                      <div
                        key={virtualRow.key}
                        ref={boardGridVirtualizer.measureElement}
                        data-index={virtualRow.index}
                        className="board-grid-virtual-row"
                        style={
                          {
                            transform: `translateY(${virtualRow.start - boardGridMetrics.scrollMargin}px)`,
                            gridTemplateColumns: `repeat(${boardGridColumns}, minmax(0, 1fr))`,
                          } as React.CSSProperties
                        }
                      >
                        {filteredScenes
                          .slice(startIndex, startIndex + boardGridColumns)
                          .map((scene) => renderBoardCard(scene, isRowVisible))}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div ref={boardGridRef} className="board-grid">
                  {filteredScenes.map((scene, index) =>
                    renderBoardCard(scene, index < boardGridColumns * 2),
                  )}
                </div>
              )}
              {hasMoreScenes && (
                <div className="workspace-load-more">
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => void loadMoreScenes()}
                    disabled={loadingMore}
                  >
                    {loadingMore ? "加载中..." : "加载更多画板"}
                  </button>
                </div>
              )}
            </div>
          </section>
        </main>
      </div>

      <WorkspaceHomeOverlays
        metadataDialog={metadataDialog}
        folders={folders}
        metadataPending={isActionPending(
          "scene:" + (metadataDialog?.scene.id ?? "") + ":metadata",
        )}
        onMetadataChange={(next) =>
          setMetadataDialog((current) =>
            current ? { ...current, ...next } : current,
          )
        }
        onMetadataClose={() => setMetadataDialog(null)}
        onMetadataSave={() => void handleSaveMetadata()}
        folderDialog={folderDialog}
        folderPending={isFolderActionPending(folderDialog?.id || "new")}
        onFolderNameChange={(name) =>
          setFolderDialog((current) =>
            current ? { ...current, name } : current,
          )
        }
        onFolderAppearanceChange={(next) =>
          setFolderDialog((current) =>
            current ? { ...current, ...next } : current,
          )
        }
        onFolderClose={() => setFolderDialog(null)}
        onFolderSave={() => void handleSaveFolder()}
        onFolderDelete={() => {
          const folder = folders.find((item) => item.id === folderDialog?.id);
          setFolderDialog(null);
          if (folder) {
            handleDeleteFolder(folder);
          }
        }}
        confirmDialog={confirmDialog}
        confirmPending={pendingActions.size > 0}
        onConfirmClose={() => setConfirmDialog(null)}
        onConfirm={() => {
          const action = confirmDialog?.onConfirm;
          setConfirmDialog(null);
          if (action) {
            void action();
          }
        }}
        authOpen={authOpen}
        onAuthSuccess={() => {
          setAuthOpen(false);
          queryClient.setQueryData(
            workspaceKeys.auth,
            (
              current:
                | {
                    authRequired: boolean;
                    authenticated: boolean;
                  }
                | undefined,
            ) => (current ? { ...current, authenticated: true } : current),
          );
          void queryClient.invalidateQueries({ queryKey: workspaceKeys.auth });
          refreshWorkspace();
        }}
        onAuthClose={() => setAuthOpen(false)}
        commandPaletteOpen={commandPaletteOpen}
        scenes={scenes}
        trashCount={workspaceStats?.trashCount || 0}
        currentView={view}
        currentSort={sort}
        selectedFolderId={selectedFolderId}
        onSelectScene={navigateToScene}
        onCreateScene={handleCreateScene}
        onCreateFolder={() => openFolderDialog()}
        onChangeView={(nextView) => {
          setView(nextView);
          setSelectedFolderId(null);
        }}
        onSelectFolder={(folderId) => {
          setSelectedFolderId(folderId);
          setView("all");
        }}
        onChangeSort={setSort}
        onSearch={searchWorkspace}
        onEmptyTrash={handleEmptyTrash}
        onReload={refreshWorkspace}
        onCommandPaletteClose={() => setCommandPaletteOpen(false)}
        contextMenu={contextMenu}
        onContextMenuClose={closeContextMenu}
        selectedCount={selectedSceneIds.size}
        isTrashView={view === "trash"}
        batchDisabled={batchActionsDisabled}
        onBatchMoveToTrash={() => void handleBatchMoveToTrash(selectedScenes)}
        onBatchRestore={() => void handleBatchRestore(selectedScenes)}
        onBatchPermanentDelete={() =>
          handleBatchPermanentDelete(selectedScenes)
        }
        onClearSelection={clearSceneSelection}
      />
    </div>
  );
};
