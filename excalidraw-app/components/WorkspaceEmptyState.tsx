import { EmptyTrashIcon, ExcalidrawMark } from "./WorkspaceIcons";

type WorkspaceEmptyStateProps = {
  trash: boolean;
  hasFilters: boolean;
  onCreateScene: () => void;
  onClearFilters?: () => void;
};

export const WorkspaceEmptyState = ({
  trash,
  hasFilters,
  onCreateScene,
  onClearFilters,
}: WorkspaceEmptyStateProps) => (
  <div className="workspace-empty-state">
    <div className="empty-state-icon">
      {trash ? <EmptyTrashIcon /> : <ExcalidrawMark />}
    </div>
    <h3>
      {trash ? "回收站为空" : hasFilters ? "没有找到匹配的画板" : "还没有画板"}
    </h3>
    <p>
      {trash
        ? "删除的画板会暂存在这里，方便随时还原。"
        : hasFilters
          ? "试试更换关键词或筛选条件。"
          : "创建一个画板，把下一个想法画出来。"}
    </p>
    {hasFilters && onClearFilters && (
      <button
        className="secondary-button"
        type="button"
        onClick={onClearFilters}
      >
        清空筛选条件
      </button>
    )}
    {!hasFilters && !trash && (
      <button className="primary-button" type="button" onClick={onCreateScene}>
        新建第一个画板
      </button>
    )}
  </div>
);
