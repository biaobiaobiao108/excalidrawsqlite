# Agent Guidelines

## 项目与边界

狐涂画板是 Bun 1.5.0+ 自托管白板与 MCP 服务：`excalidraw-app/` 为 React + Bun 原生 HTML Bundler 前端，`server/` 为单进程 Bun HTTP/WebSocket + `bun:sqlite` 服务端，`packages/` 为 Excalidraw 核心分叉。目录、部署、API 与 MCP 契约按任务查阅 [README.md](README.md)。

- 全部 JavaScript/TypeScript 操作使用 `bun`；不引入 npm、yarn 或 Node 构建链。
- `packages/*` 不得依赖前端应用层或服务端（bun lint 强制，见 `bunfig.toml` 的 `[lint]`）。上游改动优先放 `excalidraw-app/` 适配层；核心补丁记录在 [dev-docs/excalidraw-fork.md](dev-docs/excalidraw-fork.md)。
- 前端状态分层：服务端状态用 TanStack Query，编辑器会话用 XState + `useSyncExternalStore`，局部 UI 与轻量偏好用 React state 或 Jotai；不新增职责重叠的全局 store。
- 后端依赖方向为“共享类型与基础能力 → 数据/业务模块 → 路由 → 启动入口”。新业务逻辑放对应模块；路由继续使用原生 `Request`/`Response`，不引入 HTTP 框架。`server/server.ts` 是启动入口并保持既有公共导出。
- `excalidraw-app/build/`、`server-build/` 为产物，`data/` 为运行数据；修改源码后重建，不直接编辑这些目录。

## 关键约束

- UI/画布改动先读 [DESIGN.md](DESIGN.md)，并按 [dev-docs/safari-acceptance.md](dev-docs/safari-acceptance.md) 在真实 Safari 做必要验收。最新版 macOS Safari 是首要目标，注意触控板、DPR、动态视口与键盘焦点。
- 大型可选功能保持按需加载。入口脚本保持外置；`script-src` 不得加入 `unsafe-inline` 或 `unsafe-eval`。修改 CSP、Worker、Blob iframe 或外部资源来源后，运行服务端测试并做行为相关的浏览器冒烟。
- SQLite 必须从基线按连续、事务化迁移升级；已发布基线和历史迁移不可修改，只能追加。迁移须能在空库回放。未知版本、schema 漂移或迁移失败必须停止启动，不猜测修复；升级和备份见 README。
- 附件上传保持流式写入、原子替换和失败回滚，不破坏现有 API 与文件数据契约。
- 涉及缩略图、附件、备份、缓存或队列的改动，验证容量上限、取消、失败回滚和临时文件清理；不要突破现有内存与存储预算。
- Docker 默认运行身份不得改为固定 UID/GID，以保留 rootless 挂载兼容性。

## 验证与提交

```bash
bun run dev            # 一体化开发服务（:8080），无需预先 build
bun run build          # 前端 + 服务端生产构建
bun run start          # 运行构建产物，须先 build
bun run lint
bun run format:check
bun run test:typecheck
bun run test:unit      # 纯逻辑；test:ui 为组件测试，test:server 为后端测试
bun run test:all       # lint、类型、unit/ui/server、构建与体积检查
```

- 不要用 `bun run test` 代替全量测试：`bunfig.toml` 的 `[test].root` 指向 `tests/unit`，该命令只跑单元测试。
- `test:all` 不含 `format:check` 与 CI 单独执行的 `bun audit`（见 `.github/workflows/quality.yml`）。
- 每个完成的改动集都提交；提交标题用中文并带 `feat:`、`fix:`、`docs:`、`test:`、`chore:` 或 `ci:`。多 agent 并行时由主 agent 核验并提交完整改动。
- Docker 镜像构建与健康冒烟由 CI 负责，本地不重复构建。
