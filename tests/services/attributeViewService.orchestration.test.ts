import type { TargetInstanceConfig } from '@/types/transport'
import { fetchSyncPost } from 'siyuan'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  applyAttributeViewOverwrites,
  AV_BACKUP_DIR,
  collectDocAttributeViewIds,
  detectAttributeViewConflicts,
} from '@/services/attributeViewService'

vi.mock('siyuan', () => ({
  fetchSyncPost: vi.fn(),
}))

const mockedKernelPost = vi.mocked(fetchSyncPost)

const SRC_AV_ID = '20240101120000-src0001'
const REL_AV_ID = '20240101120001-rel0002'
const TARGET_AV_ID = '20240102120000-tgt0003'
const TEMP_AV_ID = '20240103120000-tmp0004'
const DOC_ID = '20240103120001-doc0005'
const AV_BLOCK_ID = '20240103120002-blk0006'

function makeConfig(): TargetInstanceConfig {
  return {
    targetName: '目标实例',
    autoDetect: false,
    targetUrl: 'http://127.0.0.1:6806',
    apiToken: '',
    targetNotebookId: 'nb1',
    targetNotebookName: '笔记本',
    targetPath: '/',
    autoReloadTree: true,
    remoteNotify: true,
  }
}

function makeAvJson(id: string, name: string, rows = 1, relAvId?: string): string {
  const keyValues: any[] = [
    {
      key: {
        id: 'k1',
        name: '标题',
        type: 'block',
      },
      values: Array.from({ length: rows }, (_, i) => ({ id: `v${i}` })),
    },
  ]
  if (relAvId) {
    keyValues.push({
      key: {
        id: 'k2',
        name: '关联',
        type: 'relation',
        relation: { avID: relAvId },
      },
      values: [],
    })
  }
  return JSON.stringify({
    spec: 1,
    id,
    name,
    keyValues,
    views: [{
      id: 'vw1',
      name: '表格',
      type: 'table',
    }],
  })
}

