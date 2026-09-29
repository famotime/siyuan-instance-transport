import type { DiscoveredInstance, TargetInstanceConfig, TargetNotebook, TargetPathInfo } from '@/types/transport'
import { fetchSyncPost } from 'siyuan'

/**
 * 传送门服务类
 */
export class TransportService {
  /**
   * 清理 URL 末尾斜杠
   */
  public static cleanBaseUrl(url: string): string {
    return (url || '').trim().replace(/\/+$/, '')
  }

  /**
   * 构造包含鉴权 Token 的请求头
   */
  private static createHeaders(token?: string): Record<string, string> {
    const headers: Record<string, string> = {}
    if (token && token.trim()) {
      headers['Authorization'] = `Token ${token.trim()}`
    }
    return headers
  }

  /**
   * 判断目标 URL 在当前页面环境下是否属于混合内容（Mixed Content）
   * 即：当前页面是通过 HTTPS 协议加载，而目标资源是明文 HTTP 协议
   */
  public static isMixedContent(targetUrl: string): boolean {
    if (typeof window === 'undefined') return false
    const isCurrentHttps = window.location.protocol === 'https:'
    const isTargetHttp = /^http:\/\//i.test((targetUrl || '').trim())
    return isCurrentHttps && isTargetHttp
  }

  /**
   * 向目标思源实例安全发送 POST API 请求
   * 1. 若当前页面为 HTTPS 且目标为 HTTP（Mixed Content 场景）：自动通过思源内核 /api/network/forwardProxy 代理转发，彻底杜绝浏览器控制台 Mixed Content 报错；
   * 2. 非 Mixed Content 场景：优先使用浏览器原生 fetch；若遭遇跨域 (CORS) 或私网限制，自动无缝降级至内核代理转发。
   */
  public static async postToTarget(
    targetUrl: string,
    apiPath: string,
    payload: any = {},
    headers: Record<string, string> = {},
    timeoutMs = 5000,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean, status: number, data: any }> {
    const cleanUrl = this.cleanBaseUrl(targetUrl)
    const fullUrl = `${cleanUrl}${apiPath}`

    // 命中 Mixed Content 限制时，直接走思源内核代理，避免浏览器抛出红色控制台错误
    if (this.isMixedContent(cleanUrl)) {
      return this.postViaKernelProxy(fullUrl, payload, headers, timeoutMs)
    }

    // 非 Mixed Content 场景：优先直接使用 fetch
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      if (signal) {
        signal.addEventListener('abort', () => controller.abort(), { once: true })
      }

      const res = await fetch(fullUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
      clearTimeout(timer)

      let json: any = null
      try {
        json = await res.json()
      } catch {
        // 非 JSON 响应保持为 null
      }

      return {
        ok: res.ok,
        status: res.status,
        data: json,
      }
    } catch {
      // 原生 fetch 失败（如触发 CORS 或网络阻断），尝试通过内核代理兜底
      if (signal?.aborted) {
        return { ok: false, status: 0, data: null }
      }
      return this.postViaKernelProxy(fullUrl, payload, headers, timeoutMs)
    }
  }

  /**
   * 通过思源内核自带的 /api/network/forwardProxy 发起代理转发
   */
  private static async postViaKernelProxy(
    destUrl: string,
    payload: any,
    headers: Record<string, string>,
    timeoutMs: number,
  ): Promise<{ ok: boolean, status: number, data: any }> {
    try {
      const headerPairs: Array<Record<string, string>> = []
      for (const [k, v] of Object.entries(headers)) {
        headerPairs.push({ [k]: v })
      }

      const proxyRes: any = await fetchSyncPost('/api/network/forwardProxy', {
        url: destUrl,
        method: 'POST',
        timeout: timeoutMs,
        contentType: 'application/json',
        headers: headerPairs,
        payload: payload || {},
      })

      if (proxyRes && proxyRes.code === 0 && proxyRes.data) {
        const { status, body } = proxyRes.data
        let parsedBody: any = null
        try {
          parsedBody = typeof body === 'string' ? JSON.parse(body) : body
        } catch {
          parsedBody = body
        }
        return {
          ok: status >= 200 && status < 300,
          status: status || 200,
          data: parsedBody,
        }
      }
    } catch {
      // 代理异常静默失败
    }
    return { ok: false, status: 0, data: null }
  }

