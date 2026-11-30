# Agent Guidelines

## 项目定位与架构

本项目（狐涂画板）是基于 **Bun 1.4.4+** 与 **原生 SQLite** 驱动的纯净、自托管虚拟手绘白板服务与 MCP 服务器，消除对外部云端或微服务的依赖：

- **前端 (`excalidraw-app/`)**：基于 React + Bun 原生 HTML Bundler 构建的现代画板应用（零 Webpack/Vite），支持多画板管理、文件夹分类、图元统计、离线缓存与中文字体（霞鹜文楷/思源黑体）按需加载。
- **服务端 (`server/`)**：单进程一体化架构，入口为 `server/server.ts`。基于 Bun 原生 HTTP/WebSocket + `bun:sqlite`（WAL 模式、Prepared Statements、版本化迁移），提供画板 CRUD、revision 冲突控制、30s 防抖持久化、图片附件归档与 HttpOnly 密码鉴权。
- **实时同步**：基于 Bun 原生 WebSocket topic 广播实现多端协作与变更推送。
- **MCP 集成**：内置 MCP 协议服务，支持宿主 AI 智能体通过结构化绘图指令直接读取、生成和修改画板。

项目详细设计、配置与部署参考 [README.md](README.md)。

## 目录导航

- `excalidraw-app/`：前端应用与界面。
- `server/`：服务端 API、SQLite、鉴权、附件、实时同步与 MCP；入口为 `server/server.ts`。
- `packages/`：Monorepo 内部共享包。
- `scripts/`：构建、发布和维护脚本。
- `tests/unit/`、`tests/server/`：单元测试与服务端测试。
- `public/`：静态资源。
- `data/`：本地运行数据，不作为源码修改。
- `excalidraw-app/build/`、`server-build/`：构建产物；应修改对应源码并重新构建。

## 项目约束

- 最新版 macOS Safari 是本项目的首要适配浏览器。涉及界面或画布时，关注触控板、DPR、动态视口和键盘焦点。
- 保持可选大型功能按需加载。`script-src` 不得放宽到 `unsafe-inline` 或 `unsafe-eval`，入口脚本保持外置；修改 CSP、Worker、Blob iframe 或外部资源来源时，运行服务端测试，并在行为需要时做浏览器冒烟。
- SQLite 以 schema 基线和 `PRAGMA user_version` 管理版本；已有数据库只按连续、逐步且各自事务化的迁移升级。无版本旧库仅在完整 schema 与基线或已登记的历史结构匹配时接纳并升级。未知版本、缺失迁移、迁移失败或 schema 漂移均停止启动，不猜测修复。迁移回调还会在空库上运行以推导各版本的预期结构，必须支持空库。正式发布后不得修改基线和历史迁移，只能追加迁移；部署升级与备份要求见 README。
- 附件上传保持流式写入、原子替换和失败回滚，不破坏现有 API 与文件数据契约。
- 新增缓存、队列、计时器或临时文件时，明确容量边界及释放、取消和失败清理路径；调整内存行为前检查现有预算和相关测试。
- Docker 默认运行身份不得改为固定 UID/GID，以保留 rootless 挂载兼容性。

## 验证与提交

- 每次提交包含应用代码、服务端代码、脚本、配置或测试改动时，提交前按顺序完成以下步骤：

  1. 运行 `bun run format`，格式化脚本固定范围内的源码和配置。
  2. 检查格式化产生的 diff，确认没有无关改动。首次统一格式基线时，格式变化单独提交。
  3. 运行 `bun run test:all`，依次完成类型检查、单元测试、服务端测试、生产构建和包体积检查。

- 上述检查全部通过后再提交。代码再次改动后，从格式化开始重新执行完整流程；任一检查失败，先修复再继续。
- 依赖变更额外运行 `bun audit`。仅修改文档时可跳过上述代码检查，但需检查链接、示例和格式。
- 每个完成的代码改动集都必须提交，包括重构、维护类改动和小修复。提交标题使用中文，并按 `feat:`、`fix:`、`docs:`、`test:`、`chore:` 或 `ci:` 分类。多 agent 并行修改时，由主 agent 统一核验并提交完整改动。
- 本地不需要构建 Docker 镜像，由 CI 负责；CI 使用 `bun run format --check` 检查与本地相同的固定范围。浏览器测试保持必要且精简。
