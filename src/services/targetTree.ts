/**
 * 目标思源实例笔记本、文件树路径、节点轮询与联动通知服务
 *
 * 自 `transportService.ts` 拆分，使传送编排层专注导出/上传/幂等状态机，
 * 涉及目标端 API 调用统一经由 `targetClient.ts#postToTarget`。
 */
import type {
  TargetInstanceConfig,
  TargetNotebook,
  TargetPathInfo,
} from '@/types/transport'
import {
  cleanBaseUrl,
  createHeaders,
  isStaleTokenError,
  postToTarget,
} from '@/services/targetClient'
import { escapeSqlLiteral } from '@/utils/sql'

/**
 * 测试与目标实例的连接，并获取其已打开的笔记本列表
 */
export async function fetchTargetNotebooks(
  baseUrl: string,
  token?: string,
): Promise<TargetNotebook[]> {
  const cleanUrl = cleanBaseUrl(baseUrl)
  if (!cleanUrl) {
    throw new Error('目标实例服务地址不能为空')
  }

  try {
    const res = await postToTarget(
      cleanUrl,
      '/api/notebook/lsNotebooks',
      {},
      createHeaders(token),
      8000,
    )

    if (!res.ok) {
      if (res.status === 401) {
        // 若为本机实例且携带了 Token 报错 401，尝试检测不带 Token 是否可直接访问
        if (token && (cleanUrl.includes('127.0.0.1') || cleanUrl.includes('localhost'))) {
          try {
            const retryWithoutToken = await postToTarget(cleanUrl, '/api/notebook/lsNotebooks', {}, {}, 3000)
            if (retryWithoutToken.ok && retryWithoutToken.data?.code === 0) {
              throw new Error('目标实例未开启鉴权（或无需 Token），当前填写的 API Token 不匹配导致 401。请清空 API Token 后重试')
            }
          } catch (retryErr: any) {
            if (isStaleTokenError(retryErr)) {
              throw retryErr
            }
          }
        }
        throw new Error('API Token 鉴权失败 (HTTP 401)。请检查目标实例的 API Token 是否正确，或尝试清空 Token')
      }
      if (res.status === 0) {
        // status 0 表示请求未到达目标端（内核代理连接失败/本地中止），
        // 而非目标端返回了异常状态码，给出与直连失败一致的连接性文案
        throw new Error(`无法连接至目标实例 (${cleanUrl})，请确认目标实例已启动且端口正确`)
      }
      throw new Error(`HTTP 状态码异常: ${res.status}`)
    }

    const json = res.data
    if (!json || json.code !== 0) {
      throw new Error(json?.msg || '获取笔记本列表失败，请检查 API Token 是否正确')
    }

    const notebooks: any[] = json.data?.notebooks || []
    // 过滤未关闭的笔记本并映射返回
    return notebooks
      .filter((nb: any) => !nb.closed)
      .map((nb: any) => ({
        id: nb.id,
        name: nb.name,
        icon: nb.icon,
        closed: !!nb.closed,
      }))
  } catch (err: any) {
    if (err.name === 'TypeError' && err.message.includes('fetch')) {
      throw new Error(`无法连接至目标实例 (${cleanUrl})，请确认目标实例已启动且端口正确`)
    }
    throw err
  }
}

/**
 * 规范化保存路径格式，例如 "接收目录" -> "/接收目录", "/A/B/" -> "/A/B"
 */
export function normalizePath(pathStr?: string): string {
  if (!pathStr) return '/'
  let clean = pathStr.trim().replace(/\\/g, '/')
  if (!clean.startsWith('/')) {
    clean = `/${clean}`
  }
  clean = clean.replace(/\/+/g, '/')
  if (clean.length > 1 && clean.endsWith('/')) {
    clean = clean.slice(0, -1)
  }
  return clean
}

/**
 * 查询目标实例中指定 hpath 的文档节点 ID 集合
 * 节点不存在或接口不可用时返回 null（与"空数组=接口正常但不存在"区分开）
 */
async function queryTargetIdsByHPath(
  baseUrl: string,
  token: string | undefined,
  notebookId: string,
  path: string,
): Promise<string[] | null> {
  try {
    const res = await postToTarget(
      baseUrl,
      '/api/filetree/getIDsByHPath',
      {
        notebook: notebookId,
        path,
      },
      createHeaders(token),
    )
    if (res.ok) {
      const json = res.data
      if (json && json.code === 0 && Array.isArray(json.data) && json.data.length > 0) {
        return json.data as string[]
      }
    }
  } catch {
    // 接口异常按不存在处理，由后续创建/兜底逻辑收敛
  }
  return null
}

/**
 * 检查并在目标实例中自动按层级创建不存在的文档节点
 * 返回目标路径节点在目标实例中的 ID（若为根目录则返回 notebookId）
 */