  /**
   * 上传导出 zip 包到目标实例的 /api/import/importSY
   */
  private static async uploadSYToTarget(
    targetUrl: string,
    token: string | undefined,
    zipBlob: Blob,
    filename: string,
    notebookId: string,
    toPath: string,
  ): Promise<void> {
    const cleanUrl = this.cleanBaseUrl(targetUrl)

    // 若当前为 HTTPS 页面且目标为 HTTP，通过内核代理转发上传，避免 Mixed Content
    if (this.isMixedContent(cleanUrl)) {
      await this.uploadSYViaProxy(cleanUrl, token, zipBlob, filename, notebookId, toPath)
      return
    }

    // 常规场景：浏览器直接 FormData 上传
    const formData = new FormData()
    formData.append('file', zipBlob, filename)
    formData.append('notebook', notebookId)
    formData.append('toPath', toPath)

    const res = await fetch(`${cleanUrl}/api/import/importSY`, {
      method: 'POST',
      headers: this.createHeaders(token),
      body: formData,
    })

    if (!res.ok) {
      throw new Error(`上传目标库失败: HTTP ${res.status}`)
    }

    const json = await res.json().catch(() => null)
    if (!json || json.code !== 0) {
      throw new Error(`目标库导入失败: ${json?.msg || '未知错误'}`)
    }
  }

  /**
   * Mixed Content 场景下通过思源内核代理转发二进制 multipart 上传
   */
  private static async uploadSYViaProxy(
    cleanUrl: string,
    token: string | undefined,
    zipBlob: Blob,
    filename: string,
    notebookId: string,
    toPath: string,
  ): Promise<void> {
    const boundary = `----WebKitFormBoundary${Math.random().toString(36).substring(2)}${Date.now().toString(36)}`
    const arrayBuffer = await zipBlob.arrayBuffer()
    const fileBytes = new Uint8Array(arrayBuffer)

    const encoder = new TextEncoder()
    const part1 = encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="notebook"\r\n\r\n${notebookId}\r\n`
      + `--${boundary}\r\nContent-Disposition: form-data; name="toPath"\r\n\r\n${toPath}\r\n`
      + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/zip\r\n\r\n`,
    )
    const part2 = encoder.encode(`\r\n--${boundary}--\r\n`)

    const totalLen = part1.length + fileBytes.length + part2.length
    const combined = new Uint8Array(totalLen)
    combined.set(part1, 0)
    combined.set(fileBytes, part1.length)
    combined.set(part2, part1.length + fileBytes.length)

