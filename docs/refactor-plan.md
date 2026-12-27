# 重构计划

## 1. 项目快照

- 生成日期：2026-12-27
- 范围：`siyuan-instance-transport` 全仓库（思源笔记插件 v0.9.0：跨实例文档与数据库传送）
- 目标：在保持既有用户可见行为与公开导出兼容的前提下，拆分新一轮功能迭代后膨胀的核心服务、消除跨文件重复传输/错误解析逻辑、收紧跨实例重探测时的数据库覆盖安全性，并清理 UI 组件中的冗余与国际化缺口
- 基线状态：工作树干净（`master @ be332f3`）；`pnpm test` **158 passed**（11 文件）、`pnpm typecheck` 通过、`pnpm lint` 通过
- 文档刷新目标：`docs/project-structure.md`、`README.md`（若无用户可见变更则在确认后说明无需改动或同步结构/命令）、`AGENTS.md`（精简核对）

> 说明：上一轮重构（`RF-001`~`RF-006`）、隐式状态机修复轮（`SM-01`~`SM-19`）与遗留项改进轮已全部完成并合入 Git 历史（2026-11-19 ~ 2026-11-20），本次计划针对 v0.9.0 引入数据库同步、多语言与文件传输扩展后的最新代码现状。

## 2. 架构与模块分析

