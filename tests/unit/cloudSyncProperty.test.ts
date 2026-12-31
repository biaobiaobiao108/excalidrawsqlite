import { describe, expect, it } from "bun:test";
import * as fc from "fast-check";

import {
  CloudSaveQueue,
  cloneCloudSaveSnapshot,
  getCloudPersistenceSignature,
  getCloudSceneLoadSignatures,
  getCloudSceneRecoveryData,
  matchesPersistedCloudSnapshot,
  type CloudSavePersistence,
  type CloudSaveSnapshot,
} from "../../excalidraw-app/data/cloudSync";
import type { CloudSceneData } from "../../excalidraw-app/data/cloudStorage";
import type { FileId } from "@excalidraw/element/types";
import type { BinaryFileData } from "@excalidraw/excalidraw/types";

const elementArb = fc.record({
  id: fc.string({ minLength: 1 }),
  type: fc.constantFrom("rectangle", "image", "text"),
  version: fc.nat(),
  versionNonce: fc.nat(),
  isDeleted: fc.boolean(),
  fileId: fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
  x: fc.integer(),
  y: fc.integer(),
});

const appStateArb = fc.record({
  viewBackgroundColor: fc.constantFrom("#ffffff", "#000000", "#fbfaf7"),
  gridSize: fc.integer({ min: 1, max: 100 }),
});

const snapshotArb: fc.Arbitrary<CloudSaveSnapshot> = fc.record({
  sceneId: fc.string({ minLength: 1 }),
  name: fc.string(),
  elements: fc.array(elementArb, { maxLength: 12 }) as unknown as fc.Arbitrary<
    CloudSaveSnapshot["elements"]
  >,
  appState: appStateArb,
  files: fc.constant({}),
  baseRevision: fc.option(fc.nat(), { nil: undefined }),
  persistenceId: fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
  draftOwner: fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
  draftUpdatedAt: fc.option(fc.nat(), { nil: undefined }),
});

const createPersistence = (
  initial: CloudSaveSnapshot[] = [],
): CloudSavePersistence & {
  snapshots: Map<string, CloudSaveSnapshot>;
} => {
  const snapshots = new Map(
    initial.map((snapshot) => [snapshot.sceneId, snapshot]),
  );
  return {
    snapshots,
    list: async () =>
      [...snapshots.values()].map((snapshot) => ({
        key: snapshot.sceneId,
        name: snapshot.name,
      })),
    load: async (key) => snapshots.get(key),
    save: async (snapshot) => {
      snapshots.set(snapshot.sceneId, snapshot);
    },
    remove: async (sceneId) => {
      snapshots.delete(sceneId);
    },
  };
};

const snapshot = (overrides: Partial<CloudSaveSnapshot> = {}) => ({
  sceneId: "scene",
  name: "画板",
  elements: [],
  appState: { viewBackgroundColor: "#ffffff", gridSize: 20 },
  files: {},
  ...overrides,
});

const createQueue = (persistence = createPersistence()) => {
  const queue = new CloudSaveQueue(
    {
      onAuthRequired: () => {},
      onConflict: () => {},
      onError: () => {},
    },
    {
      persistence,
      fetchCloudScene: async () => {
        throw new Error("not implemented");
      },
      saveCloudScene: async () => {
        throw new Error("not implemented");
      },
      saveFilesToCloud: async () => undefined,
    },
  );
  return { queue, persistence };
};

