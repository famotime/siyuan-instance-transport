# 重构计划

## 1. 项目快照

- 生成日期：2026-11-19
- 范围：`siyuan-instance-transport` 全仓库（思源笔记插件：跨实例文档传送）
- 目标：在不改变用户可见行为的前提下，拆分巨型服务类、消除跨文件重复逻辑、清理死代码，并建立可持续的自动化测试基础设施
- 文档刷新目标：`docs/project-structure.md`（新建，当前 `docs/` 为空）、`README.md`

## 2. 架构与模块分析

| 模块 | 关键文件 | 当前职责 | 主要痛点 | 测试覆盖情况 |
| --- | --- | --- | --- | --- |
| 插件入口/生命周期 | `src/index.ts`（499 行） | 平台探测、eventBus 菜单注册、配置加载保存、活动文档 DOM 解析、自动重探测、传送编排、消息提示 | ① `getActiveDocId` ~80 行 DOM 探测逻辑内联在插件类中，不可测；② `handleTransportDoc`/`handleTransportDocs` 两段几乎相同的"通知→执行→成功/失败→finally 清理"编排重复；③ `redetectAndUpdateTarget`（~70 行）业务逻辑紧耦合 `showMessage`/`savePluginConfig`；④ 平台字段 `isBrowser/isLocal/isElectron/isInWindow/platform` 赋值后全项目零读取（死代码），`@electron/remote` 探测同样无消费 | 无 |
| 核心服务 | `src/services/transportService.ts`（1203 行） | 全部业务逻辑的静态类：HTTP 传输层（直连 fetch + 内核代理兜底 + Mixed Content 处理）、multipart 上传（含手工拼边界 base64 代理上传）、目标文件树操作、传送编排、目标端联动、实例探测（本机端口/LAN 扫描） | ① 单文件混合 4 类关注点（传输层 / 上传 / 编排 / 探测）；② 编排步骤（校验 URL→ensurePath→记录已有 ID→export→fetch zip→importSY→poll 新节点→move→notify）在 `transportDoc` 与 `transportDocs` 中大量重复；③ "清空 API Token" 401 容错魔法字符串散布 3 处（本文件 276 行、`SettingDialog.vue` 341 行、`index.ts` 355 行）；④ 端口/回环归一化逻辑在 `isCurrentInstance` 与 `autoDiscoverInstances#getEndpointKey` 重复 | 无 |
| UI 设置面板 | `src/components/SettingDialog.vue`（823 行：模板 250 + 脚本 260 + 样式 310） | 配置表单、连接测试、自动探测交互、多实例选择、自动保存 | ① `testAndFetchNotebooks` 中"匹配笔记本 ID→同步名称否则选第一个"分支完整重复两次（正常流 + 401 清 Token 重试流）；② 401 容错逻辑与 `index.ts`、`transportService.ts` 重复；③ UI 文案硬编码中文，`src/i18n/*.json` 存在但代码中未使用 `this.i18n`（维持现状，不在本次范围） | 无 |
| 弹窗生命周期 | `src/main.ts`（75 行） | `openSettingDialog` 创建/复用 Dialog + Vue app 挂载卸载；模块级单例 `pluginInstance/activeSettingDialog/activeVueApp` | `getPlugin()` 非空断言在未 `setPlugin` 时运行时炸（调用方已 try/catch，风险低）；模块级可变状态属模板惯例，暂不动 | 无 |
| API 封装（死代码） | `src/api.ts`（546 行） | frostime 模板复制的全套内核 API 封装 | **全仓库零引用**（grep 确认无任何 `from '@/api'`）；项目实际直用 `fetchSyncPost` | 无 |
| 内核插件（模板示例） | `src/kernel.ts`（221 行） | 模板自带内核插件示例（echo RPC、agent capability、私有路由 echo） | 内容与"传送门"功能完全无关，但 `plugin.json` 声明 `kernels: ["all"]` 且 `vite.config.ts` lib entry 包含 kernel —— 是否保留需用户决策 | 无 |
| 死工具 | `src/utils/index.ts`（8 行）、`src/App.vue`（13 行） | 未使用的 Vue 挂载工具、空根组件 | **全仓库零引用** | 无 |
| 类型与边界 | `src/types/transport.ts`（65 行）、`types/api.d.ts`、`types/index.d.ts` | 配置/笔记本/实例类型 + 全局 API 类型 | 清晰，无需调整 | 无 |
| 测试 | 无 `tests/` 目录，无 test script，无测试依赖 | — | **全项目零测试覆盖**，所有重构条目的前置缺口 | — |