| 模块 | 关键文件 | 当前职责 | 主要痛点 | 测试覆盖情况 |
| --- | --- | --- | --- | --- |
| 目标端传输层 | `src/services/targetClient.ts`（472 行） | `postToTarget` / `getFileFromTarget` / `putFileToTarget`（直连 fetch + Mixed Content/CORS 内核代理降级）、`STALE_TOKEN_HINT` / `isStaleTokenError`、`cleanBaseUrl` / `createHeaders` / `isMixedContent` | ① `putFileViaKernelProxy` 与 `transportService.ts#uploadSYViaProxy` 逐行重复手工 multipart/form-data 拼接与 base64 分块编码；② `/api/file/getFile` 业务错误体判定逻辑在本文件 2 处与 `attributeViewService.ts` 1 处共重复 3 次；③ `getFileFromTarget` catch 未区分 `AbortError`（超时会再走代理双倍等待） | 仅间接覆盖 `postToTarget` 与 `isStaleTokenError`；`getFileFromTarget` / `putFileToTarget` **无专项单元测试** |
| 传送编排服务 | `src/services/transportService.ts`（1123 行） | 导出下载与 `/api/import/importSY` 上传、模块级导入尝试幂等状态机、目标笔记本/文件树操作、`transportDoc` / `transportDocs` 编排、`TransportService` 兼容门面 | ① 单文件仍超 1100 行，混杂上传 / 状态机 / 目标文件树 / 编排 4 类职责；② `uploadSYViaProxy` 与 `targetClient.ts#putFileViaKernelProxy` 重复；③ `transportDoc`（160 行）与 `transportDocs`（204 行）重复配置校验与下载→上传→`UploadRejectedError` 清理阶段 | 强：`transportService.pure.test.ts`（11 用例）、`transportService.orchestration.test.ts`（43+ 用例） |
| 属性视图（数据库）服务 | `src/services/attributeViewService.ts`（879 行） | 纯函数与标签常量（ID 校验/kramdown 提取与替换/摘要/diff/候选匹配/ID 改写）、源端与目标端冲突检测 I/O、备份与覆盖执行 | ① 单文件混杂纯函数层、检测查询层、覆盖执行层；② `fetchSourceAvJson` 重复 `/api/file/getFile` 业务错误体判定；③ `applyAttributeViewOverwrites` 单函数长达 179 行，内联三级临时库匹配闭包与 6 步单库覆盖流程 | 强：`attributeViewService.pure.test.ts`、`attributeViewService.orchestration.test.ts` |
| 实例自动探测 | `src/services/discovery.ts`（355 行） | `checkIsSiyuanInstance`、`getLocalSiyuanPortsFromSystem`、`isCurrentInstance`、`autoDiscoverInstances` | ① `isLocal` 判定在文件内重复 4 次，其中 `checkIsSiyuanInstance` 使用 `.includes()` 未做 hostname 精确匹配；② 当前 origin/port 计算重复 2 次；③ `autoDiscoverInstances`（160 行）混杂去重收集器、本机端口探测、LAN 网段扫描 3 段逻辑 | 强：`discovery.test.ts`（28 用例） |
| 插件入口与编排 | `src/index.ts`（701 行） | 生命周期、菜单/快捷键/顶栏注册、配置持久化与 revision 仲裁、自动重探测、进度消息生命周期、数据库同步准备、单篇/批量传送触发 | ① `prepareAttributeViewSync`（101 行）混杂汇总文案构造、源库收集、冲突检测、弹窗决策与 `onAfterImport`；② `handleTransportDoc` / `handleTransportDocs` 重复"配置检查→AV 准备→取消判断→`runTransportFlow`"模板；③ **隐患**：`onAfterImport` 动态读取 `this.config`，若重探测切换了目标实例，可能持旧实例的 `targetAvId` 误覆盖新实例 | 强：`index.transportFlow.test.ts`（15+ 用例） |
| 设置面板 UI | `src/components/SettingDialog.vue`（695 行）及 `setting/` 3 个子组件（DiscoveryStatusBar / InstanceList / InfoTooltip） | 设置表单、防抖自动保存、连接测试、自动探测交互、子组件编排 | ① `testAndFetchNotebooks` 中正常流与 401 重试流的 `applyResult === 'kept'` 状态分支重复；② 快速端口预设 3 个按钮模板重复 | 强：`SettingDialog.test.ts` |
| 数据库冲突弹窗 UI | `src/components/AttributeViewConflictDialog.vue`（595 行） | 冲突数据库对比表格、字段差异标签、单/批量决策与加密限制保护 | ① L269 存在死三元表达式 `conflict.encryptedRestricted ? 'copy' : 'copy'`；② 模板反复调用 `getActiveCandidate(conflict)`；③ `formatMatchReason` / `formatFieldType` / `formatViews` / `formatDelta` 硬编码中文，未接入已存在的 `i18n/zh-CN.json`、`i18n/en.json` | 中：`AttributeViewConflictDialog.test.ts`（3 用例） |
| 弹窗生命周期与工具 | `src/main.ts`（144 行）、`src/utils/activeDoc.ts`（139 行）、`src/utils/i18n.ts`（28 行）、`src/utils/sql.ts`（10 行）、`src/types/*.ts` | 弹窗挂载/销毁、活动文档解析、i18n 插值、SQL 转义、领域类型定义 | 边界清晰，无需结构调整 | `activeDoc.test.ts`、`sql.test.ts` |

## 3. 按优先级排序的重构待办