export async function ensureTargetPathExists(
  baseUrl: string,
  token: string | undefined,
  notebookId: string,
  targetPath: string,
): Promise<TargetPathInfo> {
  const normalized = normalizePath(targetPath)
  if (normalized === '/') {
    return {
      hpath: '/',
      targetID: notebookId,
      importToPath: '/',
    }
  }

  const parts = normalized.split('/').filter(Boolean)
  let currentPath = ''

  for (const part of parts) {
    currentPath += `/${part}`

    // 1. 检查目标路径在目标实例中是否存在
    const existingIds = await queryTargetIdsByHPath(baseUrl, token, notebookId, currentPath)
    const exists = existingIds !== null

    // 2. 若不存在，在目标实例中创建该层级 Markdown 文档节点
    if (!exists) {
      const createRes = await postToTarget(
        baseUrl,
        '/api/filetree/createDocWithMd',
        {
          notebook: notebookId,
          path: currentPath,
          markdown: '',
        },
        createHeaders(token),
      )

      const createdOk = createRes.ok && createRes.data?.code === 0 && !!createRes.data?.data
      if (createdOk && currentPath === normalized) {
        // 稍作缓冲，确保目标实例内核完成新建文档的底层事务
        await new Promise((resolve) => setTimeout(resolve, 100))
        return {
          hpath: normalized,
          targetID: createRes.data.data,
          importToPath: '/',
        }
      }

      if (!createdOk) {
        // status 0 表示请求未到达目标端（连接被拒/超时/代理不可达），
        // 直接报连接性错误，避免误导为“创建层次化文档失败: HTTP 0”
        if (!createRes.ok && createRes.status === 0) {
          throw new Error(`无法连接至目标实例 (${cleanBaseUrl(baseUrl)})，请确认目标实例已启动且端口正确`)
        }
        // 并发创建竞态（TOCTOU）兜底：内核 createDocWithMd 对已存在路径直接报错
        // （检查与创建非原子，另一传送流程可能已抢建该层级）。创建失败时重查一次，
        // 命中则视为已被并发方创建，继续后续层级；仍未命中才按失败抛出
        const recheckedIds = await queryTargetIdsByHPath(baseUrl, token, notebookId, currentPath)
        if (recheckedIds === null) {
          const reason = createRes.ok
            ? `${createRes.data?.msg || '未知错误'}`
            : `HTTP ${createRes.status}`
          throw new Error(`在目标实例创建层次化文档 [${currentPath}] 失败: ${reason}`)
        }
      }
    }
  }

  // 思源内核 importSY 仅接受根路径 '/' 作为导入目标，非根路径会导致 not found block by path
  const importToPath = '/'

  // 3. 目标路径节点已确保存在，优先使用 getIDsByHPath 获取目标节点 ID
  const finalIds = await queryTargetIdsByHPath(baseUrl, token, notebookId, normalized)
  if (finalIds) {
    return {
      hpath: normalized,
      targetID: finalIds[0],
      importToPath,
    }
  }

  // 兜底查 SQL 获取目标节点 ID（思源 SQLite 的笔记本字段名为 box）
  const sqlRes = await postToTarget(
    baseUrl,
    '/api/query/sql',
    {
      stmt: `SELECT id FROM blocks WHERE type='d' AND box='${escapeSqlLiteral(notebookId)}' AND hpath='${escapeSqlLiteral(normalized)}' LIMIT 1`,
    },
    createHeaders(token),
  )

  if (sqlRes.ok) {
    const sqlJson = sqlRes.data
    if (sqlJson && sqlJson.code === 0 && Array.isArray(sqlJson.data) && sqlJson.data.length > 0) {
      return {
        hpath: normalized,
        targetID: sqlJson.data[0].id,
        importToPath,
      }
    }
  }

  return {
    hpath: normalized,
    targetID: notebookId,
    importToPath,
  }
}

/**
 * 通过文档 ID 将传送的文档精确移动为目标父节点下的子文档
 */
export async function moveDocsByID(
  baseUrl: string,
  token: string | undefined,
  fromIDs: string[],
  toID: string,
): Promise<void> {
  if (!fromIDs.length || !toID) return

  const res = await postToTarget(
    baseUrl,
    '/api/filetree/moveDocsByID',
    {
      fromIDs,
      toID,
    },
    createHeaders(token),
  )

  if (!res.ok) {
    throw new Error(`移动文档失败: HTTP ${res.status}`)
  }

  const json = res.data
  if (json && json.code !== 0) {
    throw new Error(`移动文档为子节点失败: ${json.msg || '未知错误'}`)
  }
}

/**
 * 获取目标笔记本中指定标题的所有已有文档节点 ID 集合
 */