工具链现状：Node v22.18.0 / pnpm 10.18.3 / Vite 6 / TypeScript 5 / `"type": "module"`；`pnpm build` 已含 verify-package 校验，`pnpm typecheck` 可用。

## 3. 按优先级排序的重构待办

| ID | 优先级 | 模块/场景 | 涉及文件 | 重构目标 | 风险等级 | 重构前测试清单 | 文档影响 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| RF-001 | P0 | 测试基础设施 | `package.json`、新增 `vitest.config.ts`、新增 `tests/` | 引入 vitest + happy-dom，添加 `pnpm test`（含 run/watch 两种）；配置 `@` 别名与 happy-dom 环境；为现存纯函数 `normalizePath`、`cleanBaseUrl`、`isMixedContent` 建立重构前基线测试 | 低 | - [x] `vitest run` 可执行并通过（新基建本身即为验证） | `README.md`：新增 Development/test 命令说明 | done |
| RF-002 | P0 | 核心服务拆分 | `src/services/transportService.ts` → 新增 `src/services/targetClient.ts`、`src/services/discovery.ts`，`transportService.ts` 保留编排 | 按"传输层 / 探测 / 编排"拆为三模块：① `targetClient.ts`：`cleanBaseUrl`/`createHeaders`/`isMixedContent`/`postToTarget`/`postViaKernelProxy`；② `discovery.ts`：`checkIsSiyuanInstance`/`getLocalSiyuanPortsFromSystem`/`isCurrentInstance`/`autoDiscoverInstances`/`autoDiscoverInstance`；③ `transportService.ts` 保留上传与传送编排，从新模块导入传输层。对外符号全部保留重导出，`index.ts`/`SettingDialog.vue` 调用点零改动或仅改 import 源 | 中 | - [x] `normalizePath` 各形态（空/无斜杠/多斜杠/尾斜杠/反斜杠）；- [x] `cleanBaseUrl` 去尾斜杠与空白；- [x] `isMixedContent` HTTPS→HTTP 命中/未命中/HTTP 页面；- [x] `postToTarget`：JSON 成功、非 JSON、HTTP 非 2xx、Token 头、fetch 抛错降级内核代理、代理对象 body、代理失败；- [x] `fetchTargetNotebooks` 成功映射/过滤 closed/401 分支/业务 code 透传；- [x] `transportDoc` 编排（happy path/开关关闭/未配置引导/导出失败/下载失败/上传失败/导入失败/非根路径创建+移动/路径已存在）；- [x] `transportDocs` 单篇复用/多篇根路径/多篇非根路径移动/单标题失败不阻断/空数组 | `docs/project-structure.md`：模块清单更新；`README.md`：无用户可见变化不刷新 | done |
| RF-003 | P0 | 401 Token 容错去重 | `src/services/transportService.ts`、`src/index.ts`、`src/components/SettingDialog.vue` | 将"清空 API Token"错误消息抽取为共享常量 + `isStaleTokenError(err)` 判定函数（放置于 `targetClient.ts` 或 `types/transport.ts` 邻近位置），三处判定统一替换；行为不变式：错误文案逐字节不变、三处触发条件不变 | 低-中 | - [ ] 消息常量与三处原字符串逐字节一致（快照断言）；- [ ] `isStaleTokenError` 对含该子串的错误返回 true、其他错误 false；- [ ] 回归：RF-002 的 `fetchTargetNotebooks` 401 分支测试仍通过 | `docs/project-structure.md`：新增符号说明 | pending |
| RF-004 | P1 | 入口编排去重 + 活动文档解析抽离 | `src/index.ts`、新增 `src/utils/activeDoc.ts` | ① `handleTransportDoc`/`handleTransportDocs` 合并为单一私有编排方法（参数：通知文案、执行闭包、成功文案构造器）；② `getActiveDocId` 及其 `extractRootId`/候选选择器移入 `src/utils/activeDoc.ts` 导出纯函数，插件类仅调用；行为不变式：菜单文案、消息时序、快捷键行为、DOM 选择器优先级完全不变 | 中 | - [x] `extractRootIdFromElement`（happy-dom）：protyle 对象 rootID/options.blockId/标题节点/背景图/内容节点/任意 data-doc-id/无标记/空元素；- [x] `resolveActiveDocIdFromDom`：激活窗口优先/空 protyle 不阻断/面包屑/全局 data-doc-id/空 DOM；- [x] `resolveActiveDocId`：上下文优先、缺失回退 DOM；- [x] 编排合并后：进度提示→成功提示（含位置）→进度节点清理；失败→错误提示且清理；未配置→引导弹设置且不执行；命令上下文→正确传送 | `docs/project-structure.md`：新增 `utils/activeDoc.ts`；`README.md`：无用户可见变化 | done |
| RF-005 | P1 | 设置面板笔记本同步去重 | `src/components/SettingDialog.vue` | `testAndFetchNotebooks` 中"同步匹配笔记本名称否则选中第一个"逻辑抽取为局部 `applyNotebookList(list)`，正常流与 401 重试流共用；顺带为 `getPlugin()` 增加空值防护注释级说明（不改行为）；行为不变式：状态文案、选中策略、自动保存时机不变 | 低 | - [x] 组件级验证：@vue/test-utils 挂载 + spy `fetchTargetNotebooks`（成功同步/未匹配选第一个/空列表/残留 Token 清除重试/普通失败保留 Token） | `docs/project-structure.md`：无结构性变化，仅备注 | done |
| RF-006 | P2 | 死代码清理（待用户确认范围） | `src/api.ts`、`src/App.vue`、`src/utils/index.ts`、`src/index.ts`（平台字段）、可选 `src/kernel.ts` | ① 删除全仓库零引用的 `api.ts`（546 行）/`App.vue`/`utils/index.ts`；② 删除 `index.ts` 中零读取的平台字段 `isBrowser/isLocal/isElectron/isInWindow/platform` 及 `@electron/remote` 探测（注意 `isMobile` 在 `main.ts` 中由 `getFrontend()` 独立计算，不受影响）；③ `kernel.ts` 为模板示例、与功能无关但涉及 `plugin.json#kernels` 与 vite lib entry，**默认保留不动**，除非用户明确批准删除 | 低（①②）/高（③ 仅在批准后执行） | - [x] 删除后 grep 无残留引用；- [x] `pnpm typecheck` 通过；- [x] `pnpm test`（69 passed）与 `pnpm build` + `verify:package` 通过 | `docs/project-structure.md`：文件清单删减；`README.md`：无用户可见变化 | done |

