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
  fileIds?: readonly FileId[],
) => {
  // Excalidraw increments version/versionNonce for every persisted element
  // change. Avoid serializing full element geometry and image data URLs on
  // every pointer move; the autosave queue only needs a change fingerprint.
  // Stream the same JSON shape field by field instead of allocating a tuple
  // array per element and per file before one whole-object stringify.
  const scalar = (value: unknown) =>
    value === undefined ? "null" : (JSON.stringify(value) ?? "null");
  const parts: string[] = [`{"name":${scalar(name)},"elements":[`];
  for (let i = 0; i < elements.length; i++) {
    const element = elements[i];
    if (i) parts.push(",");
    parts.push(
      `[${scalar(element?.id)},${scalar(element?.version)},${scalar(
        element?.versionNonce,
      )},${scalar(element?.isDeleted)}]`,
    );
  }
  parts.push(`],"appState":${JSON.stringify(appState)},"files":[`);
  const appendFile = (fileId: FileId, first: boolean) => {
    const file = files[fileId];
    if (!first) parts.push(",");
    parts.push(
      `[${scalar(fileId)},${scalar(file?.mimeType)},${scalar(
        file?.created,
      )},${scalar(file?.version)},${scalar(file?.dataURL?.length)}]`,
    );
  };
  if (fileIds) {
    for (let i = 0; i < fileIds.length; i++) appendFile(fileIds[i], i === 0);
  } else {
    let first = true;
    for (const element of elements) {
      if (
        element?.type === "image" &&
        element.isDeleted !== true &&
        typeof element.fileId === "string"
      ) {
        appendFile(element.fileId as FileId, first);
        first = false;
      }
    }
  }
  parts.push("]}");
  return parts.join("");
};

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
