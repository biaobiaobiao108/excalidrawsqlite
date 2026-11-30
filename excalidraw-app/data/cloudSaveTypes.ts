import type {
  ExcalidrawElement,
  FileId,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

import type { CloudSceneData } from "./cloudStorage";

export interface CloudSaveSnapshot {
  sceneId: string;
  name: string;
  elements: readonly OrderedExcalidrawElement[];
  appState: Pick<AppState, "viewBackgroundColor" | "gridSize">;
  files: BinaryFiles;
  /** Revision observed when this snapshot was created. */
  baseRevision?: number;
  /** Identifies the persisted edit across editor instances and browser tabs. */
  persistenceId?: string;
  draftOwner?: string;
  draftUpdatedAt?: number;
  /** SessionStorage recovery dropped embedded file payloads to stay bounded. */
  filesStripped?: boolean;
}

export type CloudSaveStatus =
  "idle" | "pending" | "saving" | "saved" | "error" | "auth" | "conflict";

export type CloudDraftSummary = {
  key: string;
  name: string;
  persistenceId?: string;
  updatedAt?: number;
  elementCount?: number;
};

export type CloudSavePersistence = {
  list: () => Promise<CloudDraftSummary[]>;
  load: (key: string) => Promise<CloudSaveSnapshot | undefined>;
  save: (snapshot: CloudSaveSnapshot) => Promise<void>;
  remove: (
    sceneId: string,
    expectedSnapshot?: CloudSaveSnapshot,
  ) => Promise<void>;
};

export const remapSceneFileIds = <Element extends ExcalidrawElement>(
  elements: readonly Element[],
  replacements: Map<FileId, FileId> | void,
): readonly Element[] =>
  replacements?.size
    ? elements.map((element) => {
        const fileId =
          element.type === "image" && element.fileId
            ? replacements.get(element.fileId)
            : undefined;
        return fileId ? { ...element, fileId } : element;
      })
    : elements;

export const remapCloudSnapshotFiles = (
  snapshot: CloudSaveSnapshot,
  replacements: Map<FileId, FileId>,
): CloudSaveSnapshot => ({
  ...snapshot,
  elements: remapSceneFileIds(snapshot.elements, replacements),
  files: Object.fromEntries(
    Object.values(snapshot.files).map((file) => {
      const id = replacements.get(file.id) ?? file.id;
      return [id, { ...file, id }];
    }),
  ),
});

export const getCloudSceneRecoveryData = (
  remote: CloudSceneData,
  snapshot?: CloudSaveSnapshot | null,
): CloudSceneData =>
  snapshot?.sceneId === remote.id
    ? {
        ...remote,
        name: snapshot.name,
        elements: snapshot.elements,
        appState: snapshot.appState,
      }
    : remote;

export type CloudScenePersistenceSignatureInput = {
  name: string;
  elements: readonly any[];
  appState: Pick<AppState, "viewBackgroundColor" | "gridSize">;
  files: BinaryFiles;
};

export const getCloudPersistenceSignature = (
  name: string,
  elements: readonly any[],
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

// Compare legacy snapshots without allocating serialized elements or data URLs.
const snapshotValuesMatch = (left: unknown, right: unknown): boolean => {
  if (left === right) {
    return true;
  }
  if (
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object"
  ) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => snapshotValuesMatch(value, right[index]))
    );
  }
  const leftKeys = Object.keys(left);
  return (
    leftKeys.length === Object.keys(right).length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        snapshotValuesMatch(
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key],
        ),
    )
  );
};

export const matchesPersistedCloudSnapshot = (
  current: CloudSaveSnapshot | undefined,
  expected: CloudSaveSnapshot,
) =>
  Boolean(
    current &&
    (expected.persistenceId
      ? current.persistenceId === expected.persistenceId
      : !current.persistenceId && snapshotValuesMatch(current, expected)),
  );

export const isCloudSaveSnapshot = (
  value: unknown,
): value is CloudSaveSnapshot =>
  Boolean(
    value &&
    typeof value === "object" &&
    "sceneId" in value &&
    typeof value.sceneId === "string" &&
    "name" in value &&
    typeof value.name === "string" &&
    "elements" in value &&
    Array.isArray(value.elements) &&
    "appState" in value &&
    value.appState !== null &&
    typeof value.appState === "object" &&
    "files" in value &&
    value.files !== null &&
    typeof value.files === "object",
  );

export const cloneCloudSaveSnapshot = (
  snapshot: CloudSaveSnapshot,
): CloudSaveSnapshot => ({
  ...snapshot,
  elements: [...snapshot.elements],
  appState: { ...snapshot.appState },
  files: Object.fromEntries(
    Object.entries(snapshot.files).map(([fileId, file]) => [
      fileId,
      { ...file },
    ]),
  ),
});

export const mergeRecoveredSnapshotFiles = (
  snapshot: CloudSaveSnapshot,
  fallback?: CloudSaveSnapshot,
) => {
  if (
    !fallback ||
    (!snapshot.filesStripped && Object.keys(snapshot.files).length > 0)
  ) {
    return snapshot;
  }
  const referencedFileIds = new Set(
    snapshot.elements
      .map(
        (element) =>
          element as {
            type?: string;
            fileId?: string;
            isDeleted?: boolean;
          },
      )
      .filter(
        (element) =>
          element.type === "image" &&
          element.isDeleted !== true &&
          typeof element.fileId === "string",
      )
      .map((element) => element.fileId as FileId),
  );
  return {
    ...snapshot,
    files: Object.fromEntries(
      Object.entries(fallback.files).filter(([fileId]) =>
        referencedFileIds.has(fileId as FileId),
      ),
    ),
    filesStripped: undefined,
  };
};
