import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createFullBackup } from "../../server/backup";
import { createServerConfig } from "../../server/config";
import { createRequestHandler } from "../../server/routes";
import { createRuntime } from "../../server/runtime";

import type { ServerRuntime } from "../../server/types";

const directories: string[] = [];
const runtimes: ServerRuntime[] = [];

const createTestRuntime = (root: string, name: string) => {
  const directory = path.join(root, name);
  const runtime = createRuntime({
    dbPath: path.join(directory, "excalidraw.db"),
    filesDir: path.join(directory, "files"),
    config: createServerConfig({
      NODE_ENV: "test",
      ALLOW_ANONYMOUS: "true",
    }),
  });
  runtimes.push(runtime);
  directories.push(directory);
  return { runtime, directory, handler: createRequestHandler(runtime) };
};

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) {
    runtime.db.close();
  }
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("full backup restore", () => {
  it("restores boards and attachment bytes into a fresh data directory", async () => {
    const root = path.join(
      os.tmpdir(),
      `excalidraw-restore-${crypto.randomUUID()}`,
    );
    directories.push(root);
    const original = createTestRuntime(root, "source");
    const created = await original.handler(
      new Request("http://localhost/api/scenes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "恢复验收",
          elements: [
            {
              id: "restore-element",
              type: "rectangle",
              x: 10,
              y: 20,
              width: 100,
              height: 60,
            },
          ],
          appState: { viewBackgroundColor: "#fbfaf7" },
        }),
      }),
    );
    expect(created.status).toBe(201);
    const scene = (await created.json()) as { id: string; revision: number };
    const attachment = new TextEncoder().encode("attachment-restore-check");
    const uploaded = await original.handler(
      new Request("http://localhost/api/files/restore-file", {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: attachment.buffer as ArrayBuffer,
      }),
    );
    expect(uploaded.status).toBe(201);

    const archive = await createFullBackup(original.runtime, "restore-test");
    const restoreDirectory = path.join(root, "restored");
    await mkdir(restoreDirectory, { recursive: true });
    const extracted = Bun.spawnSync(
      ["tar", "-xf", archive.archivePath, "-C", restoreDirectory],
      { stderr: "pipe", stdout: "pipe" },
    );
    expect(extracted.exitCode).toBe(0);
    await archive.cleanup();

    const restoredRuntime = createRuntime({
      dbPath: path.join(restoreDirectory, "excalidraw.db"),
      filesDir: path.join(restoreDirectory, "files"),
      config: createServerConfig({
        NODE_ENV: "test",
        ALLOW_ANONYMOUS: "true",
      }),
    });
    runtimes.push(restoredRuntime);
    directories.push(restoreDirectory);
    const restoredHandler = createRequestHandler(restoredRuntime);

    const restoredScene = await restoredHandler(
      new Request(`http://localhost/api/scenes/${scene.id}`),
    );
    expect(restoredScene.status).toBe(200);
    const restoredData = (await restoredScene.json()) as {
      name: string;
      revision: number;
      elements: Array<{ id: string }>;
    };
    expect(restoredData.name).toBe("恢复验收");
    expect(restoredData.revision).toBe(scene.revision);
    expect(restoredData.elements.map((element) => element.id)).toContain(
      "restore-element",
    );

    const restoredFile = await restoredHandler(
      new Request("http://localhost/api/files/restore-file"),
    );
    expect(restoredFile.status).toBe(200);
    expect(new Uint8Array(await restoredFile.arrayBuffer())).toEqual(
      attachment,
    );
  });
});
