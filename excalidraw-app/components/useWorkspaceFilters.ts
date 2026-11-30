import { useMemo } from "react";

import type { CloudSceneSummary } from "../data/cloudStorage";
import type { NormalizedWorkspaceSceneOptions } from "../data/workspace-queries";
import { sortScenes } from "./workspace-home-model";

export const useWorkspaceFilters = (
  scenes: CloudSceneSummary[],
  options: NormalizedWorkspaceSceneOptions,
) => {
  const filteredScenes = useMemo(() => {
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
  }, [scenes, options]);

  const filteredSceneIds = useMemo(
    () => filteredScenes.map((scene) => scene.id),
    [filteredScenes],
  );

  return { filteredScenes, filteredSceneIds };
};
