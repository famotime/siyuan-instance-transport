# 隐式状态机分析报告

> 生成日期：2026-11-20
>
> 本文档记录对「传送门（siyuan-instance-transport）」插件的隐式状态机全面分析：状态机清单、隐藏问题、修复建议与跟踪状态。所有涉及思源内核行为的结论均已在 siyuan-note 源码中核实（见附录）。

## 1. 隐式状态机清单

本项目的状态全部由**步骤注释序号、布尔变量矩阵、try/catch 嵌套和时序约定**承载，没有显式建模。

| # | 状态机 | 位置 | 承载方式 | 隐含状态 |
|---|--------|------|----------|----------|
| SM-1 | 传送编排流水线 | `src/services/transportService.ts`（`transportDoc`/`transportDocs`） | 注释 `// 0.`~`// 5.` 步骤序号 | 路径就绪→快照完成→已导出→已下载→**已导入**→已定位→已移动→已通知 |
| SM-2 | 自动重探测重试 | `src/index.ts`（`executeWithAutoRedetect`） | try/catch 嵌套 | 首试→失败→探测中→已切换目标→重试一次 |
| SM-3 | 进度消息生命周期 | `src/index.ts`（`runTransportFlow`） | `notifyId` + DOM query | 进度显示(-1 永久)→终态消息→DOM 移除 |
| SM-4 | 设置面板会话 | `src/components/SettingDialog.vue` | 5 个独立布尔（`isInitialized`/`isExternalUpdating`/`discovering`/`testing`/`hasTriggeredDiscovery`）≈32 种组合 | 输入中/探测中/测试中/外部同步中 |
| SM-5 | 弹窗卸载竞态 | `src/components/SettingDialog.vue` | 仅 abort，无"已卸载"状态 | 卸载前/卸载后（续体无感知） |
| SM-6 | postToTarget 降级链 | `src/services/targetClient.ts` | try/catch | mixed-content 判定→直连→(异常)→内核代理 |
| SM-7 | 实例探测梯级 | `src/services/discovery.ts` | `signal?.aborted` 散点检查 | 本机端口扫描→LAN 分批扫描 |
| SM-8 | 导入轮询 | `src/services/transportService.ts`（`pollImportedDocNode`） | while 循环 + excludeIds | 轮询中→命中\|超时 |
| SM-9 | 目标路径确保 | `src/services/transportService.ts`（`ensureTargetPathExists`） | 逐级 for 循环 check→create | 每级：不存在→创建→下一级 |
| SM-10 | 配置双源（内存↔磁盘） | `src/index.ts`（`loadPluginConfig`/`savePluginConfig`） | `onDataChanged` 无条件重载 | 内存权威↔磁盘权威 |
| SM-11 | 设置弹窗单例 | `src/main.ts` | 模块级可变变量 | 无弹窗→弹窗A→销毁→弹窗B |
| SM-12 | 活动文档解析链 | `src/utils/activeDoc.ts` | 选择器优先级数组 | context→6 级选择器逐级放宽→面包屑→全局兜底 |

## 2. 隐藏问题

### P0：重试不幂等 → 目标库重复文档 + 永久孤儿

由 SM-1、SM-2、SM-8 相互作用产生：

1. `transportDoc` 的 `importSY` 在目标端**成功导入**后，若后续 poll 超时（6s）或 move 失败，异常抛出；
2. `executeWithAutoRedetect` 整体重跑 `action()`——从导出重新开始；
3. 重试时 `fetchTargetDocIdsByTitle` **重新获取快照**，第一次的孤儿文档被当作"已存在"排除，永远留在笔记本根目录；
4. 最终结果：目标库出现**两篇同名文档**——一篇孤儿在根目录，一篇被正确移动。用户毫无感知。

内核核实：`importSY` 每次生成新节点 ID，快照-排除机制无法识别"上次已导入"这一事实。

### P1：配置被意外改写（三个独立来源）

