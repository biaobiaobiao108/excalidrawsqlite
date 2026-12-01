import { listScenePage } from "./scene-list";
import { HttpError } from "./errors";
import { jsonResponse, readJson } from "./http";
import { storedSceneRevision } from "./scenes";
import { requireJsonObject, requireRevision, validateId } from "./validation";
import {
  getWorkspaceStats,
  listTrashSnapshot,
  summarizeTrashSnapshot,
  type TrashEntry,
} from "./workspace";
import {
  publishSceneChanged,
  publishWorkspaceChanged,
  type RouteContext,
} from "./routes-shared";

const MAX_SCENE_BATCH_SIZE = 500;

const parseTrashClearSnapshot = (url: URL) => {
  const cutoff = Number(url.searchParams.get("before") ?? NaN);
  const expectedCount = Number(url.searchParams.get("expectedCount") ?? NaN);
  const digest = url.searchParams.get("digest");
  if (!digest || !/^[a-f0-9]{64}$/.test(digest)) {
    throw new HttpError(400, "INVALID_TRASH_DIGEST", "回收站快照校验值无效");
  }
  if (!Number.isSafeInteger(cutoff) || cutoff < 0) {
    throw new HttpError(400, "INVALID_TRASH_CUTOFF", "回收站快照时间无效");
  }
  if (!Number.isSafeInteger(expectedCount) || expectedCount < 0) {
    throw new HttpError(400, "INVALID_TRASH_COUNT", "回收站快照数量无效");
  }
  return { cutoff, expectedCount, digest };
};

const parseSceneBatchEntries = (body: Record<string, unknown>) => {
  if (
    !Array.isArray(body.scenes) ||
    body.scenes.length < 1 ||
    body.scenes.length > MAX_SCENE_BATCH_SIZE
  ) {
    throw new HttpError(
      400,
      "INVALID_SCENE_BATCH",
      `批量操作必须包含 1-${MAX_SCENE_BATCH_SIZE} 个画板`,
    );
  }
  const entries = body.scenes.map((value) => {
    const entry = requireJsonObject(value);
    const revision = requireRevision(entry.revision);
    if (revision === undefined) {
      throw new HttpError(400, "INVALID_REVISION", "revision 必须是正整数");
    }
    return {
      id: validateId(entry.id, "scene"),
      revision,
    };
  });
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length) {
    throw new HttpError(400, "INVALID_SCENE_BATCH", "批量操作不能包含重复画板");
  }
  return entries;
};

