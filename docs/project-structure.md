# 项目结构

> 最后更新：2026-11-20（code-refactor RF-001~RF-006 完成后刷新）
>
> 本文档描述「传送门（siyuan-instance-transport）」插件的模块结构与职责映射。
> 重构过程与决策记录见 [refactor-plan.md](./refactor-plan.md)。

## 1. 顶层概览

```
siyuan-instance-transport/
├── src/                      # 插件源码（构建入口：index.js / kernel.js）
├── tests/                    # Vitest 自动化测试（happy-dom 环境）
├── docs/                     # 本文档与重构计划
├── scripts/                  # 发版辅助脚本（verify-package / extract-changelog）
├── vite.config.ts            # Vite 构建配置（lib 模式，external: siyuan）
├── vitest.config.ts          # 测试配置（@ 别名、happy-dom、siyuan 桩别名、vue 插件）
├── plugin.json               # 思源插件清单
└── package.json              # pnpm 脚本与依赖
```

## 2. 源码模块（src/）

| 文件 | 行数 | 职责 | 关键导出 |
| --- | --- | --- | --- |
| `src/index.ts` | 404 | 插件入口：SVG 图标注册、doctree/editor/breadcrumb 菜单事件、快捷键命令与顶栏入口、配置加载/保存（`loadPluginConfig`/`savePluginConfig`）、自动重探测重试（`executeWithAutoRedetect`/`redetectAndUpdateTarget`）、传送编排公共流程（`runTransportFlow`） | `InstanceTransportPlugin`（default） |
| `src/main.ts` | 75 | 设置弹窗生命周期：`openSettingDialog` 创建/复用 Dialog + Vue app 挂载卸载；模块级插件单例 | `openSettingDialog`、`setPlugin`、`getPlugin` |
| `src/components/SettingDialog.vue` | 822 | 设置面板 UI：实例名/地址/Token/目标路径表单、连接测试（含残留 Token 401 容错重试）、自动探测交互与多实例选择、深度 watch 自动保存 | default 组件 |
| `src/services/targetClient.ts` | 160 | **目标实例 HTTP 传输层**：直连 fetch 优先、Mixed Content（HTTPS→HTTP）自动走思源内核 forwardProxy、CORS 失败无缝降级代理、鉴权头构造 | `postToTarget`、`cleanBaseUrl`、`createHeaders`、`isMixedContent`、`STALE_TOKEN_HINT`、`isStaleTokenError` |
| `src/services/discovery.ts` | 359 | **实例自动探测**：梯级 1 本机端口（系统 port.json 动态端口 + 固定端口 + 历史端口）、梯级 2 局域网网段分批扫描，严格排除自身并按 Host:Port 去重 | `autoDiscoverInstances`、`autoDiscoverInstance`、`checkIsSiyuanInstance`、`isCurrentInstance`、`getLocalSiyuanPortsFromSystem` |
| `src/services/transportService.ts` | 766 | **传送编排**：目标路径确保存在（`ensureTargetPathExists`）、.sy.zip 导出→下载→上传（含 base64 代理上传）→轮询定位新节点→`moveDocsByID` 精确移动→目标端联动（刷新文件树/通知）；笔记本拉取（`fetchTargetNotebooks`）；路径规范化（`normalizePath`）；并导出 `TransportService` 兼容门面类与下层模块符号重导出 | `transportDoc`、`transportDocs`、`ensureTargetPathExists`、`moveDocsByID`、`fetchTargetNotebooks`、`normalizePath`、`TransportService`（兼容门面） |
| `src/utils/activeDoc.ts` | 97 | 活动文档 ID 解析：命令上下文优先，其次按候选选择器优先级扫描 DOM（protyle 对象绑定 / 标题节点 / 背景图 / content / data-doc-id / 面包屑兜底） | `resolveActiveDocId`、`resolveActiveDocIdFromDom`、`extractRootIdFromElement` |
| `src/types/transport.ts` | 65 | 领域类型：`TargetInstanceConfig`、`TargetNotebook`、`TargetPathInfo`、`DiscoveredInstance`、`DEFAULT_CONFIG` | 类型与默认配置 |
| `src/types/api.d.ts`、`src/types/index.d.ts` | — | 思源内核 API 全局类型声明（模板自带） | 全局类型 |
| `src/i18n/*.json` | — | 插件文案资源（en_US / zh_CN，随构建复制到 dist） | — |
| `src/kernel.ts` | 221 | 内核插件示例代码（模板自带，构建产物 kernel.js；与传送门前端功能无关，`plugin.json#kernels: ["all"]` 声明） | — |
| `src/index.scss` | — | 全局样式（随构建产出 index.css） | — |

