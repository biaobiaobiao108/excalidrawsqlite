import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";

import { isSecureRequest } from "../../server/http";
import {
  assertUnauthenticatedBindingAllowed,
  resolveServerHostname,
} from "../../server/server";
import { buildStaticPath } from "../../server/static";

const makeRuntime = (overrides: { nodeEnv?: string; trustProxy?: boolean }) =>
  ({
    config: {
      nodeEnv: overrides.nodeEnv ?? "production",
      trustProxy: overrides.trustProxy ?? false,
    },
  }) as unknown as Parameters<typeof isSecureRequest>[0];

describe("server security hardening", () => {
  it("refuses a non-loopback bind without password or explicit anonymous mode", () => {
    expect(() =>
      assertUnauthenticatedBindingAllowed("0.0.0.0", {
        authPassword: "",
        allowAnonymous: false,
      }),
    ).toThrow(/回环地址/);
    expect(() =>
      assertUnauthenticatedBindingAllowed("127.0.0.1", {
        authPassword: "",
        allowAnonymous: false,
      }),
    ).not.toThrow();
    expect(() =>
      assertUnauthenticatedBindingAllowed("0.0.0.0", {
        authPassword: "",
        allowAnonymous: true,
      }),
    ).not.toThrow();
    expect(() =>
      assertUnauthenticatedBindingAllowed("0.0.0.0", {
        authPassword: "secret-password",
        allowAnonymous: false,
      }),
    ).not.toThrow();
    expect(resolveServerHostname("", true)).toBe("127.0.0.1");
    expect(resolveServerHostname("", false)).toBe("0.0.0.0");
    expect(resolveServerHostname("192.0.2.10", true)).toBe("192.0.2.10");
  });

  it("treats uppercase X-Forwarded-Proto HTTPS as secure when trustProxy is enabled", () => {
    const runtime = makeRuntime({ trustProxy: true });
    const req = new Request("http://example.com/api/health", {
      headers: { "x-forwarded-proto": "HTTPS, http" },
    });

    expect(isSecureRequest(runtime, req)).toBe(true);
  });

  it("rejects static asset symlinks that resolve outside staticDir", () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "static-symlink-"));
    try {
      const staticDir = path.join(tempRoot, "public");
      const outsideDir = path.join(tempRoot, "secret");
      fs.mkdirSync(staticDir, { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });

      const secretFile = path.join(outsideDir, "secret.txt");
      fs.writeFileSync(secretFile, "top-secret");

      const escapeLink = path.join(staticDir, "leak.txt");
      fs.symlinkSync(secretFile, escapeLink);

      const normalFile = path.join(staticDir, "ok.txt");
      fs.writeFileSync(normalFile, "ok");

      expect(buildStaticPath(staticDir, "/leak.txt")).toBeNull();
      expect(buildStaticPath(staticDir, "/ok.txt")).toBe(normalFile);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
