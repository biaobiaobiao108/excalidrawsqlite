import { assign, setup } from "xstate";

import type { CloudSaveSnapshot, CloudSaveStatus } from "../data/cloudSync";

export type EditorSessionConflict = {
  sceneId: string;
  snapshot: CloudSaveSnapshot;
};

export type EditorSessionContext = {
  /** The scene currently rendered on the canvas. */
  sceneId: string | null;
  /** The scene whose data is being fetched. */
  pendingSceneId: string | null;
  /** Invalidates fetch results when a newer request starts. */
  loadGeneration: number;
  /** Invalidates async hydration work after the canvas is replaced. */
  applyGeneration: number;
  saveStatus: CloudSaveStatus;
  conflicts: EditorSessionConflict[];
  conflictDismissed: boolean;
  resolvingConflict: boolean;
  deletedRecoveryVersion: number;
  recovering: boolean;
  bootstrapError: string | null;
  error: string | null;
};

export type EditorSessionEvent =
  | { type: "BOOTSTRAP_STARTED" }
  | { type: "LOAD_START"; sceneId: string; generation: number }
  | {
      type: "LOAD_READY";
      sceneId: string;
      generation: number;
    }
  | { type: "LOAD_CANCELLED"; generation: number }
  | { type: "SCENE_DELETED"; sceneId: string }
  | { type: "SAVE_STATUS"; status: CloudSaveStatus }
  | { type: "CONFLICT"; sceneId: string; snapshot: CloudSaveSnapshot }
  | { type: "CONFLICT_RESOLVED"; sceneId: string }
  | { type: "CONFLICT_DISMISSED"; dismissed: boolean }
  | { type: "CONFLICT_RESOLVING"; resolving: boolean }
  | { type: "DELETED_RECOVERY_CHANGED"; version: number }
  | { type: "RECOVERY_STARTED" }
  | { type: "RECOVERY_FINISHED" }
  | { type: "ERROR"; message: string }
  | { type: "BOOTSTRAP_ERROR"; message: string }
  | { type: "CLEAR_ERROR" }
  | { type: "CLEAR_BOOTSTRAP_ERROR" }
  | { type: "DISPOSE" };

export const initialEditorSessionContext: EditorSessionContext = {
  sceneId: null,
  pendingSceneId: null,
  loadGeneration: 0,
  applyGeneration: 0,
  saveStatus: "idle",
  conflicts: [],
  conflictDismissed: false,
  resolvingConflict: false,
  deletedRecoveryVersion: 0,
  recovering: false,
  bootstrapError: null,
  error: null,
};

const eventOf = <T extends EditorSessionEvent["type"]>(
  event: EditorSessionEvent,
  type: T,
) => event as Extract<EditorSessionEvent, { type: T }>;

const isCurrentLoad = ({
  context,
  event,
}: {
  context: EditorSessionContext;
  event: EditorSessionEvent;
}) => {
  if (event.type !== "LOAD_READY") {
    return false;
  }
  return (
    context.pendingSceneId === event.sceneId &&
    context.loadGeneration === event.generation
  );
};

const isCurrentLoadGeneration = ({
  context,
  event,
}: {
  context: EditorSessionContext;
  event: EditorSessionEvent;
}) => {
  return (
    event.type === "LOAD_CANCELLED" &&
    context.loadGeneration === event.generation
  );
};

const isActiveSceneDeleted = ({
  context,
  event,
}: {
  context: EditorSessionContext;
  event: EditorSessionEvent;
}) => event.type === "SCENE_DELETED" && context.sceneId === event.sceneId;

const isPendingSceneDeleted = ({
  context,
  event,
}: {
  context: EditorSessionContext;
  event: EditorSessionEvent;
}) =>
  event.type === "SCENE_DELETED" && context.pendingSceneId === event.sceneId;