describe('attributeViewService orchestration', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('recursively collects direct and relation AVs from source doc', async () => {
    mockedKernelPost.mockImplementation(async (url: string, data: any) => {
      if (url === '/api/query/sql' && data.stmt.includes("type = 'av'")) {
        return {
          code: 0,
          msg: '',
          data: [{ id: AV_BLOCK_ID }],
        }
      }
      if (url === '/api/block/getBlockKramdown') {
        return {
          code: 0,
          msg: '',
          data: { kramdown: `<div data-type="NodeAttributeView" data-av-id="${SRC_AV_ID}"></div>` },
        }
      }
      if (url === '/api/query/sql' && data.stmt.includes("name = 'custom-avs'")) {
        return {
          code: 0,
          msg: '',
          data: [],
        }
      }
      return {
        code: 0,
        msg: '',
        data: [],
      }
    })

    vi.stubGlobal('fetch', vi.fn(async (_url: any, init: any) => {
      const body = JSON.parse(init.body)
      if (body.path === `/data/storage/av/${SRC_AV_ID}.json`) {
        return {
          ok: true,
          status: 200,
          text: async () => makeAvJson(SRC_AV_ID, '主库', 2, REL_AV_ID),
        }
      }
      if (body.path === `/data/storage/av/${REL_AV_ID}.json`) {
        return {
          ok: true,
          status: 200,
          text: async () => makeAvJson(REL_AV_ID, '关联库', 1),
        }
      }
      return {
        ok: false,
        status: 404,
        text: async () => '',
      }
    }))

    const collected = await collectDocAttributeViewIds([DOC_ID])
    expect(collected.directAvIds).toEqual([SRC_AV_ID])
    expect(collected.allAvIds).toEqual([SRC_AV_ID, REL_AV_ID])
    expect(collected.summaryMap.get(SRC_AV_ID)?.name).toBe('主库')
    expect(collected.summaryMap.get(REL_AV_ID)?.name).toBe('关联库')
  })

  it('detects name-matched conflicts from target instance', async () => {
    const collected = {
      directAvIds: [SRC_AV_ID],
      allAvIds: [SRC_AV_ID],
      rawJsonMap: new Map([[SRC_AV_ID, makeAvJson(SRC_AV_ID, '阅读清单', 3)]]),
      summaryMap: new Map([
        [SRC_AV_ID, {
          id: SRC_AV_ID,
          name: '阅读清单',
          fields: [{
            id: 'k1',
            name: '标题',
            type: 'block',
          }],
          views: [{
            id: 'vw1',
            name: '表格',
            type: 'table',
          }],
          rowCount: 3,
          relationAvIds: [],
        }],
      ]),
      encryptedRestricted: false,
    }

    vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
      if (String(url).includes('/api/av/searchAttributeView')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            data: {
              results: [
                {
                  avID: TARGET_AV_ID,
                  avName: '阅读清单',
                  blockID: 'b1',
                  hPath: '/阅读',
                },
                {
                  avID: TARGET_AV_ID,
                  avName: '阅读清单',
                  blockID: 'b2',
                  hPath: '/镜像',
                },
              ],
            },
          }),
        }
      }
      if (String(url).includes('/api/file/getFile')) {
        const body = JSON.parse(init.body)
        if (body.path === `/data/storage/av/${TARGET_AV_ID}.json`) {
          return {
            ok: true,
            status: 200,
            text: async () => makeAvJson(TARGET_AV_ID, '阅读清单', 1),
          }
        }
      }
      return {
        ok: false,
        status: 404,
        text: async () => '',
        json: async () => ({ code: -1 }),
      }
    }))

    const conflicts = await detectAttributeViewConflicts(collected, makeConfig())
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].candidates[0].matchReason).toBe('name')
    expect(conflicts[0].candidates[0].target.refBlockCount).toBe(2)
    expect(conflicts[0].candidates[0].diff.rowCountDelta).toBe(2)
  })

  it('backs up target AV before overwriting, rebinds doc refs, reloads, and cleans up temp AV', async () => {
    const putCalls: Array<{ path: string, content: string }> = []
    const apiCalls: Array<{ url: string, body: any }> = []

    const collected = {
      directAvIds: [SRC_AV_ID],
      allAvIds: [SRC_AV_ID],
      rawJsonMap: new Map([[SRC_AV_ID, makeAvJson(SRC_AV_ID, '阅读清单', 3)]]),
      summaryMap: new Map([
        [SRC_AV_ID, {
          id: SRC_AV_ID,
          name: '阅读清单',
          fields: [{
            id: 'k1',
            name: '标题',
            type: 'block',
          }],
          views: [{
            id: 'vw1',
            name: '表格',
            type: 'table',
          }],
          rowCount: 3,
          relationAvIds: [],
        }],
      ]),
      encryptedRestricted: false,
    }

    vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
      const urlStr = String(url)
      if (urlStr.includes('/api/file/putFile')) {
        const fd = init.body as FormData
        const file = fd.get('file') as Blob
        putCalls.push({
          path: String(fd.get('path')),
          content: await file.text(),
        })
        return {
          ok: true,
          status: 200,
          json: async () => ({ code: 0 }),
        }
      }
      if (urlStr.includes('/api/file/getFile')) {
        const body = JSON.parse(init.body)
        if (body.path === `/data/storage/av/${TEMP_AV_ID}.json`) {
          return {
            ok: true,
            status: 200,
            text: async () => makeAvJson(TEMP_AV_ID, '阅读清单', 3),
          }
        }
        if (body.path === `/data/storage/av/${TARGET_AV_ID}.json`) {
          return {
            ok: true,
            status: 200,
            text: async () => makeAvJson(TARGET_AV_ID, '阅读清单', 1),
          }
        }
      }
      const body = init?.body ? JSON.parse(init.body) : null
      apiCalls.push({
        url: urlStr,
        body,
      })
      if (urlStr.includes('/api/query/sql') && body.stmt.includes("type = 'av'")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            data: [{ id: AV_BLOCK_ID }],
          }),
        }
      }
      if (urlStr.includes('/api/block/getBlockKramdown')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            data: { kramdown: `<div data-type="NodeAttributeView" data-av-id="${TEMP_AV_ID}"></div>` },
          }),
        }
      }
      if (urlStr.includes('/api/query/sql') && body.stmt.includes("name = 'custom-avs'")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            data: [{
              block_id: DOC_ID,
              value: TEMP_AV_ID,
            }],
          }),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 0 }),
      }
    }))

    const result = await applyAttributeViewOverwrites(
      [DOC_ID],
      collected,
      {
        [SRC_AV_ID]: {
          action: 'overwrite',
          targetAvId: TARGET_AV_ID,
        },
      },
      makeConfig(),
    )

    expect(result.overwrittenCount).toBe(1)
    expect(result.warnings).toEqual([])
    expect(result.backupPaths).toHaveLength(1)
    expect(result.backupPaths[0]).toContain(`${AV_BACKUP_DIR}/${TARGET_AV_ID}_`)

    // 先备份再覆盖
    expect(putCalls).toHaveLength(2)
    expect(putCalls[0].path).toBe(result.backupPaths[0])
    expect(JSON.parse(putCalls[0].content).id).toBe(TARGET_AV_ID)
    expect(putCalls[1].path).toBe(`/data/storage/av/${TARGET_AV_ID}.json`)
    expect(JSON.parse(putCalls[1].content).id).toBe(TARGET_AV_ID)
    expect(JSON.parse(putCalls[1].content).keyValues[0].values).toHaveLength(3)

    // 更新了块 kramdown、custom-avs，刷新缓存并清理临时副本
    expect(apiCalls.some((c) => c.url.includes('/api/block/updateBlock') && c.body.data.includes(TARGET_AV_ID))).toBe(true)
    expect(apiCalls.some((c) => c.url.includes('/api/attr/setBlockAttrs') && c.body.attrs['custom-avs'] === TARGET_AV_ID)).toBe(true)
    expect(apiCalls.some((c) => c.url.includes('/api/ui/reloadAttributeView') && c.body.id === TARGET_AV_ID)).toBe(true)
    expect(apiCalls.some((c) => c.url.includes('/api/av/removeUnusedAttributeView') && c.body.id === TEMP_AV_ID)).toBe(true)
  })

  it('aborts overwrite and preserves temp copy when backup fails', async () => {
    const putCalls: string[] = []
    const removeCalls: string[] = []

    const collected = {
      directAvIds: [SRC_AV_ID],
      allAvIds: [SRC_AV_ID],
      rawJsonMap: new Map([[SRC_AV_ID, makeAvJson(SRC_AV_ID, '阅读清单', 3)]]),
      summaryMap: new Map([
        [SRC_AV_ID, {
          id: SRC_AV_ID,
          name: '阅读清单',
          fields: [{
            id: 'k1',
            name: '标题',
            type: 'block',
          }],
          views: [{
            id: 'vw1',
            name: '表格',
            type: 'table',
          }],
          rowCount: 3,
          relationAvIds: [],
        }],
      ]),
      encryptedRestricted: false,
    }

    vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
      const urlStr = String(url)
      if (urlStr.includes('/api/file/putFile')) {
        const fd = init.body as FormData
        const path = String(fd.get('path'))
        putCalls.push(path)
        return {
          ok: false,
          status: 500,
          json: async () => ({
            code: -1,
            msg: 'disk full',
          }),
        }
      }
      if (urlStr.includes('/api/av/removeUnusedAttributeView')) {
        removeCalls.push(urlStr)
      }
      if (urlStr.includes('/api/file/getFile')) {
        const body = JSON.parse(init.body)
        if (body.path === `/data/storage/av/${TEMP_AV_ID}.json`) {
          return {
            ok: true,
            status: 200,
            text: async () => makeAvJson(TEMP_AV_ID, '阅读清单', 3),
          }
        }
        if (body.path === `/data/storage/av/${TARGET_AV_ID}.json`) {
          return {
            ok: true,
            status: 200,
            text: async () => makeAvJson(TARGET_AV_ID, '阅读清单', 1),
          }
        }
      }
      const body = init?.body ? JSON.parse(init.body) : null
      if (urlStr.includes('/api/query/sql') && body.stmt.includes("type = 'av'")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            data: [{ id: AV_BLOCK_ID }],
          }),
        }
      }
      if (urlStr.includes('/api/block/getBlockKramdown')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            data: { kramdown: `<div data-type="NodeAttributeView" data-av-id="${TEMP_AV_ID}"></div>` },
          }),
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 0 }),
      }
    }))

    const result = await applyAttributeViewOverwrites(
      [DOC_ID],
      collected,
      {
        [SRC_AV_ID]: {
          action: 'overwrite',
          targetAvId: TARGET_AV_ID,
        },
      },
      makeConfig(),
    )

    expect(result.overwrittenCount).toBe(0)
    expect(result.backupPaths).toEqual([])
    expect(result.warnings[0]).toContain('备份失败')
    // 只尝试过写备份，未执行覆盖写入，也未删除临时副本
    expect(putCalls).toHaveLength(1)
    expect(putCalls[0]).toContain(AV_BACKUP_DIR)
    expect(removeCalls).toEqual([])
  })
})
