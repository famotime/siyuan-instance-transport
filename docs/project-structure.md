# 项目结构

> 最后更新：2026-12-27（完成 v0.9.0 模块分析与重构轮 `RF-007`~`RF-012`：抽取传输层共享原语与文件 API 单测、拆分 `targetTree.ts` 与 `attributeViewPure.ts`、去重并拆分 `discovery.ts`、加固 `index.ts` 重探测切换目标时的数据库覆盖防护、清理 UI 冗余并补齐弹窗标签国际化）
>
> 本文档描述「传送门（siyuan-instance-transport）」插件的模块结构与职责映射。
> 重构过程与决策记录见 [refactor-plan.md](./refactor-plan.md)，状态机分析与修复跟踪见 [state-machine-analysis.md](./state-machine-analysis.md)。

## 1. 顶层概览

```
siyuan-instance-transport/
├── src/                      # 插件源码（构建入口：index.ts）
├── i18n/                     # 多语言文案字典（zh-CN.json / en.json）
├── tests/                    # Vitest 自动化测试（happy-dom 环境）
├── docs/                     # 项目结构、重构计划与状态机分析
├── scripts/                  # 发版辅助脚本（verify-package / extract-changelog）
├── vite.config.ts            # Vite 构建配置（lib 模式，external: siyuan）
├── vitest.config.ts          # 测试配置（@ 别名、happy-dom、siyuan 桩别名、vue 插件）
├── plugin.json               # 思源插件清单
└── package.json              # pnpm 脚本与依赖
```

