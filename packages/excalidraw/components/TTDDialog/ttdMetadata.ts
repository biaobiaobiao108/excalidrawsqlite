import { randomId } from "@excalidraw/common";

import type {
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

export type TTDDiagramKind = "mermaid" | "outline";

export interface TTDCustomData {
  version: 1;
  kind: TTDDiagramKind;
  instanceId: string;
  source: string;
  updatedAt: number;
  groupId?: string;
}

export interface TTDEditingContext {
  kind: TTDDiagramKind;
  source: string;
  targetElementIds: readonly ExcalidrawElement["id"][];
  outerGroupId?: string;
}

const isValidTTDCustomData = (value: unknown): value is TTDCustomData => {
  if (!value || typeof value !== "object") {
    return false;
  }
  const data = value as Record<string, unknown>;
  return (
    data.version === 1 &&
    (data.kind === "mermaid" || data.kind === "outline") &&
    typeof data.instanceId === "string" &&
    data.instanceId.length > 0 &&
    typeof data.source === "string"
  );
};

export const getTTDCustomData = (
  element: Pick<ExcalidrawElement, "customData">,
): TTDCustomData | null => {
  const ttd = element.customData?.ttd;
  return isValidTTDCustomData(ttd) ? ttd : null;
};

/**
 * 为 TTD 生成的元素附加源码元数据，并确保它们属于同一个最外层分组。
 */
export const attachTTDMetadata = (
  elements: readonly NonDeletedExcalidrawElement[],
  kind: TTDDiagramKind,
  source: string,
  existingOuterGroupId?: string,
): NonDeletedExcalidrawElement[] => {
  if (!elements.length) {
    return [];
  }

  const instanceId = randomId();
  const outerGroupId = existingOuterGroupId || randomId();
  const ttd: TTDCustomData = {
    version: 1,
    kind,
    instanceId,
    source,
    updatedAt: Date.now(),
    groupId: outerGroupId,
  };

  return elements.map((element) => {
    const hasOuterGroup = element.groupIds.includes(outerGroupId);
    const groupIds = hasOuterGroup
      ? element.groupIds
      : [...element.groupIds, outerGroupId];

    return {
      ...element,
      groupIds,
      customData: {
        ...element.customData,
        ttd,
      },
    };
  });
};

/**
 * 从当前选中的元素中解析出可重新编辑的 TTD 图表目标。
 * 使用 (instanceId + outerGroupId) 区分复制后的多个副本。
 */
export const getTTDEditTarget = (
  selectedElements: readonly NonDeletedExcalidrawElement[],
  allElements: readonly ExcalidrawElement[],
): TTDEditingContext | null => {
  if (!selectedElements.length) {
    return null;
  }

  const firstMeta = getTTDCustomData(selectedElements[0]);
  if (!firstMeta) {
    return null;
  }

  const firstOuterGroupId =
    firstMeta.groupId &&
    selectedElements[0].groupIds.includes(firstMeta.groupId)
      ? firstMeta.groupId
      : selectedElements[0].groupIds.at(-1);

  for (let i = 1; i < selectedElements.length; i++) {
    const el = selectedElements[i];
    const meta = getTTDCustomData(el);
    if (!meta || meta.instanceId !== firstMeta.instanceId) {
      return null;
    }
    if (firstOuterGroupId) {
      if (!el.groupIds.includes(firstOuterGroupId)) {
        return null;
      }
    } else if (el.groupIds.length > 0) {
      return null;
    }
  }

  const targetElements = allElements.filter((el) => {
    if (el.isDeleted) {
      return false;
    }
    const meta = getTTDCustomData(el);
    if (!meta || meta.instanceId !== firstMeta.instanceId) {
      return false;
    }
    if (firstOuterGroupId) {
      return el.groupIds.includes(firstOuterGroupId);
    }
    return el.groupIds.length === 0;
  });

  if (!targetElements.length) {
    return null;
  }

  return {
    kind: firstMeta.kind,
    source: firstMeta.source,
    targetElementIds: targetElements.map((el) => el.id),
    outerGroupId: firstOuterGroupId,
  };
};
