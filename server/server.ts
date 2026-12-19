import path from "node:path";

import { cleanupExpiredRateLimits, cleanupExpiredSessions } from "./auth";
import { DEFAULT_PORT } from "./config";
import { performDatabaseMaintenance } from "./database";
import {
  cleanupOrphanedFiles,
  cleanupStaleFileArtifacts,
  maintainStorageConsistency,
} from "./files";
import { DEV_RELOAD_PATH, closeDevReloadSubscribers } from "./dev-reload";
import { createRequestHandler } from "./routes";
import { isBackupDownload } from "./routes-auth-backup";
import { createMcpRequestHandler, MCP_PATH } from "./mcp";
import {
  createRealtimeHub,
  REALTIME_PATH,
  type RealtimeSocketData,
} from "./realtime";
import { createRuntime } from "./runtime";
import { resolveProjectPath } from "./paths";
import { cleanupExpiredTrashScenes } from "./scenes";

import type { ServerRuntime } from "./types";

export { createServerConfig } from "./config";
export { initializeDatabase, performDatabaseMaintenance } from "./database";
export { cleanupExpiredRateLimits, cleanupExpiredSessions } from "./auth";
export { createRuntime } from "./runtime";
export {
  cleanupStaleFileArtifacts,
  inspectStorageConsistency,
  maintainStorageConsistency,
} from "./files";
export { createRequestHandler } from "./routes";
export type {
  RequestAddressResolver,
  ServerConfig,
  ServerRuntime,
} from "./types";

export const resolveServerHostname = (
  configuredHost = process.env.HOST,
  isDev = false,
) => configuredHost || (isDev ? "127.0.0.1" : "0.0.0.0");

const isLoopbackHostname = (hostname: string) => {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || host.startsWith("127.");
};

// The HTTP layer treats an empty password as anonymous for in-process tests,
// so the real entry point must refuse a network-wide unauthenticated bind.
export const assertUnauthenticatedBindingAllowed = (
  hostname: string,
  config: { authPassword: string; allowAnonymous: boolean },
) => {
  if (
    !config.authPassword &&
    !config.allowAnonymous &&
    !isLoopbackHostname(hostname)
  ) {
    throw new Error(
      `未设置 AUTH_PASSWORD 且未显式 ALLOW_ANONYMOUS=true 时，服务只能监听回环地址（当前：${hostname}）`,
    );
  }
};

type StoppableServer = {
  stop: (closeActiveConnections?: boolean) => Promise<void> | void;
};

type ShutdownResult = { forced: boolean };

