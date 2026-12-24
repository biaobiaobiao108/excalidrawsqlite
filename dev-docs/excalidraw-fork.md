# Excalidraw 上游分叉清单

## 当前基准

- 工作区包：`@excalidraw/excalidraw@0.18.0`
- 本仓库首次导入：`f68a286 start`
- 有效基线是 `f68a286`，不是上游 tag。与上游 `v0.18.0`（commit `817d8c553c3389650f8b4503984a6d4a5d2f0c11`）对照，导入时 `packages/` 已有 755 个文件差异，且上游 `v0.18.0` 没有 `element`、`common` 等拆分包。导入源是 `0.18.0` 之后的主干快照，包内 `version` 字段未随主干更新。
- 确切上游 commit 不可从本仓库反推，禁止冒充 tag。升级时以 `f68a286` 为三方合并基线：先选定目标上游 tag/commit，再将该 commit 与目标版本的 `packages/` 做三方比较。
- 核心目录：`packages/common`、`packages/element`、`packages/excalidraw`、`packages/fractional-indexing`、`packages/laser-pointer`、`packages/math`。

## 已知定制范围

以下条目来自仓库提交历史，升级时需要逐项复核：

- 构建与运行时：Bun 构建、TypeScript 类型检查、WASM 与字体资产路径、预压缩资源。
- 字体与资源：CJK 字体按需加载、字体路径配置、自托管字体回退。
- 编辑体验：Mermaid/Markdown 图表编辑、命令菜单、右键菜单、主题同步。
- 样式收敛：移除 `Actions.scss`、`Switch.scss`、`FilledButton.scss` 的 `transition: all`；欢迎屏在我方适配层自绘字标与菜单，`locales/zh-CN.json` 与 `en.json` 仅新增 `welcomeScreen.app.dropHint` 一键。
- 样式收敛补充：`Card.tsx` 的 lime/pink 配色改用应用层 `--brand-*`/`--accent-danger-solid` token（保存到本地对话框去原生亮绿）；编辑器深色模式的 `--color-*` 覆盖在 `excalidraw-app/index.scss` 的 `.excalidraw.theme--dark` 块补齐 surface/slider 变量，与浅色块选择器对齐，修复深色下原生紫回落（`--color-selection: #3530c4`、`hsl(244...)` 滑轨）。
- 键盘：`components/App.tsx` 的 Tab 处理仅在元素类型转换场景（存在可转换类型或转换面板已打开）时 `preventDefault`，其余情况放行焦点移动，解除画布焦点陷阱。
- 性能：自适应 Canvas 渲染比例、图片缓存预算、延迟加载 Mermaid 与 AI 工具。
- 安全：移除动态 eval、SVG 净化、严格 CSP 相关资源约束。
- 测试适配：Bun test、happy-dom、原生文件选择器与定时器 mock。

## 当前补丁原则

- 能放在 `excalidraw-app/` 适配层的功能不修改核心。
- 必须修改核心的补丁记录目的、触及文件、能否上游化、对应测试。
- 不直接替换 npm 官方包，也不为减少代码量重写画布引擎。
- 升级上游时先建立独立提交，保留现有画板格式和附件契约。

## 升级流程

1. 确定目标上游 tag 和 commit。
2. 先跑通当前分支的 `bun run format`、`bun run test:all`，记录基线。
3. 合并上游后按本文件逐项复核定制点。
4. 重点手工验收 Safari：字体、触控板、DPR、中文输入、图片附件、Mermaid、导出。
5. 数据库、附件格式、CSP 或 Worker 行为有变化时，追加服务端测试和备份恢复演练。