### 2.1 分层依赖关系

```
index.ts（编排入口）
  ├─→ services/transportService.ts（编排 + 兼容门面）
  │     ├─→ services/targetClient.ts（HTTP 传输层）
  │     └─→ services/discovery.ts（实例探测）
  │           └─→ services/targetClient.ts
  ├─→ utils/activeDoc.ts（活动文档解析，纯 DOM 工具）
  └─→ main.ts ─→ components/SettingDialog.vue
                  ├─→ services/transportService.ts
                  └─→ types/transport.ts
```

- `targetClient.ts` 与 `discovery.ts` 是无状态纯函数模块（探测函数仅读 `window.location`）。
- `transportService.ts` 顶部重导出传输层/探测符号，并保留 `TransportService` 静态门面——既有 `TransportService.xxx` 调用方式不受重构影响；新代码建议直接使用模块函数。
- 「清空 API Token」401 容错：错误消息在 `transportService.ts#fetchTargetNotebooks` 抛出，判定统一走 `targetClient.ts#isStaleTokenError`（编排层与设置面板共用）。

## 3. 测试模块（tests/）

测试框架：Vitest 5 + happy-dom（`vitest.config.ts` 配置 `@` 别名与 `siyuan` 桩别名，并启用 `@vitejs/plugin-vue` 以支持 `.vue` 与插件入口导入）。

| 文件 | 用例数 | 覆盖内容 |
| --- | --- | --- |
| `tests/mocks/siyuan.ts` | — | `siyuan` 宿主模块桩（纯类型包，vitest 无法解析其入口；各测试用 `vi.mock('siyuan')` 覆盖具体行为） |
| `tests/services/transportService.pure.test.ts` | 11 | `normalizePath` / `cleanBaseUrl` / `isMixedContent` 纯函数基线 |
| `tests/services/transportService.orchestration.test.ts` | 27 | 传输层 `postToTarget`（JSON/非 JSON/HTTP 错误/代理降级）、`fetchTargetNotebooks`（401 容错分支）、`transportDoc` / `transportDocs` 完整编排（导出→导入→轮询→移动→联动，含失败路径与非根路径创建） |
| `tests/services/staleTokenError.test.ts` | 5 | `STALE_TOKEN_HINT` 文案一致性 + `isStaleTokenError` 判定 |
| `tests/utils/activeDoc.test.ts` | 13 | DOM 五种提取策略、候选选择器优先级、上下文优先组合入口 |
| `tests/index.transportFlow.test.ts` | 6 | 插件入口编排：进度/成功/失败提示时序、进度节点清理、未配置引导、命令上下文传送 |
| `tests/components/SettingDialog.test.ts` | 5 | 设置面板连接测试：名称同步/默认选中/空列表/残留 Token 自动清除重试/失败保留 Token（@vue/test-utils 挂载） |

运行方式：`pnpm test`（单次）/ `pnpm test:watch`（监视模式）。

## 4. 构建与脚本

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 监视构建，输出到 `VITE_SIYUAN_WORKSPACE_PATH` 指定的思源工作区插件目录并触发 livereload |
| `pnpm build` | 生产构建到 `dist/` + zip 打包 + `verify-package.mjs` 产物校验 |
| `pnpm typecheck` | TypeScript 类型检查（`tsc --noEmit`） |
| `pnpm test` / `pnpm test:watch` | Vitest 测试套件 |
| `pnpm release:*` | 发版流水线（patch/minor/major/changelog，见 `release.js`） |

构建入口（`vite.config.ts` lib.entry）：`src/index.ts` → `index.js`、`src/kernel.ts` → `kernel.js`；`siyuan` 为 external（运行时由思源宿主提供）。

## 5. 设计约定

1. **新增编排逻辑**放 `services/transportService.ts`，网络细节放 `targetClient.ts`，探测相关放 `discovery.ts`——不要回填单一巨型类。
2. **直接对目标实例发起的 API 调用**必须经由 `postToTarget`（自动处理 Mixed Content 与代理降级）；仅当前实例内核 API 用 `fetchSyncPost`。
3. **面向用户的错误文案**若需被程序判定（如 401 Token 容错），把可判定的子串收敛为 `targetClient.ts` 中的常量并用 `isStaleTokenError` 判定，避免魔法字符串复发。
4. **涉及解析思源文档块结构与内容、确认 API 行为时**，以 `developer_docs/` 与 siyuan-note Go 源码为准（见仓库 AGENTS.md），不要凭猜测实现。