## 2. 源码模块（src/）

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| `src/index.ts` | 插件入口：SVG 图标注册、doctree/editor/breadcrumb 菜单事件、快捷键命令与顶栏入口、配置持久化与 `revision` 仲裁、自动重探测重试、公共传送前置入口（`executeTransportAction`）、数据库同步准备（`prepareAttributeViewSync`，含目标实例/笔记本变更防误覆盖守卫）与汇总格式化（`formatAvOverwriteSummary`）、进度消息生命周期（`runTransportFlow`） | `InstanceTransportPlugin`（default） |
| `src/main.ts` | 弹窗生命周期：`openSettingDialog`（复用/销毁设置弹窗并挂载 `SettingDialog`）、`openAttributeViewConflictDialog`（Promise 化数据库冲突对比弹窗）；模块级插件单例与 i18n 源绑定 | `openSettingDialog`、`openAttributeViewConflictDialog`、`setPlugin`、`getPlugin` |
| `src/components/SettingDialog.vue` | 设置面板 UI：实例名/Token/目标路径表单、连接测试（统一 `applyNotebooksWithStatus` 处理正常流与残留 Token 401 重试流）、快速端口预设（`QUICK_PORTS`）、防抖自动保存与卸载 flush、`isUnmounted` 续体守卫 | default 组件 |
| `src/components/setting/DiscoveryStatusBar.vue` | 探测状态展示子组件：状态文案（探测中/当前目标/已选定/已发现数量）+ 重新探测按钮 | default 组件 |
| `src/components/setting/InstanceList.vue` | 多实例候选选择子组件：实例列表（本机/局域网/版本/需 Token 徽标）+ 选中态 | default 组件 |
| `src/components/setting/InfoTooltip.vue` | 通用说明气泡子组件（hover/focus 触发，Teleport 至 `body` 并自动避让视口边界） | default 组件 |
| `src/components/AttributeViewConflictDialog.vue` | 数据库冲突对比弹窗：对比源/目标字段、行数、视图与镜像引用数，支持多候选切换（`activeCandidates` 计算映射）、单/批量覆盖或复制、加密笔记本限制保护；全部展示标签已接入 `i18n` | default 组件 |
| `src/services/targetClient.ts` | **目标实例 HTTP 与文件传输层**：直连 fetch 优先、Mixed Content 自动走思源内核 `forwardProxy`、CORS 降级代理、multipart/base64 代理原语（`postMultipartViaKernelProxy`）、`/api/file/getFile` 业务错误体判定（`parseGetFileBusinessError`）、`getFileFromTarget`/`putFileToTarget`（`AbortError` 超时不二次降级）、`STALE_TOKEN_HINT`/`isStaleTokenError` | `postToTarget`、`getFileFromTarget`、`putFileToTarget`、`postMultipartViaKernelProxy`、`parseGetFileBusinessError`、`cleanBaseUrl`、`createHeaders`、`isMixedContent`、`STALE_TOKEN_HINT`、`isStaleTokenError` |
| `src/services/targetTree.ts` | **目标实例笔记本/文件树/轮询与通知**：笔记本拉取（含 401 残留 Token 探测）、路径规范化、层级创建（含 TOCTOU 竞态兜底）、移动文档、同名文档快照、新节点与移动结果轮询、目标端文件树重载与到达通知 | `fetchTargetNotebooks`、`normalizePath`、`ensureTargetPathExists`、`moveDocsByID`、`fetchTargetDocIdsByTitle`、`pollImportedDocNode`、`pollMovedDocHPath`、`notifyAndReload` |
| `src/services/discovery.ts` | **实例自动探测**：回环/端点工具（`isLoopbackHost`/`isLoopbackUrl`/`getCurrentEndpoint`/`getEndpointKey`）、带去重与 HTTPS 升级的收集器（`createInstanceCollector`）、梯级 1 本机端口探测（`discoverLocalInstances`）与梯级 2 局域网扫描（`discoverLanInstances`） | `autoDiscoverInstances`、`checkIsSiyuanInstance`、`isCurrentInstance`、`getLocalSiyuanPortsFromSystem` |
| `src/services/transportService.ts` | **传送编排与幂等状态机**：配置校验（`validateTransportConfig`）、超时下载与上传阶段（`downloadAndUploadSY`，复用 `postMultipartViaKernelProxy`）、模块级导入尝试记录（`resetImportAttempts`）、`transportDoc`/`transportDocs` 编排；统一重导出传输/探测/目标文件树符号并保留 `TransportService` 兼容门面 | `transportDoc`、`transportDocs`、`TransportOptions`、`resetImportAttempts`、`TransportService`（兼容门面）及重导出符号 |
| `src/services/attributeViewPure.ts` | **属性视图纯函数与常量（零 I/O）**：AV 目录常量、布局/字段类型中文映射、ID 校验、`custom-avs`/kramdown 解析与替换、摘要提取、差异对比、候选匹配、顶层 ID 改写、导入后临时副本匹配（`matchTempAvIdForSource`） | `AV_STORAGE_DIR`、`AV_BACKUP_DIR`、`AV_LAYOUT_LABELS`、`AV_FIELD_TYPE_LABELS`、`isValidAvId`、`formatBackupTimestamp`、`extractAvIdsFromCustomAvs`、`extractAvIdsFromKramdown`、`replaceAvIdInKramdown`、`summarizeAttributeView`、`diffAttributeViews`、`matchAttributeViewCandidates`、`rewriteAvJsonId`、`matchTempAvIdForSource` |
| `src/services/attributeViewService.ts` | **属性视图 I/O 与覆盖编排**：递归收集源端文档关联数据库、探测目标端冲突、查询目标文档 AV 块绑定、备份与覆盖单库流程（`overwriteSingleAttributeView`）、`applyAttributeViewOverwrites`；重导出 `attributeViewPure.ts` 全部符号 | `collectDocAttributeViewIds`、`detectAttributeViewConflicts`、`queryTargetAvBindingsInDocs`、`applyAttributeViewOverwrites` 及纯函数重导出 |
| `src/utils/activeDoc.ts` | 活动文档 ID 解析：命令上下文优先，其次按候选选择器优先级扫描 DOM，并标注是否来自低置信度兜底（`fromFallback`） | `resolveActiveDocId`、`resolveActiveDocIdDetailed`、`resolveActiveDocIdFromDom`、`resolveActiveDocIdFromDomDetailed`、`extractRootIdFromElement` |
| `src/utils/i18n.ts` | 本地化工具：注入宿主 `plugin.i18n`，缺失时回退 `i18n/zh-CN.json`，支持 `{name}` 占位符插值 | `setI18nSource`、`t`、`I18nKey` |
| `src/utils/sql.ts` | SQL 字面量转义（`'` → `''`），供所有 `/api/query/sql` 字符串拼接使用 | `escapeSqlLiteral` |
| `src/types/transport.ts` | 传送与实例配置类型定义（含跨设备同步仲裁 `revision`） | `TargetInstanceConfig`、`TargetNotebook`、`TransportItem`、`TargetPathInfo`、`DiscoveredInstance`、`DEFAULT_CONFIG` |
| `src/types/attributeView.ts` | 属性视图摘要、差异、冲突候选、决策与覆盖结果类型定义 | `AttributeViewSummary`、`AttributeViewDiff`、`AttributeViewCandidate`、`AttributeViewConflict`、`AttributeViewResolutionMap`、`AttributeViewOverwriteSummary` |