| ID | 优先级 | 模块/场景 | 涉及文件 | 重构目标 | 风险等级 | 重构前测试清单 | 文档影响 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| RF-007 | P0 | 传输层共享原语抽取与文件 API 补测 | `src/services/targetClient.ts`、`src/services/transportService.ts`、`src/services/attributeViewService.ts`、新增 `tests/services/targetClient.test.ts` | ① 在 `targetClient.ts` 抽出 `postMultipartViaKernelProxy`，统一 `putFileViaKernelProxy` 与 `uploadSYViaProxy` 的 multipart/base64 代理逻辑；② 抽出 `parseGetFileBusinessError`，消除 3 处重复错误体判定；③ `getFileFromTarget` 对 `AbortError` 直接返回超时错误（不再双倍等待）；④ 补齐 `getFileFromTarget` / `putFileToTarget` 及代理分支单元测试 | 中 | - [x] `getFileFromTarget` 直连成功/HTTP 非 2xx/业务错误码/Mixed Content 代理/超时 AbortError 不二次降级；- [x] `putFileToTarget` 直连成功/非 2xx/业务错误/CORS TypeError 降级代理/Mixed Content 代理/multipart 内容正确；- [x] `parseGetFileBusinessError` 对业务错误体、正常 AV JSON（含 `spec`/`keyValues`）、非 JSON 返回预期结果；- [x] 回归既有 `transportService` 与 `attributeViewService` 测试 | `docs/project-structure.md`：更新 `targetClient.ts` 职责与测试文件清单；`README.md`：无 | done |
| RF-008 | P0 | `transportService.ts` 拆分与单篇/批量编排去重 | `src/services/transportService.ts`、新增 `src/services/targetTree.ts`、`tests/services/transportService.orchestration.test.ts` | ① 拆出 `src/services/targetTree.ts`（`fetchTargetNotebooks`、`normalizePath`、`queryTargetIdsByHPath`、`ensureTargetPathExists`、`moveDocsByID`、`fetchTargetDocIdsByTitle`、`pollImportedDocNode`、`getTargetDocHPath`、`pollMovedDocHPath`、`notifyAndReload`）；② `transportService.ts` 保留上传、幂等尝试状态机、`transportDoc`/`transportDocs` 编排，并重导出所有旧符号与 `TransportService` 兼容门面；③ 抽出 `validateTransportConfig` 与 `downloadAndUploadSY` 消除单篇/批量重复 | 中 | - [x] 确认既有 `transportService.pure.test.ts` 与 `transportService.orchestration.test.ts` 全量基线通过；- [x] 补充导出符号兼容性断言（重导出与 `TransportService` 静态门面完整）；- [x] 校验拆分后 `downloadAndUploadSY` 在 `UploadRejectedError` 时清除 `importAttempts`、超时时保留记录 | `docs/project-structure.md`：新增 `services/targetTree.ts`，更新行数与分层依赖图；`README.md`：无 | done |
| RF-009 | P1 | `attributeViewService.ts` 分层拆分与长函数解构 | `src/services/attributeViewService.ts`、新增 `src/services/attributeViewPure.ts`、`tests/services/attributeViewService.pure.test.ts`、`tests/services/attributeViewService.orchestration.test.ts` | ① 拆出零 I/O 的 `src/services/attributeViewPure.ts`（常量映射与全部纯函数，含新抽出的 `matchTempAvIdForSource`），`attributeViewService.ts` 重导出保持兼容；② 将 `applyAttributeViewOverwrites` 的单库覆盖 6 步流程抽为私有 `overwriteSingleAttributeView`，主函数只负责循环与汇总 | 中 | - [x] 确认既有 `attributeViewService.pure.test.ts` 与 `attributeViewService.orchestration.test.ts` 全量基线通过；- [x] 新增 `matchTempAvIdForSource` 专项测试（名称+字段名集合优先 → 名称+行数 → 仅名称 → 排除已分配 ID → 未匹配返回 undefined） | `docs/project-structure.md`：新增 `services/attributeViewPure.ts`，更新行数与依赖图；`README.md`：无 | done |
| RF-010 | P1 | `discovery.ts` 辅助去重与阶段函数拆分 | `src/services/discovery.ts`、`tests/services/discovery.test.ts` | ① 抽出 `isLoopbackHost`、`isLoopbackUrl`、`getCurrentEndpoint`、`getEndpointKey` 消除重复与 `.includes()` 误判风险；② 将 `autoDiscoverInstances` 拆为 `createInstanceCollector`、`discoverLocalInstances`、`discoverLanInstances` 三个私有函数 | 低-中 | - [x] 确认既有 `discovery.test.ts`（28 用例）基线通过；- [x] 补充 `isLocal` hostname 边界用例（如 `http://127.0.0.1.example.com` 不误判为本机、`http://0.0.0.0:6806` 等价回环） | `docs/project-structure.md`：更新 `discovery.ts` 说明；`README.md`：无 | done |
| RF-011 | P1 | `index.ts` AV 编排收口与重探测切换目标防护 | `src/index.ts`、`tests/index.transportFlow.test.ts` | ① 抽出 `formatAvOverwriteSummary` 与公共 `executeTransportAction` 收敛 `handleTransportDoc` / `handleTransportDocs`；② 在 `prepareAttributeViewSync` 捕获规划时的 `plannedTargetUrl` / `plannedNotebookId`，若 `onAfterImport` 执行时因自动重探测切换了目标实例或笔记本，则跳过覆盖并写入 warning，防止误覆盖新实例数据库 | 中 | - [x] 确认既有 `index.transportFlow.test.ts` 基线通过；- [x] 新增回归用例：自动重探测切换目标实例后，`onAfterImport` 不再调用 `applyAttributeViewOverwrites` 且在摘要中给出提示 | `docs/project-structure.md`：更新 `index.ts` 说明；`README.md`：无 | done |
| RF-012 | P2 | 设置面板与冲突弹窗清理及 i18n 一致性收敛 | `src/components/SettingDialog.vue`、`src/components/AttributeViewConflictDialog.vue`、`i18n/zh-CN.json`、`i18n/en.json`、`tests/components/SettingDialog.test.ts`、`tests/components/AttributeViewConflictDialog.test.ts` | ① `SettingDialog.vue` 抽出 `applyNotebooksWithStatus` 消除正常流/401 重试流重复状态分支，快速端口预设改为 `QUICK_PORTS` + `v-for`；② `AttributeViewConflictDialog.vue` 移除死三元表达式，增加 `activeCandidates` 计算映射减少模板重复查找；③ 将 `formatMatchReason` / `formatFieldType` / `formatViews` / `formatDelta` 的硬编码中文迁入 `i18n/zh-CN.json` 与 `i18n/en.json`（保持中文界面文案逐字不变） | 低 | - [x] 确认 `SettingDialog.test.ts` 与 `AttributeViewConflictDialog.test.ts` 基线通过；- [x] 补充 `AttributeViewConflictDialog` 覆盖多种 `matchReason`/视图类型/字段类型变更及多候选切换的断言 | `docs/project-structure.md`：更新组件说明；`README.md`：无需改动（中文用户可见文案不变，英文弹窗标签更完整） | done |

