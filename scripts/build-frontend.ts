#!/usr/bin/env bun
import path from "node:path";
import fs from "node:fs";
import {
  brotliCompressSync,
  constants as zlibConstants,
  gzipSync,
} from "node:zlib";
import * as sass from "sass";

import { getClientEnvVariables } from "../packages/excalidraw/env";

const projectRoot = path.resolve(__dirname, "..");
const appDir = path.join(projectRoot, "excalidraw-app");
const publicDir = path.join(projectRoot, "public");
const outDir = path.join(appDir, "build");
const compressibleExtensions = new Set([
  ".css",
  ".html",
  ".js",
  ".json",
  ".mjs",
  ".svg",
  ".txt",
  ".webmanifest",
  ".xml",
]);
const compressionThresholdBytes = 1024;

export const precompressStaticFile = (filePath: string) => {
  const contents = fs.readFileSync(filePath);
  if (contents.byteLength < compressionThresholdBytes) {
    return false;
  }
  fs.writeFileSync(
    `${filePath}.br`,
    brotliCompressSync(contents, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
      },
    }),
  );
  fs.writeFileSync(`${filePath}.gz`, gzipSync(contents, { level: 9 }));
  return true;
};

const precompressStaticAssets = (directory: string) => {
  let compressedFileCount = 0;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      compressedFileCount += precompressStaticAssets(filePath);
      continue;
    }
    if (
      !entry.isFile() ||
      !compressibleExtensions.has(path.extname(entry.name).toLowerCase())
    ) {
      continue;
    }

    if (precompressStaticFile(filePath)) {
      compressedFileCount += 1;
    }
  }
  return compressedFileCount;
};

export interface BuildOptions {
  isDev?: boolean;
}

