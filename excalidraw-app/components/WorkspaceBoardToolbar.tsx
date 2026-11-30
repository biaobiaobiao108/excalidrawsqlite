import { CustomSelect } from "./CustomSelect";
import type { CloudFolder, CloudWorkspaceStats } from "../data/cloudStorage";
import {
  SORT_OPTIONS,
  type BoardView,
  type SortMode,
} from "./workspace-home-model";

type WorkspaceBoardToolbarProps = {
  view: BoardView;
  selectedFolderId: string | null;
  folders: CloudFolder[];
  folderSceneCounts: Map<string, number>;
  workspaceStats: CloudWorkspaceStats | null;
  sort: SortMode;
  pageTotalCount: number;
  pageTransitionPending: boolean;
  loading: boolean;
  onSelectFolder: (folderId: string | null) => void;
  onChangeSort: (sort: SortMode) => void;
};

export const WorkspaceBoardToolbar = ({
  view,
  selectedFolderId,
  folders,
  folderSceneCounts,
  workspaceStats,
  sort,
  pageTotalCount,
  pageTransitionPending,
  loading,
  onSelectFolder,
  onChangeSort,
}: WorkspaceBoardToolbarProps) => {
  const selectedFolder = selectedFolderId
    ? folders.find((folder) => folder.id === selectedFolderId)
    : null;

  return (
    <div className="section-heading all-boards-heading">
      <div className="section-heading-title">
        <h2>
          {view === "trash"
            ? "已删除画板"
            : selectedFolder
              ? selectedFolder.name
              : view === "favorites"
                ? "收藏"
                : view === "recent"
                  ? "最近打开"
                  : "所有画板"}
        </h2>
        <span>{pageTransitionPending || loading ? "…" : pageTotalCount}</span>
      </div>
      <div className="section-tools">
        {folders.length > 0 && view !== "trash" && (
          <CustomSelect
            className="workspace-select-folder"
            value={selectedFolderId || ""}
            onChange={(folderId) => onSelectFolder(folderId || null)}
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
          onChange={(nextSort) => onChangeSort(nextSort as SortMode)}
          ariaLabel="排序方式"
          options={SORT_OPTIONS}
        />
      </div>
    </div>
  );
};
