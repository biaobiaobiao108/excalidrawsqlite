import { HttpError } from "./errors";
import {
  getInternalRequestJson,
  setInternalResponseJson,
} from "./internal-transfer";

import type { ServerRuntime } from "./types";

type BodyMemoryBudgetLike = {
  acquire: (bytes: number, signal?: AbortSignal) => Promise<number>;
  release: (bytes: number) => void;
};

const jsonBodyMemoryLeases = new WeakMap<
  Request,
  Array<{ budget: BodyMemoryBudgetLike; bytes: number }>
>();

export const releaseJsonBodyMemoryBudget = (req: Request) => {
  const leases = jsonBodyMemoryLeases.get(req);
  if (!leases) {
    return;
  }
  jsonBodyMemoryLeases.delete(req);
  for (const { budget, bytes } of leases) {
    budget.release(bytes);
  }
};

export const getCookie = (req: Request, name: string) => {
  const cookies = req.headers.get("cookie") || "";
  for (const part of cookies.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) {
      return value.join("=");
    }
  }
  return "";
};

export const getRequestOrigin = (runtime: ServerRuntime, req: Request) => {
  const requestUrl = new URL(req.url);
  if (!runtime.config.trustProxy) {
    return requestUrl.origin;
  }

  const forwardedProto = req.headers
    .get("x-forwarded-proto")
    ?.split(",", 1)[0]
    ?.trim()
    .toLowerCase();
  const forwardedHost =
    req.headers.get("x-forwarded-host")?.split(",", 1)[0]?.trim() ||
    req.headers.get("host")?.trim();
  if (!forwardedProto || !forwardedHost) {
    return requestUrl.origin;
  }

  try {
    return new URL(`${forwardedProto}://${forwardedHost}`).origin;
  } catch {
    return requestUrl.origin;
  }
};

export const isAllowedOrigin = (runtime: ServerRuntime, req: Request) => {
  const origin = req.headers.get("origin");
  if (!origin) {
    return true;
  }

  // Browsers include Origin on same-origin JSON POST/PATCH/PUT requests too.
  // Treat the request URL's origin as same-origin, then require an explicit
  // allow-list entry for cross-origin credentialed requests.
  return (
    origin === getRequestOrigin(runtime, req) ||
    runtime.config.corsOrigins.has(origin)
  );
};

// script-src is the enforcement boundary. The broad https:/ws: allowances in
// img-src, connect-src and frame-src exist because boards may reference
// external image URLs, embeddable frames and remote fonts/resources;
// tightening them breaks those features. style-src-elem/attr unsafe-inline
// is required by Mermaid and CodeMirror runtime styles and allows no script
// execution.
const CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' https://cdn.jsdelivr.net",
  // Mermaid and CodeMirror generate runtime styles. Scope the compatibility
  // allowance to CSS only; script execution remains source restricted.
  "style-src-elem 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data: https://cdn.jsdelivr.net",
  "connect-src 'self' data: blob: https: ws: wss:",
  "worker-src 'self' blob:",
  "frame-src 'self' https: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'",
  "form-action 'self'",
].join("; ");

export const securityHeaders = (runtime: ServerRuntime, req: Request) => {
  const headers = new Headers({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    // unload defaults to self in most browsers, but an explicit allowlist
    // that omits it makes Chromium log a policy violation for the editor's
    // beforeunload save protection. Allow it for self only.
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), payment=(), unload=(self)",
    "Content-Security-Policy": CSP_DIRECTIVES,
  });
  if (isSecureRequest(runtime, req)) {
    headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }
  const origin = req.headers.get("origin");
  if (origin && runtime.config.corsOrigins.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.set("Access-Control-Expose-Headers", "ETag, X-File-Created-At");
    headers.set("Vary", "Origin");
  }
  return headers;
};

export const response = (
  runtime: ServerRuntime,
  req: Request,
  body: BodyInit | null,
  init: ResponseInit = {},
) => {
  const headers = securityHeaders(runtime, req);
  const initHeaders = new Headers(init.headers);
  const setCookies = (
    initHeaders as Headers & { getSetCookie?: () => string[] }
  ).getSetCookie?.();
  if (setCookies?.length) {
    initHeaders.delete("set-cookie");
    for (const cookie of setCookies) {
      headers.append("Set-Cookie", cookie);
    }
  }
  initHeaders.forEach((value, key) => headers.set(key, value));
  return new Response(body, { ...init, headers });
};

