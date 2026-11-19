/**
 * 测试环境下的 `siyuan` 宿主模块桩。
 * 真实模块由思源内核在插件运行时提供（纯类型包，无运行时 JS），
 * vitest 无法解析其入口，故通过 vitest.config.ts 别名指向本文件。
 * 具体行为在各测试文件中用 `vi.mock('siyuan', factory)` 覆盖。
 */
export async function fetchSyncPost(_url: string, _data?: any): Promise<any> {
  return {
    code: 0,
    data: null,
    msg: '',
  }
}