### 2.1 分层依赖关系

```
index.ts（编排入口）
  ├─→ services/transportService.ts（上传 + 幂等状态机 + 编排 + 兼容门面）
  │     ├─→ services/targetClient.ts（HTTP / 文件 / multipart 代理传输层）
  │     ├─→ services/targetTree.ts（笔记本 / 路径 / 移动 / 轮询 / 通知）
  │     │     ├─→ services/targetClient.ts
  │     │     └─→ utils/sql.ts
  │     ├─→ services/discovery.ts（本机/LAN 实例探测）
  │     │     └─→ services/targetClient.ts
  │     └─→ utils/sql.ts
  ├─→ services/attributeViewService.ts（AV 检测 / 备份 / 覆盖执行）
  │     ├─→ services/attributeViewPure.ts（零 I/O 纯函数与映射）
  │     ├─→ services/targetClient.ts
  │     └─→ utils/sql.ts
  ├─→ utils/activeDoc.ts（活动文档解析）
  ├─→ utils/i18n.ts（本地化文案）
  ├─→ utils/sql.ts
  └─→ main.ts
        ├─→ components/SettingDialog.vue（+ setting/ 子组件）
        └─→ components/AttributeViewConflictDialog.vue
```

- `targetClient.ts` 集中封装所有对目标实例的 HTTP、文件读写与内核代理原语（含 `postMultipartViaKernelProxy` 与 `parseGetFileBusinessError`）。
- `attributeViewPure.ts`、`utils/activeDoc.ts`、`utils/sql.ts`、`utils/i18n.ts` 保持零网络/宿主副作用，便于独立单测。
- `transportService.ts` 与 `attributeViewService.ts` 保持对既有调用方与兼容门面的重导出。

## 3. 测试模块（tests/）

测试框架：Vitest 5 + happy-dom（`vitest.config.ts` 配置 `@` 别名、`siyuan` 桩别名与 `@vitejs/plugin-vue`）。当前共 **12 个测试文件、177 个用例**。

