import type { TargetInstanceConfig, TargetNotebook } from '@/types/transport'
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
      throw new Error('测试实例服务地址不能为空')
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
        throw new Error(`无法连接至测试实例 (${cleanUrl})，请确认测试实例已启动且端口正确`)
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
      throw new Error('未配置目标测试实例地址，请在插件设置中填写')
    }
    if (!config.targetNotebookId) {
      throw new Error('未配置目标笔记本，请在插件设置中选择默认目标笔记本')
    }

    // 1. 在当前正式库实例触发导出为 .sy.zip
    const exportRes = await fetchSyncPost('/api/export/exportSY', { id: docId })
    if (exportRes.code !== 0 || !exportRes.data?.zip) {
      throw new Error(`正式库导出文档失败: ${exportRes.msg || '未知错误'}`)
    }

    // 2. 获取内核导出的临时 zip 文件的二进制流
    const zipUrl = exportRes.data.zip
    const fileRes = await fetch(zipUrl)
    if (!fileRes.ok) {
      throw new Error(`下载导出包失败: ${fileRes.status} ${fileRes.statusText}`)
    }
    const zipBlob = await fileRes.blob()

    // 3. 构造 FormData 并上传至测试实例的 /api/import/importSY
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
      throw new Error(`上传测试库失败: HTTP ${importRes.status}`)
    }

    const importJson = await importRes.json()
    if (importJson.code !== 0) {
      throw new Error(`测试库导入失败: ${importJson.msg || '未知错误'}`)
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
      throw new Error('未配置目标测试实例地址，请在插件设置中填写')
    }
    if (!config.targetNotebookId) {
      throw new Error('未配置目标笔记本，请在插件设置中选择默认目标笔记本')
    }

    // 1. 在当前正式库实例触发批量导出
    const exportRes = await fetchSyncPost('/api/export/exportSYs', { ids: docIds })
    if (exportRes.code !== 0 || !exportRes.data?.zip) {
      throw new Error(`正式库批量导出文档失败: ${exportRes.msg || '未知错误'}`)
    }

    // 2. 获取内核导出的临时 zip 文件的二进制流
    const zipUrl = exportRes.data.zip
    const fileRes = await fetch(zipUrl)
    if (!fileRes.ok) {
      throw new Error(`下载批量导出包失败: ${fileRes.status} ${fileRes.statusText}`)
    }
    const zipBlob = await fileRes.blob()

    // 3. 构造 FormData 并上传至测试实例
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
      throw new Error(`上传测试库失败: HTTP ${importRes.status}`)
    }

    const importJson = await importRes.json()
    if (importJson.code !== 0) {
      throw new Error(`测试库导入失败: ${importJson.msg || '未知错误'}`)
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
}
