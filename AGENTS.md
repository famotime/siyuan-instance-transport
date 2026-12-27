
## Reference Projects

重要：在涉及解析思源笔记文档块结构和内容、确认API时，务必查看developer_docs目录下开发者文档 和 siyuan-note 项目源码确认，不要凭猜测开发和测试。

路径按开发机器取用其一（两套路径指向同一批参考工程，不同机器布局不同）：

- siyuan-note（思源笔记源码项目）
  - Windows 开发机：`D:\MyCodingProjects\siyuan-note`
  - Linux 开发机：`/home/quincyzou/projects/siyuan-note`
- `developer_docs/`：思源笔记插件开发者文档
  - 仓库根目录，并已列入 `.gitignore`（仅本机参考，不入库、不推送）。
- 核对内核行为时以 siyuan-note 的 Go 源码为准（`kernel/server/serve.go`、`kernel/model/assets.go`），`app/src` 为前端实现参考；developer_docs 未覆盖的细节不要凭猜测推断。

## Quick Overview & Commands

- 模块结构与职责映射见 [docs/project-structure.md](./docs/project-structure.md)，重构记录见 [docs/refactor-plan.md](./docs/refactor-plan.md)。
- 常用命令：`pnpm test`（Vitest）、`pnpm typecheck`（TypeScript）、`pnpm lint`（ESLint）、`pnpm build`（构建 + `verify-package.mjs` 校验）。
- 新增用户可见文案同步更新 `i18n/zh-CN.json` 与 `i18n/en.json`，并通过 `@/utils/i18n` 的 `t()` 读取。