    let binary = ''
    const chunkSize = 8192
    for (let i = 0; i < combined.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, Array.from(combined.subarray(i, i + chunkSize)))
    }
    const base64Data = btoa(binary)

    const headerPairs: Array<Record<string, string>> = []
    if (token && token.trim()) {
      headerPairs.push({ Authorization: `Token ${token.trim()}` })
    }

    const proxyRes: any = await fetchSyncPost('/api/network/forwardProxy', {
      url: `${cleanUrl}/api/import/importSY`,
      method: 'POST',
      timeout: 60000,
      contentType: `multipart/form-data; boundary=${boundary}`,
      payloadEncoding: 'base64',
      payload: base64Data,
      headers: headerPairs,
    })

    if (!proxyRes || proxyRes.code !== 0 || !proxyRes.data) {
      throw new Error(`内核转发上传失败: ${proxyRes?.msg || '未知错误'}`)
    }

    let importJson: any = null
    try {
      importJson = typeof proxyRes.data.body === 'string' ? JSON.parse(proxyRes.data.body) : proxyRes.data.body
    } catch {}

    if (!importJson || importJson.code !== 0) {
      throw new Error(`目标库导入失败: ${importJson?.msg || '未知错误'}`)
    }
  }

  /**
   * 测试与目标实例的连接，并获取其已打开的笔记本列表
   */
  public static async fetchTargetNotebooks(
    baseUrl: string,
    token?: string,
  ): Promise<TargetNotebook[]> {
    const cleanUrl = this.cleanBaseUrl(baseUrl)
    if (!cleanUrl) {
      throw new Error('目标实例服务地址不能为空')
    }

    try {
      const res = await this.postToTarget(
        cleanUrl,
        '/api/notebook/lsNotebooks',
        {},
        this.createHeaders(token),
        8000,
      )

      if (!res.ok) {
        if (res.status === 401) {
          // 若为本机实例且携带了 Token 报错 401，尝试检测不带 Token 是否可直接访问
          if (token && (cleanUrl.includes('127.0.0.1') || cleanUrl.includes('localhost'))) {
            try {
              const retryWithoutToken = await this.postToTarget(cleanUrl, '/api/notebook/lsNotebooks', {}, {}, 3000)
              if (retryWithoutToken.ok && retryWithoutToken.data?.code === 0) {
                throw new Error('目标实例未开启鉴权（或无需 Token），当前填写的 API Token 不匹配导致 401。请清空 API Token 后重试')
              }
            } catch (retryErr: any) {
              if (retryErr?.message?.includes('清空 API Token')) {
                throw retryErr
              }
            }
          }
          throw new Error('API Token 鉴权失败 (HTTP 401)。请检查目标实例的 API Token 是否正确，或尝试清空 Token')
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
  public static normalizePath(pathStr?: string): string {
    if (!pathStr) return '/'
    let clean = pathStr.trim().replace(/\\/g, '/')
    if (!clean.startsWith('/')) {
      clean = '/' + clean
    }
    clean = clean.replace(/\/+/g, '/')
    if (clean.length > 1 && clean.endsWith('/')) {
      clean = clean.slice(0, -1)
    }
    return clean
  }

  /**
   * 检查并在目标实例中自动按层级创建不存在的文档节点
   * 返回目标路径节点在目标实例中的 ID（若为根目录则返回 notebookId）
   */
  public static async ensureTargetPathExists(
    baseUrl: string,
    token: string | undefined,
    notebookId: string,
    targetPath: string,
  ): Promise<TargetPathInfo> {
    const normalized = this.normalizePath(targetPath)
    if (normalized === '/') {
      return { hpath: '/', targetID: notebookId, importToPath: '/' }
    }

    const parts = normalized.split('/').filter(Boolean)
    let currentPath = ''

    for (const part of parts) {
      currentPath += '/' + part

      // 1. 检查目标路径在目标实例中是否存在
      const checkRes = await this.postToTarget(
        baseUrl,
        '/api/filetree/getIDsByHPath',
        {
          notebook: notebookId,
          path: currentPath,
        },
        this.createHeaders(token),
      )

      let exists = false
      if (checkRes.ok) {
        const checkJson = checkRes.data
        if (checkJson && checkJson.code === 0 && Array.isArray(checkJson.data) && checkJson.data.length > 0) {
          exists = true
        }
      }

      // 2. 若不存在，在目标实例中创建该层级 Markdown 文档节点
      if (!exists) {
        const createRes = await this.postToTarget(
          baseUrl,
          '/api/filetree/createDocWithMd',
          {
            notebook: notebookId,
            path: currentPath,
            markdown: '',
          },
          this.createHeaders(token),
        )

        if (createRes.ok) {
          const createJson = createRes.data
          if (!createJson || createJson.code !== 0) {
            throw new Error(`在目标实例创建层次化文档 [${currentPath}] 失败: ${createJson?.msg || '未知错误'}`)
          }
          if (currentPath === normalized && createJson.data) {
            // 稍作缓冲，确保目标实例内核完成新建文档的底层事务
            await new Promise(resolve => setTimeout(resolve, 100))
            return {
              hpath: normalized,
              targetID: createJson.data,
              importToPath: '/',
            }
          }
        } else {
          throw new Error(`在目标实例创建层次化文档 [${currentPath}] 失败: HTTP ${createRes.status}`)
        }
      }
    }

    // 思源内核 importSY 仅接受根路径 '/' 作为导入目标，非根路径会导致 not found block by path
    const importToPath = '/'

    // 3. 目标路径节点已确保存在，优先使用 getIDsByHPath 获取目标节点 ID
    const getIDsRes = await this.postToTarget(
      baseUrl,
      '/api/filetree/getIDsByHPath',
      {
        notebook: notebookId,
        path: normalized,
      },
      this.createHeaders(token),
    )

    if (getIDsRes.ok) {
      const getIDsJson = getIDsRes.data
      if (getIDsJson && getIDsJson.code === 0 && Array.isArray(getIDsJson.data) && getIDsJson.data.length > 0) {
        return {
          hpath: normalized,
          targetID: getIDsJson.data[0],
          importToPath,
        }
      }
    }

    // 兜底查 SQL 获取目标节点 ID（思源 SQLite 的笔记本字段名为 box）
    const sqlRes = await this.postToTarget(
      baseUrl,
      '/api/query/sql',
      {
        stmt: `SELECT id FROM blocks WHERE type='d' AND box='${notebookId}' AND hpath='${normalized}' LIMIT 1`,
      },
      this.createHeaders(token),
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

    return { hpath: normalized, targetID: notebookId, importToPath }
  }

  /**
   * 通过文档 ID 将传送的文档精确移动为目标父节点下的子文档
   */
  public static async moveDocsByID(
    baseUrl: string,
    token: string | undefined,
    fromIDs: string[],
    toID: string,
  ): Promise<void> {
    if (!fromIDs.length || !toID) return

    const res = await this.postToTarget(
      baseUrl,
      '/api/filetree/moveDocsByID',
      {
        fromIDs,
        toID,
      },
      this.createHeaders(token),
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
  private static async fetchTargetDocIdsByTitle(
    baseUrl: string,
    token: string | undefined,
    notebookId: string,
    title: string,
  ): Promise<Set<string>> {
    const existingIds = new Set<string>()
    try {
      const cleanTitle = title.replace(/'/g, "''")
      const sqlRes = await this.postToTarget(
        baseUrl,
        '/api/query/sql',
        {
          stmt: `SELECT id FROM blocks WHERE type='d' AND box='${notebookId}' AND content='${cleanTitle}'`,
        },
        this.createHeaders(token),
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
   * @param baseUrl 目标端地址
   * @param token 鉴权 Token
   * @param notebookId 目标笔记本 ID
   * @param title 文档标题
   * @param excludeIds 导入前已存在的文档 ID 集合
   * @param timeoutMs 最大超时时间，默认 6000ms
   * @param intervalMs 轮询间隔时间，默认 200ms
   */
  private static async pollImportedDocNode(
    baseUrl: string,
    token: string | undefined,
    notebookId: string,
    title: string,
    excludeIds: Set<string>,
    timeoutMs = 6000,
    intervalMs = 200,
  ): Promise<{ id: string, hpath: string }> {
    const cleanTitle = title.replace(/'/g, "''")
    const startTime = Date.now()

    while (Date.now() - startTime < timeoutMs) {
      try {
        const sqlRes = await this.postToTarget(
          baseUrl,
          '/api/query/sql',
          {
            stmt: `SELECT id, hpath FROM blocks WHERE type='d' AND box='${notebookId}' AND content='${cleanTitle}' ORDER BY updated DESC`,
          },
          this.createHeaders(token),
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

      await new Promise(resolve => setTimeout(resolve, intervalMs))
    }

    throw new Error(`目标实例导入《${title}》后建立索引超时（超过 ${timeoutMs / 1000} 秒未检索到新文档节点）`)
  }

  /**
   * 获取目标端指定文档的最新人类可读路径 hpath
   */
  private static async getTargetDocHPath(
    baseUrl: string,
    token: string | undefined,
    docId: string,
  ): Promise<string> {
    try {
      const res = await this.postToTarget(
        baseUrl,
        '/api/filetree/getHPathByID',
        { id: docId },
        this.createHeaders(token),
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
      const sqlRes = await this.postToTarget(
        baseUrl,
        '/api/query/sql',
        {
          stmt: `SELECT hpath FROM blocks WHERE id='${docId}' LIMIT 1`,
        },
        this.createHeaders(token),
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
   * 传送单篇文档到目标实例
   * 返回传送的文档在目标实例中的完整人类可读路径 hpath
   */
  public static async transportDoc(
    docId: string,
    docTitle: string,
    config: TargetInstanceConfig,
  ): Promise<string> {
    const cleanUrl = this.cleanBaseUrl(config.targetUrl)
    if (!cleanUrl) {
      throw new Error('未配置目标实例地址，请在插件设置中填写')
    }
    if (!config.targetNotebookId) {
      throw new Error('未配置目标笔记本，请在插件设置中选择默认目标笔记本')
    }

    // 0. 确保目标保存路径存在（若不存在自动创建层次化文档，并获取目标的 targetID 及 importToPath）
    const targetInfo = await this.ensureTargetPathExists(
      cleanUrl,
      config.apiToken,
      config.targetNotebookId,
      config.targetPath || '/',
    )

    // 导入前记录目标库中同名文档已有的 ID 集合，以便导入后精确甄别新生成的 ID
    const existingDocIds = await this.fetchTargetDocIdsByTitle(
      cleanUrl,
      config.apiToken,
      config.targetNotebookId,
      docTitle,
    )

    // 1. 在当前实例触发导出为 .sy.zip
    const exportRes = await fetchSyncPost('/api/export/exportSY', { id: docId })
    if (exportRes.code !== 0 || !exportRes.data?.zip) {
      throw new Error(`导出文档失败: ${exportRes.msg || '未知错误'}`)
    }

    // 2. 获取内核导出的临时 zip 文件的二进制流
    const zipUrl = exportRes.data.zip
    const fileRes = await fetch(zipUrl)
    if (!fileRes.ok) {
      throw new Error(`下载导出包失败: ${fileRes.status} ${fileRes.statusText}`)
    }
    const zipBlob = await fileRes.blob()

    // 3. 上传至目标实例的 /api/import/importSY（支持 Mixed Content 自动代理）
    const safeTitle = (docTitle || 'document').replace(/[\\/:*?"<>|]/g, '_')
    await this.uploadSYToTarget(
      cleanUrl,
      config.apiToken,
      zipBlob,
      `${safeTitle}.sy.zip`,
      config.targetNotebookId,
      targetInfo.importToPath,
    )

    // 4. 轮询获取目标库真正刚导入生成的新文档节点
    const importedNode = await this.pollImportedDocNode(
      cleanUrl,
      config.apiToken,
      config.targetNotebookId,
      docTitle,
      existingDocIds,
    )

    let finalDocHPath = importedNode.hpath

    // 若目标保存位置不是根节点（即 targetID !== targetNotebookId），且尚未在该目标路径下，执行移动
    if (targetInfo.targetID && targetInfo.targetID !== config.targetNotebookId) {
      const alreadyInTarget = finalDocHPath.startsWith(targetInfo.hpath + '/')
      if (!alreadyInTarget) {
        await this.moveDocsByID(cleanUrl, config.apiToken, [importedNode.id], targetInfo.targetID)
        await new Promise(resolve => setTimeout(resolve, 150))

        const updatedHPath = await this.getTargetDocHPath(cleanUrl, config.apiToken, importedNode.id)
        if (updatedHPath) {
          finalDocHPath = updatedHPath
        } else {
          finalDocHPath = `${targetInfo.hpath}/${docTitle}`
        }
      }
    }

    // 5. 联动优化：重载目标端文件树与界面，并推送包含准确保存路径的通知
    await this.notifyAndReload(cleanUrl, config, docTitle, finalDocHPath)
    return finalDocHPath
  }

  /**
   * 批量传送多篇文档到目标实例
   */
  public static async transportDocs(
    docIds: string[],
    config: TargetInstanceConfig,
  ): Promise<string> {
    if (!docIds.length) return '/'
    if (docIds.length === 1) {
      const sqlRes = await fetchSyncPost('/api/query/sql', {
        stmt: `SELECT content FROM blocks WHERE id = '${docIds[0]}' LIMIT 1`,
      })
      const docTitle = sqlRes.data?.[0]?.content || `文档_${docIds[0]}`
      return this.transportDoc(docIds[0], docTitle, config)
    }

    const cleanUrl = this.cleanBaseUrl(config.targetUrl)
    if (!cleanUrl) {
      throw new Error('未配置目标实例地址，请在插件设置中填写')
    }
    if (!config.targetNotebookId) {
      throw new Error('未配置目标笔记本，请在插件设置中选择默认目标笔记本')
    }

    // 0. 确保目标保存路径存在（若不存在自动创建层次化文档，并获取目标的 targetID 及 importToPath）
    const targetInfo = await this.ensureTargetPathExists(
      cleanUrl,
      config.apiToken,
      config.targetNotebookId,
      config.targetPath || '/',
    )

    // 获取源端待传送文档的标题列表
    const docTitles: string[] = []
    for (const id of docIds) {
      try {
        const sqlRes = await fetchSyncPost('/api/query/sql', {
          stmt: `SELECT content FROM blocks WHERE id = '${id}' LIMIT 1`,
        })
        docTitles.push(sqlRes.data?.[0]?.content || '')
      } catch {
        docTitles.push('')
      }
    }

    // 记录目标端在导入前已存在的同名文档 ID 集合
    const existingIdsMap = new Map<string, Set<string>>()
    for (const title of docTitles) {
      if (title && !existingIdsMap.has(title)) {
        const ids = await this.fetchTargetDocIdsByTitle(
          cleanUrl,
          config.apiToken,
          config.targetNotebookId,
          title,
        )
        existingIdsMap.set(title, ids)
      }
    }

    // 1. 在当前实例触发批量导出
    const exportRes = await fetchSyncPost('/api/export/exportSYs', { ids: docIds })
    if (exportRes.code !== 0 || !exportRes.data?.zip) {
      throw new Error(`批量导出文档失败: ${exportRes.msg || '未知错误'}`)
    }

    // 2. 获取内核导出的临时 zip 文件的二进制流
    const zipUrl = exportRes.data.zip
    const fileRes = await fetch(zipUrl)
    if (!fileRes.ok) {
      throw new Error(`下载批量导出包失败: ${fileRes.status} ${fileRes.statusText}`)
    }
    const zipBlob = await fileRes.blob()

    // 3. 上传至目标实例的 /api/import/importSY（支持 Mixed Content 自动代理）
    await this.uploadSYToTarget(
      cleanUrl,
      config.apiToken,
      zipBlob,
      `batch_docs_${Date.now()}.sy.zip`,
      config.targetNotebookId,
      targetInfo.importToPath,
    )

    // 4. 若目标保存位置不是根节点，解析目标端真正新生成的所有文档 ID 并批量移动
    if (targetInfo.targetID && targetInfo.targetID !== config.targetNotebookId) {
      const targetDocIdsToMove: string[] = []

      for (const title of docTitles) {
        if (!title) continue
        const excludeIds = existingIdsMap.get(title) || new Set<string>()
        try {
          const node = await this.pollImportedDocNode(
            cleanUrl,
            config.apiToken,
            config.targetNotebookId,
            title,
            excludeIds,
            4000,
          )
          targetDocIdsToMove.push(node.id)
          // 记录已找到的 ID，防止批量中有同名文档时重复匹配
          excludeIds.add(node.id)
        } catch (e) {
          console.warn(`批量传送解析目标文档 [${title}] 失败:`, e)
        }
      }

      if (targetDocIdsToMove.length > 0) {
        await this.moveDocsByID(cleanUrl, config.apiToken, targetDocIdsToMove, targetInfo.targetID)
      }
    }

    const titleDesc = `共 ${docIds.length} 篇文档`
    const finalLocation = targetInfo.hpath

    // 5. 联动优化：重载目标端文件树并推送消息提示
    await this.notifyAndReload(cleanUrl, config, titleDesc, finalLocation)
    return finalLocation
  }

  /**
   * 目标实例联动：刷新文件树与弹出推送通知
   */
  private static async notifyAndReload(
    cleanUrl: string,
    config: TargetInstanceConfig,
    titleDesc: string,
    finalHPath?: string,
  ): Promise<void> {
    const headers = this.createHeaders(config.apiToken)

    // 仅无感刷新目标端文件树，避免 reloadUI 触发整体界面重载/闪烁
    if (config.autoReloadTree) {
      this.postToTarget(cleanUrl, '/api/ui/reloadFiletree', {}, headers).catch(() => {})
    }

    if (config.remoteNotify) {
      const notebookName = config.targetNotebookName || '默认笔记本'
      const fullLocation = finalHPath ? `${notebookName}${finalHPath}` : `${notebookName}${config.targetPath || '/'}`
      this.postToTarget(cleanUrl, '/api/notification/pushMsg', {
        msg: `已接收传送文档：《${titleDesc}》\n保存位置：${fullLocation}`,
        timeout: 7000,
      }, headers).catch(() => {})
    }
  }

  /**
   * 探测指定地址是否为思源笔记实例
   * @param url 待探测的目标 BaseURL
   * @param timeoutMs 超时毫秒数，默认 600ms
   * @param signal 中止信号
   */
  public static async checkIsSiyuanInstance(
    url: string,
    timeoutMs = 600,
    signal?: AbortSignal,
  ): Promise<DiscoveredInstance | null> {
    const cleanUrl = this.cleanBaseUrl(url)
    if (!cleanUrl) return null

    try {
      const res = await this.postToTarget(
        cleanUrl,
        '/api/system/version',
        {},
        {},
        timeoutMs,
        signal,
      )

      if (res.ok && res.data && typeof res.data === 'object') {
        const json = res.data
        // 情况 1：成功获取思源版本号
        if (json.code === 0 && typeof json.data === 'string') {
          const isLocal = cleanUrl.includes('127.0.0.1') || cleanUrl.includes('localhost')
          let needToken = false

          // 进一步轻量级探测该实例是否强制需要 Token
          try {
            const probeAuth = await this.postToTarget(
              cleanUrl,
              '/api/notebook/lsNotebooks',
              {},
              {},
              Math.min(timeoutMs, 400),
              signal,
            )
            // 若返回 401 或 code !== 0 且提示鉴权错误，说明强制需要 Token
            if (
              probeAuth.status === 401 ||
              (probeAuth.data && probeAuth.data.code !== 0 && String(probeAuth.data.msg || '').toLowerCase().includes('auth'))
            ) {
              needToken = true
            }
          } catch {
            // 静默跳过额外鉴权探测
          }

          return {
            url: cleanUrl,
            version: json.data,
            needToken,
            isLocal,
          }
        }
        // 情况 2：开启了鉴权保护，但返回思源标准 JSON 结构
        if (json.code !== undefined && json.msg !== undefined) {
          return {
            url: cleanUrl,
            needToken: true,
            isLocal: cleanUrl.includes('127.0.0.1') || cleanUrl.includes('localhost'),
          }
        }
      }
    } catch {
      // 超时或连接拒绝等异常静默跳过
    }
    return null
  }

  /**
   * 从思源桌面端系统记录文件 (~/.config/siyuan/port.json) 动态获取当前运行的思源内核端口
   */
  public static getLocalSiyuanPortsFromSystem(): number[] {
    try {
      const getModule = (name: string) => {
        if (typeof window !== 'undefined' && typeof (window as any).require === 'function') {
          return (window as any).require(name)
        }
        if (typeof require === 'function') {
          return require(name)
        }
        return null
      }

      const fs = getModule('fs')
      const path = getModule('path')
      const os = getModule('os')

      if (!fs || !path || !os) {
        return []
      }

      const homeDir = os.homedir?.() || (typeof process !== 'undefined' && (process.env?.USERPROFILE || process.env?.HOME)) || ''
      if (!homeDir) return []

      const portFilePath = path.join(homeDir, '.config', 'siyuan', 'port.json')
      if (!fs.existsSync(portFilePath)) {
        return []
      }

      const raw = fs.readFileSync(portFilePath, 'utf-8')
      const data = JSON.parse(raw)
      if (!data || typeof data !== 'object') {
        return []
      }

      const activePorts: number[] = []
      const proc = (typeof process !== 'undefined' && process) || getModule('process')

      for (const [pidStr, portVal] of Object.entries(data)) {
        const port = Number(portVal)
        if (!port || port <= 0 || port > 65535) continue

        const pid = Number(pidStr)
        // 若环境支持进程检查，优先过滤出存活的思源内核进程
        if (pid && proc && typeof proc.kill === 'function') {
          try {
            // kill(pid, 0) 不会发送真实终止信号，仅用于测试进程是否存在
            proc.kill(pid, 0)
            activePorts.push(port)
            continue
          } catch {
            // 进程已退出，跳过该记录
          }
        }
      }

      if (activePorts.length > 0) {
        return Array.from(new Set(activePorts))
      }

      // 兜底：返回文件中记录的所有有效端口
      return Array.from(new Set(Object.values(data).map(Number).filter((p) => p > 0 && p < 65535)))
    } catch {
      return []
    }
  }

  /**
   * 判断某个 URL 是否属于当前运行的思源实例自身
   */
  public static isCurrentInstance(url: string): boolean {
    try {
      const parsed = new URL(url)
      const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80)
      const host = parsed.hostname.toLowerCase()

      const currentPort = window.location.port
        ? Number(window.location.port)
        : (window.location.protocol === 'https:' ? 443 : 80)
      const currentHost = (window.location.hostname || '127.0.0.1').toLowerCase()

      const isLocal = (h: string) => h === '127.0.0.1' || h === 'localhost' || h === '0.0.0.0'

      // 若当前与目标均为本机回环地址，且端口一致，则为自身
      if (isLocal(currentHost) && isLocal(host) && port === currentPort) {
        return true
      }
      // 若主机名完全一致（例如局域网 IP 一致）且端口一致，则为自身
      if (host === currentHost && port === currentPort) {
        return true
      }
      return false
    } catch {
      return false
    }
  }

  /**
   * 探测并返回局域网或本机的所有思源实例（严格排除自身）
   * @param signal 中止信号
   * @param onFound 发现新实例时的即时回调函数，便于前端 UI 实时追加展示
   * @param preferredUrl 优先探测的目标 URL（例如当前配置中填写的地址）
   */
  public static async autoDiscoverInstances(
    signal?: AbortSignal,
    onFound?: (item: DiscoveredInstance) => void,
    preferredUrl?: string,
  ): Promise<DiscoveredInstance[]> {
    const discoveredList: DiscoveredInstance[] = []
    // 采用 Map 按照标准化的 Host:Port 端点去重，避免同一实例因同时支持 http/https 被重复记录为多个实例
    const endpointMap = new Map<string, DiscoveredInstance>()

    const getEndpointKey = (url: string): string => {
      try {
        const u = new URL(url)
        let host = (u.hostname || '').toLowerCase()
        if (host === 'localhost' || host === '0.0.0.0') {
          host = '127.0.0.1'
        }
        const port = u.port || (u.protocol === 'https:' ? '443' : '80')
        return `${host}:${port}`
      } catch {
        return url
      }
    }

    const currentPort = window.location.port
      ? Number(window.location.port)
      : (window.location.protocol === 'https:' ? 443 : 80)
    const currentHost = (window.location.hostname || '127.0.0.1').toLowerCase()
    const isLocal = (h: string) => h === '127.0.0.1' || h === 'localhost' || h === '0.0.0.0'
    const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:'

    const addInstance = (item: DiscoveredInstance) => {
      if (this.isCurrentInstance(item.url)) {
        return
      }

      const key = getEndpointKey(item.url)
      const existing = endpointMap.get(key)

      if (!existing) {
        endpointMap.set(key, item)
        discoveredList.push(item)
        if (onFound) {
          onFound(item)
        }
      } else {
        // 同一 Host:Port 已存在实例：若当前页面为 HTTPS 且新探测结果为 https，就地优化升级已有条目为 https 协议
        const isExistingHttps = /^https:\/\//i.test(existing.url)
        const isItemHttps = /^https:\/\//i.test(item.url)

        if (isHttpsPage && !isExistingHttps && isItemHttps) {
          existing.url = item.url
          existing.version = item.version || existing.version
          existing.needToken = item.needToken
          existing.isLocal = item.isLocal
        }
      }
    }

    // 梯级 1：本机端口探测（融合思源桌面端系统记录的动态端口 + 常用固定端口 + 已配置历史端口）
    const detectedSystemPorts = this.getLocalSiyuanPortsFromSystem()
    const defaultLocalPorts = [6806, 6807, 6808, 6517, 6518, 6809]

    let preferredPort: number | null = null
    if (preferredUrl) {
      try {
        const pUrl = new URL(preferredUrl)
        if (isLocal((pUrl.hostname || '').toLowerCase()) && pUrl.port) {
          preferredPort = Number(pUrl.port)
        }
      } catch {}
    }

    const allCandidatePorts = [
      ...(preferredPort ? [preferredPort] : []),
      ...detectedSystemPorts,
      ...defaultLocalPorts,
    ]

    const candidateLocalPorts = Array.from(new Set(allCandidatePorts)).filter((port) => {
      // 若当前在 localhost/127.0.0.1 且端口相同，则排除自身
      if (isLocal(currentHost) && port === currentPort) {
        return false
      }
      return port > 0 && port < 65536
    })

    const localChecks = candidateLocalPorts.map(async (port) => {
      // 优先探测与当前页面环境契合的协议（HTTPS 页面优先探测 https，反之优先探测 http）
      const primaryProtocol = isHttpsPage ? 'https' : 'http'
      const fallbackProtocol = isHttpsPage ? 'http' : 'https'

      const primaryRes = await this.checkIsSiyuanInstance(`${primaryProtocol}://127.0.0.1:${port}`, 400, signal)
      if (primaryRes && !signal?.aborted) {
        addInstance(primaryRes)
        return // 首选协议探测成功，无需再探测备选协议，避免同一实例产生冗余请求与重复项
      }

      if (signal?.aborted) return

      const fallbackRes = await this.checkIsSiyuanInstance(`${fallbackProtocol}://127.0.0.1:${port}`, 400, signal)
      if (fallbackRes && !signal?.aborted) {
        addInstance(fallbackRes)
      }
    })

    await Promise.all(localChecks)

    if (signal?.aborted) return discoveredList

    // 梯级 2：同局域网网段探测
    const candidateSubnets: string[] = []
    const isPrivateIp = /^(192\.168\.\d+|10\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+)\.\d+$/.test(currentHost)
    if (isPrivateIp) {
      const subnetPrefix = currentHost.substring(0, currentHost.lastIndexOf('.') + 1)
      candidateSubnets.push(subnetPrefix)
    } else if (isLocal(currentHost)) {
      // 仅在本机开发环境（localhost/127.0.0.1）时，兜底常见家庭局域网网段；
      // 若当前通过外部域名访问，不盲扫 192.168 网段，避免发起海量无效请求
      candidateSubnets.push('192.168.1.', '192.168.0.')
    }

    const lanPorts = [6806, 6517]

    for (const subnet of candidateSubnets) {
      if (signal?.aborted) return discoveredList

      // 生成候选 IP（优先检测 2~254）
      const ipSuffixes: number[] = []
      for (let i = 2; i <= 254; i++) {
        ipSuffixes.push(i)
      }

      // 分批并发探测，避免瞬间占用过多网络连接与代理队列
      const batchSize = 20
      for (let b = 0; b < ipSuffixes.length; b += batchSize) {
        if (signal?.aborted) return discoveredList

        const currentBatch = ipSuffixes.slice(b, b + batchSize)
        const batchTasks: Promise<void>[] = []

        for (const suffix of currentBatch) {
          const ip = `${subnet}${suffix}`
          if (ip === currentHost) continue

          for (const port of lanPorts) {
            batchTasks.push(
              this.checkIsSiyuanInstance(`http://${ip}:${port}`, 400, signal).then((res) => {
                if (res && !signal?.aborted) {
                  addInstance(res)
                }
              }),
            )
          }
        }

        await Promise.all(batchTasks)
      }
    }

    return discoveredList
  }

  /**
   * 梯级自动探测局域网或本机的另一个思源实例（兼容旧接口）
   * @param signal 中止信号
   */
  public static async autoDiscoverInstance(signal?: AbortSignal): Promise<DiscoveredInstance | null> {
    const list = await this.autoDiscoverInstances(signal)
    return list.length > 0 ? list[0] : null
  }
}
