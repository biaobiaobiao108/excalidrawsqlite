import { describe, expect, it } from "bun:test";
import { createActor } from "xstate";

import { EditorSessionController } from "../../excalidraw-app/editor/editor-session-controller";
import { editorSessionMachine } from "../../excalidraw-app/editor/editor-session-machine";

const makeConflict = (sceneId: string) => ({
  sceneId,
  name: sceneId,
  elements: [],
  appState: { viewBackgroundColor: "#ffffff", gridSize: 20 },
  files: {},
});

describe("editor session machine", () => {
  it("ignores a stale scene load after a newer scene starts loading", () => {
    const actor = createActor(editorSessionMachine).start();

    actor.send({ type: "LOAD_START", sceneId: "a", generation: 1 });
    actor.send({ type: "LOAD_START", sceneId: "b", generation: 2 });
    actor.send({ type: "LOAD_READY", sceneId: "a", generation: 1 });

    expect(actor.getSnapshot().context.sceneId).toBeNull();
    expect(actor.getSnapshot().context.pendingSceneId).toBe("b");

    actor.send({ type: "LOAD_READY", sceneId: "b", generation: 2 });
    expect(actor.getSnapshot().value).toBe("active");
    expect(actor.getSnapshot().context.sceneId).toBe("b");
    expect(actor.getSnapshot().context.pendingSceneId).toBeNull();
    expect(actor.getSnapshot().context.applyGeneration).toBe(1);
  });

  it("clears the current scene and invalidates pending loads on delete", () => {
    const actor = createActor(editorSessionMachine).start();
    actor.send({ type: "LOAD_START", sceneId: "a", generation: 1 });
    actor.send({ type: "LOAD_READY", sceneId: "a", generation: 1 });
    actor.send({
      type: "CONFLICT",
      sceneId: "a",
      snapshot: makeConflict("a"),
    });

    actor.send({ type: "SCENE_DELETED", sceneId: "a" });

    expect(actor.getSnapshot().value).toBe("idle");
    expect(actor.getSnapshot().context.sceneId).toBeNull();
    expect(actor.getSnapshot().context.conflicts).toHaveLength(0);
    expect(actor.getSnapshot().context.loadGeneration).toBe(2);
    expect(actor.getSnapshot().context.applyGeneration).toBe(2);
  });

  it("only invalidates the pending load when another scene is deleted", () => {
    const actor = createActor(editorSessionMachine).start();
    actor.send({ type: "LOAD_START", sceneId: "a", generation: 1 });
    actor.send({ type: "LOAD_READY", sceneId: "a", generation: 1 });
    actor.send({ type: "LOAD_START", sceneId: "b", generation: 2 });

    actor.send({ type: "SCENE_DELETED", sceneId: "b" });

    expect(actor.getSnapshot().context.sceneId).toBe("a");
    expect(actor.getSnapshot().context.pendingSceneId).toBeNull();
    expect(actor.getSnapshot().context.loadGeneration).toBe(3);
    expect(actor.getSnapshot().context.applyGeneration).toBe(1);
  });

  it("cancels a load without replacing the active scene", () => {
    const actor = createActor(editorSessionMachine).start();
    actor.send({ type: "LOAD_START", sceneId: "a", generation: 1 });
    actor.send({ type: "LOAD_READY", sceneId: "a", generation: 1 });
    actor.send({ type: "LOAD_START", sceneId: "a", generation: 2 });

    actor.send({ type: "LOAD_CANCELLED", generation: 2 });
    actor.send({ type: "LOAD_READY", sceneId: "a", generation: 2 });

    expect(actor.getSnapshot().context.sceneId).toBe("a");
    expect(actor.getSnapshot().context.pendingSceneId).toBeNull();
    expect(actor.getSnapshot().context.applyGeneration).toBe(1);
  });

  it("tracks conflicts without leaving the active state", () => {
    const actor = createActor(editorSessionMachine).start();
    actor.send({ type: "LOAD_START", sceneId: "a", generation: 1 });
    actor.send({ type: "LOAD_READY", sceneId: "a", generation: 1 });

    actor.send({
      type: "CONFLICT",
      sceneId: "a",
      snapshot: makeConflict("a"),
    });
    expect(actor.getSnapshot().context.conflicts).toHaveLength(1);
    expect(actor.getSnapshot().value).toBe("active");

    actor.send({ type: "CONFLICT_RESOLVED", sceneId: "a" });
    expect(actor.getSnapshot().context.conflicts).toHaveLength(0);
  });

  it("tracks recovery and transient errors", () => {
    const actor = createActor(editorSessionMachine).start();

    actor.send({ type: "RECOVERY_STARTED" });
    expect(actor.getSnapshot().context.recovering).toBe(true);
    actor.send({ type: "RECOVERY_FINISHED" });
    expect(actor.getSnapshot().context.recovering).toBe(false);

    actor.send({ type: "ERROR", message: "保存失败" });
    expect(actor.getSnapshot().context.error).toBe("保存失败");
    actor.send({ type: "CLEAR_ERROR" });
    expect(actor.getSnapshot().context.error).toBeNull();

    actor.send({ type: "BOOTSTRAP_ERROR", message: "初始化失败" });
    expect(actor.getSnapshot().context.bootstrapError).toBe("初始化失败");
    actor.send({ type: "CLEAR_BOOTSTRAP_ERROR" });
    expect(actor.getSnapshot().context.bootstrapError).toBeNull();
  });

  it("exposes loading, closing and recovering as explicit lifecycle states", () => {
    const actor = createActor(editorSessionMachine).start();

    actor.send({ type: "LOAD_START", sceneId: "a", generation: 1 });
    expect(actor.getSnapshot().value).toBe("loading");
    actor.send({ type: "LOAD_READY", sceneId: "a", generation: 1 });
    expect(actor.getSnapshot().value).toBe("active");

    actor.send({ type: "CLOSE_STARTED" });
    expect(actor.getSnapshot().value).toBe("closing");
    actor.send({ type: "CLOSE_CANCELLED" });
    expect(actor.getSnapshot().value).toBe("active");

    actor.send({ type: "RECOVERY_STARTED" });
    expect(actor.getSnapshot().value).toBe("recovering");
    actor.send({ type: "RECOVERY_FINISHED" });
    expect(actor.getSnapshot().value).toBe("active");

    actor.send({ type: "CLOSE_STARTED" });
    actor.send({ type: "CLOSE_FINISHED" });
    expect(actor.getSnapshot().value).toBe("idle");
  });

  it("returns to idle when a pending load is deleted without an active scene", () => {
    const actor = createActor(editorSessionMachine).start();
    actor.send({ type: "LOAD_START", sceneId: "a", generation: 1 });
    actor.send({ type: "SCENE_DELETED", sceneId: "a" });

    expect(actor.getSnapshot().value).toBe("idle");
    expect(actor.getSnapshot().context.pendingSceneId).toBeNull();
  });

  it("ignores a stale load cancellation and keeps the newer request loading", () => {
    const actor = createActor(editorSessionMachine).start();
    actor.send({ type: "LOAD_START", sceneId: "a", generation: 1 });
    actor.send({ type: "LOAD_START", sceneId: "b", generation: 2 });
    actor.send({ type: "LOAD_CANCELLED", generation: 1 });

    expect(actor.getSnapshot().value).toBe("loading");
    expect(actor.getSnapshot().context.pendingSceneId).toBe("b");
  });

  it("clears recovery state even when recovery opens another scene", () => {
    const actor = createActor(editorSessionMachine).start();
    actor.send({ type: "LOAD_START", sceneId: "a", generation: 1 });
    actor.send({ type: "LOAD_READY", sceneId: "a", generation: 1 });
    actor.send({ type: "RECOVERY_STARTED" });
    actor.send({ type: "LOAD_START", sceneId: "b", generation: 2 });
    actor.send({ type: "RECOVERY_FINISHED" });

    expect(actor.getSnapshot().value).toBe("loading");
    expect(actor.getSnapshot().context.recovering).toBe(false);

    actor.send({ type: "LOAD_READY", sceneId: "b", generation: 2 });
    expect(actor.getSnapshot().value).toBe("active");
    expect(actor.getSnapshot().context.sceneId).toBe("b");
  });
});

