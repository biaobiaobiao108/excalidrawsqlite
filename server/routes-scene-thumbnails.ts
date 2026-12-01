import { sha256Hex } from "./crypto";
import { HttpError } from "./errors";
import {
  stageRequestBodyToFile,
  upsertStagedFile,
  withThumbnailWriteLock,
} from "./files";
import { jsonResponse } from "./http";
import { storedSceneRevision } from "./scenes";
import { getPathId, requireRevision } from "./validation";
import { publishSceneChanged, type RouteContext } from "./routes-shared";

const MAX_THUMBNAIL_VERSION_FUTURE_SKEW_MS = 5 * 60 * 1000;

const parseThumbnailVersion = (req: Request) => {
  const header = req.headers.get("x-thumbnail-version");
  if (!header) {
    return undefined;
  }
  const version = Number(header);
  if (
    !Number.isSafeInteger(version) ||
    version <= 0 ||
    version > Date.now() + MAX_THUMBNAIL_VERSION_FUTURE_SKEW_MS
  ) {
    throw new HttpError(400, "INVALID_THUMBNAIL_VERSION", "画板缩略图版本无效");
  }
  return version;
};

type ThumbnailScene = {
  revision: number;
  thumbnail_file_id: string | null;
  thumbnail_revision: number | null;
  thumbnail_version: number | null;
};

export const handleSceneThumbnailRoute = async ({
  runtime,
  req,
  url,
  pathname,
  stmts,
}: RouteContext): Promise<Response | null> => {
  const isUpload = req.method === "PUT";
  if (
    !pathname.startsWith("/api/scenes/") ||
    !pathname.endsWith("/thumbnail") ||
    (!isUpload && req.method !== "DELETE")
  ) {
    return null;
  }

  const id = getPathId(
    pathname.slice(0, -"/thumbnail".length),
    "/api/scenes/",
    "scene",
  );
  const readScene = () =>
    stmts.getSceneVersionById.get(id) as ThumbnailScene | null;
  const existing = readScene();
  if (!existing) {
    throw new HttpError(404, "SCENE_NOT_FOUND", "画板不存在或已删除");
  }
  const contentType = (req.headers.get("content-type") || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (
    isUpload &&
    !["image/png", "image/jpeg", "image/webp"].includes(contentType)
  ) {
    throw new HttpError(
      415,
      "UNSUPPORTED_THUMBNAIL_TYPE",
      "画板缩略图必须是 PNG、JPEG 或 WebP",
    );
  }

  const thumbnailId = `thumbnail_${sha256Hex(id)}`;
  const thumbnailVersion = parseThumbnailVersion(req);
  const revisionParam = url.searchParams.get("revision");
  const expectedRevision =
    revisionParam === null
      ? storedSceneRevision(existing.revision)
      : requireRevision(Number(revisionParam))!;
  const revisionConflict = () =>
    new HttpError(409, "REVISION_CONFLICT", "画板内容已更新，请重新生成预览");
  const assertThumbnailRevision = () => {
    const current = readScene();
    if (!current || current.revision !== expectedRevision) {
      throw revisionConflict();
    }
    return current;
  };
  const thumbnailResponse = (fileId: string | null, stale = false) =>
    jsonResponse(runtime, req, {
      success: true,
      id,
      thumbnail_file_id: fileId,
      ...(stale ? { stale } : {}),
    });

  return await withThumbnailWriteLock(thumbnailId, async () => {
    const current = assertThumbnailRevision();
    const currentVersion =
      current.thumbnail_revision === expectedRevision
        ? current.thumbnail_version
        : null;
    if (
      currentVersion !== null &&
      (thumbnailVersion !== undefined
        ? currentVersion >= thumbnailVersion
        : isUpload && current.thumbnail_file_id === null)
    ) {
      return thumbnailResponse(current.thumbnail_file_id, true);
    }
    if (
      isUpload &&
      revisionParam !== null &&
      thumbnailVersion === undefined &&
      url.searchParams.get("force") !== "true" &&
      current.thumbnail_file_id
    ) {
      // Another tab may have repaired the same board while this upload waited.
      return thumbnailResponse(current.thumbnail_file_id);
    }

    const fileId = isUpload ? thumbnailId : null;
    const setThumbnail = () => {
      const result = runtime.db.run(
        `UPDATE scenes
         SET thumbnail_file_id = ?,
             thumbnail_revision = COALESCE(?, thumbnail_revision),
             thumbnail_version = COALESCE(?, thumbnail_version)
         WHERE id = ? AND deleted_at IS NULL AND revision = ?`,
        [
          fileId,
          thumbnailVersion === undefined ? null : expectedRevision,
          thumbnailVersion ?? null,
          id,
          expectedRevision,
        ],
      );
      if (result.changes !== 1) {
        throw revisionConflict();
      }
    };
    if (isUpload) {
      const prepared = await stageRequestBodyToFile(runtime, thumbnailId, req);
      await upsertStagedFile(
        runtime,
        thumbnailId,
        contentType,
        prepared,
        undefined,
        undefined,
        assertThumbnailRevision,
        undefined,
        false,
        setThumbnail,
      );
    } else {
      setThumbnail();
    }
    publishSceneChanged(runtime, {
      type: "scene_changed",
      sceneId: id,
      revision: expectedRevision,
      updatedAt: Date.now(),
      changeKind: "thumbnail",
    });
    return thumbnailResponse(fileId);
  });
};
