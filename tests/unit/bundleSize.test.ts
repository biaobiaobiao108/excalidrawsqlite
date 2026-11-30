import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  checkBundleSize,
  getInitialAssetClosure,
} from "../../scripts/check-bundle-size";

const directories: string[] = [];

const createBuild = (files: Record<string, string>, initialAssets: string) => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "excalidraw-bundle-check-"),
  );
  directories.push(directory);
  fs.writeFileSync(
    path.join(directory, "index.html"),
    `<!doctype html><html><head>${initialAssets}</head><body></body></html>`,
  );
  for (const [name, contents] of Object.entries(files)) {
    const filePath = path.join(directory, name);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, contents);
  }
  return directory;
};

afterEach(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("initial asset dependency closure", () => {
  it("follows static JavaScript and CSS imports without including dynamic chunks", () => {
    const directory = createBuild(
      {
        "entry.js":
          'import { shared } from "./shared.js"; import "/absolute.js"; export { value } from "./reexport.js"; import("./lazy.js");',
        "shared.js": 'import "./nested.js"; export const shared = 1;',
        "nested.js": "export const nested = 1;",
        "absolute.js": "export const absolute = 1;",
        "reexport.js": "export const value = 1;",
        "lazy.js": "export const lazy = 1;",
        "entry.css": '@import "./base.css"; body { color: #000; }',
        "base.css": "body { margin: 0; }",
        "preload.js": 'import "./preload-dep.js";',
        "preload-dep.js": "export const preload = 1;",
      },
      '<link rel="stylesheet" href="/entry.css"><link rel="modulepreload" href="/preload.js"><script type="module" src="/entry.js"></script>',
    );

    const closure = getInitialAssetClosure(directory);
    expect(closure?.unresolved).toEqual([]);
    expect([...closure!.paths].sort()).toEqual(
      [
        "absolute.js",
        "base.css",
        "entry.css",
        "entry.js",
        "nested.js",
        "preload-dep.js",
        "preload.js",
        "reexport.js",
        "shared.js",
      ].sort(),
    );
    expect(closure?.paths.has("lazy.js")).toBe(false);
    expect(checkBundleSize(directory)).toBe(true);
  });

  it("rejects a missing statically imported first-screen asset", () => {
    const directory = createBuild(
      {
        "entry.js": 'import "./missing.js";',
      },
      '<script type="module" src="/entry.js"></script>',
    );

    const closure = getInitialAssetClosure(directory);
    expect(closure?.unresolved).toEqual(["missing.js"]);
    expect(checkBundleSize(directory)).toBe(false);
  });

  it("follows minified imports without whitespace around from", () => {
    const directory = createBuild(
      {
        "entry.js":
          'import{a}from"./minified.js";export*from"./star.js";import"./side.js";import("./lazy.js");',
        "entry.css": '@import"./minified-base.css";',
        "minified.js": "export const a=1;",
        "star.js": "export const star=1;",
        "side.js": "export const side=1;",
        "minified-base.css": "body{margin:0}",
        "lazy.js": "export const lazy=1;",
      },
      '<link rel="stylesheet" href="/entry.css"><script type="module" src="/entry.js"></script>',
    );

    const closure = getInitialAssetClosure(directory);
    expect(closure?.unresolved).toEqual([]);
    expect([...closure!.paths].sort()).toEqual(
      [
        "entry.css",
        "entry.js",
        "minified-base.css",
        "minified.js",
        "side.js",
        "star.js",
      ].sort(),
    );
    expect(closure?.paths.has("lazy.js")).toBe(false);
  });
});
