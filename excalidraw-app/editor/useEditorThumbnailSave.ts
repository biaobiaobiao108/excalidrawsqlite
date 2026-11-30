import { useCallback, useEffect, useMemo, useRef } from "react";
import { debounce } from "@excalidraw/common";

import { saveCloudSceneThumbnail } from "../data/cloudStorage";
import { createSceneThumbnail } from "../data/sceneThumbnail";
import {
  LatestThumbnailSaveQueue,
  type ThumbnailSnapshot,
} from "../data/thumbnailSaveQueue";
import type { CloudSaveSnapshot } from "../data/cloudSaveTypes";

export const useEditorThumbnailSave = () => {
  const thumbnailVersionRef = useRef(0);
  const keepAliveOnUnmountRef = useRef(false);
  const thumbnailSaveQueue = useMemo(
    () => new LatestThumbnailSaveQueue<ThumbnailSnapshot>(),
    [],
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

  const enqueueSavedThumbnail = useCallback(
    (snapshot: CloudSaveSnapshot, revision: number) => {
      const thumbnailVersion = Math.max(
        Date.now(),
        thumbnailVersionRef.current + 1,
      );
      thumbnailVersionRef.current = thumbnailVersion;
      saveThumbnailDebounced({ ...snapshot, revision, thumbnailVersion });
    },
    [saveThumbnailDebounced],
  );

  const flushThumbnailInBackground = useCallback(() => {
    // Navigation must not wait for preview rendering or upload. Keep the queue
    // alive past the editor unmount so the committed scene still gets a preview.
    keepAliveOnUnmountRef.current = true;
    void Promise.resolve(saveThumbnailDebounced.flush())
      .then(() => thumbnailSaveQueue.flush())
      .catch((error) => console.warn("画板缩略图后台保存失败", error));
  }, [saveThumbnailDebounced, thumbnailSaveQueue]);

  useEffect(
    () => () => {
      if (keepAliveOnUnmountRef.current) {
        return;
      }
      saveThumbnailDebounced.cancel();
      thumbnailSaveQueue.cancel();
    },
    [saveThumbnailDebounced, thumbnailSaveQueue],
  );

  return {
    enqueueSavedThumbnail,
    flushThumbnailInBackground,
  };
};
