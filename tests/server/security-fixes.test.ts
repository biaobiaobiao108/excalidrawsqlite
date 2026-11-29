import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";

import { isSecureRequest } from "../../server/http";
import { buildStaticPath } from "../../server/static";

const makeRuntime = (overrides: { nodeEnv?: string; trustProxy?: boolean }) =>
  ({
    config: {
      nodeEnv: overrides.nodeEnv ?? "production",
      trustProxy: overrides.trustProxy ?? false,
    },
  }) as any;

describe("server security hardening", () => {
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