优先级说明：
- `P0`：价值和风险都最高，优先执行（消除跨核心服务重复传输原语与缺失的文件 API 单测；拆分超 1100 行的 `transportService.ts`）
- `P1`：价值或风险中等，放在 `P0` 之后（`attributeViewService.ts`、`discovery.ts`、`index.ts` 模块收口与边界安全加固）
- `P2`：低风险清理与一致性优化，最后执行（UI 清理与 i18n 收敛）

建议执行顺序：`RF-007` → `RF-008` → `RF-009` → `RF-010` → `RF-011` → `RF-012`。

状态说明：`pending` / `in_progress` / `done` / `blocked`

> 范围备注：`SettingDialog.vue` 与 `index.ts` 当前仍通过 `TransportService` 兼容门面调用服务，本次不强制改写为直导模块函数，避免无谓的调用点改动；若需一并清理门面，请在批准时说明。

## 4. 执行日志

| ID | 开始日期 | 结束日期 | 验证命令 | 结果 | 已刷新文档 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| RF-007 | 2026-12-27 | 2026-12-27 | `pnpm test` / `pnpm typecheck` / `pnpm lint`（修复格式后 `eslint src/services/targetClient.ts`） | pass：12 文件 / **172 passed**；typecheck ✓；lint 0 error | `docs/project-structure.md`：待最终统一刷新 | 新增 `tests/services/targetClient.test.ts`（14 用例）；先复现 `getFileFromTarget` `AbortError` 二次降级 RED，重构抽出 `postMultipartViaKernelProxy` 与 `parseGetFileBusinessError` 并修复超时降级后全绿 |
| RF-008 | 2026-12-27 | 2026-12-27 | `pnpm test` / `pnpm typecheck` / `pnpm lint` | pass：12 文件 / **173 passed**；typecheck ✓；lint 0 error | `docs/project-structure.md`：待最终统一刷新 | 拆出 `src/services/targetTree.ts`，`transportService.ts` 1123→606 行；抽出 `validateTransportConfig` 与 `downloadAndUploadSY`；保留全部命名导出与 `TransportService` 静态门面（含兼容性断言） |
| RF-009 | 2026-12-27 | 2026-12-27 | `pnpm test` / `pnpm typecheck` / `pnpm lint` | pass：12 文件 / **174 passed**；typecheck ✓；lint 0 error | `docs/project-structure.md`：待最终统一刷新 | 拆出零 I/O 的 `src/services/attributeViewPure.ts` 与 `overwriteSingleAttributeView`；新增 `matchTempAvIdForSource` 专项单测 |
| RF-010 | 2026-12-27 | 2026-12-27 | `pnpm test` / `pnpm typecheck` / `pnpm lint` | pass：12 文件 / **175 passed**；typecheck ✓；lint 0 error | `docs/project-structure.md`：待最终统一刷新 | 先复现 `127.0.0.1.example.com` 误判 RED；抽出 `isLoopbackHost`/`isLoopbackUrl`/`getCurrentEndpoint`/`getEndpointKey` 与 3 个探测阶段函数后全绿 |
| RF-011 | 2026-12-27 | 2026-12-27 | `pnpm test` / `pnpm typecheck` / `pnpm lint` | pass：12 文件 / **176 passed**；typecheck ✓；lint 0 error | `docs/project-structure.md`：待最终统一刷新 | 先复现重探测切换目标后仍调用 `applyAttributeViewOverwrites` 的 RED；抽出 `formatAvOverwriteSummary` 与 `executeTransportAction`，并加 `plannedTargetUrl`/`plannedNotebookId` 安全守卫（附 `avOverwriteSkippedTargetChanged` i18n 键） |
| RF-012 | 2026-12-27 | 2026-12-27 | `pnpm test` / `pnpm typecheck` / `pnpm lint` / `pnpm build`（修复 `defineProps` 顺序后重跑） | pass：12 文件 / **177 passed**；typecheck ✓；lint 0 error；build + `verify-package` ✓ | `docs/project-structure.md`、`AGENTS.md` | `SettingDialog.vue` 收敛 `applyNotebooksWithStatus` 与 `QUICK_PORTS`；`AttributeViewConflictDialog.vue` 移除死三元、增加 `activeCandidates`，硬编码中文标签全部迁入 `i18n/zh-CN.json` 与 `i18n/en.json` |

