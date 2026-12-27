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
  getFileFromTarget,
  parseGetFileBusinessError,
  putFileToTarget,
} from '@/services/targetClient'

vi.mock('siyuan', async () => {
  const actual = await vi.importActual<typeof import('../mocks/siyuan')>('../mocks/siyuan')
  return {
    ...actual,
    fetchSyncPost: vi.fn(),
  }
})

const mockedFetchSyncPost = vi.mocked(fetchSyncPost)

function setWindowProtocol(protocol: 'http:' | 'https:') {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...window.location,
      protocol,
      hostname: '127.0.0.1',
      port: '6806',
    },
  })
}

describe('targetClient file APIs', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    vi.clearAllMocks()
    setWindowProtocol('http:')
    globalThis.fetch = vi.fn()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    setWindowProtocol('http:')
  })

  describe('parseGetFileBusinessError', () => {
    it('detects negative code business error payloads and falls back to code message', () => {
      expect(parseGetFileBusinessError(JSON.stringify({
        code: -3,
        msg: 'encrypted',
      }))).toEqual({
        code: -3,
        msg: 'encrypted',
      })
      expect(parseGetFileBusinessError(JSON.stringify({
        code: -1,
        msg: '',
      }))).toEqual({
        code: -1,
        msg: '错误码 -1',
      })
    })

    it('returns null for normal AV JSON, positive codes, or non-JSON text', () => {
      expect(parseGetFileBusinessError('{"spec":2,"code":-1,"msg":"ignored"}')).toBeNull()
      expect(parseGetFileBusinessError('{"keyValues":[],"code":-1,"msg":"ignored"}')).toBeNull()
      expect(parseGetFileBusinessError('{"code":0,"msg":"ok"}')).toBeNull()
      expect(parseGetFileBusinessError('plain text')).toBeNull()
    })
  })

  describe('getFileFromTarget', () => {
    it('returns file text on direct fetch success', async () => {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(
        new Response('{"spec":2,"keyValues":[]}', { status: 200 }),
      )

      const res = await getFileFromTarget('http://127.0.0.1:6517/', 'tok-1', '/data/storage/av/a.json')
      expect(res).toEqual({
        ok: true,
        status: 200,
        text: '{"spec":2,"keyValues":[]}',
      })
      expect(globalThis.fetch).toHaveBeenCalledWith(
        'http://127.0.0.1:6517/api/file/getFile',
        expect.objectContaining({
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Token tok-1',
          },
          body: JSON.stringify({ path: '/data/storage/av/a.json' }),
        }),
      )
      expect(mockedFetchSyncPost).not.toHaveBeenCalled()
    })

    it('treats AV JSON containing spec/keyValues as valid content even with negative code field', async () => {
      const avText = '{"code":-1,"msg":"ignored","keyValues":[]}'
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(avText, { status: 200 }))

      const res = await getFileFromTarget('http://127.0.0.1:6517', undefined, '/data/storage/av/a.json')
      expect(res.ok).toBe(true)
      expect(res.text).toBe(avText)
    })

    it('parses HTTP 200 business error body (e.g. encrypted -3)', async () => {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(
        new Response(JSON.stringify({
          code: -3,
          msg: '加密笔记本限制',
        }), { status: 202 }),
      )

      const res = await getFileFromTarget('http://127.0.0.1:6517', undefined, '/data/storage/av/a.json')
      expect(res).toEqual({
        ok: false,
        status: 202,
        text: '',
        errorMsg: '加密笔记本限制',
      })
    })

    it('returns non-2xx error message when response body is JSON', async () => {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(
        new Response(JSON.stringify({ msg: 'file not found' }), { status: 404 }),
      )

      const res = await getFileFromTarget('http://127.0.0.1:6517', undefined, '/missing.json')
      expect(res).toEqual({
        ok: false,
        status: 404,
        text: '',
        errorMsg: 'file not found',
      })
    })

    it('uses kernel proxy directly on Mixed Content and parses proxy business error', async () => {
      setWindowProtocol('https:')
      mockedFetchSyncPost.mockResolvedValueOnce({
        code: 0,
        data: {
          status: 200,
          body: JSON.stringify({
            code: -3,
            msg: '加密受限',
          }),
        },
      } as any)

      const res = await getFileFromTarget('http://127.0.0.1:6517', 'tok-2', '/data/storage/av/a.json', 5000)
      expect(globalThis.fetch).not.toHaveBeenCalled()
      expect(mockedFetchSyncPost).toHaveBeenCalledWith('/api/network/forwardProxy', {
        url: 'http://127.0.0.1:6517/api/file/getFile',
        method: 'POST',
        timeout: 5000,
        contentType: 'application/json',
        headers: [{ Authorization: 'Token tok-2' }],
        payload: { path: '/data/storage/av/a.json' },
      })
      expect(res).toEqual({
        ok: false,
        status: 200,
        text: '',
        errorMsg: '加密受限',
      })
    })

    it('returns timeout error without falling back to kernel proxy on AbortError', async () => {
      const abortErr = new Error('aborted')
      abortErr.name = 'AbortError'
      vi.mocked(globalThis.fetch).mockRejectedValueOnce(abortErr)

      const res = await getFileFromTarget('http://127.0.0.1:6517', undefined, '/slow.json', 5000)
      expect(res.ok).toBe(false)
      expect(res.status).toBe(0)
      expect(res.errorMsg).toContain('超时')
      expect(mockedFetchSyncPost).not.toHaveBeenCalled()
    })

    it('falls back to kernel proxy on CORS/network TypeError', async () => {
      vi.mocked(globalThis.fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))
      mockedFetchSyncPost.mockResolvedValueOnce({
        code: 0,
        data: {
          status: 200,
          body: '{"spec":2,"keyValues":[]}',
        },
      } as any)

      const res = await getFileFromTarget('http://127.0.0.1:6517', undefined, '/a.json')
      expect(mockedFetchSyncPost).toHaveBeenCalledTimes(1)
      expect(res).toEqual({
        ok: true,
        status: 200,
        text: '{"spec":2,"keyValues":[]}',
      })
    })
  })

  describe('putFileToTarget', () => {
    it('uploads string content via direct FormData POST', async () => {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0 }), { status: 200 }),
      )

      const res = await putFileToTarget(
        'http://127.0.0.1:6517',
        'tok-3',
        '/data/storage/av/a.json',
        '{"id":"1"}',
        'a.json',
      )
      expect(res).toEqual({
        ok: true,
        status: 200,
      })
      const [, init] = vi.mocked(globalThis.fetch).mock.calls[0]
      expect(init?.body).toBeInstanceOf(FormData)
      expect((init?.body as FormData).get('path')).toBe('/data/storage/av/a.json')
      expect((init?.body as FormData).get('isDir')).toBe('false')
      expect(mockedFetchSyncPost).not.toHaveBeenCalled()
    })

    it('returns error on HTTP non-2xx and business code failure', async () => {
      vi.mocked(globalThis.fetch)
        .mockResolvedValueOnce(new Response('err', { status: 500 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({
          code: -1,
          msg: 'write denied',
        }), { status: 200 }))

      const r1 = await putFileToTarget('http://127.0.0.1:6517', undefined, '/a.json', '{}', 'a.json')
      expect(r1).toEqual({
        ok: false,
        status: 500,
        errorMsg: 'HTTP 500',
      })

      const r2 = await putFileToTarget('http://127.0.0.1:6517', undefined, '/a.json', '{}', 'a.json')
      expect(r2).toEqual({
        ok: false,
        status: 200,
        errorMsg: 'write denied',
      })
    })

    it('returns timeout error without proxy retry on AbortError', async () => {
      const abortErr = new Error('aborted')
      abortErr.name = 'AbortError'
      vi.mocked(globalThis.fetch).mockRejectedValueOnce(abortErr)

      const res = await putFileToTarget('http://127.0.0.1:6517', undefined, '/a.json', '{}', 'a.json', 4000)
      expect(res.ok).toBe(false)
      expect(res.status).toBe(0)
      expect(res.errorMsg).toContain('超时')
      expect(mockedFetchSyncPost).not.toHaveBeenCalled()
    })

    it('falls back to multipart kernel proxy on TypeError and encodes fields + file', async () => {
      vi.mocked(globalThis.fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))
      mockedFetchSyncPost.mockResolvedValueOnce({
        code: 0,
        data: {
          status: 200,
          body: JSON.stringify({ code: 0 }),
        },
      } as any)

      const res = await putFileToTarget(
        'http://127.0.0.1:6517',
        'tok-4',
        '/data/storage/av/a.json',
        '{"hello":"world"}',
        'a.json',
        12000,
      )
      expect(res).toEqual({
        ok: true,
        status: 200,
      })
      expect(mockedFetchSyncPost).toHaveBeenCalledTimes(1)
      const [apiPath, payload] = mockedFetchSyncPost.mock.calls[0]
      expect(apiPath).toBe('/api/network/forwardProxy')
      expect(payload.url).toBe('http://127.0.0.1:6517/api/file/putFile')
      expect(payload.payloadEncoding).toBe('base64')
      expect(payload.contentType).toMatch(/^multipart\/form-data; boundary=/)
      expect(payload.headers).toEqual([{ Authorization: 'Token tok-4' }])

      const decoded = atob(payload.payload)
      expect(decoded).toContain('name="path"')
      expect(decoded).toContain('/data/storage/av/a.json')
      expect(decoded).toContain('name="isDir"')
      expect(decoded).toContain('filename="a.json"')
      expect(decoded).toContain('{"hello":"world"}')
    })

    it('uses multipart kernel proxy directly on Mixed Content and reports proxy failure', async () => {
      setWindowProtocol('https:')
      mockedFetchSyncPost.mockResolvedValueOnce({
        code: -1,
        msg: 'proxy boom',
      } as any)

      const res = await putFileToTarget('http://127.0.0.1:6517', undefined, '/a.json', '{}', 'a.json')
      expect(globalThis.fetch).not.toHaveBeenCalled()
      expect(res).toEqual({
        ok: false,
        status: 0,
        errorMsg: 'proxy boom',
      })
    })
  })
})
