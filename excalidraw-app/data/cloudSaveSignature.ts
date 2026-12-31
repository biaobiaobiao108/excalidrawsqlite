import type { FileId } from "@excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

import type { FileReferenceElement } from "./cloudSaveTypes";

export type CloudScenePersistenceSignatureInput = {
  name: string;
  elements: readonly FileReferenceElement[];
  appState: Pick<AppState, "viewBackgroundColor" | "gridSize">;
  files: BinaryFiles;
};

export const getCloudPersistenceSignature = (
  name: string,
  elements: readonly FileReferenceElement[],
  appState: Pick<AppState, "viewBackgroundColor" | "gridSize">,
  files: BinaryFiles,
  fileIds = elements
    .filter(
      (element) =>
        element?.type === "image" &&
        element.isDeleted !== true &&
        typeof element.fileId === "string",
    )
    .map((element) => element.fileId as FileId),
) =>
  JSON.stringify({
    name,
    // Excalidraw increments version/versionNonce for every persisted element
    // change. Avoid serializing full element geometry and image data URLs on
    // every pointer move; the autosave queue only needs a change fingerprint.
    elements: elements.map((element) => [
      element.id,
      element.version,
      element.versionNonce,
      element.isDeleted,
    ]),
    appState,
    files: fileIds.map((fileId: FileId) => {
      const file = files[fileId];
      return [
        fileId,
        file?.mimeType,
        file?.created,
        file?.version,
        file?.dataURL?.length,
      ];
    }),
  });

export const getCloudSceneLoadSignatures = (
  remoteScene: CloudScenePersistenceSignatureInput,
  currentScene: CloudScenePersistenceSignatureInput,
  editedDuringLoad = true,
) => {
  const remoteSignature = getCloudPersistenceSignature(
    remoteScene.name,
    remoteScene.elements,
    remoteScene.appState,
    remoteScene.files,
  );
  const currentSignature = getCloudPersistenceSignature(
    currentScene.name,
    currentScene.elements,
    currentScene.appState,
    currentScene.files,
  );
  // Restore/attachment hydration can normalize the scene without a user edit.
  // Adopt the hydrated scene as the baseline instead of writing those changes
  // back and invalidating the revision held by an MCP client.
  const baselineSignature = editedDuringLoad
    ? remoteSignature
    : currentSignature;
  return {
    baselineSignature,
    currentSignature,
    hasChanges: baselineSignature !== currentSignature,
  };
};