describe("editor session controller", () => {
  it("deduplicates bootstrap runs", async () => {
    const controller = new EditorSessionController();
    let runs = 0;
    const run = () => {
      runs += 1;
      return new Promise<void>((resolve) => setTimeout(resolve, 10));
    };

    await Promise.all([
      controller.runBootstrap(run),
      controller.runBootstrap(run),
    ]);

    expect(runs).toBe(1);
    controller.dispose();
  });

  it("rejects stale load completions through the controller guard", () => {
    const controller = new EditorSessionController();
    const first = controller.beginLoad("a");
    controller.beginLoad("b");

    expect(controller.isCurrentLoad("a", first)).toBe(false);
    expect(controller.finishLoad("a", first)).toBeNull();
    expect(controller.getSceneId()).toBeNull();

    const second = controller.beginLoad("b");
    expect(controller.finishLoad("b", second)).toBe(1);
    expect(controller.getSceneId()).toBe("b");
    expect(controller.isCurrentApply(1)).toBe(true);
    expect(controller.isCurrentApply(0)).toBe(false);
    controller.dispose();
  });

  it("cancels a superseded load request", () => {
    const controller = new EditorSessionController();
    const generation = controller.beginLoad("a");
    controller.cancelLoad(generation);

    expect(controller.finishLoad("a", generation)).toBeNull();
    expect(controller.getSceneId()).toBeNull();
    controller.dispose();
  });

  it("releases a failed load back to the previous state", () => {
    const controller = new EditorSessionController();
    const activeGeneration = controller.beginLoad("a");
    expect(controller.finishLoad("a", activeGeneration)).toBe(1);

    const failedGeneration = controller.beginLoad("b");
    expect(controller.getSnapshot().value).toBe("loading");

    controller.cancelLoad(failedGeneration);

    expect(controller.getSnapshot().value).toBe("active");
    expect(controller.getSnapshot().context.pendingSceneId).toBeNull();
    expect(controller.finishLoad("b", failedGeneration)).toBeNull();
    controller.dispose();
  });

  it("releases a failed initial load back to idle", () => {
    const controller = new EditorSessionController();
    const failedGeneration = controller.beginLoad("a");

    controller.cancelLoad(failedGeneration);

    expect(controller.getSnapshot().value).toBe("idle");
    expect(controller.getSnapshot().context.pendingSceneId).toBeNull();
    controller.cancelLoad(failedGeneration);
    expect(controller.getSnapshot().value).toBe("idle");
    controller.dispose();
  });

  it("does not cancel a newer load when an older request fails", () => {
    const controller = new EditorSessionController();
    const olderGeneration = controller.beginLoad("a");
    const newerGeneration = controller.beginLoad("b");

    controller.cancelLoad(olderGeneration);

    expect(controller.getSnapshot().value).toBe("loading");
    expect(controller.getSnapshot().context.pendingSceneId).toBe("b");
    expect(controller.finishLoad("b", newerGeneration)).toBe(1);
    expect(controller.getSceneId()).toBe("b");
    controller.dispose();
  });
});
