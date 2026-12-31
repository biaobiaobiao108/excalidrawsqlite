export const CLOUD_API_TIMEOUT_MS = 10_000;
// Deadlines for responses whose body can be megabytes (a whole board, an
// image). The default 10s is tuned for small JSON calls and would abort a slow
// but healthy transfer.
export const CLOUD_TRANSFER_TIMEOUT_MS = 60_000;
// Full backups include disk snapshots and every attachment. Allow slow exports
// a bounded 30-minute window, including response body transfer.
export const CLOUD_BACKUP_TIMEOUT_MS = 30 * 60_000;
export const CLOUD_READ_RETRIES = 2;
export const createAbortError = () =>
  new DOMException("The operation was aborted", "AbortError");
export class CloudApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "CloudApiError";
  }
}

export const getCloudErrorStatus = (error: unknown): number | undefined =>
  error instanceof CloudApiError ? error.status : undefined;

export const getCloudErrorCode = (error: unknown): string | undefined =>
  error instanceof CloudApiError ? error.code : undefined;

export const getErrorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

export const isAbortError = (error: unknown): boolean =>
  error instanceof DOMException && error.name === "AbortError";

const parseRetryAfterMs = (value: string | null) => {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const retryAt = Date.parse(value);
  return Number.isFinite(retryAt)
    ? Math.max(0, retryAt - Date.now())
    : undefined;
};

export const getHeaders = (extraHeaders: Record<string, string> = {}) => ({
  "Content-Type": "application/json",
  ...extraHeaders,
});

export const fetchWithTimeout = async (
  input: RequestInfo | URL,
  init: RequestInit,
  fallback: string,
  timeoutMs = CLOUD_API_TIMEOUT_MS,
) => {
  const controller = new AbortController();
  const callerSignal = init.signal;
  const abortFromCaller = () => controller.abort();
  if (callerSignal?.aborted) {
    controller.abort();
  } else {
    callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
  }
  let timedOut = false;
  let responseBody: ReadableStream<Uint8Array> | null = null;
  let rejectTimeout!: (reason: CloudApiError) => void;
  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });
  void timeoutPromise.catch(() => {});
  const clearTimeoutIfNeeded = () => {
    clearTimeout(timeout);
    callerSignal?.removeEventListener("abort", abortFromCaller);
  };
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
    void responseBody?.cancel().catch(() => {});
    clearTimeoutIfNeeded();
    rejectTimeout(
      new CloudApiError(`${fallback}（请求超时）`, 0, "NETWORK_TIMEOUT"),
    );
  }, timeoutMs);
  try {
    const response = await Promise.race([
      fetch(input, {
        // Cloud API calls may pass through a same-origin reverse proxy or a
        // separately hosted development server. Include the session cookie in
        // both cases, while the server still controls cross-origin access.
        credentials: "include",
        cache: "no-store",
        ...init,
        signal: controller.signal,
      }),
      timeoutPromise,
    ]);
    responseBody = response.body;
    if (!response.body || response.status === 204 || response.status === 304) {
      clearTimeoutIfNeeded();
    }
    return new Proxy(response, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (
          ["arrayBuffer", "blob", "formData", "json", "text"].includes(
            String(property),
          ) &&
          typeof value === "function"
        ) {
          return async (...args: unknown[]) => {
            try {
              return await Promise.race([
                value.apply(target, args),
                timeoutPromise,
              ]);
            } catch (error) {
              if (callerSignal?.aborted) {
                throw createAbortError();
              }
              if (
                error instanceof CloudApiError &&
                error.code === "NETWORK_TIMEOUT"
              ) {
                throw error;
              }
              if (timedOut || isAbortError(error)) {
                throw new CloudApiError(
                  `${fallback}（请求超时）`,
                  0,
                  "NETWORK_TIMEOUT",
                );
              }
              throw error;
            } finally {
              clearTimeoutIfNeeded();
            }
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  } catch (error) {
    clearTimeoutIfNeeded();
    if (callerSignal?.aborted) {
      throw createAbortError();
    }
    if (error instanceof CloudApiError && error.code === "NETWORK_TIMEOUT") {
      throw error;
    }
    if (timedOut || isAbortError(error)) {
      throw new CloudApiError(`${fallback}（请求超时）`, 0, "NETWORK_TIMEOUT");
    }
    throw new CloudApiError(fallback, 0, "NETWORK_ERROR");
  }
};

const parseError = async (res: Response, fallback: string) => {
  try {
    const body = (await res.json()) as { error?: string; code?: string };
    return new CloudApiError(
      body.error || fallback,
      res.status,
      body.code || "HTTP_ERROR",
      parseRetryAfterMs(res.headers.get("retry-after")),
    );
  } catch (error) {
    if (error instanceof CloudApiError && error.code === "NETWORK_TIMEOUT") {
      return error;
    }
    return new CloudApiError(
      fallback,
      res.status,
      "HTTP_ERROR",
      parseRetryAfterMs(res.headers.get("retry-after")),
    );
  }
};

export const assertResponse = async (res: Response, fallback: string) => {
  if (!res.ok) {
    throw await parseError(res, fallback);
  }
};

export const fetchJson = async <T>(
  input: RequestInfo | URL,
  init: RequestInit,
  fallback: string,
  retries = 0,
) => {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetchWithTimeout(input, init, fallback);
      await assertResponse(res, fallback);
      return (await res.json()) as T;
    } catch (error) {
      const canRetry =
        error instanceof CloudApiError &&
        (error.status === 0 || error.status >= 500) &&
        attempt < retries;
      if (!canRetry) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
    }
  }
};
