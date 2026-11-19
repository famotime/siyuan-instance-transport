import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { TransportService } from '@/services/transportService'

// `siyuan` 包在测试环境不可用（纯类型包，运行时由思源宿主提供），统一 mock
vi.mock('siyuan', () => ({
  fetchSyncPost: vi.fn(async () => ({
    code: 0,
    data: null,
    msg: '',
  })),
}))

describe('transportService.normalizePath（重构前基线）', () => {
  it('空值与空串返回根路径', () => {
    expect(TransportService.normalizePath(undefined)).toBe('/')
    expect(TransportService.normalizePath('')).toBe('/')
    expect(TransportService.normalizePath('   ')).toBe('/')
  })

  it('缺少前导斜杠时补全', () => {
    expect(TransportService.normalizePath('接收目录')).toBe('/接收目录')
    expect(TransportService.normalizePath('A/B')).toBe('/A/B')
  })

  it('去除尾部斜杠（根路径除外）', () => {
    expect(TransportService.normalizePath('/A/B/')).toBe('/A/B')
    expect(TransportService.normalizePath('/')).toBe('/')
    expect(TransportService.normalizePath('//')).toBe('/')
  })

  it('反斜杠归一化为正斜杠', () => {
    expect(TransportService.normalizePath('\\A\\B')).toBe('/A/B')
    expect(TransportService.normalizePath('A\\B\\')).toBe('/A/B')
  })

  it('折叠连续斜杠', () => {
    expect(TransportService.normalizePath('/a//b///c')).toBe('/a/b/c')
    expect(TransportService.normalizePath('//a')).toBe('/a')
  })
})

describe('transportService.cleanBaseUrl（重构前基线）', () => {
  it('去除末尾斜杠', () => {
    expect(TransportService.cleanBaseUrl('http://127.0.0.1:6806/')).toBe('http://127.0.0.1:6806')
    expect(TransportService.cleanBaseUrl('http://127.0.0.1:6806///')).toBe('http://127.0.0.1:6806')
  })

  it('去除首尾空白', () => {
    expect(TransportService.cleanBaseUrl('  http://192.168.1.5:6806  ')).toBe('http://192.168.1.5:6806')
  })

  it('空值返回空串', () => {
    expect(TransportService.cleanBaseUrl('')).toBe('')
    expect(TransportService.cleanBaseUrl('   ')).toBe('')
    expect(TransportService.cleanBaseUrl(undefined as unknown as string)).toBe('')
  })
})

describe('transportService.isMixedContent（重构前基线）', () => {
  beforeEach(() => {
    window.happyDOM?.setURL('https://siyuan.example.com')
  })

  it('hTTPS 页面指向 HTTP 目标时命中', () => {
    expect(TransportService.isMixedContent('http://127.0.0.1:6806')).toBe(true)
    expect(TransportService.isMixedContent('HTTP://192.168.1.5')).toBe(true)
  })

  it('hTTPS 页面指向 HTTPS 目标时不命中', () => {
    expect(TransportService.isMixedContent('https://siyuan.example.com')).toBe(false)
  })

  it('hTTP 页面指向 HTTP 目标时不命中', () => {
    window.happyDOM?.setURL('http://127.0.0.1:6806')
    expect(TransportService.isMixedContent('http://192.168.1.5')).toBe(false)
  })
})