| 文件 | 覆盖内容 |
| --- | --- |
| `tests/mocks/siyuan.ts` | `siyuan` 宿主模块桩 |
| `tests/services/targetClient.test.ts` | `parseGetFileBusinessError`、`getFileFromTarget`、`putFileToTarget`（直连/非 2xx/业务错误码/Mixed Content 代理/CORS TypeError 降级/multipart 编码/超时 `AbortError` 不二次降级） |
| `tests/services/transportService.pure.test.ts` | `normalizePath` / `cleanBaseUrl` / `isMixedContent` 纯函数基线 |
| `tests/services/transportService.orchestration.test.ts` | `postToTarget`、`fetchTargetNotebooks`、`transportDoc`/`transportDocs` 完整编排、SQL 转义、幂等恢复、TOCTOU 兜底、移动结果轮询、公开导出与 `TransportService` 兼容门面完整性 |
| `tests/services/staleTokenError.test.ts` | `STALE_TOKEN_HINT` 文案一致性与 `isStaleTokenError` 判定 |
| `tests/services/discovery.test.ts` | `checkIsSiyuanInstance`（含域名含 `127.0.0.1` 子串不误判与 `0.0.0.0` 识别）、`isCurrentInstance`、`getLocalSiyuanPortsFromSystem`、`autoDiscoverInstances` |
| `tests/services/attributeViewService.pure.test.ts` | ID 校验、kramdown/`custom-avs` 提取与替换、摘要提取、diff、候选匹配、ID 改写、`matchTempAvIdForSource` |
| `tests/services/attributeViewService.orchestration.test.ts` | 源端关联数据库收集、目标端冲突探测、覆盖备份与引用重绑编排 |
| `tests/utils/activeDoc.test.ts` | DOM 提取策略、选择器优先级、置信来源标注 |
| `tests/utils/sql.test.ts` | `escapeSqlLiteral` 转义 |
| `tests/index.transportFlow.test.ts` | 入口传送编排、进度消息原地更新与关闭、低置信度兜底确认、配置治理与重探测、`prepareAttributeViewSync` 切换目标实例跳过旧 `targetAvId` 覆盖防护 |
| `tests/components/SettingDialog.test.ts` | 设置面板连接测试、残留 Token 自动清理重试、防抖自动保存与卸载 flush、卸载续体守卫 |
| `tests/components/AttributeViewConflictDialog.test.ts` | 冲突弹窗单/批量操作、加密限制保护、多候选切换及匹配依据/视图/字段类型变更/行数差异格式化 |

## 4. 构建与脚本

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 监视构建，输出到 `VITE_SIYUAN_WORKSPACE_PATH` 指定的思源工作区插件目录 |
| `pnpm build` | 生产构建到 `dist/` + zip 打包 + `verify-package.mjs` 产物校验 |
| `pnpm lint` | ESLint 检查（`src` / `tests` / `scripts` / 构建配置，保持 0 error） |
| `pnpm typecheck` | TypeScript 类型检查（`tsc --noEmit`） |
| `pnpm test` / `pnpm test:watch` | Vitest 测试套件 |
| `pnpm release:*` | 发版流水线（patch/minor/major/changelog，见 `release.js`） |

构建入口（`vite.config.ts` lib.entry）：`src/index.ts` → `index.js`；`siyuan` 为 external（运行时由思源宿主提供）。

## 5. 设计约定

1. **职责分层**：HTTP/文件/代理原语放 `targetClient.ts`，目标笔记本/文件树/轮询/通知放 `targetTree.ts`，实例探测放 `discovery.ts`，传送编排与幂等状态机放 `transportService.ts`，数据库纯函数放 `attributeViewPure.ts`，数据库 I/O 与覆盖执行放 `attributeViewService.ts`。
2. **对目标实例的 API/文件调用**统一经由 `targetClient.ts`（`postToTarget` / `getFileFromTarget` / `putFileToTarget`）；仅当前实例内核 API 使用 `fetchSyncPost`。
3. **程序判定的错误文案**收敛为 `targetClient.ts` 中的常量/判定函数（如 `STALE_TOKEN_HINT` + `isStaleTokenError`、`parseGetFileBusinessError`）。
4. **所有拼入 `/api/query/sql` 语句的字符串值**必须经过 `utils/sql.ts#escapeSqlLiteral` 转义。
5. **传送与覆盖安全**：传送编排以"已导入"为分水岭保持幂等恢复；选择数据库覆盖时在 `onAfterImport` 中校验目标实例与笔记本未因重探测变更，防止误覆盖新实例。
6. **国际化**：用户可见 UI 文案统一维护在 `i18n/zh-CN.json` 与 `i18n/en.json`，通过 `utils/i18n.ts#t` 读取。
7. **参考依据**：涉及解析思源文档块结构与内容、确认 API 行为时，以 `developer_docs/` 与 `siyuan-note` Go 源码为准（见仓库 [AGENTS.md](../AGENTS.md)）。
