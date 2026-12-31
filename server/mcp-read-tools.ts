import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { HttpError } from "./errors";
import {
  compactElement,
  inputDrawingElements,
  measureDrawingText,
} from "./mcp-drawing";
import { measureTextSchema } from "./mcp-layout";
import { inspectLayout, inspectLayoutSchema } from "./mcp-inspect";
import { compactDrawingElements } from "./mcp-read";
import { projectMcpRecord, result as buildMcpResult } from "./mcp-response";
import { measureMcpPhase } from "./mcp-trace";
import { compactMcpSchema } from "./mcp-schema";
import type { makeSafeTool, SceneData } from "./mcp-helpers";

type InternalApi = <T>(
  path: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  body?: unknown,
) => Promise<T>;

type ReadToolDeps = {
  api: InternalApi;
  folderExists: { get: (id: string) => unknown } | null;
  publicOrigin: string | undefined;
  result: (value: Record<string, unknown>) => ReturnType<typeof buildMcpResult>;
  safeTool: <T>(
    handler: (args: T) => Promise<ReturnType<typeof buildMcpResult>>,
    operation: string,
  ) => ReturnType<typeof makeSafeTool<T>>;
};

export const registerReadTools = (
  server: McpServer,
  { api, folderExists, publicOrigin, result, safeTool }: ReadToolDeps,
) => {
  const readBoard = async ({
    boardId,
    view = "compact",
    elementIds,
    query,
    type,
    offset = 0,
    limit = 1_000,
    maxChars = 1_000_000,
  }: {
    boardId: string;
    view?: "summary" | "compact" | "elements" | "full" | "input";
    elementIds?: string[];
    query?: string;
    type?: string;
    offset?: number;
    limit?: number;
    maxChars?: number;
  }) => {
    if (view === "summary") {
      if (elementIds || query || type || offset) {
        throw new HttpError(
          400,
          "INVALID_ARGUMENT",
          "summary 不读取图元，请省略图元筛选与 offset。",
        );
      }
      const summary = await api<Record<string, unknown>>(
        `/api/scenes/${encodeURIComponent(boardId)}/summary`,
        "GET",
      );
      const value = projectMcpRecord(summary, publicOrigin);
      if (JSON.stringify(value).length + 64 > maxChars) {
        throw new HttpError(
          400,
          "READ_BUDGET_TOO_SMALL",
          "画板摘要超过字符预算，请增加 maxChars。",
        );
      }
      return value;
    }
    const board = await api<SceneData>(
      `/api/scenes/${encodeURIComponent(boardId)}`,
      "GET",
    );
    const { writable, compact } = measureMcpPhase("transformMs", () => ({
      writable: view === "input" ? inputDrawingElements(board.elements) : null,
      compact:
        view === "compact" ? compactDrawingElements(board.elements) : null,
    }));
    // Semantic/input views collapse attached text before filtering/pagination.
    const source = (compact?.elements ||
      writable?.elements ||
      board.elements) as unknown as ExcalidrawElement[];
    const labelOwners = compact?.labelOwners || writable?.labelOwners;
    const selected = elementIds
      ? new Set(elementIds.map((id) => labelOwners?.get(id) || id))
      : null;
    const needle = query?.toLocaleLowerCase();
    const matches = source.filter(
      (element) =>
        (!selected || selected.has(element.id)) &&
        (!type || element.type === type) &&
        (!needle ||
          ("text" in element &&
            typeof element.text === "string" &&
            element.text.toLocaleLowerCase().includes(needle))),
    );
    const base = projectMcpRecord(
      {
        ...(view === "full"
          ? board
          : {
              boardId: board.id,
              name: board.name,
              revision: board.revision,
            }),
        elementCount: board.elements.length,
        elements: [],
      },
      publicOrigin,
    );
    const allIds = selected
      ? new Set([
          ...source.map((element) => element.id),
          ...(labelOwners?.keys() || []),
        ])
      : null;
    const metadata = {
      ...base,
      viewElementCount: source.length,
      returnedElementCount: 0,
      matchedCount: matches.length,
      nextOffset: null,
      truncated: false,
      pointCoordinateSystem: "relative",
      ...(writable
        ? {
            unsupportedElementIds: writable.unsupportedElementIds,
            warnings: writable.warnings,
          }
        : {}),
      ...(writable ? { elementGeometry: [] as Record<string, unknown>[] } : {}),
      ...(selected
        ? {
            notFoundIds: elementIds!.filter((id) => !allIds!.has(id)),
          }
        : {}),
    };
    // Budget is charged per element rather than serializing another complete scene.
    // Reserve digits for the pagination offset and the outer structured result.
    let chars = JSON.stringify(metadata).length + 64;
    if (chars > maxChars) {
      throw new HttpError(
        400,
        "READ_BUDGET_TOO_SMALL",
        "画板元数据超过字符预算，请增加 maxChars 或使用 elements/summary。",
      );
    }
    const elements: Record<string, unknown>[] = [];
    const elementGeometry: Record<string, unknown>[] = [];
    const nativeElements = writable
      ? new Map(board.elements.map((element) => [element.id, element]))
      : null;
    let index = offset;
    while (index < matches.length && elements.length < limit) {
      const current = matches[index];
      const element =
        view === "full" || view === "input" || view === "compact"
          ? current
          : {
              ...compactElement(current),
              ...(current.type === "arrow" || current.type === "line"
                ? { points: current.points }
                : {}),
            };
      const native = nativeElements?.get(current.id);
      const geometry =
        native?.type === "text"
          ? {
              elementId: native.id,
              height: native.height,
              lineHeight: native.lineHeight,
              lineHeightPx: native.fontSize * native.lineHeight,
              lineCount: native.text.split("\n").length,
            }
          : null;
      const cost =
        JSON.stringify(element).length +
        1 +
        (geometry ? JSON.stringify(geometry).length + 1 : 0);
      if (chars + cost > maxChars) break;
      chars += cost;
      elements.push(element as unknown as Record<string, unknown>);
      if (geometry) elementGeometry.push(geometry);
      index++;
    }
    if (index === offset && index < matches.length) {
      throw new HttpError(
        400,
        "READ_BUDGET_TOO_SMALL",
        `图元 ${matches[index].id} 超过字符预算；请增加 maxChars 或改用 elements。`,
      );
    }
    return {
      ...metadata,
      elements,
      ...(writable ? { elementGeometry } : {}),
      returnedElementCount: elements.length,
      nextOffset: index < matches.length ? index : null,
      truncated: index < matches.length,
    };
  };

  server.registerTool(
    "list_boards",
    {
      title: "列出画板",
      description:
        "搜索画板摘要；支持文件夹、收藏、精确标签、最近打开和回收站视图。query 匹配名称/标签/文件夹名；cursor 接续 nextCursor，不回传图元。trash 固定按删除时间倒序。",
      inputSchema: compactMcpSchema(
        z
          .object({
            query: z.string().max(120).optional(),
            limit: z.number().int().min(1).max(100).optional(),
            cursor: z.string().max(2_000).optional(),
            folderId: z
              .string()
              .min(1)
              .max(128)
              .nullable()
              .optional()
              .describe("null 仅根目录；省略则不限目录"),
            favorite: z
              .boolean()
              .optional()
              .describe(
                "唯一的收藏筛选：true 仅收藏，false 仅未收藏，省略不限",
              ),
            tag: z.string().trim().min(1).max(32).optional(),
            view: z.enum(["all", "recent", "trash"]).optional(),
            sort: z.enum(["updated", "created", "opened"]).optional(),
          })
          .strict(),
      ),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    safeTool(
      async ({
        query,
        limit,
        cursor,
        folderId,
        favorite,
        tag,
        view = "all",
        sort,
      }) => {
        if (folderId && !folderExists!.get(folderId)) {
          throw new HttpError(
            404,
            "FOLDER_NOT_FOUND",
            "文件夹不存在，请使用 list_folders 确认 ID。",
          );
        }
        if (view === "trash" && sort && sort !== "updated") {
          throw new HttpError(
            400,
            "INVALID_ARGUMENT",
            "trash 视图固定按删除时间倒序，请省略 sort。",
          );
        }
        const params = new URLSearchParams({
          limit: String(limit || 50),
        });
        if (query?.trim()) params.set("q", query.trim());
        if (cursor) params.set("cursor", cursor);
        if (folderId !== undefined) params.set("folder_id", folderId || "");
        if (favorite !== undefined) params.set("favorite", String(favorite));
        if (tag) params.set("tag", tag);
        if (view === "recent") params.set("opened", "true");
        if (sort || view === "recent") params.set("sort", sort || "opened");
        const boards = await api<Record<string, unknown>>(
          `/api/scenes${view === "trash" ? "/trash" : ""}?${params.toString()}`,
          "GET",
        );
        return result(boards);
      },
      "list_boards",
    ),
  );

  server.registerTool(
    "get_board",
    {
      title: "读取画板",
      description:
        "默认 compact 只读视图保留文字、几何、连接，标签折入本体且省略装饰样式；elements 含样式；input 返回可直接用于 update_board.updates 的描述，type 仅核对类型，已有 ID 不能追加；复制优先 copy_elements。input/紧凑视图按标签 ID 筛选返回本体。truncated/nextOffset 表示分页截断；仅 input 返回 unsupportedElementIds/warnings 表示无法可写投影，省略图元不代表空板。所有视图的 points 均相对图元 x/y 原点。",
      inputSchema: compactMcpSchema(
        z
          .object({
            boardId: z.string().min(1).max(128),
            view: z
              .enum(["summary", "compact", "elements", "full", "input"])
              .optional()
              .describe(
                "input.elements 可直接写回，文字只读高度/行高在同页 elementGeometry，勿合并进 updates；其他视图用于阅读",
              ),
            elementIds: z
              .array(z.string().min(1).max(128))
              .min(1)
              .max(1_000)
              .optional(),
            query: z
              .string()
              .trim()
              .min(1)
              .max(120)
              .optional()
              .describe(
                "搜索文字；compact/input 匹配合并后的标签，type 筛选合并后的本体类型；elements/full 匹配独立文字",
              ),
            type: z
              .enum([
                "rectangle",
                "ellipse",
                "diamond",
                "text",
                "line",
                "arrow",
                "image",
                "freedraw",
                "frame",
                "magicframe",
                "embeddable",
                "iframe",
              ])
              .optional(),
            offset: z.number().int().min(0).optional(),
            limit: z.number().int().min(1).max(1_000).optional(),
            maxChars: z
              .number()
              .int()
              .min(1_000)
              .max(2_000_000)
              .optional()
              .describe("图元与元数据总字符预算，默认1,000,000"),
          })
          .strict(),
      ),
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    safeTool(async (args) => result(await readBoard(args)), "get_board"),
  );

  server.registerTool(
    "inspect_layout",
    {
      title: "检查画板几何布局",
      description:
        "只读检查文字重叠、容器内文字溢出、可能的元素碰撞和已绑定箭头连接异常。默认检查全部四项，可用 checks 筛选。使用现有图元尺寸，无浏览器或字体像素测量；正常包含、装饰箭头和无限画布负坐标不视为错误。不自动修改；根据 issues.elementIds 调用 update_board 后复查。complete=false 表示预算截断，未发现问题不保证视觉正确。",
      inputSchema: compactMcpSchema(
        inspectLayoutSchema.extend({
          boardId: z.string().min(1).max(128),
        }),
      ),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    safeTool(async ({ boardId, checks, inferTextContainers }) => {
      const current = await api<SceneData>(
        `/api/scenes/${encodeURIComponent(boardId)}`,
        "GET",
      );
      return result({
        boardId,
        revision: current.revision,
        ...measureMcpPhase("transformMs", () =>
          inspectLayout(current.elements, {
            checks,
            inferTextContainers,
          }),
        ),
      });
    }, "inspect_layout"),
  );

  server.registerTool(
    "measure_text",
    {
      title: "估算文字换行与尺寸",
      description:
        "创建前估算文字自然宽度或固定 width 下的换行、宽高；与 MCP 创建文字使用相同服务端估算器，不读取或修改画板。中文和其他字符采用估算宽度，字体实际效果请预览复查。",
      inputSchema: compactMcpSchema(measureTextSchema),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    safeTool(
      async (args) =>
        result(measureMcpPhase("transformMs", () => measureDrawingText(args))),
      "measure_text",
    ),
  );

  return { readBoard };
};