describe("cloud save invariants", () => {
  it("ignores geometry changes when the persisted element metadata is unchanged", () => {
    fc.assert(
      fc.property(fc.array(elementArb, { maxLength: 20 }), (elements) => {
        const moved = elements.map((element) => ({
          ...element,
          x: element.x + 10_000,
          y: element.y - 10_000,
        }));
        expect(
          getCloudPersistenceSignature(
            "画板",
            elements,
            { viewBackgroundColor: "#ffffff", gridSize: 20 },
            {},
          ),
        ).toBe(
          getCloudPersistenceSignature(
            "画板",
            moved,
            { viewBackgroundColor: "#ffffff", gridSize: 20 },
            {},
          ),
        );
      }),
      { numRuns: 100 },
    );
  });

  it("changes the signature when an element version or app state changes", () => {
    fc.assert(
      fc.property(
        fc.array(elementArb, { minLength: 1, maxLength: 20 }),
        appStateArb,
        (elements, appState) => {
          const baseline = getCloudPersistenceSignature(
            "画板",
            elements,
            appState,
            {},
          );
          const versionChanged = elements.map((element, index) =>
            index === 0
              ? { ...element, version: element.version + 1 }
              : element,
          );
          expect(
            getCloudPersistenceSignature("画板", versionChanged, appState, {}),
          ).not.toBe(baseline);
          expect(
            getCloudPersistenceSignature(
              "画板",
              elements,
              { ...appState, viewBackgroundColor: "#123456" },
              {},
            ),
          ).not.toBe(baseline);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("adopts the hydrated current scene as the baseline when there was no edit", () => {
    fc.assert(
      fc.property(snapshotArb, snapshotArb, (remote, current) => {
        const result = getCloudSceneLoadSignatures(
          {
            name: remote.name,
            elements: remote.elements,
            appState: remote.appState,
            files: remote.files,
          },
          {
            name: current.name,
            elements: current.elements,
            appState: current.appState,
            files: current.files,
          },
          false,
        );
        expect(result.baselineSignature).toBe(result.currentSignature);
        expect(result.hasChanges).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it("clones snapshots without sharing mutable collections", () => {
    fc.assert(
      fc.property(snapshotArb, (original) => {
        const cloned = cloneCloudSaveSnapshot(original);
        expect(cloned).toEqual(original);
        expect(cloned.elements).not.toBe(original.elements);
        expect(cloned.appState).not.toBe(original.appState);
        expect(cloned.files).not.toBe(original.files);
      }),
      { numRuns: 100 },
    );
  });

  it("compares legacy snapshots by content and identified snapshots by persistence id", () => {
    fc.assert(
      fc.property(snapshotArb, snapshotArb, (left, right) => {
        const leftWithoutId = { ...left, persistenceId: undefined };
        const rightWithoutId = { ...right, persistenceId: undefined };
        expect(
          matchesPersistedCloudSnapshot(leftWithoutId, leftWithoutId),
        ).toBe(true);
        if (JSON.stringify(leftWithoutId) === JSON.stringify(rightWithoutId)) {
          expect(
            matchesPersistedCloudSnapshot(leftWithoutId, rightWithoutId),
          ).toBe(true);
        }
        expect(
          matchesPersistedCloudSnapshot(
            { ...left, persistenceId: "a" },
            { ...right, persistenceId: "b" },
          ),
        ).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it("only recovers a snapshot for its own scene", () => {
    fc.assert(
      fc.property(
        snapshotArb,
        fc.string({ minLength: 1 }),
        (draft, sceneId) => {
          const remote: CloudSceneData = {
            id: sceneId,
            name: "远端",
            elements: [],
            appState: {},
            created_at: 1,
            updated_at: 2,
            revision: 3,
            tags: [],
            favorite: false,
            folder_id: null,
            last_opened_at: null,
            thumbnail_file_id: null,
          };
          const result = getCloudSceneRecoveryData(remote, draft);
          if (draft.sceneId === sceneId) {
            expect(result.name).toBe(draft.name);
            expect(result.elements).toBe(draft.elements);
          } else {
            expect(result).toBe(remote);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("cloud save queue state transitions", () => {
  it("deduplicates concurrent restores for the same scene", async () => {
    const persistence = createPersistence([snapshot({ name: "本地草稿" })]);
    const { queue } = createQueue(persistence);

    const first = queue.restoreScene("scene");
    const second = queue.restoreScene("scene");
    expect(second).toBe(first);
    await first;

    expect(queue.getPendingSnapshot("scene")?.name).toBe("本地草稿");
    queue.dispose();
  });

  it("uses the last revision when enqueueing a snapshot without one", () => {
    const { queue } = createQueue();
    queue.setRevision("scene", 7);
    queue.enqueue(snapshot());

    expect(queue.getPendingSnapshot("scene")?.baseRevision).toBe(7);
    expect(queue.getPendingSnapshot("scene")?.persistenceId).toBeTruthy();
    queue.dispose();
  });

  it("reports bounded memory statistics for queued snapshots", () => {
    const { queue } = createQueue();
    queue.enqueue(
      snapshot({
        elements: [
          { id: "a" },
          { id: "b" },
        ] as unknown as CloudSaveSnapshot["elements"],
        files: {
          f: {
            id: "f" as FileId,
            mimeType: "image/png",
            dataURL: "data:image/png;base64,AAAA" as BinaryFileData["dataURL"],
            created: 1,
          },
        },
      }),
    );

    expect(queue.getMemoryStats()).toMatchObject({
      snapshotCount: 1,
      elementCount: 2,
      filesBytes: 52,
      saving: false,
    });
    queue.dispose();
  });

  it("rebases a kept local conflict onto the remote revision", () => {
    const { queue } = createQueue();
    queue.enqueue(snapshot());
    queue.resolveConflict("scene", 12, true);

    expect(queue.getPendingSnapshot("scene")?.baseRevision).toBe(12);
    expect(queue.getStatus("scene")).toBe("pending");
    queue.dispose();
  });

  it("clears pending state and status when a scene is cancelled", () => {
    const { queue } = createQueue();
    queue.enqueue(snapshot());
    queue.cancel("scene");

    expect(queue.getPendingSnapshot("scene")).toBeNull();
    expect(queue.getStatus("scene")).toBe("idle");
    queue.dispose();
  });

  it("reopens a preserved deleted scene as a conflict instead of writing it", () => {
    const conflicts: string[] = [];
    const persistence = createPersistence();
    const queue = new CloudSaveQueue(
      {
        onAuthRequired: () => {},
        onConflict: (sceneId) => conflicts.push(sceneId),
        onError: () => {},
      },
      {
        persistence,
        fetchCloudScene: async () => {
          throw new Error("not implemented");
        },
        saveCloudScene: async () => {
          throw new Error("not implemented");
        },
        saveFilesToCloud: async () => undefined,
      },
    );
    queue.enqueue(snapshot());
    expect(queue.preserveForRecovery("scene")).toBe(true);
    expect(queue.reopenScene("scene")).toBe(true);

    expect(conflicts).toEqual(["scene"]);
    expect(queue.getStatus("scene")).toBe("conflict");
    queue.dispose();
  });
});