export const handleSceneListRoute = async ({
  runtime,
  req,
  url,
  pathname,
  stmts,
}: RouteContext): Promise<Response | null> => {
  if (pathname === "/api/workspace/stats" && req.method === "GET") {
    return jsonResponse(runtime, req, getWorkspaceStats(runtime));
  }

  if (pathname === "/api/scenes" && req.method === "GET") {
    return jsonResponse(runtime, req, listScenePage(runtime, url, false));
  }

  if (pathname === "/api/scenes/trash" && req.method === "GET") {
    return jsonResponse(runtime, req, listScenePage(runtime, url, true));
  }

  if (
    pathname === "/api/scenes/batch" &&
    (req.method === "PATCH" || req.method === "DELETE")
  ) {
    const body = requireJsonObject(
      await readJson(
        req,
        runtime.config.maxSceneBodyBytes,
        runtime.bodyMemoryBudget,
      ),
    );
    if (
      req.method === "PATCH" &&
      body.deleted !== undefined &&
      typeof body.deleted !== "boolean"
    ) {
      throw new HttpError(400, "INVALID_DELETED", "deleted 必须是布尔值");
    }
    const entries = parseSceneBatchEntries(body);
    const isPermanent = req.method === "DELETE";
    const isRestore = !isPermanent && body.deleted === false;
    const now = Date.now();
    const changedEntries: Array<{
      entry: (typeof entries)[number];
      updatedAt: number;
    }> = [];
    const transaction = runtime.db.transaction(() => {
      for (const entry of entries) {
        const existing = stmts.getSceneStateById.get(entry.id) as {
          id: string;
          deleted_at: number | null;
          revision: number;
          updated_at: number;
        } | null;
        if (
          !existing ||
          storedSceneRevision(existing.revision) !== entry.revision
        ) {
          throw new HttpError(
            409,
            "SCENE_SELECTION_STALE",
            "选中的画板已发生变化，请刷新列表后重新选择",
          );
        }
        if (isPermanent && existing.deleted_at === null) {
          throw new HttpError(
            409,
            "SCENE_NOT_TRASHED",
            "画板不在回收站，不能彻底删除",
          );
        }
        if (
          isPermanent ||
          (isRestore
            ? existing.deleted_at !== null
            : existing.deleted_at === null)
        ) {
          changedEntries.push({
            entry,
            updatedAt: Number(existing.updated_at),
          });
        }
      }

      for (const { entry } of changedEntries) {
        if (isPermanent) {
          stmts.deleteSceneFileReferences.run(entry.id);
          const result = stmts.deleteTrashedScene.run(entry.id, entry.revision);
          if (result.changes !== 1) {
            throw new HttpError(
              409,
              "SCENE_SELECTION_STALE",
              "选中的画板已发生变化，请刷新列表后重新选择",
            );
          }
        } else if (isRestore) {
          const result = stmts.restoreScene.run(entry.id, entry.revision);
          if (result.changes !== 1) {
            throw new HttpError(
              409,
              "SCENE_SELECTION_STALE",
              "选中的画板已发生变化，请刷新列表后重新选择",
            );
          }
        } else {
          const result = stmts.softDeleteScene.run(
            now,
            entry.id,
            entry.revision,
          );
          if (result.changes !== 1) {
            throw new HttpError(
              409,
              "SCENE_SELECTION_STALE",
              "选中的画板已发生变化，请刷新列表后重新选择",
            );
          }
        }
      }
    });
    transaction.immediate();
    for (const { entry, updatedAt } of changedEntries) {
      publishSceneChanged(runtime, {
        type: "scene_changed",
        sceneId: entry.id,
        revision: entry.revision + (isPermanent ? 0 : 1),
        updatedAt,
        changeKind: isRestore ? "restored" : "deleted",
      });
    }
    if (changedEntries.length) {
      publishWorkspaceChanged(runtime, now);
    }
    return jsonResponse(runtime, req, {
      success: true,
      ids: entries.map((entry) => entry.id),
      deleted: !isRestore,
      permanent: isPermanent,
      deleted_at: isPermanent || isRestore ? null : now,
      noop: changedEntries.length === 0,
    });
  }

  if (pathname === "/api/scenes/trash" && req.method === "DELETE") {
    const { cutoff, expectedCount, digest } = parseTrashClearSnapshot(url);
    let clearedEntries: TrashEntry[] = [];
    const transaction = runtime.db.transaction(() => {
      clearedEntries = Array.from(listTrashSnapshot(runtime, cutoff));
      const { trashCount, trashDigest } =
        summarizeTrashSnapshot(clearedEntries);
      if (trashCount !== expectedCount || trashDigest !== digest) {
        throw new HttpError(
          409,
          "TRASH_CHANGED",
          "回收站内容已发生变化，请重新确认",
        );
      }
      const deletedCount = runtime.db
        .query("DELETE FROM scenes WHERE deleted_at <= ?")
        .run(cutoff).changes;
      if (deletedCount !== clearedEntries.length) {
        throw new HttpError(
          409,
          "TRASH_CHANGED",
          "回收站内容已发生变化，请重新确认",
        );
      }
      return deletedCount;
    });
    const deletedCount = transaction.immediate();
    if (deletedCount > 0) {
      const now = Date.now();
      for (const entry of clearedEntries) {
        publishSceneChanged(runtime, {
          type: "scene_changed",
          sceneId: entry.id,
          revision: storedSceneRevision(entry.revision),
          updatedAt: now,
          changeKind: "deleted",
        });
      }
      publishWorkspaceChanged(runtime, now);
    }
    return jsonResponse(runtime, req, {
      success: true,
      deletedCount,
    });
  }

  return null;
};