export const editorSessionMachine = setup({
  types: {
    context: {} as EditorSessionContext,
    events: {} as EditorSessionEvent,
  },
  guards: {
    isCurrentLoad,
    isCurrentLoadGeneration,
    isActiveSceneDeleted,
    isPendingSceneDeleted,
  },
  actions: {
    startBootstrap: assign({
      bootstrapError: null,
      error: null,
    }),
    startLoad: assign({
      pendingSceneId: ({ event }) => eventOf(event, "LOAD_START").sceneId,
      loadGeneration: ({ event }) => eventOf(event, "LOAD_START").generation,
    }),
    applyLoad: assign({
      sceneId: ({ event }) => eventOf(event, "LOAD_READY").sceneId,
      pendingSceneId: null,
      applyGeneration: ({ context }) => context.applyGeneration + 1,
    }),
    clearPendingLoad: assign({
      pendingSceneId: null,
    }),
    markDeleted: assign({
      sceneId: null,
      pendingSceneId: null,
      conflicts: ({ context, event }) =>
        context.conflicts.filter(
          (item) => item.sceneId !== eventOf(event, "SCENE_DELETED").sceneId,
        ),
      conflictDismissed: false,
      resolvingConflict: false,
      loadGeneration: ({ context }) => context.loadGeneration + 1,
      applyGeneration: ({ context }) => context.applyGeneration + 1,
      saveStatus: "idle",
    }),
    invalidatePendingScene: assign({
      pendingSceneId: null,
      loadGeneration: ({ context }) => context.loadGeneration + 1,
    }),
    setSaveStatus: assign({
      saveStatus: ({ event }) => eventOf(event, "SAVE_STATUS").status,
    }),
    addConflict: assign({
      conflicts: ({ context, event }) => {
        const conflict = eventOf(event, "CONFLICT");
        const index = context.conflicts.findIndex(
          (item) => item.sceneId === conflict.sceneId,
        );
        if (index < 0) {
          return [
            ...context.conflicts,
            { sceneId: conflict.sceneId, snapshot: conflict.snapshot },
          ];
        }
        return context.conflicts.map((item, itemIndex) =>
          itemIndex === index
            ? { sceneId: conflict.sceneId, snapshot: conflict.snapshot }
            : item,
        );
      },
      conflictDismissed: false,
    }),
    removeConflict: assign({
      conflicts: ({ context, event }) => {
        const sceneId = eventOf(event, "CONFLICT_RESOLVED").sceneId;
        return context.conflicts.filter((item) => item.sceneId !== sceneId);
      },
      conflictDismissed: false,
      resolvingConflict: false,
    }),
    dismissConflict: assign({
      conflictDismissed: ({ event }) =>
        eventOf(event, "CONFLICT_DISMISSED").dismissed,
    }),
    setResolvingConflict: assign({
      resolvingConflict: ({ event }) =>
        eventOf(event, "CONFLICT_RESOLVING").resolving,
    }),
    setDeletedRecoveryVersion: assign({
      deletedRecoveryVersion: ({ event }) =>
        eventOf(event, "DELETED_RECOVERY_CHANGED").version,
    }),
    startRecovery: assign({
      recovering: true,
    }),
    finishRecovery: assign({
      recovering: false,
    }),
    setError: assign({
      error: ({ event }) => eventOf(event, "ERROR").message,
    }),
    setBootstrapError: assign({
      bootstrapError: ({ event }) => eventOf(event, "BOOTSTRAP_ERROR").message,
    }),
    clearError: assign({
      error: null,
    }),
    clearBootstrapError: assign({
      bootstrapError: null,
    }),
    dispose: assign({
      recovering: false,
      resolvingConflict: false,
      pendingSceneId: null,
    }),
  },
}).createMachine({
  id: "editorSession",
  initial: "idle",
  context: initialEditorSessionContext,
  on: {
    BOOTSTRAP_STARTED: { actions: "startBootstrap" },
    LOAD_START: { actions: "startLoad" },
    LOAD_CANCELLED: {
      guard: "isCurrentLoadGeneration",
      actions: "clearPendingLoad",
    },
    SCENE_DELETED: [
      {
        guard: "isActiveSceneDeleted",
        target: ".idle",
        actions: "markDeleted",
      },
      {
        guard: "isPendingSceneDeleted",
        actions: "invalidatePendingScene",
      },
    ],
    SAVE_STATUS: { actions: "setSaveStatus" },
    CONFLICT: { actions: "addConflict" },
    CONFLICT_RESOLVED: { actions: "removeConflict" },
    CONFLICT_DISMISSED: { actions: "dismissConflict" },
    CONFLICT_RESOLVING: { actions: "setResolvingConflict" },
    DELETED_RECOVERY_CHANGED: { actions: "setDeletedRecoveryVersion" },
    RECOVERY_STARTED: { actions: "startRecovery" },
    RECOVERY_FINISHED: { actions: "finishRecovery" },
    ERROR: { actions: "setError" },
    BOOTSTRAP_ERROR: { actions: "setBootstrapError" },
    CLEAR_ERROR: { actions: "clearError" },
    CLEAR_BOOTSTRAP_ERROR: { actions: "clearBootstrapError" },
    DISPOSE: { target: ".disposed", actions: "dispose" },
  },
  states: {
    idle: {
      on: {
        LOAD_READY: {
          guard: "isCurrentLoad",
          target: "active",
          actions: "applyLoad",
        },
      },
    },
    active: {
      on: {
        LOAD_READY: {
          guard: "isCurrentLoad",
          target: "active",
          actions: "applyLoad",
        },
      },
    },
    disposed: { type: "final" },
  },
});