export const shutdownServer = async (options: {
  server: StoppableServer;
  runtime: ServerRuntime;
  closeDevWatcher?: (() => void) | null;
  closeDevReload?: () => Promise<void>;
  closeRealtime?: () => void;
  closeMcp?: () => Promise<void>;
  maintenanceTimer?: ReturnType<typeof setInterval>;
  maintenanceTimers?: ReadonlyArray<ReturnType<typeof setInterval>>;
  backgroundTasks?: ReadonlySet<Promise<unknown>>;
  timeoutMs?: number;
}): Promise<ShutdownResult> => {
  const {
    server,
    runtime,
    closeDevWatcher,
    closeDevReload = closeDevReloadSubscribers,
    closeRealtime,
    closeMcp,
    maintenanceTimer,
    maintenanceTimers = [],
    backgroundTasks = new Set(),
    timeoutMs = 2_000,
  } = options;

  let gracefulError: unknown;
  const gracefulStop = (async () => {
    const timers = maintenanceTimer
      ? [maintenanceTimer, ...maintenanceTimers]
      : maintenanceTimers;
    for (const timer of timers) {
      clearInterval(timer);
    }
    try {
      closeDevWatcher?.();
    } catch {
      // Ignore watcher shutdown failures while closing the server.
    }
    try {
      closeRealtime?.();
    } catch {
      // Ignore realtime shutdown failures while closing the server.
    }
    try {
      await closeMcp?.();
    } catch {
      // Ignore MCP transport shutdown failures while closing the server.
    }
    await closeDevReload();
    await Promise.all([Promise.resolve(server.stop()), ...backgroundTasks]);
  })().catch((error) => {
    gracefulError = error;
  });
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  const timedOut = await Promise.race([
    gracefulStop.then(() => false),
    new Promise<boolean>((resolve) => {
      timeoutHandle = setTimeout(() => resolve(true), timeoutMs);
    }),
  ]);
  if (timeoutHandle) {
    clearTimeout(timeoutHandle);
  }

  if (timedOut || gracefulError) {
    console.info("[Server] 优雅关闭超时，正在强制断开连接");
    try {
      await server.stop(true);
    } catch (error) {
      console.info("[Server] 强制关闭失败", error);
    }
    // Do not access SQLite after the drain timeout: background work may still
    // be running, and WAL recovery will handle the next startup.
    return { forced: true };
  }

  try {
    runtime.db.run("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch (error) {
    console.info("[Database] Shutdown WAL checkpoint failed", error);
  }
  try {
    runtime.db.close();
  } catch {
    // Ignore close failures during process shutdown.
  }
  return { forced: false };
};

export const createShutdownSignalHandler = (
  shutdown: () => Promise<ShutdownResult>,
  exit: (code: number) => void = (code) => process.exit(code),
) => {
  let shutdownPromise: Promise<void> | null = null;
  return () => {
    if (shutdownPromise) {
      return;
    }
    shutdownPromise = shutdown()
      .then(() => exit(0))
      .catch((error) => {
        console.info("[Server] 关闭失败", error);
        exit(1);
      });
  };
};

export const startServer = async () => {
  const dataDir = resolveProjectPath(process.env.DATA_DIR, "data");
  const dbPath = resolveProjectPath(
    process.env.DB_PATH,
    path.join(dataDir, "excalidraw.db"),
  );
  const filesDir = resolveProjectPath(
    process.env.FILES_DIR,
    path.join(dataDir, "files"),
  );
  const staticDir = resolveProjectPath(
    process.env.STATIC_DIR,
    "excalidraw-app/build",
  );
  const runtime = createRuntime({ dbPath, filesDir, staticDir });
  const realtime = createRealtimeHub(runtime);
  runtime.realtime = realtime.publisher;
  const serverRef: { current?: ReturnType<typeof Bun.serve> } = {};
  const handler = createRequestHandler(
    runtime,
    (req) => serverRef.current?.requestIP(req)?.address,
  );
  const mcpHandler = createMcpRequestHandler(
    runtime,
    handler,
    (req) => serverRef.current?.requestIP(req)?.address,
  );
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const isDev =
    process.argv.includes("--dev") || process.env.NODE_ENV === "development";
  const hostname = resolveServerHostname(process.env.HOST, isDev);
  assertUnauthenticatedBindingAllowed(hostname, runtime.config);

  let closeDevWatcher: (() => void) | null = null;
  if (isDev) {
    try {
      const { startDevWatcher } = await import("./dev-server");
      closeDevWatcher = await startDevWatcher();
    } catch (error) {
      try {
        realtime.closeSockets();
      } catch (cleanupError) {
        console.info("[Realtime] 开发服务器启动失败后的清理失败", cleanupError);
      }
      try {
        runtime.db.close();
      } catch (cleanupError) {
        console.info("[Database] 开发服务器启动失败后的清理失败", cleanupError);
      }
      throw error;
    }
  }

  const backgroundTasks = new Set<Promise<unknown>>();
  const trackBackgroundTask = (task: Promise<unknown>) => {
    const tracked = task.then(
      () => undefined,
      (error) => {
        console.info("[Server] 后台维护任务失败", error);
      },
    );
    backgroundTasks.add(tracked);
    void tracked.then(() => backgroundTasks.delete(tracked));
  };

  const runMaintenance = () => {
    cleanupExpiredSessions(runtime, Date.now());
    cleanupExpiredRateLimits(runtime, Date.now());
    cleanupExpiredTrashScenes(runtime);
    performDatabaseMaintenance(runtime);
    trackBackgroundTask(
      cleanupOrphanedFiles(runtime).catch((error) => {
        console.info("[Files] cleanup failed", error);
      }),
    );
    trackBackgroundTask(
      cleanupStaleFileArtifacts(runtime).catch((error) => {
        console.info("[Files] stale artifact cleanup failed", error);
      }),
    );
  };

  const runStorageScanMaintenance = () => {
    trackBackgroundTask(
      maintainStorageConsistency(runtime).then((consistency) => {
        if (
          consistency.missingFiles.length ||
          consistency.untrackedFiles.length ||
          consistency.orphanedReferences
        ) {
          console.info("[Storage] 一致性检查发现问题", consistency);
        }
      }),
    );
  };

  const server = Bun.serve<RealtimeSocketData>({
    hostname,
    port,
    fetch: (req, httpServer) => {
      const pathname = new URL(req.url).pathname;
      if (pathname === REALTIME_PATH) {
        return realtime.upgrade(req, httpServer);
      }
      if (pathname === MCP_PATH || pathname.startsWith(`${MCP_PATH}/`)) {
        return mcpHandler.fetch(req);
      }
      if (pathname === DEV_RELOAD_PATH && req.method === "GET") {
        return handler(req).then((result) => {
          if (result.ok) {
            httpServer.timeout(req, 0);
          }
          return result;
        });
      }
      if (isBackupDownload(pathname, req.method)) {
        // Preparation and streaming enforce their own deadlines.
        httpServer.timeout(req, 0);
      }
      return handler(req);
    },
    websocket: realtime.websocket,
  });
  serverRef.current = server;
  realtime.attachServer(server);
  console.info("[Server] 已启动", {
    address: `http://${hostname}:${server.port}`,
    dbPath,
    filesDir,
    staticDir,
  });
  cleanupExpiredTrashScenes(runtime);
  performDatabaseMaintenance(runtime);
  trackBackgroundTask(
    cleanupOrphanedFiles(runtime).catch((error) => {
      console.info("[Files] initial cleanup failed", error);
    }),
  );
  trackBackgroundTask(
    cleanupStaleFileArtifacts(runtime).catch((error) => {
      console.info("[Files] initial stale artifact cleanup failed", error);
    }),
  );
  trackBackgroundTask(
    maintainStorageConsistency(runtime).then((consistency) => {
      if (
        consistency.missingFiles.length ||
        consistency.untrackedFiles.length ||
        consistency.orphanedReferences
      ) {
        console.info(
          "[Storage] initial consistency check found issues",
          consistency,
        );
      }
    }),
  );
  const maintenanceTimer = setInterval(runMaintenance, 60 * 60 * 1000);
  const storageScanTimer = setInterval(
    runStorageScanMaintenance,
    6 * 60 * 60 * 1000,
  );

  const handleShutdown = createShutdownSignalHandler(() => {
    console.log("\n[Server] 正在优雅关闭...");
    return shutdownServer({
      server,
      runtime,
      closeDevWatcher,
      closeRealtime: () => realtime.closeSockets(),
      closeMcp: mcpHandler.close,
      maintenanceTimers: [maintenanceTimer, storageScanTimer],
      backgroundTasks,
    });
  });

  process.on("SIGINT", handleShutdown);
  process.on("SIGTERM", handleShutdown);

  console.log(`[Database] SQLite initialized at: ${dbPath}`);
  console.log(`[Files] Persistent file directory: ${filesDir}`);
  if (isDev) {
    console.log(`⚡ Development mode active (Live Reload enabled)`);
  }
  console.log(`🚀 Excalidraw server is running at http://localhost:${port}`);
};

if (import.meta.main) {
  if (typeof process !== "undefined") {
    process.title = "excalidrawsqlite";
  }
  await startServer();
}
