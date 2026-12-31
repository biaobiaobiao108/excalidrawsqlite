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
  logoutCloudSession,
  getCloudErrorCode,
  getCloudErrorStatus,
  getErrorMessage,
  type CloudFolder,
  type CloudSceneSummary,
} from "../data/cloudStorage";
import { broadcastWorkspaceChanged } from "../data/cloudSync";
import { onAuthRequired } from "../data/cloud-auth-events";
import {
  invalidateAllWorkspace,
  invalidateWorkspaceMetadata,
  invalidateWorkspaceScenes,
  normalizeWorkspaceSceneOptions,
  useCloudAuthStatus,
  useWorkspaceFolders,
  useWorkspaceScenePage,
  useWorkspaceStats,
  workspaceKeys,
  type NormalizedWorkspaceSceneOptions,
} from "../data/workspace-queries";

import { BoardCard, type BoardContextMenuEvent } from "./WorkspaceBoardCard";
import { WorkspaceBoardToolbar } from "./WorkspaceBoardToolbar";
import { WorkspaceEmptyState } from "./WorkspaceEmptyState";
import { WorkspaceHomeOverlays } from "./WorkspaceHomeOverlays";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { TrashIcon } from "./WorkspaceIcons";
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
  getBoardGridFocusableElements,
  getOwnerWindow,
  migrateLocalScene,
  type BoardView,
  type PendingBoardGridFocus,
  type SortMode,
} from "./workspace-home-model";
import { useDebouncedValue } from "./use-debounced-value";
import { useWorkspacePendingActions } from "./use-workspace-pending-actions";
import { useWorkspaceRealtime } from "./use-workspace-realtime";
import { useWorkspaceSelection } from "./use-workspace-selection";
import { useWorkspaceSceneActions } from "./use-workspace-scene-actions";
import { useWorkspaceFilters } from "./useWorkspaceFilters";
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
  const boardGridRef = useRef<HTMLDivElement>(null);
  const pendingBoardGridFocusRef = useRef<PendingBoardGridFocus | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [boardGridMetrics, setBoardGridMetrics] = useState({
    rowGap: BOARD_GRID_INITIAL_GAP,
    scrollMargin: 0,
    columns: BOARD_GRID_COLUMNS,
  });
  const [view, setView] = useState<BoardView>("all");
  const [sort, setSort] = useState<SortMode>("updated");
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedSearchQuery = useDebouncedValue(searchQuery, 180);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loadMoreError, setLoadMoreError] = useState("");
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
    (requestError: unknown, fallback: string) => {
      if (
        getCloudErrorStatus(requestError) === 401 ||
        getCloudErrorCode(requestError) === "AUTH_REQUIRED"
      ) {
        requireAuthentication();
      } else {
        setError(getErrorMessage(requestError, fallback));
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
    (event: BoardContextMenuEvent, items: WorkspaceContextMenuItem[]) => {
      event.preventDefault();
      event.stopPropagation();
      const target =
        event.target instanceof Element ? event.target : event.currentTarget;
      const keyboardTriggered =
        "key" in event || (event.type === "click" && event.detail === 0);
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
    setLoadMoreError("");
    void invalidateAllWorkspace(queryClient);
  }, [queryClient]);

  const handleLoadMoreError = useCallback(
    (requestError: unknown) => {
      if (
        getCloudErrorStatus(requestError) === 401 ||
        getCloudErrorCode(requestError) === "AUTH_REQUIRED"
      ) {
        requireAuthentication();
      } else {
        setLoadMoreError(getErrorMessage(requestError, "加载更多画板失败"));
      }
    },
    [requireAuthentication],
  );

  const loadMoreScenes = useCallback(async () => {
    if (loadingMore || !scenePage.hasMore) {
      return;
    }
    setLoadMoreError("");
    try {
      const result = await scenePage.query.fetchNextPage();
      if (result.isError) {
        handleLoadMoreError(result.error);
      } else if (result.isSuccess) {
        setRealtimeAuthorized(true);
      }
    } catch (requestError) {
      handleLoadMoreError(requestError);
    }
  }, [handleLoadMoreError, loadingMore, scenePage.hasMore, scenePage.query]);

  useEffect(() => {
    if (authBlocked) {
      requireAuthentication();
    }
  }, [authBlocked, requireAuthentication]);

  const handleLogout = useCallback(async () => {
    const action = "auth:logout";
    if (!beginPendingAction(action)) {
      return;
    }
    try {
      await logoutCloudSession();
      queryClient.setQueryData(
        workspaceKeys.auth,
        (
          current:
            { authRequired: boolean; authenticated: boolean } | undefined,
        ) => (current ? { ...current, authenticated: false } : current),
      );
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.auth });
      setRealtimeAuthorized(false);
      requireAuthentication();
    } catch (requestError) {
      setError(getErrorMessage(requestError, "退出登录失败"));
    } finally {
      finishPendingAction(action);
    }
  }, [
    beginPendingAction,
    finishPendingAction,
    queryClient,
    requireAuthentication,
  ]);

  useEffect(
    () => onAuthRequired(requireAuthentication),
    [requireAuthentication],
  );

  useEffect(() => {
    const queryError = scenePage.query.error;
    if (!queryError || scenePage.query.isFetchNextPageError) {
      return;
    }
    handleRequestError(queryError, "加载画板首页失败");
  }, [
    handleRequestError,
    scenePage.query.error,
    scenePage.query.isFetchNextPageError,
  ]);

  useEffect(() => {
    if (scenePage.query.isSuccess) {
      setError("");
      setLoadMoreError("");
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
        event.key.toLowerCase() === "k" &&
        !event.shiftKey &&
        (isDarwin
          ? event.metaKey && !event.ctrlKey && !event.altKey
          : event.altKey && !event.ctrlKey && !event.metaKey);
      if (isCommandPaletteShortcut) {
        event.preventDefault();
        event.stopPropagation();
        setCommandPaletteOpen((prev) => !prev);
        return;
      }

      // Ctrl+K focuses search on every platform; Cmd+K (macOS) and Alt+K
      // (other platforms) are reserved for the command palette above.
      if (
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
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

  const { filteredScenes, filteredSceneIds } = useWorkspaceFilters(
    scenes,
    displayedPageOptions,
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
    setLoadMoreError("");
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

    // A rendered grid resolves auto-fill to pixel tracks even when its rows are absolute.
    const columns = Math.max(
      1,
      style.gridTemplateColumns.match(/\S+px\b/g)?.length ?? 0,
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

  const {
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
  } = useWorkspaceSceneActions({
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
  });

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
    event: BoardContextMenuEvent,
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
      contextMenu: (scene: CloudSceneSummary, event: BoardContextMenuEvent) =>
        boardActionsRef.current.openBoardContextMenu(scene, event),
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
          folders={folders}
          folderSceneCounts={folderSceneCounts}
          workspaceStats={workspaceStats}
          mobileFoldersOpen={mobileFoldersOpen}
          createPending={isActionPending("scene:create")}
          showLogout={Boolean(authQuery.data?.authRequired)}
          logoutPending={isActionPending("auth:logout")}
          onLogout={() => void handleLogout()}
          commandPaletteShortcut={isDarwin ? "Meta+K" : "Alt+K"}
          searchShortcut={isDarwin ? "⌃K" : "Ctrl+K"}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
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
            <WorkspaceBoardToolbar
              view={view}
              selectedFolderId={selectedFolderId}
              folders={folders}
              folderSceneCounts={folderSceneCounts}
              workspaceStats={workspaceStats}
              sort={sort}
              pageTotalCount={pageTotalCount}
              pageTransitionPending={pageTransitionPending}
              loading={loading}
              onSelectFolder={setSelectedFolderId}
              onChangeSort={setSort}
            />

            <div
              aria-busy={pageTransitionPending || loading}
              inert={pageTransitionPending && !loading}
            >
              {loading ? (
                <div role="status" aria-label="正在加载画板">
                  <span className="visually-hidden">正在加载画板</span>
                  <div className="board-grid" aria-hidden="true">
                    {Array.from({ length: 8 }, (_, index) => (
                      <div className="board-skeleton" key={index}>
                        <div className="board-skeleton-thumb" />
                        <div className="board-skeleton-body">
                          <div className="board-skeleton-line board-skeleton-title" />
                          <div className="board-skeleton-line board-skeleton-meta" />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : filteredScenes.length === 0 ? (
                <WorkspaceEmptyState
                  trash={Boolean(displayedPageOptions.trash)}
                  hasFilters={hasDisplayedFilters}
                  onCreateScene={() => void handleCreateScene()}
                  onClearFilters={() => {
                    setSearchQuery("");
                    setSelectedFolderId(null);
                  }}
                />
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
                        style={{
                          transform: `translateY(${virtualRow.start - boardGridMetrics.scrollMargin}px)`,
                        }}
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
              {loadMoreError && (
                <div
                  className="workspace-error workspace-load-more-error"
                  role="alert"
                >
                  <span>{loadMoreError}</span>
                  <button
                    type="button"
                    className="workspace-error-retry"
                    onClick={() => void loadMoreScenes()}
                  >
                    重试
                  </button>
                </div>
              )}
              {hasMoreScenes && !loadMoreError && (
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
