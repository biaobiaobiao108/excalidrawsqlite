import { expect, it } from "bun:test";

import {
  getDraftLockName,
  holdDraftLock,
  isHeldDraftLock,
  releaseDraftLock,
} from "../../excalidraw-app/data/cloudDraftPersistence";

it("releases a held draft lock when the editor no longer needs it", async () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(
    globalThis,
    "navigator",
  );
  let requestResolve: (() => void) | undefined;
  let callback: ((lock: unknown) => void | Promise<void>) | undefined;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      locks: {
        request: (
          _name: string,
          _options: unknown,
          next: (lock: unknown) => void | Promise<void>,
        ) =>
          new Promise<void>((resolve) => {
            callback = next;
            requestResolve = resolve;
          }),
      },
    },
  });
  try {
    const acquired = holdDraftLock("scene");
    expect(callback).toBeDefined();
    const callbackResult = callback!({ name: "lock" });
    expect(await acquired).toBe(true);
    const lockName = getDraftLockName("scene");
    expect(isHeldDraftLock(lockName)).toBe(true);

    releaseDraftLock("scene");
    expect(isHeldDraftLock(lockName)).toBe(false);
    await callbackResult;
    requestResolve?.();
    await Promise.resolve();
  } finally {
    if (originalNavigator) {
      Object.defineProperty(globalThis, "navigator", originalNavigator);
    } else {
      delete (globalThis as { navigator?: unknown }).navigator;
    }
  }
});