export const jsonResponse = (
  runtime: ServerRuntime,
  req: Request,
  body: unknown,
  status = 200,
  headers: HeadersInit = {},
) => {
  const internal = getInternalRequestJson(req);
  const res = response(
    runtime,
    req,
    internal.found ? null : JSON.stringify(body),
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        ...headers,
      },
    },
  );
  if (internal.found) setInternalResponseJson(res, body);
  return res;
};

export const errorResponse = (
  runtime: ServerRuntime,
  req: Request,
  error: unknown,
) => {
  const wasAborted =
    error instanceof DOMException && error.name === "AbortError";
  const normalized =
    error instanceof HttpError
      ? error
      : wasAborted
        ? new HttpError(499, "REQUEST_ABORTED", "请求已取消")
        : new HttpError(500, "INTERNAL_ERROR", "服务器内部错误");
  if (!(error instanceof HttpError) && !wasAborted) {
    console.info("[API] request failed", error);
  }
  return jsonResponse(
    runtime,
    req,
    { error: normalized.message, code: normalized.code },
    normalized.status,
  );
};

export const isSecureRequest = (runtime: ServerRuntime, req: Request) => {
  if (new URL(req.url).protocol === "https:") {
    return true;
  }
  if (!runtime.config.trustProxy) {
    return false;
  }
  return (
    req.headers
      .get("x-forwarded-proto")
      ?.split(",", 1)[0]
      ?.trim()
      .toLowerCase() === "https"
  );
};

const readBodyText = async (req: Request, maxBytes: number) => {
  const contentLengthHeader = req.headers.get("content-length");
  const contentLength =
    contentLengthHeader === null ? Number.NaN : Number(contentLengthHeader);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new HttpError(413, "BODY_TOO_LARGE", "请求内容超过大小限制");
  }
  if (!req.body) {
    return "";
  }

  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let total = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) {
        break;
      }
      total += result.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new HttpError(413, "BODY_TOO_LARGE", "请求内容超过大小限制");
      }
      // Decode each transport chunk as it arrives so unknown-length JSON does
      // not retain every raw chunk while allocating a second contiguous body.
      parts.push(decoder.decode(result.value, { stream: true }));
    }
    parts.push(decoder.decode());
  } finally {
    reader.releaseLock();
  }
  return parts.join("");
};

const retainJsonBodyMemory = (
  req: Request,
  budget: BodyMemoryBudgetLike | undefined,
  bytes: number,
) => {
  if (!budget || bytes <= 0) return false;
  const leases = jsonBodyMemoryLeases.get(req) || [];
  leases.push({ budget, bytes });
  jsonBodyMemoryLeases.set(req, leases);
  return true;
};

export const readJson = async (
  req: Request,
  maxBytes: number,
  bodyMemoryBudget?: BodyMemoryBudgetLike,
) => {
  const contentType = req.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new HttpError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "请求必须使用 JSON 格式",
    );
  }
  const internal = getInternalRequestJson(req);
  const declaredLength = req.headers.get("content-length");
  const length =
    declaredLength !== null && /^\d+$/.test(declaredLength)
      ? Number(declaredLength)
      : NaN;
  const bodyLimit =
    Number.isSafeInteger(length) && length <= maxBytes ? length : maxBytes;
  const reservedBytes = bodyMemoryBudget
    ? await bodyMemoryBudget.acquire(bodyLimit, req.signal)
    : 0;
  let retained = false;
  try {
    if (internal.found) {
      if (
        Buffer.byteLength(JSON.stringify(internal.value), "utf8") > bodyLimit
      ) {
        throw new HttpError(413, "BODY_TOO_LARGE", "请求内容超过大小限制");
      }
      retained = retainJsonBodyMemory(req, bodyMemoryBudget, reservedBytes);
      return internal.value;
    }
    // Enforce the declared limit while reading: an incorrect Content-Length
    // must never let a request consume more than its reservation.
    const text = await readBodyText(req, bodyLimit);
    try {
      const result = JSON.parse(text) as unknown;
      retained = retainJsonBodyMemory(req, bodyMemoryBudget, reservedBytes);
      return result;
    } catch {
      throw new HttpError(400, "INVALID_JSON", "无效的请求格式");
    }
  } finally {
    if (!retained) {
      bodyMemoryBudget?.release(reservedBytes);
    }
  }
};
