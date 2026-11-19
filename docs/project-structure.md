# 项目结构

> 最后更新：2026-11-20（状态机修复轮 + 遗留项改进 + 模板遗留清理轮：删除零引用的 SiyuanTheme 组件/全局类型声明/空 index.scss，清理依赖与配置残留，修复清 Token 重试空列表误报，新增 lint 脚本并清零 lint 错误）
>
> 本文档描述「传送门（siyuan-instance-transport）」插件的模块结构与职责映射。
> 重构过程与决策记录见 [refactor-plan.md](./refactor-plan.md)，状态机分析与修复跟踪见 [state-machine-analysis.md](./state-machine-analysis.md)。

## 1. 顶层概览

```
siyuan-instance-transport/
├── src/                      # 插件源码（构建入口：index.js）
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
| `src/index.ts` | 499 | 插件入口：SVG 图标注册、doctree/editor/breadcrumb 菜单事件、快捷键命令与顶栏入口、配置加载/保存（`loadPluginConfig` 带 revision 仲裁 / `savePluginConfig` 先落盘后更新内存）、自动重探测重试（`executeWithAutoRedetect`/`redetectAndUpdateTarget`，切换目标显式提示）、传送编排公共流程（`runTransportFlow`：稳定 messageId 进度原地更新 + `hideMessage` 关闭 + 120s 安全兜底） | `InstanceTransportPlugin`（default） |
| `src/main.ts` | 79 | 设置弹窗生命周期：`openSettingDialog` 创建/复用 Dialog + Vue app 挂载卸载；模块级插件单例 | `openSettingDialog`、`setPlugin`、`getPlugin` |
| `src/components/SettingDialog.vue` | 687 | 设置面板 UI：实例名/Token/目标路径表单、连接测试（含残留 Token 401 容错重试，重试成功但无笔记本时如实提示）、探测编排状态与自动保存治理（300ms 防抖 + 卸载 flush、`isUnmounted` 卸载续体守卫、笔记本未匹配保留原选择并提示）；探测状态栏与多实例列表已拆分为子组件 | default 组件 |
| `src/components/setting/DiscoveryStatusBar.vue` | 153 | 探测状态展示子组件：状态文案（探测中/当前目标/已选定/已发现数量）+ 重新探测按钮（props 下行，`refresh` 事件上行） | default 组件 |
| `src/components/setting/InstanceList.vue` | 145 | 多实例候选选择子组件：实例列表（本机/局域网/版本/需 Token 徽标）+ 选中态（纯展示，`select` 事件上行） | default 组件 |
| `src/services/targetClient.ts` | 178 | **目标实例 HTTP 传输层**：直连 fetch 优先、Mixed Content（HTTPS→HTTP）自动走思源内核 forwardProxy、CORS 失败无缝降级代理、鉴权头构造、外部 signal 中止监听用后移除 | `postToTarget`、`cleanBaseUrl`、`createHeaders`、`isMixedContent`、`STALE_TOKEN_HINT`、`isStaleTokenError` |
| `src/services/discovery.ts` | 355 | **实例自动探测**：梯级 1 本机端口（系统 port.json 动态端口 + 固定端口 + 历史端口）、梯级 2 局域网网段分批扫描，严格排除自身并按 Host:Port 去重 | `autoDiscoverInstances`、`checkIsSiyuanInstance`、`isCurrentInstance`、`getLocalSiyuanPortsFromSystem` |
| `src/services/transportService.ts` | 1101 | **传送编排（阶段状态机）**：目标路径确保存在（`ensureTargetPathExists`，createDocWithMd 失败重查 TOCTOU 兜底）、.sy.zip 导出→超时下载→上传（Mixed Content 代理 + CORS 降级 + 结果未知不重发）→轮询定位→`moveDocsByID` 精确移动→目标端联动；以"已导入"为分水岭的模块级导入尝试记录（`resetImportAttempts`）支撑重试幂等；批量部分失败如实报告与 `onProgress` 进度回调（`TransportOptions`）；笔记本拉取（`fetchTargetNotebooks`，status 0 映射连接性文案）；并导出 `TransportService` 兼容门面类 | `transportDoc`、`transportDocs`、`ensureTargetPathExists`、`moveDocsByID`、`fetchTargetNotebooks`、`normalizePath`、`TransportOptions`、`resetImportAttempts`、`TransportService`（兼容门面） |
| `src/utils/activeDoc.ts` | 139 | 活动文档 ID 解析：命令上下文优先，其次按候选选择器优先级扫描 DOM（protyle 对象绑定 / 标题节点 / 背景图 / content / data-doc-id / 面包屑兜底） | `resolveActiveDocId`、`resolveActiveDocIdFromDom`、`extractRootIdFromElement` |
| `src/utils/sql.ts` | 10 | SQL 字面量转义（`'` → `''`）：目标端 `/api/query/sql` 不支持参数化查询，所有拼接值必须经过转义 | `escapeSqlLiteral` |
| `src/types/transport.ts` | 71 | 领域类型：`TargetInstanceConfig`（含跨设备同步仲裁用的 `revision`）、`TargetNotebook`、`TargetPathInfo`、`DiscoveredInstance`、`DEFAULT_CONFIG` | 类型与默认配置 |

