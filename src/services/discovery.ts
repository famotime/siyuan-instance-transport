/**
 * 思源实例自动探测
 *
 * 探测并发现本机与局域网内运行中的其他思源实例：
 * - 梯级 1：本机端口探测（系统 port.json 动态端口 + 常用固定端口 + 已配置历史端口）
 * - 梯级 2：同局域网网段扫描（仅私网地址或本机开发环境时启用）
 */
/* eslint-disable node/prefer-global/process */
// 插件运行于思源 Electron 宿主，依赖注入的全局 process 探测内核进程存活，无法改为模块导入
import type { DiscoveredInstance } from '@/types/transport'
import {
  cleanBaseUrl,
  postToTarget,
} from '@/services/targetClient'

/**
 * 探测指定地址是否为思源笔记实例
 * @param url 待探测的目标 BaseURL
 * @param timeoutMs 超时毫秒数，默认 600ms
 * @param signal 中止信号
 */
export async function checkIsSiyuanInstance(
  url: string,
  timeoutMs = 600,
  signal?: AbortSignal,
): Promise<DiscoveredInstance | null> {
  const cleanUrl = cleanBaseUrl(url)
  if (!cleanUrl) return null

  try {
    const res = await postToTarget(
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
          const probeAuth = await postToTarget(
            cleanUrl,
            '/api/notebook/lsNotebooks',
            {},
            {},
            Math.min(timeoutMs, 400),
            signal,
          )
          // 若返回 401 或 code !== 0 且提示鉴权错误，说明强制需要 Token
          if (
            probeAuth.status === 401
            || (probeAuth.data && probeAuth.data.code !== 0 && String(probeAuth.data.msg || '').toLowerCase().includes('auth'))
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
export function getLocalSiyuanPortsFromSystem(): number[] {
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
export function isCurrentInstance(url: string): boolean {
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
export async function autoDiscoverInstances(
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
    if (isCurrentInstance(item.url)) {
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
  const detectedSystemPorts = getLocalSiyuanPortsFromSystem()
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

    const primaryRes = await checkIsSiyuanInstance(`${primaryProtocol}://127.0.0.1:${port}`, 400, signal)
    if (primaryRes && !signal?.aborted) {
      addInstance(primaryRes)
      return // 首选协议探测成功，无需再探测备选协议，避免同一实例产生冗余请求与重复项
    }

    if (signal?.aborted) return

    const fallbackRes = await checkIsSiyuanInstance(`${fallbackProtocol}://127.0.0.1:${port}`, 400, signal)
    if (fallbackRes && !signal?.aborted) {
      addInstance(fallbackRes)
    }
  })

  await Promise.all(localChecks)

  if (signal?.aborted) return discoveredList

  // 梯级 2：同局域网网段探测
  const candidateSubnets: string[] = []
  const isPrivateIp = /^(?:192\.168\.\d+|10\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+)\.\d+$/.test(currentHost)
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
            checkIsSiyuanInstance(`http://${ip}:${port}`, 400, signal).then((res) => {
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
export async function autoDiscoverInstance(signal?: AbortSignal): Promise<DiscoveredInstance | null> {
  const list = await autoDiscoverInstances(signal)
  return list.length > 0 ? list[0] : null
}
