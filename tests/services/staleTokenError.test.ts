import {
  describe,
  expect,
  it,
} from 'vitest'

import {
  isStaleTokenError,
  STALE_TOKEN_HINT,
} from '@/services/targetClient'

describe('残留 Token 401 容错判定（RF-003）', () => {
  it('提示子串与三处历史魔法字符串逐字节一致', () => {
    // 该子串历史上散布在 transportService.ts / SettingDialog.vue / index.ts 三处
    expect(STALE_TOKEN_HINT).toBe('清空 API Token')
  })

  it('判定 fetchTargetNotebooks 的残留 Token 引导错误为 true', () => {
    const err = new Error('目标实例未开启鉴权（或无需 Token），当前填写的 API Token 不匹配导致 401。请清空 API Token 后重试')
    expect(isStaleTokenError(err)).toBe(true)
  })

  it('任意包含提示子串的错误消息均判定为 true', () => {
    expect(isStaleTokenError(new Error('前置日志 清空 API Token 后缀'))).toBe(true)
    expect(isStaleTokenError({ message: 'xxx 清空 API Token yyy' })).toBe(true)
  })

  it('其他错误判定为 false', () => {
    expect(isStaleTokenError(new Error('API Token 鉴权失败 (HTTP 401)'))).toBe(false)
    // 故意传空消息：验证判定不因空文案误报
    // eslint-disable-next-line unicorn/error-message
    expect(isStaleTokenError(new Error(''))).toBe(false)
    expect(isStaleTokenError({ message: undefined })).toBe(false)
    expect(isStaleTokenError({})).toBe(false)
  })

  it('非对象输入判定为 false，不抛异常', () => {
    expect(isStaleTokenError(null)).toBe(false)
    expect(isStaleTokenError(undefined)).toBe(false)
    expect(isStaleTokenError('清空 API Token')).toBe(false)
    expect(isStaleTokenError(42)).toBe(false)
  })
})