> 模板遗留清理（2026-11-20）：已删除零引用的 `src/components/SiyuanTheme/`（6 个模板组件）、`src/types/api.d.ts`/`src/types/index.d.ts`（模板全局类型声明）、空的 `src/index.scss`、`src/i18n/`（模板残留文案资源，UI 文案为硬编码中文且从未使用 `this.i18n`，vite 拷贝/watch 引用同步移除）、零调用的兼容旧接口 `autoDiscoverInstance`（单数）与未引用的 `icon.png`/`icon.svg`（集市与构建只用 icon.webp）；依赖与配置同步去重（见各配置文件）。

### 2.1 分层依赖关系

```
index.ts（编排入口）
  ├─→ services/transportService.ts（编排 + 兼容门面）
  │     ├─→ services/targetClient.ts（HTTP 传输层）
  │     ├─→ utils/sql.ts（SQL 字面量转义）
  │     └─→ services/discovery.ts（实例探测）
  │           └─→ services/targetClient.ts
  ├─→ utils/activeDoc.ts（活动文档解析，纯 DOM 工具）
  ├─→ utils/sql.ts（getDocTitle 的 SQL 转义）
  └─→ main.ts ─→ components/SettingDialog.vue
                  ├─→ services/transportService.ts
                  └─→ types/transport.ts
```

- `targetClient.ts` 与 `discovery.ts` 是无状态纯函数模块（探测函数仅读 `window.location`）。
- `transportService.ts` 顶部重导出传输层/探测符号，并保留 `TransportService` 静态门面——既有 `TransportService.xxx` 调用方式不受重构影响；新代码建议直接使用模块函数。
- 「清空 API Token」401 容错：错误消息在 `transportService.ts#fetchTargetNotebooks` 抛出，判定统一走 `targetClient.ts#isStaleTokenError`（编排层与设置面板共用）。
- **传送幂等**：`transportDoc`/`transportDocs` 以"已导入"为分水岭维护模块级导入尝试记录（key = 目标地址|笔记本|源文档标识，5 分钟 TTL），重试复用原始甄别快照重新定位已导入文档，不重新导出上传；测试用 `resetImportAttempts()` 重置。

## 3. 测试模块（tests/）

测试框架：Vitest 5 + happy-dom（`vitest.config.ts` 配置 `@` 别名与 `siyuan` 桩别名，并启用 `@vitejs/plugin-vue` 以支持 `.vue` 与插件入口导入）。

