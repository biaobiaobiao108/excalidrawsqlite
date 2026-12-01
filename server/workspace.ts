import type { ServerRuntime } from "./types";

type WorkspaceCounts = {
  sceneCount: number;
  favoriteCount: number;
};

export type TrashEntry = { id: string; revision: number; deleted_at: number };

export const listTrashSnapshot = (runtime: ServerRuntime, cutoff: number) =>
  runtime.db
    .query<TrashEntry, [number]>(
      `
    SELECT id, revision, deleted_at
    FROM scenes
    WHERE deleted_at <= ?
    ORDER BY deleted_at, id
  `,
    )
    .iterate(cutoff);

export const summarizeTrashSnapshot = (entries: Iterable<TrashEntry>) => {
  const hasher = new Bun.CryptoHasher("sha256");
  let trashCount = 0;
  for (const { id, revision, deleted_at } of entries) {
    hasher.update(JSON.stringify([id, revision, deleted_at]));
    trashCount++;
  }
  return { trashCount, trashDigest: hasher.digest("hex") };
};

const workspaceQueries = new WeakMap<
  ServerRuntime,
  {
    counts: ReturnType<ServerRuntime["db"]["query"]>;
    tags: ReturnType<ServerRuntime["db"]["query"]>;
  }
>();

export const getWorkspaceStats = (runtime: ServerRuntime) => {
  const trashCutoff = Date.now();
  let queries = workspaceQueries.get(runtime);
  if (!queries) {
    queries = {
      counts: runtime.db.query(`
        SELECT COUNT(CASE WHEN deleted_at IS NULL THEN 1 END) AS sceneCount,
               COUNT(CASE WHEN deleted_at IS NULL AND is_favorite = 1 THEN 1 END) AS favoriteCount
        FROM scenes
      `),
      tags: runtime.db.query(`
        SELECT DISTINCT tag.value AS tag
        FROM scenes, json_each(scenes.tags_json) AS tag
        WHERE scenes.deleted_at IS NULL AND tag.type = 'text'
        ORDER BY tag.value
      `),
    };
    workspaceQueries.set(runtime, queries);
  }
  const counts = queries.counts.get() as WorkspaceCounts;
  const tags = queries.tags.all() as Array<{ tag: string }>;
  const trashSnapshot = summarizeTrashSnapshot(
    listTrashSnapshot(runtime, trashCutoff),
  );
  return {
    ...counts,
    ...trashSnapshot,
    trashCutoff,
    tags: tags.map(({ tag }) => tag),
  };
};
