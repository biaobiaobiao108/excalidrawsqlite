import { useEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import type { QueryClient } from "@tanstack/react-query";

import {
  fetchCloudSceneSummary,
  type CloudSceneSummary,
} from "../data/cloudStorage";
import {
  subscribeCloudRealtime,
  subscribeCloudTabSync,
} from "../data/cloudSync";
import {
  invalidateWorkspaceMetadata,
  invalidateWorkspaceScenes,
  updateSceneInWorkspaceCache,
  type NormalizedWorkspaceSceneOptions,
} from "../data/workspace-queries";

type UseWorkspaceRealtimeOptions = {
  enabled: boolean;
  queryClient: QueryClient;
  pendingActionsRef: MutableRefObject<ReadonlySet<string>>;
  scenes: CloudSceneSummary[];
  options: NormalizedWorkspaceSceneOptions;
};

export const useWorkspaceRealtime = ({
  enabled,
  queryClient,
  pendingActionsRef,
  scenes,
  options,
}: UseWorkspaceRealtimeOptions) => {
  const scenesRef = useRef(scenes);
  scenesRef.current = scenes;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    if (!enabled) {
      return;
    }

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let refreshMetadata = false;
    const thumbnailRequests = new Map<string, object>();
    let closed = false;
    let thumbnailVersion = 0;

    const scheduleRefresh = (metadata: boolean) => {
      if (refreshTimer) {
        clearTimeout(refreshTimer);
      }
      refreshMetadata ||= metadata;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void invalidateWorkspaceScenes(queryClient);
        if (refreshMetadata) {
          void invalidateWorkspaceMetadata(queryClient);
        }
        refreshMetadata = false;
      }, 250);
    };

    const unsubscribeTab = subscribeCloudTabSync((event) => {
      const contentOnly =
        event.type === "scene_saved" && !event.metadataChanged;
      scheduleRefresh(!contentOnly);
    });

    const unsubscribe = subscribeCloudRealtime(null, (event) => {
      if (
        event.type !== "scene_changed" &&
        event.type !== "workspace_changed"
      ) {
        return;
      }
      if (event.changeKind === "opened") {
        const currentOptions = optionsRef.current;
        if (currentOptions.trash || currentOptions.sort !== "opened") {
          return;
        }
      }
      if (event.changeKind === "metadata" && event.sceneId && event.revision) {
        const revision = event.revision;
        if (
          scenesRef.current.some(
            (scene) => scene.id === event.sceneId && scene.revision >= revision,
          )
        ) {
          return;
        }
      }
      if (
        event.changeKind !== "thumbnail" &&
        typeof event.sceneId === "string" &&
        Array.from(pendingActionsRef.current).some((action) =>
          action.startsWith(`scene:${event.sceneId}:`),
        )
      ) {
        return;
      }
      if (
        event.type === "workspace_changed" &&
        event.changeKind === "thumbnail" &&
        typeof event.sceneId === "string" &&
        scenesRef.current.some((scene) => scene.id === event.sceneId) &&
        thumbnailRequests.size < 100 &&
        !refreshTimer
      ) {
        const id = event.sceneId;
        thumbnailVersion = Math.max(
          event.updatedAt,
          Date.now(),
          thumbnailVersion + 1,
        );
        const version = thumbnailVersion;
        const token = {};
        thumbnailRequests.set(id, token);
        void fetchCloudSceneSummary(id)
          .then((summary) => {
            if (closed || thumbnailRequests.get(id) !== token) {
              return;
            }
            const current = scenesRef.current.find((scene) => scene.id === id);
            if (current && current.revision !== summary.revision) {
              void invalidateWorkspaceScenes(queryClient);
              return;
            }
            updateSceneInWorkspaceCache(queryClient, id, (scene) =>
              scene.revision === summary.revision
                ? {
                    ...scene,
                    thumbnail_file_id: summary.thumbnail_file_id,
                    thumbnailVersion: version,
                  }
                : scene,
            );
          })
          .catch(() => {
            if (!closed && thumbnailRequests.get(id) === token) {
              void invalidateWorkspaceScenes(queryClient);
            }
          })
          .finally(() => {
            if (thumbnailRequests.get(id) === token) {
              thumbnailRequests.delete(id);
            }
          });
        return;
      }
      if (
        event.type === "workspace_changed" &&
        event.changeKind === "thumbnail" &&
        typeof event.sceneId === "string" &&
        !scenesRef.current.some((scene) => scene.id === event.sceneId)
      ) {
        return;
      }
      thumbnailRequests.clear();
      const pageOnly =
        !(event.type === "workspace_changed" && event.metadataChanged) &&
        ["opened", "content", "thumbnail"].includes(event.changeKind || "");
      scheduleRefresh(!pageOnly);
    });

    return () => {
      closed = true;
      thumbnailRequests.clear();
      unsubscribe();
      unsubscribeTab();
      if (refreshTimer) {
        clearTimeout(refreshTimer);
      }
    };
  }, [enabled, pendingActionsRef, queryClient]);
};
