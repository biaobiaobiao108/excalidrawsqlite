export type McpElementData = Record<string, unknown> & { id: string };

export type McpWarningData = Record<string, unknown> & {
  code?: string;
  elementId?: string;
};

export type McpData = {
  [key: string]: unknown;
  ok?: boolean;
  boardId: string;
  revision: number;
  addedCount?: number;
  elementCount?: number;
  updatedCount?: number;
  noop?: boolean;
  created?: boolean;
  succeeded?: number;
  failed?: number;
  elements: McpElementData[];
  warnings: McpWarningData[];
  idMap: Record<string, string>;
  boards: Array<Record<string, unknown> & { elements?: McpElementData[] }>;
  results: Array<
    Record<string, unknown> & { boardId?: string; revision?: number }
  >;
  folders: Array<{ name: string; id: string } & Record<string, unknown>>;
  folder: ({ icon?: unknown } & Record<string, unknown>) | undefined;
  items: Array<{ boardId: string } & Record<string, unknown>>;
  nextCursor: string | null;
  error?: { recoverable?: boolean; code?: string } & Record<string, unknown>;
  nextOffset: number;
  notFoundIds?: string[];
  truncated: boolean;
  labelOwners?: unknown;
  unsupportedElementIds?: string[];
};