export async function fetchTargetDocIdsByTitle(
  baseUrl: string,
  token: string | undefined,
  notebookId: string,
  title: string,
): Promise<Set<string>> {
  const existingIds = new Set<string>()
  try {
    const sqlRes = await postToTarget(
      baseUrl,
      '/api/query/sql',
      {
        stmt: `SELECT id FROM blocks WHERE type='d' AND box='${escapeSqlLiteral(notebookId)}' AND content='${escapeSqlLiteral(title)}'`,
      },
      createHeaders(token),
    )
    if (sqlRes.ok) {
      const json = sqlRes.data
      if (json && json.code === 0 && Array.isArray(json.data)) {
        for (const row of json.data) {
          if (row?.id) {
            existingIds.add(row.id)
          }
        }
      }
    }
  } catch (e) {
    console.warn('获取目标库同名文档 ID 集合异常:', e)
  }
  return existingIds
}

/**
 * 轮询获取目标端刚刚导入的新文档节点（排除导入前已存在的 ID 集合）
 */
export async function pollImportedDocNode(
  baseUrl: string,
  token: string | undefined,
  notebookId: string,
  title: string,
  excludeIds: Set<string>,
  timeoutMs = 6000,
  intervalMs = 200,
): Promise<{ id: string, hpath: string }> {
  const startTime = Date.now()

  while (Date.now() - startTime < timeoutMs) {
    try {
      const sqlRes = await postToTarget(
        baseUrl,
        '/api/query/sql',
        {
          stmt: `SELECT id, hpath FROM blocks WHERE type='d' AND box='${escapeSqlLiteral(notebookId)}' AND content='${escapeSqlLiteral(title)}' ORDER BY updated DESC`,
        },
        createHeaders(token),
      )

      if (sqlRes.ok) {
        const json = sqlRes.data
        if (json && json.code === 0 && Array.isArray(json.data) && json.data.length > 0) {
          // 找到不在 excludeIds 中的新节点
          const newNode = json.data.find((row: any) => row?.id && !excludeIds.has(row.id))
          if (newNode) {
            return {
              id: newNode.id,
              hpath: newNode.hpath || `/${title}`,
            }
          }
        }
      }
    } catch (e) {
      console.warn('轮询目标端导入文档异常:', e)
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }

  throw new Error(`目标实例导入《${title}》后建立索引超时（超过 ${timeoutMs / 1000} 秒未检索到新文档节点）`)
}

/**
 * 获取目标端指定文档的最新人类可读路径 hpath
 */
async function getTargetDocHPath(
  baseUrl: string,
  token: string | undefined,
  docId: string,
): Promise<string> {
  try {
    const res = await postToTarget(
      baseUrl,
      '/api/filetree/getHPathByID',
      { id: docId },
      createHeaders(token),
    )
    if (res.ok) {
      const json = res.data
      if (json && json.code === 0 && typeof json.data === 'string') {
        return json.data
      }
    }
  } catch {
    // 降级使用 SQL 检索
  }

  try {
    const sqlRes = await postToTarget(
      baseUrl,
      '/api/query/sql',
      {
        stmt: `SELECT hpath FROM blocks WHERE id='${escapeSqlLiteral(docId)}' LIMIT 1`,
      },
      createHeaders(token),
    )
    if (sqlRes.ok) {
      const json = sqlRes.data
      if (json && json.code === 0 && json.data?.length > 0) {
        return json.data[0].hpath || ''
      }
    }
  } catch {}

  return ''
}

/**
 * 移动文档后轮询获取最新 hpath（替代固定 sleep 的时序赌注，SM-17）
 */
export async function pollMovedDocHPath(
  baseUrl: string,
  token: string | undefined,
  docId: string,
  targetHPath: string,
  timeoutMs: number,
  intervalMs: number,
): Promise<string> {
  const startTime = Date.now()
  while (Date.now() - startTime < timeoutMs) {
    const hpath = await getTargetDocHPath(baseUrl, token, docId)
    if (hpath && hpath.startsWith(`${targetHPath}/`)) {
      return hpath
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  return ''
}

/**
 * 目标实例联动：刷新文件树与弹出推送通知
 */
export async function notifyAndReload(
  cleanUrl: string,
  config: TargetInstanceConfig,
  titleDesc: string,
  finalHPath?: string,
): Promise<void> {
  const headers = createHeaders(config.apiToken)

  // 仅无感刷新目标端文件树，避免 reloadUI 触发整体界面重载/闪烁
  if (config.autoReloadTree) {
    postToTarget(cleanUrl, '/api/ui/reloadFiletree', {}, headers).catch(() => {})
  }

  if (config.remoteNotify) {
    const notebookName = config.targetNotebookName || '默认笔记本'
    const fullLocation = finalHPath ? `${notebookName}${finalHPath}` : `${notebookName}${config.targetPath || '/'}`
    postToTarget(cleanUrl, '/api/notification/pushMsg', {
      msg: `已接收传送文档：《${titleDesc}》\n保存位置：${fullLocation}`,
      timeout: 7000,
    }, headers).catch(() => {})
  }
}