优先级说明：
- `P0`：价值和风险都最高，优先执行（测试基建是所有条目的前置；服务拆分与容错去重直接影响核心链路可维护性）
- `P1`：价值或风险中等，放在 `P0` 之后
- `P2`：低风险清理项，最后执行

状态说明：`pending` / `in_progress` / `done` / `blocked`

执行顺序依赖：RF-001 → RF-002 → RF-003 →（RF-004、RF-005 可并行）→ RF-006。

## 4. 执行日志

| ID | 开始日期 | 结束日期 | 验证命令 | 结果 | 已刷新文档 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| RF-001 | 2026-11-19 | 2026-11-19 | `pnpm test`（vitest run） | pass：11 tests passed（normalizePath/cleanBaseUrl/isMixedContent 基线） | `README.md`：待最终统一刷新 | 新增 vitest@5.1.1、happy-dom@21、@vue/test-utils@2.6 devDeps；`vitest.config.ts`（`@` 别名 + happy-dom + `siyuan` 桩别名）；`tests/mocks/siyuan.ts` 桩模块（siyuan 为纯类型包，vitest 无法解析入口）；test script：`test`/`test:watch` |
| RF-002 | 2026-11-19 | 2026-11-19 | `pnpm test`（38 passed）→ 重构 → `pnpm test`（38 passed）→ `pnpm typecheck` → `pnpm build` | pass：拆分前后测试结果一致；typecheck/build 通过 | `docs/project-structure.md`：新增 targetClient/discovery 模块映射 | 新增 `tests/services/transportService.orchestration.test.ts`（27 个重构前编排测试，先于拆分运行通过）；`targetClient.ts`（传输层 5 函数）、`discovery.ts`（探测 5 函数）为纯函数模块；`transportService.ts` 保留编排并导出 `TransportService` 兼容门面（静态调用方式零改动）；发现并修正计划外重复：discovery 不再复制 cleanBaseUrl，改为从 targetClient 导入。范围偏差：原计划的「探测模块测试」未纳入本条目（编排/传输层测试已覆盖核心链路），探测模块测试列为后续增强 |
| RF-003 | 2026-11-19 | 2026-11-19 | 新测试 RED 确认 → 实现 → `pnpm test`（43 passed）→ `pnpm typecheck` | pass：`STALE_TOKEN_HINT` 与历史文案逐字节一致；三处判定统一 | `docs/project-structure.md`：新增 `isStaleTokenError` 符号说明 | 新增 `tests/services/staleTokenError.test.ts`（5 用例）；`targetClient.ts` 导出 `STALE_TOKEN_HINT` + `isStaleTokenError`；`transportService.ts`/`SettingDialog.vue`/`index.ts` 三处 `.includes('清空 API Token')` 判定统一替换；用户可见错误文案逐字节未变（grep 复核） |
| RF-004 | 2026-11-19 | 2026-11-19 | 新测试（编排基线针对旧代码 6/6 通过；activeDoc RED）→ 实现 → `pnpm test`（64 passed）→ `pnpm typecheck` → `pnpm build` | pass：合并前后编排行为一致；DOM 解析行为一致 | `docs/project-structure.md`：新增 `utils/activeDoc.ts` | 新增 `tests/utils/activeDoc.test.ts`（13 用例：五种提取策略/选择器优先级/上下文优先）、`tests/index.transportFlow.test.ts`（6 用例：进度/成功/失败提示、进度节点清理、未配置引导、上下文传送）；vitest 配置扩展 @vitejs/plugin-vue（使 index.ts 与 .vue 可测）；`index.ts` 删除 ~80 行 `getActiveDocId`（抽至 `utils/activeDoc.ts`）、`handleTransportDoc/Docs` 重复编排合并为 `runTransportFlow` + `getInitialTargetLocation`（文案逐字节一致，成功文案在动作完成后求值以保持"最新配置"语义） |
| RF-005 | 2026-11-20 | 2026-11-20 | 组件基线测试针对旧代码 5/5 通过 → 重构 → `pnpm test`（69 passed）→ `pnpm typecheck` → `pnpm build` | pass：选中策略/状态文案/自动保存时机不变 | `docs/project-structure.md`：仅备注，无结构性变化 | 新增 `tests/components/SettingDialog.test.ts`（5 用例：@vue/test-utils 挂载 + spy `TransportService.fetchTargetNotebooks`，覆盖成功同步名称/未匹配默认选第一个/空列表/残留 Token 清除重试/普通失败保留 Token）；`testAndFetchNotebooks` 两处重复的"匹配同步或选第一个"分支抽取为 `applyNotebookList`。范围偏差：计划中的 `getPlugin()` 空值防护说明项维持现状（调用方已 try/catch，改动收益为零），仅在此备注 |
| RF-006 | 2026-11-20 | 2026-11-20 | grep 残留引用为零 → `pnpm test`（69 passed）→ `pnpm typecheck` → `pnpm build`（产物校验通过） | pass | `docs/project-structure.md`：文件清单删减 | 删除零引用文件：`src/api.ts`（546 行）、`src/App.vue`（13 行）、`src/utils/index.ts`（8 行）；删除 `index.ts` 中零读取平台字段 `isBrowser/isLocal/isElectron/isInWindow/platform` 与 `@electron/remote` 探测块（保留 `isMobile`——思源插件生态惯例字段，main.ts 的局部同名变量不受影响）；`kernel.ts` 按决策保留未动 |