- **① 弹窗卸载后续体继续写配置**（SM-5）：`onBeforeUnmount` 只 abort 了探测信号，但 `triggerDiscovery` 的 await 返回部分结果后续体照常执行：改写 `form.targetUrl` → `testAndFetchNotebooks()`（网络请求）→ `applyNotebookList` → `emitAutoSave` → **弹窗已关闭，配置仍被写盘**。
- **② 测试连接静默切换目标笔记本**：`applyNotebookList` 在原笔记本不在新列表时自动切到 `list[0]` 并自动保存。用户只是点了"测试连接"。
- **③ 重探测静默切换目标笔记本**：`redetectAndUpdateTarget` 在候选实例中原笔记本不存在时直接落 `notebooks[0]` 并持久化，且重探测可能把目标整个换到另一台实例。

### P1：逐键自动保存污染运行时配置（SM-4）

deep watch 对每次击键触发 `emitAutoSave → savePluginConfig → this.config = {...newConfig}`：

- URL 打到一半时，`this.config.targetUrl` 就是半截 URL——此刻按传送快捷键，编排层拿到坏地址；
- 每个字符一次 `saveData` 磁盘写；
- 无 debounce、无"关闭时提交"语义。

### P1：上传链路无超时、无 CORS 降级

- `transportDoc` 的 `fetch(zipUrl)` 与 `uploadSYToTarget` 直连 fetch **都没有 AbortController 超时**（对比 `postToTarget` 有）。目标挂起时 `-1` 永久进度消息永不清理。
- 直连上传遇 CORS 时直接失败，而 `postToTarget` 有代理降级。`auto-redetect` 用 `postToTarget` 测试连接（代理兜底 → 判定"实例健康"）→ 重试 → 上传再次失败——重探测判定与真实故障原因脱节。

### P1：SQL 拼接未转义

`fetchTargetDocIdsByTitle` 转义了 title，但 `ensureTargetPathExists` 兜底 SQL 的 `hpath`、`pollImportedDocNode` 的 `notebookId`、`getDocTitle` 的 `docId` 等均未转义直接拼入 SQL。`targetPath` 是用户自由输入，含 `'` 的路径直接产生错误查询乃至注入到目标实例。

### P2：一批次要问题

- **代理失败信息坍缩**：内核 forwardProxy 连接失败返回 `code!==0` + msg，插件丢弃后返回 `{status: 0}` → 上层抛 "HTTP 状态码异常: 0"，且 `fetchTargetNotebooks` 的 TypeError 友好文案分支永远无法命中代理路径。
- **TOCTOU**（SM-9）：check→create 非原子；内核 `createDocWithMd` 对已存在路径直接报错（`validateCreateDoc` → `box.Exist`），并发传送同一路径以"创建失败"告终。
- **100ms/150ms sleep**：对内核索引事务的时序赌注。
- **AbortSignal 监听器堆积**：LAN 扫描一轮 ≈2000+ 次调用全部往同一个 signal 挂 `{once:true}` 监听器，未 abort 前持续累积。
- **showMessage DOM 依赖**（SM-3）：依赖思源内部 `[data-id]` 结构，失效即泄漏永久消息。
- **批量传送静默部分失败**：某标题 poll 超时仅 `console.warn`，该文档留在根目录，成功提示却声称全部送达。
- **activeDoc 兜底选择器可能传错文档**（SM-12）：焦点不明确时放宽到全局 `.protyle`。
- **配置双源无版本仲裁**（SM-10）：跨设备 sync 广播会无条件用磁盘覆盖内存 config——重探测刚保存的新地址可能被旧同步回退。
- **postToTarget 非幂等双重发送风险**：直连超时后代理重发（当前用于幂等读/通知 API，潜在契约风险）。

## 3. 修复建议（方案设计）

