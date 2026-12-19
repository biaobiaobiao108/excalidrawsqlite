import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  createDatabaseSnapshot,
  createFullBackup,
  createTarFileHeader,
} from "../../server/backup";
import { withStorageMutationLock } from "../../server/files";
import { createServerConfig } from "../../server/config";
import { createRequestHandler } from "../../server/routes";
import { createRuntime } from "../../server/runtime";

import type { ServerRuntime } from "../../server/types";

const directories: string[] = [];
const runtimes: ServerRuntime[] = [];

const createTestRuntime = (root: string, name: string, password?: string) => {
  const directory = path.join(root, name);
  const runtime = createRuntime({
    dbPath: path.join(directory, "excalidraw.db"),
    filesDir: path.join(directory, "files"),
    config: createServerConfig({
      NODE_ENV: "test",
      ...(password ? { AUTH_PASSWORD: password } : { ALLOW_ANONYMOUS: "true" }),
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
  it("encodes sizes above the 11-digit octal limit in PAX without losing long paths", () => {
    const limit = 2 ** 33;
    const regular = createTarFileHeader("excalidraw.db", limit - 1);
    const decoder = new TextDecoder();
    expect(regular.byteLength).toBe(512);
    expect(decoder.decode(regular.slice(124, 135))).toBe("77777777777");
    for (const name of ["excalidraw.db", "files/" + "a".repeat(100)]) {
      const header = createTarFileHeader(name, limit);
      expect(header.byteLength).toBe(1536);
      expect(header[156]).toBe(120);
      const length = parseInt(decoder.decode(header.slice(124, 135)), 8);
      expect(decoder.decode(header.slice(512, 512 + length))).toBe(
        (name.length > 100 ? `116 path=${name}\n` : "") +
          "19 size=8589934592\n",
      );
      expect(decoder.decode(header.slice(1024 + 124, 1024 + 135))).toBe(
        "00000000000",
      );
    }
  });

  it("restores boards and attachment bytes into a fresh data directory", async () => {
    const root = path.join(
      os.tmpdir(),
      `excalidraw-restore-${crypto.randomUUID()}`,
    );
    directories.push(root);
    const password = "backup-test-password";
    const original = createTestRuntime(root, "source", password);
    const login = await original.handler(
      new Request("http://localhost/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      }),
    );
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const authorization = { Cookie: cookie };
    const created = await original.handler(
      new Request("http://localhost/api/scenes", {
        method: "POST",
        headers: { ...authorization, "Content-Type": "application/json" },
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
        headers: { ...authorization, "Content-Type": "image/png" },
        body: attachment.buffer as ArrayBuffer,
      }),
    );
    expect(uploaded.status).toBe(201);

    const attachmentPath = path.join(original.runtime.filesDir, "restore-file");
    await writeFile(attachmentPath, new Uint8Array(attachment.length));
    await expect(
      createFullBackup(original.runtime, "corruption-test"),
    ).rejects.toMatchObject({
      code: "BACKUP_ATTACHMENT_MISMATCH",
    });
    expect(original.runtime.activeBackupArtifacts.size).toBe(0);
    await writeFile(attachmentPath, attachment);

    const archive = await createFullBackup(original.runtime, "restore-test");
    expect(
      original.runtime.db.query("SELECT COUNT(*) AS count FROM sessions").get(),
    ).toEqual({ count: 1 });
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
        AUTH_PASSWORD: password,
      }),
    });
    runtimes.push(restoredRuntime);
    directories.push(restoreDirectory);
    const restoredHandler = createRequestHandler(restoredRuntime);

    const sceneUrl = `http://localhost/api/scenes/${scene.id}`;
    expect(
      (await restoredHandler(new Request(sceneUrl, { headers: authorization })))
        .status,
    ).toBe(401);
    const restoredLogin = await restoredHandler(
      new Request("http://localhost/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      }),
    );
    expect(restoredLogin.status).toBe(200);
    const restoredHeaders = {
      Cookie: restoredLogin.headers.get("set-cookie")!.split(";")[0],
    };
    const restoredScene = await restoredHandler(
      new Request(sceneUrl, { headers: restoredHeaders }),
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
      new Request("http://localhost/api/files/restore-file", {
        headers: restoredHeaders,
      }),
    );
    expect(restoredFile.status).toBe(200);
    expect(new Uint8Array(await restoredFile.arrayBuffer())).toEqual(
      attachment,
    );
  });

  it("releases canceled backup requests while waiting for storage", async () => {
    const root = path.join(
      os.tmpdir(),
      `excalidraw-backup-abort-${crypto.randomUUID()}`,
    );
    directories.push(root);
    const { runtime, handler } = createTestRuntime(root, "source");
    const storageEntered = Promise.withResolvers<void>();
    const releaseStorage = Promise.withResolvers<void>();
    const storage = withStorageMutationLock(runtime, async () => {
      storageEntered.resolve();
      await releaseStorage.promise;
    });
    await storageEntered.promise;
    const abort = new AbortController();
    const fullUrl = "http://localhost/api/backup/full";
    const pending = handler(new Request(fullUrl, { signal: abort.signal }));
    try {
      abort.abort();
      const response = await pending;
      expect(response.status).toBe(499);
      expect(runtime.activeBackupArtifacts.size).toBe(0);
    } finally {
      releaseStorage.resolve();
      await storage;
    }

    const snapshotAbort = new AbortController();
    const snapshot = createDatabaseSnapshot(
      runtime,
      "canceled",
      snapshotAbort.signal,
    );
    snapshotAbort.abort();
    await expect(snapshot).rejects.toMatchObject({ name: "AbortError" });
    expect(runtime.activeBackupArtifacts.size).toBe(0);

    const retry = await handler(new Request(fullUrl));
    expect(retry.status).toBe(200);
    expect((await retry.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(runtime.activeBackupArtifacts.size).toBe(0);
  });
});