| 文件 | 用例数 | 覆盖内容 |
| --- | --- | --- |
| `tests/mocks/siyuan.ts` | — | `siyuan` 宿主模块桩（纯类型包，vitest 无法解析其入口；各测试用 `vi.mock('siyuan')` 覆盖具体行为） |
| `tests/services/transportService.pure.test.ts` | 11 | `normalizePath` / `cleanBaseUrl` / `isMixedContent` 纯函数基线 |
| `tests/services/transportService.orchestration.test.ts` | 43 | 传输层 `postToTarget`（JSON/非 JSON/HTTP 错误/代理降级/signal 监听清理）、`fetchTargetNotebooks`（401 容错分支/status 0 连接文案）、`transportDoc` / `transportDocs` 完整编排（导出→导入→轮询→移动→联动，含失败路径与非根路径创建）、SQL 参数转义、**幂等恢复**（poll 超时重试复用已导入/上传结果未知甄别/明确拒绝全新重试/批量全部定位失败重试/部分失败进度报告）、目标路径创建 TOCTOU 兜底、移动结果轮询验证（SM-17） |
| `tests/services/staleTokenError.test.ts` | 5 | `STALE_TOKEN_HINT` 文案一致性 + `isStaleTokenError` 判定 |
| `tests/utils/activeDoc.test.ts` | 22 | DOM 五种提取策略、候选选择器优先级、上下文优先组合入口、`resolveActiveDocIdDetailed` 置信来源标注（SM-18） |
| `tests/services/discovery.test.ts` | 28 | 实例探测模块：`checkIsSiyuanInstance`（版本/needToken 二段甄别/情况 2/非思源服务）、`isCurrentInstance`（回环等价/端口归一化/外部域名）、`getLocalSiyuanPortsFromSystem`（window.require 桩：存活/退出进程过滤、无效端口、去重、缺失与非法文件）、`autoDiscoverInstances`（preferred 优先/自身排除/onFound/协议优先与降级顺序/网段兜底扫描/中止语义/外部域名不盲扫） |
| `tests/utils/sql.test.ts` | 3 | `escapeSqlLiteral` 单引号成对转义/原样返回/空值归一化 |
| `tests/index.transportFlow.test.ts` | 15 | 插件入口编排：进度消息 messageId 原地更新与 `hideMessage` 关闭、成功/失败提示时序、未配置引导、命令上下文传送、低置信度兜底确认流程（SM-18）、配置治理（savePluginConfig 落盘顺序/revision 仲裁）与自动重探测切换提示 |
| `tests/components/SettingDialog.test.ts` | 11 | 设置面板连接测试：名称同步/未匹配保留原选择并提示/空列表/残留 Token 自动清除重试（含重试成功但无笔记本的如实提示）/失败保留 Token、自动保存防抖与卸载 flush、卸载后探测续体终止（@vue/test-utils 挂载，fake timers 仅替换 setTimeout/clearTimeout） |

运行方式：`pnpm test`（单次）/ `pnpm test:watch`（监视模式）。当前共 **138 用例**。

## 4. 构建与脚本

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 监视构建，输出到 `VITE_SIYUAN_WORKSPACE_PATH` 指定的思源工作区插件目录并触发 livereload |
| `pnpm build` | 生产构建到 `dist/` + zip 打包 + `verify-package.mjs` 产物校验 |
| `pnpm lint` | ESLint 检查（src / tests / scripts / 构建配置，应保持 0 error） |
| `pnpm typecheck` | TypeScript 类型检查（`tsc --noEmit`） |
| `pnpm test` / `pnpm test:watch` | Vitest 测试套件 |
| `pnpm release:*` | 发版流水线（patch/minor/major/changelog，见 `release.js`） |

构建入口（`vite.config.ts` lib.entry）：`src/index.ts` → `index.js`（`kernel.ts` 模板示例已删除，`plugin.json` 不再声明 `#kernels`）；`siyuan` 为 external（运行时由思源宿主提供）。

## 5. 设计约定

1. **新增编排逻辑**放 `services/transportService.ts`，网络细节放 `targetClient.ts`，探测相关放 `discovery.ts`——不要回填单一巨型类。
2. **直接对目标实例发起的 API 调用**必须经由 `postToTarget`（自动处理 Mixed Content 与代理降级）；仅当前实例内核 API 用 `fetchSyncPost`。
3. **面向用户的错误文案**若需被程序判定（如 401 Token 容错），把可判定的子串收敛为 `targetClient.ts` 中的常量并用 `isStaleTokenError` 判定，避免魔法字符串复发。
4. **所有拼入 `/api/query/sql` 语句的字符串值**必须经过 `utils/sql.ts#escapeSqlLiteral` 转义，不得内联 `.replace(/'/g, "''")` 或直接拼接。
5. **传送编排必须保持幂等语义**：以"已导入"为分水岭，导入完成后的失败走恢复路径（重新定位 + 移动），不得整体重跑导出上传；上传失败先区分"确定性拒绝"与"结果未知"再决定重试策略（见 `state-machine-analysis.md` SM-06）。
6. **配置保存**统一走 `savePluginConfig`（先落盘后更新内存并写入 revision）；读取侧依赖 revision 仲裁防旧同步回退，新增配置字段无需额外处理。
7. **涉及解析思源文档块结构与内容、确认 API 行为时**，以 `developer_docs/` 与 siyuan-note Go 源码为准（见仓库 AGENTS.md），不要凭猜测实现。