export async function buildFrontend(options: BuildOptions = {}) {
  const isDev = Boolean(options.isDev);
  const modeLabel = isDev ? "development" : "production";
  console.log(`🚀 Starting Bun HTML Bundler (${modeLabel})...`);
  const startTime = performance.now();

  // 1. Clean and prepare build directory. Bundler does not remove stale files
  // from a previous build, which can otherwise leave deleted assets reachable.
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  // 2. Copy static files from public/ directly to build/. The Bundler emits
  // the local default Excalifont asset itself; CDN-backed fonts are linked by
  // the HTML entrypoint.
  if (fs.existsSync(publicDir)) {
    for (const entry of fs.readdirSync(publicDir, { withFileTypes: true })) {
      // These legacy public copies duplicate the bundled Excalifont asset and
      // are not needed because CDN-backed fonts are loaded by the stylesheet links.
      if (entry.isFile() && /\.(?:woff2?|ttf|otf)$/i.test(entry.name)) {
        continue;
      }

      fs.cpSync(
        path.join(publicDir, entry.name),
        path.join(outDir, entry.name),
        { recursive: true },
      );
    }
  }
  // Locale data is loaded with dynamic JSON imports at runtime. Keep those
  // imports lazy, but publish their JSON targets alongside the HTML bundle.
  const localeSourceDir = path.join(projectRoot, "packages/excalidraw/locales");
  const localeOutputDir = path.join(outDir, "locales");
  fs.mkdirSync(localeOutputDir, { recursive: true });
  for (const entry of fs.readdirSync(localeSourceDir, {
    withFileTypes: true,
  })) {
    if (
      entry.isFile() &&
      entry.name.endsWith(".json") &&
      entry.name !== "percentages.json"
    ) {
      fs.copyFileSync(
        path.join(localeSourceDir, entry.name),
        path.join(localeOutputDir, entry.name),
      );
    }
  }
  // 3. Sass compiler plugin for .scss files
  const sassPlugin = {
    name: "bun-sass-plugin",
    setup(build: any) {
      build.onLoad({ filter: /\.scss$/ }, async (args: any) => {
        const result = sass.compile(args.path, {
          loadPaths: [
            path.dirname(args.path),
            path.join(projectRoot, "packages"),
            projectRoot,
          ],
        });
        return {
          contents: result.css,
          loader: "css",
        };
      });
    },
  };

  // 4. HTML preprocessor plugin
  const htmlPlugin = {
    name: "bun-html-plugin",
    setup(build: any) {
      build.onLoad({ filter: /\.html$/ }, async (args: any) => {
        let content = await Bun.file(args.path).text();

        // Remove EJS tags
        content = content.replace(/<%\s*if[\s\S]*?%>/g, "");
        content = content.replace(/<%\s*}[\s\S]*?%>/g, "");

        // Temporarily remove /theme-init.js from bundling to keep it as a standalone synchronous script
        content = content.replace(
          /<script src="\/theme-init\.js"><\/script>/g,
          "<!-- THEME_INIT_PLACEHOLDER -->",
        );

        return {
          contents: content,
          loader: "html",
        };
      });
    },
  };

  // 5. Run Bun.build
  const gitSha = (process.env.BUILD_SHA || "").trim().slice(0, 7) || "local";
  const mode = isDev ? "development" : "production";
  const clientEnv = await getClientEnvVariables(projectRoot, mode, {
    VITE_APP_GIT_SHA: gitSha,
  });
  const envDefines = Object.fromEntries(
    Object.entries(clientEnv).map(([key, value]) => [
      `import.meta.env.${key}`,
      JSON.stringify(value),
    ]),
  );

  const buildResult = await Bun.build({
    entrypoints: [path.join(appDir, "index.html")],
    outdir: outDir,
    publicPath: "/",
    // Bun 1.4 accepts "browser" as its modern browser target; unlike
    // esbuild, it does not accept an "esnext" target value here.
    target: "browser",
    minify: !isDev,
    splitting: true,
    plugins: [sassPlugin, htmlPlugin],
    define: {
      "process.env.NODE_ENV": JSON.stringify(mode),
      PKG_NAME: JSON.stringify(clientEnv.PKG_NAME),
      PKG_VERSION: JSON.stringify(clientEnv.PKG_VERSION),
      ...envDefines,
      "import.meta.env": JSON.stringify(clientEnv),
    },
  });

  if (!buildResult.success) {
    console.info("❌ Bun build failed with errors:");
    for (const log of buildResult.logs) {
      console.info(log);
    }
    throw new Error("Bun build failed");
  }

  // 6. Post-process generated index.html
  const generatedHtmlPath = path.join(outDir, "index.html");
  if (fs.existsSync(generatedHtmlPath)) {
    let finalHtml = fs.readFileSync(generatedHtmlPath, "utf8");

    // Restore synchronous /theme-init.js script in <head>
    finalHtml = finalHtml.replace(
      "<!-- THEME_INIT_PLACEHOLDER -->",
      '<script src="/theme-init.js"></script>',
    );

    // In dev mode, inject live reload script
    if (isDev) {
      finalHtml = finalHtml.replace(
        '<script src="/theme-init.js"></script>',
        '<script src="/theme-init.js"></script>\n    <script src="/dev-live-reload.js"></script>',
      );
    }

    finalHtml = finalHtml.replace(
      "<!-- PLACEHOLDER:EXCALIDRAW_APP_FONTS -->",
      "",
    );

    // Strip crossorigin attributes from same-origin bundles to avoid unnecessary CORS mode
    finalHtml = finalHtml.replace(/\scrossorigin(="[^"]*")?/g, "");

    fs.writeFileSync(generatedHtmlPath, finalHtml, "utf8");
  }

  if (!isDev) {
    const compressedFileCount = precompressStaticAssets(outDir);
    console.log(`⚡ Precompressed ${compressedFileCount} static files`);
  }

  const durationMs = (performance.now() - startTime).toFixed(0);
  console.log(`⚡ Bun build completed in ${durationMs}ms -> ${outDir}`);
}

if (import.meta.main) {
  const isDev = process.argv.includes("--dev");
  await buildFrontend({ isDev });
}