## 5. 决策与确认

- 用户批准的条目：批准询问未收到明确答复（2026-11-19），按推荐方案继续执行：全部 RF-001~RF-006；RF-006 含删除 `api.ts`/`App.vue`/`utils/index.ts`，`kernel.ts` 保留。工作区重构前 git 干净，全部改动可经 `git diff` 审查与回退
- 延后的条目：RF-006 中 `kernel.ts` 删除默认不做（涉及构建入口与 `plugin.json#kernels`，需用户单独确认）
- 阻塞条目及原因：无

基线说明：重构前仓库工作区干净（git status clean），当前无任何测试可作基线，RF-001 负责先补齐纯函数基线测试。

## 6. 文档刷新

- `docs/project-structure.md`：✅ 已新建——完整模块清单与职责映射（传输层/探测/编排三模块分层、activeDoc 工具、测试矩阵、构建入口、设计约定）
- `README.md`：✅ 已刷新——新增 🛠️ Development 段落（dev/build/typecheck/test 命令）与测试/文档链接
- `README_zh_CN.md`：✅ 已同步——新增「🛠️ 本地开发」中文段落
- 最终同步检查：✅ 全部 6 个条目 `done`，本计划第 4 节执行日志与仓库真实状态一致

## 7. 下一步

1. ~~探测模块 `discovery.ts` 的专项测试~~ ✅ 已完成（`1b7e568`，28 用例）
2. ~~`SettingDialog.vue` 样式与模板拆分为子组件~~ ✅ 已完成（`65c01df`，拆出 DiscoveryStatusBar / InstanceList，877 → 661 行）
3. ~~`kernel.ts` 模板示例是否删除~~ ✅ 已决策并于状态机修复轮删除（见第 8 节）

