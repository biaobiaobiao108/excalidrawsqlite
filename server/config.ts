import type { ServerConfig } from "./types";

export const DEFAULT_PORT = 8080;
export const DEFAULT_MAX_FILE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_SCENE_BODY_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_IN_FLIGHT_BODY_BYTES = 64 * 1024 * 1024;
export const DEFAULT_MAX_BACKUP_BYTES = 128 * 1024 * 1024;
export const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const AUTH_COOKIE_PRODUCTION = "__Host-excalidraw_session";
export const AUTH_COOKIE_DEVELOPMENT = "excalidraw_session";
export const FILE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const SCENE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const MIME_TYPE_PATTERN =
  /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
export const MAX_SCENE_NAME_LENGTH = 120;
export const MAX_FOLDER_NAME_LENGTH = 80;
export const MAX_TAGS = 12;
export const MAX_TAG_LENGTH = 32;
export const MIN_AUTH_PASSWORD_LENGTH_PRODUCTION = 8;
export const MIN_MCP_TOKEN_LENGTH_PRODUCTION = 32;
export const MAX_AUTH_PASSWORD_LENGTH = 256;
export const AUTH_ATTEMPTS_PER_WINDOW = 5;
export const AUTH_RATE_WINDOW_MS = 15 * 60 * 1000;
export const WRITE_REQUESTS_PER_WINDOW = 120;
export const WRITE_RATE_WINDOW_MS = 60 * 1000;
export const MAX_RATE_LIMIT_KEYS = 10_000;
export const ORPHAN_FILE_GRACE_MS = 24 * 60 * 60 * 1000;
export const STALE_FILE_ARTIFACT_MS = 60 * 60 * 1000;
export const BACKUP_STAGING_DIR_PREFIX = "excalidraw-backup-stage-";
export const ORPHAN_FILE_CLEANUP_BATCH_SIZE = 100;
export const UNTRACKED_FILE_CLEANUP_BATCH_SIZE = 100;
export const DEFAULT_TRASH_RETENTION_DAYS = 30;

const parseBooleanEnv = (value: string | undefined) =>
  value?.toLowerCase() === "true";

const parsePositiveIntegerEnv = (
  value: string | undefined,
  fallback: number,
) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const parseNonNegativeIntegerEnv = (
  value: string | undefined,
  fallback: number,
) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
};

const splitOrigins = (value: string | undefined) =>
  new Set(
    (value || "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );

const parsePublicOrigin = (value: string | undefined) => {
  const url = value?.trim() ? URL.parse(value.trim()) : null;
  return url && (url.protocol === "http:" || url.protocol === "https:")
    ? url.origin
    : undefined;
};

const isLoopbackHost = (value: string) => {
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || host.startsWith("127.");
};

export const createServerConfig = (
  env: Record<string, string | undefined> = process.env,
): ServerConfig => {
  const nodeEnv = env.NODE_ENV || "development";
  const authPassword = env.AUTH_PASSWORD || "";
  const allowAnonymous = parseBooleanEnv(env.ALLOW_ANONYMOUS);
  const mcpToken = env.MCP_TOKEN?.trim() || "";
  const maxFileBytes = parsePositiveIntegerEnv(
    env.MAX_FILE_BYTES,
    DEFAULT_MAX_FILE_BYTES,
  );
  const maxSceneBodyBytes = parsePositiveIntegerEnv(
    env.MAX_SCENE_BODY_BYTES,
    DEFAULT_MAX_SCENE_BODY_BYTES,
  );

  if (authPassword.length > MAX_AUTH_PASSWORD_LENGTH) {
    throw new Error(
      `AUTH_PASSWORD cannot exceed ${MAX_AUTH_PASSWORD_LENGTH} characters`,
    );
  }

  if (nodeEnv === "production") {
    if (!authPassword && !allowAnonymous) {
      throw new Error(
        "AUTH_PASSWORD must be configured in production, or explicitly set ALLOW_ANONYMOUS=true",
      );
    }
    if (
      authPassword &&
      authPassword.length < MIN_AUTH_PASSWORD_LENGTH_PRODUCTION
    ) {
      throw new Error(
        `AUTH_PASSWORD must be at least ${MIN_AUTH_PASSWORD_LENGTH_PRODUCTION} characters long in production`,
      );
    }
    if (mcpToken && mcpToken.length < MIN_MCP_TOKEN_LENGTH_PRODUCTION) {
      throw new Error(
        `MCP_TOKEN must be at least ${MIN_MCP_TOKEN_LENGTH_PRODUCTION} characters long in production`,
      );
    }
  }

  const configuredHost = env.HOST?.trim();
  if (
    nodeEnv !== "production" &&
    configuredHost &&
    !isLoopbackHost(configuredHost) &&
    !authPassword &&
    !allowAnonymous
  ) {
    throw new Error(
      "非回环 HOST 在未设置 AUTH_PASSWORD 时必须显式设置 ALLOW_ANONYMOUS=true，或改用 HOST=127.0.0.1",
    );
  }

  return {
    authPassword,
    mcpToken,
    publicOrigin: parsePublicOrigin(env.PUBLIC_URL),
    mcpTrace: parseBooleanEnv(env.MCP_TRACE),
    allowAnonymous,
    nodeEnv,
    trustProxy: parseBooleanEnv(env.TRUST_PROXY),
    corsOrigins: splitOrigins(env.CORS_ORIGIN),
    authAttemptsPerWindow: parsePositiveIntegerEnv(
      env.AUTH_ATTEMPTS_PER_WINDOW,
      AUTH_ATTEMPTS_PER_WINDOW,
    ),
    maxFileBytes,
    maxSceneBodyBytes,
    maxInFlightBodyBytes: Math.max(
      parsePositiveIntegerEnv(
        env.MAX_IN_FLIGHT_BODY_BYTES,
        DEFAULT_MAX_IN_FLIGHT_BODY_BYTES,
      ),
      mcpToken ? maxSceneBodyBytes * 2 : maxSceneBodyBytes,
      maxFileBytes,
    ),
    maxBackupBytes: parsePositiveIntegerEnv(
      env.MAX_BACKUP_BYTES,
      DEFAULT_MAX_BACKUP_BYTES,
    ),
    sessionTtlMs: parsePositiveIntegerEnv(
      env.AUTH_SESSION_TTL_MS,
      DEFAULT_SESSION_TTL_MS,
    ),
    trashRetentionDays: parseNonNegativeIntegerEnv(
      env.TRASH_RETENTION_DAYS,
      DEFAULT_TRASH_RETENTION_DAYS,
    ),
  };
};