## 5. 决策与确认

- 用户批准的条目：全部批准 `RF-007` ~ `RF-012`（2026-12-27）
- 延后的条目：无（`TransportService` 兼容门面按默认策略保留）
- 阻塞条目及原因：无

基线说明：分析前仓库工作树干净，基线验证 `pnpm test`（11 文件 / 158 用例）、`pnpm typecheck`、`pnpm lint` 全部通过。

## 6. 文档刷新

- `docs/project-structure.md`：✅ 已刷新（反映 `targetClient`/`targetTree`/`discovery`/`transportService`/`attributeViewPure`/`attributeViewService`、`AttributeViewConflictDialog`、`InfoTooltip`、`i18n` 与 12 文件 / 177 用例测试矩阵）
- `README.md`：✅ 已核对（面向终端用户介绍与 v0.9.0 一致，本次为内部重构与英文弹窗标签补齐，无需修改）
- `AGENTS.md`：✅ 已精简补充项目结构文档链接、常用命令与 i18n 约定
- 最终同步检查：✅ `RF-007` ~ `RF-012` 全部 `done`，执行日志与仓库真实状态一致

## 7. 下一步

1. 待用户审阅最终 `git diff` 并确认后，按仓库规范创建本地 commit（不自动 push）。
2. 如需后续渐进移除 `TransportService` 兼容门面，可单独开小任务替换 `SettingDialog.vue` 与 `index.ts` 的调用点。