1. **编排层引入显式阶段状态机**：以 `imported` 为分水岭；导入成功后的一切失败走恢复路径（重新定位 + 移动），而非整体重跑。用模块级导入尝试记录（key = 目标地址|笔记本|源文档 ID，含 phase 与 excludeIds 快照）支撑跨重试幂等；上传失败区分"确定性拒绝"（服务端已响应/代理不可达，重试可全新开始）与"结果未知"（超时/网络中断，重试先短暂轮询甄别）。批量路径同构：importSY 为原子操作（全部导入或全部未导入），恢复时并行甄别任一标题即可判定。
2. **重试语义收敛**：重探测切换目标实例/笔记本时明确提示；savePluginConfig 先落盘成功再更新内存。
3. **设置面板治理**：增加 `isUnmounted` 标志阻断卸载后续体；自动保存 debounce（300ms）+ 卸载前 flush + 外部更新取消挂起保存；`applyNotebookList` 未匹配时保留原选中并提示（仅原选中为空时自动选第一个）；onFound 自动选中仅当 `!form.targetUrl`。
4. **传输层失败语义显式化**：`fetchTargetNotebooks` 对 status 0 映射"无法连接"文案；直连上传补 AbortController 超时 + TypeError 降级 `uploadSYViaProxy`；zip 下载补超时；signal 监听器用后移除。
5. **SQL 转义**：统一 `escapeSqlLiteral()` 覆盖 title/hpath/notebookId/docId 全部拼入点。
6. **配置版本仲裁**：config 增加 `revision`（保存时间戳），`onDataChanged` 仅接受磁盘 revision ≥ 内存 revision（无 revision 视为手动编辑，总是接受），防止旧同步回退新配置。
7. **进度消息治理**：改用 `showMessage` 的 `messageId` 参数原地更新 + `hideMessage(id)` 关闭（已核实内核支持），彻底移除 DOM 依赖；加 120s 安全超时兜底；批量传送复用同一 messageId 更新进度文案。
8. **TOCTOU 收敛**：`createDocWithMd` 失败时重查 `getIDsByHPath`，命中视为已存在（语言无关，不依赖错误文案匹配）。
9. **批量如实报告**：移动失败的标题计入警告（进度消息 + console），全部定位失败且目标非根时抛错。

## 4. 状态跟踪表

> 修复轮完成于 2026-11-20，验证命令：`pnpm typecheck` ✓ / `pnpm test`（109 passed）✓ / `pnpm build`（含产物校验）✓
>
> SM-17~SM-19 与 kernel.ts 去留已于 2026-11-20 经用户逐项决策：SM-17 采用轮询验证方案、SM-18 采用兜底确认方案、SM-19 维持现状、kernel.ts 批准删除。

