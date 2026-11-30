import { createActor, type ActorRefFrom, type SnapshotFrom } from "xstate";

import type { CloudSaveSnapshot, CloudSaveStatus } from "../data/cloudSync";

import {
  editorSessionMachine,
  type EditorSessionEvent,
} from "./editor-session-machine";

type EditorSessionActor = ActorRefFrom<typeof editorSessionMachine>;
export type EditorSessionSnapshot = SnapshotFrom<typeof editorSessionMachine>;

export class EditorSessionController {
  private readonly actor: EditorSessionActor;
  private bootstrapPromise: Promise<void> | null = null;

  constructor() {
    this.actor = createActor(editorSessionMachine);
    this.actor.start();
  }

  getSnapshot = (): EditorSessionSnapshot => this.actor.getSnapshot();

  subscribe = (listener: () => void) => {
    const subscription = this.actor.subscribe(listener);
    return () => subscription.unsubscribe();
  };

  send = (event: EditorSessionEvent) => {
    this.actor.send(event);
  };

  getSceneId = () => this.actor.getSnapshot().context.sceneId;

  getApplyGeneration = () => this.actor.getSnapshot().context.applyGeneration;

  getLoadGeneration = () => this.actor.getSnapshot().context.loadGeneration;

  beginLoad(sceneId: string) {
    const generation = this.getLoadGeneration() + 1;
    this.send({ type: "LOAD_START", sceneId, generation });
    return generation;
  }

  isCurrentLoad(sceneId: string, generation: number) {
    const { context } = this.actor.getSnapshot();
    return (
      context.pendingSceneId === sceneId &&
      context.loadGeneration === generation
    );
  }

  isCurrentApply(generation: number) {
    return this.actor.getSnapshot().context.applyGeneration === generation;
  }

  cancelLoad(generation: number) {
    this.send({ type: "LOAD_CANCELLED", generation });
  }

  cancelPendingLoad() {
    const { pendingSceneId, loadGeneration } = this.actor.getSnapshot().context;
    if (!pendingSceneId) {
      return;
    }
    this.send({ type: "LOAD_CANCELLED", generation: loadGeneration });
  }

  beginClose() {
    this.send({ type: "CLOSE_STARTED" });
  }

  cancelClose() {
    this.send({ type: "CLOSE_CANCELLED" });
  }

  finishClose() {
    this.send({ type: "CLOSE_FINISHED" });
  }

  finishLoad(sceneId: string, generation: number) {
    if (!this.isCurrentLoad(sceneId, generation)) {
      return null;
    }
    this.send({ type: "LOAD_READY", sceneId, generation });
    return this.getApplyGeneration();
  }

  markDeleted(sceneId: string) {
    this.send({ type: "SCENE_DELETED", sceneId });
  }

  setSaveStatus(status: CloudSaveStatus) {
    this.send({ type: "SAVE_STATUS", status });
  }

  addConflict(sceneId: string, snapshot: CloudSaveSnapshot) {
    this.send({ type: "CONFLICT", sceneId, snapshot });
  }

  resolveConflict(sceneId: string) {
    this.send({ type: "CONFLICT_RESOLVED", sceneId });
  }

  dismissConflict(dismissed: boolean) {
    this.send({ type: "CONFLICT_DISMISSED", dismissed });
  }

  setResolvingConflict(resolving: boolean) {
    this.send({ type: "CONFLICT_RESOLVING", resolving });
  }

  bumpDeletedRecoveryVersion() {
    this.send({
      type: "DELETED_RECOVERY_CHANGED",
      version: this.actor.getSnapshot().context.deletedRecoveryVersion + 1,
    });
  }

  startRecovery() {
    this.send({ type: "RECOVERY_STARTED" });
  }

  finishRecovery() {
    this.send({ type: "RECOVERY_FINISHED" });
  }

  setError(message: string) {
    this.send({ type: "ERROR", message });
  }

  clearError() {
    this.send({ type: "CLEAR_ERROR" });
  }

  setBootstrapError(message: string) {
    this.send({ type: "BOOTSTRAP_ERROR", message });
  }

  clearBootstrapError() {
    this.send({ type: "CLEAR_BOOTSTRAP_ERROR" });
  }

  runBootstrap(run: () => Promise<void>) {
    if (this.bootstrapPromise) {
      return this.bootstrapPromise;
    }
    this.send({ type: "BOOTSTRAP_STARTED" });
    this.bootstrapPromise = run().finally(() => {
      this.bootstrapPromise = null;
    });
    return this.bootstrapPromise;
  }

  dispose() {
    this.send({ type: "DISPOSE" });
    this.actor.stop();
  }
}
