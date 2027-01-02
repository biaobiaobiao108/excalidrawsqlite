import fs from "node:fs";
import path from "node:path";

import { Database } from "bun:sqlite";

import { createServerConfig } from "./config";
import { DatabaseSchemaError, initializeDatabase } from "./database";
import { BodyMemoryBudget } from "./types";

import type { ServerConfig, ServerRuntime } from "./types";

export const createRuntime = (options: {
  dbPath: string;
  filesDir: string;
  staticDir?: string;
  config?: ServerConfig;
}): ServerRuntime => {
  const dbPath = path.resolve(options.dbPath);
  const filesDir = path.resolve(options.filesDir);
  const config = options.config || createServerConfig();
  let db: Database | undefined;

  try {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.mkdirSync(filesDir, { recursive: true });
    fs.accessSync(path.dirname(dbPath), fs.constants.W_OK);
    fs.accessSync(filesDir, fs.constants.W_OK);
    db = new Database(dbPath, { create: true });
    // A search scans every row, so lowercasing the query per row repeated the
    // same work thousands of times. Queries are bound per statement and calls
    // are synchronous, so a single-entry memo of the last query is exact.
    let lastQuery: string | undefined;
    let lastQueryLower: string | undefined;
    db.function("unicode_contains", { deterministic: true }, (value, query) => {
      if (typeof value !== "string" || typeof query !== "string") {
        return 0;
      }
      if (query !== lastQuery) {
        lastQuery = query;
        lastQueryLower = query.toLowerCase();
      }
      return Number(value.toLowerCase().includes(lastQueryLower!));
    });
    initializeDatabase(db);

    return {
      db,
      dbPath,
      filesDir,
      activeBackupArtifacts: new Set(),
      activeFileArtifacts: new Set(),
      staticDir: options.staticDir
        ? path.resolve(options.staticDir)
        : undefined,
      config,
      authAttempts: new Map(),
      writeAttempts: new Map(),
      bodyMemoryBudget: new BodyMemoryBudget(config.maxInFlightBodyBytes),
    };
  } catch (error) {
    try {
      db?.close();
    } catch {
      // Ignore cleanup failures while reporting the initialization error.
    }
    const schemaError =
      error instanceof DatabaseSchemaError ? error.message : undefined;
    throw new Error(
      `无法初始化持久化存储（数据库：${dbPath}，文件目录：${filesDir}）${schemaError ? `：${schemaError}` : "，请查看服务端日志"}`,
      { cause: error },
    );
  }
};
