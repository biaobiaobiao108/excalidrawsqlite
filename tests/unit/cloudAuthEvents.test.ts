import { describe, expect, it } from "bun:test";

import {
  notifyAuthRequired,
  onAuthRequired,
} from "../../excalidraw-app/data/cloud-auth-events";

describe("cloud auth events", () => {
  it("notifies subscribers and stops after unsubscribe", () => {
    let calls = 0;
    const unsubscribe = onAuthRequired(() => {
      calls += 1;
    });

    notifyAuthRequired();
    expect(calls).toBe(1);

    unsubscribe();
    notifyAuthRequired();
    expect(calls).toBe(1);
  });
});
