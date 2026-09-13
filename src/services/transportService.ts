import type { DiscoveredInstance, TargetInstanceConfig, TargetNotebook } from '@/types/transport'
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
      const res = await fetch(`${cleanUrl}/api/notebook/lsNotebooks`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...this.createHeaders(token),
        },
        body: '{}',
      })

      if (!res.ok) {
        throw new Error(`HTTP 状态码异常: ${res.status} ${res.statusText}`)
      }

      const json = await res.json()
      if (json.code !== 0) {
        throw new Error(json.msg || '获取笔记本列表失败，请检查 API Token 是否正确')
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
   * 传送单篇文档到目标实例
   */
  public static async transportDoc(
    docId: string,
    docTitle: string,
    config: TargetInstanceConfig,
  ): Promise<void> {
    const cleanUrl = this.cleanBaseUrl(config.targetUrl)
    if (!cleanUrl) {
      throw new Error('未配置目标实例地址，请在插件设置中填写')
    }
    if (!config.targetNotebookId) {
      throw new Error('未配置目标笔记本，请在插件设置中选择默认目标笔记本')
    }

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

    // 3. 构造 FormData 并上传至目标实例的 /api/import/importSY
    const formData = new FormData()
    const safeTitle = (docTitle || 'document').replace(/[\\/:*?"<>|]/g, '_')
    formData.append('file', zipBlob, `${safeTitle}.sy.zip`)
    formData.append('notebook', config.targetNotebookId)
    formData.append('toPath', '/')

    const importRes = await fetch(`${cleanUrl}/api/import/importSY`, {
      method: 'POST',
      headers: this.createHeaders(config.apiToken),
      body: formData,
    })

    if (!importRes.ok) {
      throw new Error(`上传目标库失败: HTTP ${importRes.status}`)
    }

    const importJson = await importRes.json()
    if (importJson.code !== 0) {
      throw new Error(`目标库导入失败: ${importJson.msg || '未知错误'}`)
    }

    // 4. 联动优化：重载目标端文件树并推送消息提示
    await this.notifyAndReload(cleanUrl, config, docTitle)
  }

  /**
   * 批量传送多篇文档到目标实例
   */
  public static async transportDocs(
    docIds: string[],
    config: TargetInstanceConfig,
  ): Promise<void> {
    if (!docIds.length) return
    if (docIds.length === 1) {
      return this.transportDoc(docIds[0], `批量文档_${docIds[0]}`, config)
    }

    const cleanUrl = this.cleanBaseUrl(config.targetUrl)
    if (!cleanUrl) {
      throw new Error('未配置目标实例地址，请在插件设置中填写')
    }
    if (!config.targetNotebookId) {
      throw new Error('未配置目标笔记本，请在插件设置中选择默认目标笔记本')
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

    // 3. 构造 FormData 并上传至目标实例
    const formData = new FormData()
    formData.append('file', zipBlob, `batch_docs_${Date.now()}.sy.zip`)
    formData.append('notebook', config.targetNotebookId)
    formData.append('toPath', '/')

    const importRes = await fetch(`${cleanUrl}/api/import/importSY`, {
      method: 'POST',
      headers: this.createHeaders(config.apiToken),
      body: formData,
    })

    if (!importRes.ok) {
      throw new Error(`上传目标库失败: HTTP ${importRes.status}`)
    }

    const importJson = await importRes.json()
    if (importJson.code !== 0) {
      throw new Error(`目标库导入失败: ${importJson.msg || '未知错误'}`)
    }

    // 4. 联动优化：重载目标端文件树并推送消息提示
    await this.notifyAndReload(cleanUrl, config, `共 ${docIds.length} 篇文档`)
  }

  /**
   * 目标实例联动：刷新文件树与弹出推送通知
   */
  private static async notifyAndReload(
    cleanUrl: string,
    config: TargetInstanceConfig,
    titleDesc: string,
  ): Promise<void> {
    const headers = {
      'Content-Type': 'application/json',
      ...this.createHeaders(config.apiToken),
    }

    // 异步尝试通知与刷新，不阻断主成功链路
    if (config.autoReloadTree) {
      fetch(`${cleanUrl}/api/ui/reloadFiletree`, {
        method: 'POST',
        headers,
        body: '{}',
      }).catch(() => {})
    }

    if (config.remoteNotify) {
      fetch(`${cleanUrl}/api/notification/pushMsg`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          msg: `已从正式库传送：${titleDesc}`,
          timeout: 4000,
        }),
      }).catch(() => {})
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

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    if (signal) {
      signal.addEventListener('abort', () => controller.abort(), { once: true })
    }

    try {
      const res = await fetch(`${cleanUrl}/api/system/version`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: controller.signal,
      })
      clearTimeout(timer)

      if (res.ok) {
        const json = await res.json().catch(() => null)
        if (json && typeof json === 'object') {
          // 情况 1：未开启鉴权，直接返回版本号
          if (json.code === 0 && typeof json.data === 'string') {
            return {
              url: cleanUrl,
              version: json.data,
              needToken: false,
              isLocal: cleanUrl.includes('127.0.0.1') || cleanUrl.includes('localhost'),
            }
          }
          // 情况 2：开启了鉴权保护，但返回思源标准 JSON 结构（code !== 0 且带 msg）
          if (json.code !== undefined && json.msg !== undefined) {
            return {
              url: cleanUrl,
              needToken: true,
              isLocal: cleanUrl.includes('127.0.0.1') || cleanUrl.includes('localhost'),
            }
          }
        }
      }
    } catch {
      // 超时或连接拒绝等异常静默跳过
    } finally {
      clearTimeout(timer)
    }
    return null
  }

  /**
   * 梯级自动探测局域网或本机的另一个思源实例
   * @param signal 中止信号
   */
  public static async autoDiscoverInstance(signal?: AbortSignal): Promise<DiscoveredInstance | null> {
    // 1. 获取当前实例端口与主机信息，用于排除自身
    const currentPort = window.location.port
      ? Number(window.location.port)
      : (window.location.protocol === 'https:' ? 443 : 80)
    const currentHost = window.location.hostname || '127.0.0.1'

    // 梯级 1：本机常用思源备用端口探测（优先快速命中，<50ms）
    const localPorts = [6517, 6806, 6807, 6808, 6518, 6809].filter((port) => {
      // 严格排除当前运行的本实例端口
      if ((currentHost === '127.0.0.1' || currentHost === 'localhost') && port === currentPort) {
        return false
      }
      return true
    })

    const localChecks = localPorts.map(port =>
      this.checkIsSiyuanInstance(`http://127.0.0.1:${port}`, 400, signal),
    )

    const localResults = await Promise.all(localChecks)
    const foundLocal = localResults.find(item => item !== null)
    if (foundLocal) {
      return foundLocal
    }

    if (signal?.aborted) return null

    // 梯级 2：同局域网网段探测
    const candidateSubnets: string[] = []
    const isPrivateIp = /^(192\.168\.\d+|10\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+)\.\d+$/.test(currentHost)
    if (isPrivateIp) {
      const subnetPrefix = currentHost.substring(0, currentHost.lastIndexOf('.') + 1)
      candidateSubnets.push(subnetPrefix)
    } else {
      // 本机开发环境兜底常见家庭局域网网段
      candidateSubnets.push('192.168.1.', '192.168.0.', '192.168.31.')
    }

    const lanPorts = [6806, 6517]

    for (const subnet of candidateSubnets) {
      if (signal?.aborted) return null

      // 生成候选 IP（优先检测 2~254）
      const ipSuffixes: number[] = []
      for (let i = 2; i <= 254; i++) {
        ipSuffixes.push(i)
      }

      // 分批并发探测，避免瞬间占用过多浏览器连接通道
      const batchSize = 25
      for (let b = 0; b < ipSuffixes.length; b += batchSize) {
        if (signal?.aborted) return null

        const currentBatch = ipSuffixes.slice(b, b + batchSize)
        const batchTasks: Promise<DiscoveredInstance | null>[] = []

        for (const suffix of currentBatch) {
          const ip = `${subnet}${suffix}`
          if (ip === currentHost) continue

          for (const port of lanPorts) {
            batchTasks.push(
              this.checkIsSiyuanInstance(`http://${ip}:${port}`, 500, signal),
            )
          }
        }

        const batchResults = await Promise.all(batchTasks)
        const foundLan = batchResults.find(item => item !== null)
        if (foundLan) {
          return foundLan
        }
      }
    }

    return null
  }
}
