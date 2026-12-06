const requestJson = new WeakMap<Request, unknown>();
const responseJson = new WeakMap<Response, unknown>();

export const setInternalRequestJson = (req: Request, body: unknown) => {
  // Match JSON.stringify's top-level handling without serializing the payload.
  requestJson.set(
    req,
    body && typeof body === "object" && !Array.isArray(body)
      ? Object.fromEntries(
          Object.entries(body).filter(([, value]) => value !== undefined),
        )
      : body,
  );
};

export const getInternalRequestJson = (req: Request) =>
  requestJson.has(req)
    ? { found: true as const, value: requestJson.get(req) }
    : { found: false as const };

export const setInternalResponseJson = (res: Response, body: unknown) => {
  responseJson.set(res, body);
};

export const getInternalResponseJson = (res: Response) =>
  responseJson.has(res)
    ? { found: true as const, value: responseJson.get(res) }
    : { found: false as const };