> 第 7 节遗留项已全部闭环。

## 8. 隐式状态机修复轮（2026-11-20）

针对 [state-machine-analysis.md](./state-machine-analysis.md) 识别的 19 项隐式状态机问题（SM-01~SM-19）逐项修复，分步提交：

| 提交 | 范围 | 修复内容 | 跟踪项 |
| --- | --- | --- | --- |
| `c8b538d` | docs | 落盘分析报告与修复跟踪表 | — |
| `051eb39` | fix(transport) | SQL 字面量统一转义（新增 `utils/sql.ts#escapeSqlLiteral` 覆盖全部拼接点） | SM-01 |
| `1ba28d9` | fix(client) | 内核代理失败语义保留（status 0 → 连接性文案）+ signal 监听器用后移除 | SM-02/03 |
| `c743449` | fix(transport) | 导出包下载/上传补超时；直连上传 CORS 降级代理；超时中止不重发避免重复导入 | SM-04/05 |
| `e7314b1` | fix(transport) | **传送编排阶段状态机与幂等恢复**（模块级导入尝试记录 / 确定性拒绝 vs 结果未知分类 / 批量甄别）+ 批量部分失败如实报告 + 进度消息 messageId 化与 120s 安全兜底 | SM-06/07/15/16 |
| `f09d872` | fix(transport) | createDocWithMd 竞态兜底（失败重查降级），抽出 `queryTargetIdsByHPath` 复用 | SM-08 |
| `3e08d94` | fix(plugin) | savePluginConfig 先落盘后更新内存 + config.revision 同步仲裁 + 重探测切换显式提示 | SM-09/10/11 |
| `1902129` | fix(setting) | 设置面板 isUnmounted 卸载守卫 + 自动保存 300ms 防抖与卸载 flush + 笔记本未匹配保留原选择并提示 + onFound 选择收敛 | SM-12/13/14 |
| `0d6ba33` | fix(transport) | 移动结果轮询验证替代固定 sleep（用户决策：轮询验证方案） | SM-17 |
| `3787601` | fix(plugin) | activeDoc 置信来源标注 + 低置信度兜底命中先确认再传送（用户决策：兜底确认方案） | SM-18 |
| `d59e4e8` | chore(build) | 删除模板内核插件示例 `src/kernel.ts` + vite entry + `plugin.json#kernels`（用户批准） | RF-006 遗留决策 |
| 最终提交 | docs | 刷新本文档、project-structure.md、analysis 状态表 | 收尾 |

SM-19（传送取消入口）经用户评审维持现状：SM-04 修复后各网络阶段均有超时上限，最坏等待有界，取消机制的收益/复杂度比不高。

最终验证：`pnpm typecheck` ✓ / `pnpm test` **109 passed**（7 文件）✓ / `pnpm build` + `verify:package` 产物校验 ✓（package.zip 10 条目）。

## 9. 遗留项改进轮（2026-11-20）

关闭第 7 节全部遗留项：

| 提交 | 范围 | 内容 |
| --- | --- | --- |
| `1b7e568` | test(discovery) | 探测模块专项测试 28 用例：单实例探测与鉴权甄别、自身判定与端口归一化、系统 port.json 读取（window.require 桩模拟 Electron 环境）、梯级扫描编排（preferred 端口优先/自身排除/协议优先与 https 降级顺序/网段兜底扫描/发现后中止语义/外部域名不盲扫/signal 预先中止） |
| `65c01df` | refactor(setting) | SettingDialog 拆分：探测状态栏与多实例列表抽为 `components/setting/` 子组件（props 下行/事件上行，零行为变化），877 → 661 行，既有组件集成测试零改动通过 |

最终验证：`pnpm typecheck` ✓ / `pnpm test` **137 passed**（8 文件）✓ / `pnpm build` + `verify:package` ✓。
