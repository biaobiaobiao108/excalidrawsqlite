import os from "node:os";
import path from "node:path";
import { rm } from "node:fs/promises";

import { createServerConfig } from "../server/config";
import { listScenePage } from "../server/scene-list";
import { createRuntime } from "../server/runtime";

// In-process SQLite workspace benchmark. Run: bun scripts/benchmark-workspace.ts
const directory = path.resolve(
  os.tmpdir(),
  `excalidraw-workspace-benchmark-${crypto.randomUUID()}`,
);
const runtime = createRuntime({
  dbPath: path.join(directory, "benchmark.db"),
  filesDir: path.join(directory, "files"),
  config: createServerConfig({ NODE_ENV: "test", ALLOW_ANONYMOUS: "true" }),
});

const insert = runtime.db.prepare(`
  INSERT INTO scenes
    (id, name, elements, app_state, created_at, updated_at, revision,
     tags_json, is_favorite, folder_id, last_opened_at, thumbnail_file_id,
     deleted_at, element_count, content_bytes)
  VALUES (?, ?, '[]', '{}', ?, ?, 1, ?, 0, NULL, NULL, NULL, NULL, 0, 2)
`);

const seed = (count: number, prefix: string) => {
  const now = Date.now();
  runtime.db.transaction(() => {
    for (let i = 0; i < count; i++) {
      insert.run(
        `${prefix}_${i}`,
        `画板 ${prefix} ${i}`,
        now - i,
        now - i,
        JSON.stringify([`tag${i % 10}`]),
      );
    }
  })();
};

const quantile = (sorted: number[], p: number) =>
  sorted[Math.ceil(sorted.length * p) - 1];

const measure = (
  label: string,
  query: string,
  iterations: number,
): Record<string, string | number> => {
  const durations: number[] = [];
  let items = 0;
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    const page = listScenePage(
      runtime,
      new URL(`https://local.test/api/scenes?${query}`),
      false,
    );
    durations.push(performance.now() - start);
    items = page.items.length;
  }
  durations.sort((a, b) => a - b);
  return {
    operation: label,
    samples: iterations,
    p50Ms: +quantile(durations, 0.5).toFixed(2),
    p95Ms: +quantile(durations, 0.95).toFixed(2),
    items,
  };
};

try {
  const measurements: Array<Record<string, string | number>> = [];
  for (const size of [1_000, 10_000]) {
    const prefix = `size${size}`;
    seed(size, prefix);
    measurements.push(
      measure(`list 50 @ ${size}`, "limit=50&include_total=false", 20),
      measure(
        `search all @ ${size}`,
        `limit=50&include_total=false&q=${encodeURIComponent(prefix)}`,
        20,
      ),
      measure(
        `search one @ ${size}`,
        `limit=50&include_total=false&q=${encodeURIComponent(`${prefix} ${size - 1}`)}`,
        20,
      ),
      measure(`tag @ ${size}`, "limit=50&include_total=false&tag=tag3", 20),
    );
  }
  console.log(
    JSON.stringify(
      {
        scope:
          "本机进程内 SQLite，仅测量列表查询与 unicode_contains/json_each 筛选，不包含网络和前端渲染",
        measurements,
      },
      null,
      2,
    ),
  );
} finally {
  runtime.db.close();
  await rm(directory, { recursive: true, force: true });
}