| ID | 问题 | 优先级 | 修复提交 | 状态 |
| --- | --- | --- | --- | --- |
| SM-01 | SQL 参数（hpath/notebookId/docId）未统一转义 | P1 | `051eb39` | 已修复（新增 `src/utils/sql.ts#escapeSqlLiteral` 覆盖全部拼接点） |
| SM-02 | 代理失败坍缩 status 0，`fetchTargetNotebooks` 文案误导 | P2 | `1ba28d9` | 已修复（status 0 映射连接性文案） |
| SM-03 | postToTarget 对外部 signal 的监听器堆积 | P2 | `1ba28d9` | 已修复（finally 中移除监听） |
| SM-04 | zip 下载与直连上传无超时 → 进度消息永久滞留 | P1 | `c743449` | 已修复（下载 120s / 上传 60s AbortController） |
| SM-05 | 直连上传无 CORS 降级 → 自动重探测判定脱节空转 | P1 | `c743449` | 已修复（TypeError 降级内核代理；超时中止不降级避免重复导入） |
| SM-06 | 重试不幂等：poll/move 阶段失败后重跑产生重复导入与孤儿 | P0 | `e7314b1` | 已修复（阶段状态机 + 模块级导入尝试记录 + 确定性拒绝/结果未知分类） |
| SM-07 | 批量传送部分失败静默（仅 console.warn） | P2 | `e7314b1` | 已修复（进度回调如实报告；全部定位失败且目标非根时抛错） |
| SM-08 | createDocWithMd TOCTOU：并发创建同路径直接失败 | P2 | `f09d872` | 已修复（创建失败重查 getIDsByHPath 降级，命中视为并发方已创建） |
| SM-09 | 重探测静默切换目标实例/笔记本无提示 | P1 | `3e08d94` | 已修复（切换来源与笔记本降级均显式提示） |
| SM-10 | savePluginConfig 先改内存后落盘，失败即分叉 | P1 | `3e08d94` | 已修复（先 saveData 后更新内存，失败保持原状） |
| SM-11 | 配置双源无版本仲裁，旧同步可回退新配置 | P2 | `3e08d94` | 已修复（config.revision 时间戳仲裁） |
| SM-12 | 设置弹窗卸载后探测续体仍写配置 | P1 | `1902129` | 已修复（isUnmounted 标志在每个 await 后检查） |
| SM-13 | 逐键自动保存污染运行时配置（无 debounce） | P1 | `1902129` | 已修复（300ms 防抖 + 卸载 flush + 外部回写取消挂起保存） |
| SM-14 | 测试连接静默切换目标笔记本并自动保存 | P1 | `1902129` | 已修复（保留原选择并提示，仅原选中为空时自动选第一个） |
| SM-15 | 进度消息依赖 showMessage 内部 DOM 结构 | P2 | `e7314b1` | 已修复（稳定 messageId 原地更新 + hideMessage 关闭 + 120s 安全兜底） |
| SM-16 | 批量传送无进度反馈（串行 poll 最坏数十秒） | P2 | `e7314b1` | 已修复（TransportOptions.onProgress + 编译层 messageId 原地更新） |
| SM-17 | 100ms/150ms 定时缓冲赌注内核索引事务 | P2 | `0d6ba33` | 已修复（用户决策：moveDocsByID 后改为 `pollMovedDocHPath` 轮询验证直至 hpath 反映目标路径（上限 2s）；创建后 100ms 按决策保留） |
| SM-18 | activeDoc 低优先级兜底可能传送错误文档 | P2 | `3787601` | 已修复（用户决策：新增 `resolveActiveDocIdDetailed` 置信来源标注，兜底命中时弹出确认框展示文档标题，确认后才传送） |
| SM-19 | 传送流程无取消入口 | P2 | — | 已评审维持现状（用户决策：SM-04 修复后各阶段均有超时上限，最坏等待有界；取消机制收益/复杂度比不高） |

> SM-19 经用户评审后维持现状；此前暂缓的 SM-17/SM-18 已按用户决策实施。

## 5. 内核行为核实记录（siyuan-note 源码）

| 结论 | 位置 |
| --- | --- |
| `createDocWithMd` 对已存在路径直接报错（非幂等） | `kernel/model/file.go` `validateCreateDoc` → `box.Exist(p)` 返回错误 |
| `saveData`（`putFile`）广播 `PushPluginStorageDataChanged` 时排除发起窗口（自身不触发 `onDataChanged`） | `kernel/api/file.go:659,780` → `kernel/model/push_reload.go`（excludeApp） |
| 跨设备 sync 场景广播 `DataChangeReasonSync` 给所有窗口 | `kernel/model/repository.go:2866` |
| `forwardProxy` 成功时保留目标响应码于 `data.status`；连接失败返回 `code!==0` + msg | `kernel/api/network.go:264,440` |
| `showMessage` 相同 `messageId` 原地复用更新消息元素；`hideMessage(id)` 为插件 API 正式导出 | `app/src/dialog/message.ts`、`app/src/plugin/API.ts:414`、`node_modules/siyuan/siyuan.d.ts:574` |
| 插件覆写 `onDataChanged` 后框架不再自动重载插件数据，改为调用覆写实现（reason 透传） | `app/src/plugin/loader.ts:108`、`app/src/plugin/lifecycle.ts:463-480` |
