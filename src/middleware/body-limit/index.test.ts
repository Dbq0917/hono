import { bodyLimit } from '.'
import { Hono } from '../../hono'

const buildRequestInit = (init: RequestInit = {}): RequestInit & { duplex: 'half' } => {
  const headers: Record<string, string> = {
    'Content-Type': 'text/plain',
  }
  if (typeof init.body === 'string') {
    headers['Content-Length'] = init.body.length.toString()
  }
  return {
    method: 'POST',
    headers,
    body: null,
    ...init,
    duplex: 'half',
  }
}

describe('Body Limit Middleware', () => {
  let app: Hono

  const exampleText = 'hono is so hot' // 14byte
  const exampleText2 = 'hono is so hot and cute' // 23byte

  beforeEach(() => {
    app = new Hono()
    app.use('*', bodyLimit({ maxSize: 14 }))
    app.get('/', (c) => c.text('index'))
    app.post('/body-limit-15byte', async (c) => {
      return c.text(await c.req.raw.text())
    })
  })

  describe('GET request', () => {
    it('should return 200 response', async () => {
      const res = await app.request('/')
      expect(res).not.toBeNull()
      expect(res.status).toBe(200)
      expect(await res.text()).toBe('index')
    })
  })

  describe('POST request', () => {
    describe('string body', () => {
      it('should return 200 response', async () => {
        const res = await app.request('/body-limit-15byte', buildRequestInit({ body: exampleText }))

        expect(res).not.toBeNull()
        expect(res.status).toBe(200)
        expect(await res.text()).toBe(exampleText)
      })

      it('should return 413 response', async () => {
        const res = await app.request(
          '/body-limit-15byte',
          buildRequestInit({ body: exampleText2 })
        )

        expect(res).not.toBeNull()
        expect(res.status).toBe(413)
        expect(await res.text()).toBe('Payload Too Large')
      })
    })

    describe('ReadableStream body', () => {
      it('should return 200 response', async () => {
        const contents = ['a', 'b', 'c']
        const stream = new ReadableStream({
          start(controller) {
            while (contents.length) {
              controller.enqueue(new TextEncoder().encode(contents.shift() as string))
            }
            controller.close()
          },
        })
        const res = await app.request('/body-limit-15byte', buildRequestInit({ body: stream }))

        expect(res).not.toBeNull()
        expect(res.status).toBe(200)
        expect(await res.text()).toBe('abc')
      })

      it('should pass a body sent in many tiny chunks', async () => {
        const app = new Hono()
        app.use('*', bodyLimit({ maxSize: 10000 }))
        app.post('/', async (c) => c.text(String((await c.req.text()).length)))
        const stream = new ReadableStream({
          start(controller) {
            for (let i = 0; i < 10000; i++) {
              controller.enqueue(new Uint8Array([120]))
            }
            controller.close()
          },
        })
        const res = await app.request('/', buildRequestInit({ body: stream }))

        expect(res.status).toBe(200)
        expect(await res.text()).toBe('10000')
      })

      it('should return 413 response', async () => {
        const readSpy = vi.fn().mockImplementation(() => {
          return {
            done: false,
            value: new TextEncoder().encode(exampleText),
          }
        })
        const stream = new ReadableStream()
        vi.spyOn(stream, 'getReader').mockReturnValue({
          read: readSpy,
          releaseLock: vi.fn(),
        } as unknown as ReadableStreamDefaultReader)
        const res = await app.request('/body-limit-15byte', buildRequestInit({ body: stream }))

        expect(res).not.toBeNull()
        expect(res.status).toBe(413)
        expect(readSpy).toHaveBeenCalledTimes(2)
        expect(await res.text()).toBe('Payload Too Large')
      })
    })
  })

  describe('custom error handler', () => {
    beforeEach(() => {
      app = new Hono()
      app.post(
        '/text-limit-15byte-custom',
        bodyLimit({
          maxSize: 15,
          onError: (c) => {
            return c.text('no', 413)
          },
        }),
        (c) => {
          return c.text('yes')
        }
      )
    })

    it('should return the custom error handler', async () => {
      const res = await app.request(
        '/text-limit-15byte-custom',
        buildRequestInit({ body: exampleText2 })
      )

      expect(res).not.toBeNull()
      expect(res.status).toBe(413)
      expect(await res.text()).toBe('no')
    })
  })

  describe('Transfer-Encoding and Content-Length headers', () => {
    beforeEach(() => {
      app = new Hono()
      app.use('*', bodyLimit({ maxSize: 10 }))
      app.post('/test', async (c) => {
        return c.text(await c.req.text())
      })
    })

    it('should prioritize Transfer-Encoding over Content-Length', async () => {
      // Create a chunked body that exceeds the limit
      const largeContent = 'this is a large content that exceeds 10 bytes'
      const chunks = [largeContent.slice(0, 20), largeContent.slice(20)]

      const stream = new ReadableStream({
        start(controller) {
          chunks.forEach((chunk) => {
            controller.enqueue(new TextEncoder().encode(chunk))
          })
          controller.close()
        },
      })

      const res = await app.request('/test', {
        method: 'POST',
        headers: {
          'Content-Length': '5', // Small content-length (bypass attempt)
          'Transfer-Encoding': 'chunked', // But chunked encoding with large content
        },
        body: stream,
        duplex: 'half',
      } as RequestInit)

      // Should reject based on actual chunked content size, not Content-Length
      expect(res.status).toBe(413)
    })

    it('should handle only Content-Length header correctly', async () => {
      const smallContent = 'small'
      const res = await app.request('/test', buildRequestInit({ body: smallContent }))

      expect(res.status).toBe(200)
      expect(await res.text()).toBe(smallContent)
    })

    it('should handle only Transfer-Encoding header correctly', async () => {
      const content = 'test'
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(content))
          controller.close()
        },
      })

      const res = await app.request('/test', {
        method: 'POST',
        headers: {
          'Transfer-Encoding': 'chunked',
        },
        body: stream,
        duplex: 'half',
      } as RequestInit)

      expect(res.status).toBe(200)
      expect(await res.text()).toBe(content)
    })
  })

  describe('chunked body bypass scenarios', () => {
    const handler = vi.fn()

    const buildOversizedRequestInit = (): RequestInit & { duplex: 'half' } => ({
      method: 'POST',
      headers: { 'Transfer-Encoding': 'chunked' },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('1234'))
          controller.enqueue(new TextEncoder().encode('5678901234567890'))
          controller.close()
        },
      }),
      duplex: 'half',
    })

    beforeEach(() => {
      handler.mockReset()
      app = new Hono()
      app.use('*', bodyLimit({ maxSize: 8 }))
      app.post('/no-read', (c) => {
        handler()
        return c.text('NO-READ-OK')
      })
      app.post('/partial-read', async (c) => {
        handler()
        const reader = c.req.raw.body?.getReader()
        const chunk = reader ? await reader.read() : { value: undefined }
        return c.text(new TextDecoder().decode(chunk.value))
      })
      app.post('/swallow-error', async (c) => {
        handler()
        const body = c.req.raw.body
        if (!body) {
          return c.text('no body')
        }
        const reader = body.getReader()
        let seen = ''
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) {
              break
            }
            seen += new TextDecoder().decode(value)
          }
        } catch {
          // intentionally swallow read errors
        }
        return c.text(`processed:${seen}`)
      })
    })

    it('should reject when handler does not read the body', async () => {
      const res = await app.request('/no-read', buildOversizedRequestInit())
      expect(res.status).toBe(413)
      expect(handler).not.toHaveBeenCalled()
    })

    it('should reject when handler reads only the first chunk', async () => {
      const res = await app.request('/partial-read', buildOversizedRequestInit())
      expect(res.status).toBe(413)
      expect(handler).not.toHaveBeenCalled()
    })

    it('should reject when handler swallows body read errors', async () => {
      const res = await app.request('/swallow-error', buildOversizedRequestInit())
      expect(res.status).toBe(413)
      expect(handler).not.toHaveBeenCalled()
    })
  })

  describe('rebuilt request headers and repeated reads', () => {
    const formData = new FormData()
    formData.append('field', 'value')
    formData.append(
      'blob',
      new Blob(['x'.repeat(200 * 1024)], { type: 'application/octet-stream' })
    )

    let originalStream: ReadableStream

    const buildChunkedFormRequest = async (): Promise<Request> => {
      const prepared = new Request('http://localhost/upload', { method: 'POST', body: formData })
      const bytes = new Uint8Array(await prepared.arrayBuffer())
      originalStream = new ReadableStream({
        start(controller) {
          const chunkSize = 200 * 1024
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            controller.enqueue(bytes.subarray(offset, offset + chunkSize))
          }
          controller.close()
        },
      })
      return new Request('http://localhost/upload', {
        method: 'POST',
        headers: {
          'Transfer-Encoding': 'chunked',
          'Content-Type': prepared.headers.get('Content-Type') as string,
        },
        body: originalStream,
        duplex: 'half',
      } as RequestInit)
    }

    let app: Hono
    let result: {
      transferEncoding: string | null
      contentLength: string | null
      contentType: string | null
      bodyLocked: boolean
      oldStreamLocked: boolean
      accessLogRead: string
      firstRead: string
      secondRead: string
      parsedField: string
      parsedBlobSize: number
    }

    beforeEach(async () => {
      app = new Hono()
      app.use('*', bodyLimit({ maxSize: 1024 * 1024 }))
      app.post('/upload', async (c) => {
        // An outer access log takes its own independent read of the raw body.
        const accessLogRead = await c.req.raw.clone().text()
        const bodyLocked = c.req.raw.body?.locked ?? false
        const oldStreamLocked = originalStream.locked
        const firstRead = await c.req.text()
        // The body must remain readable a second time through the request API.
        const secondRead = await c.req.text()
        const body = await c.req.parseBody()
        result = {
          transferEncoding: c.req.raw.headers.get('transfer-encoding'),
          contentLength: c.req.raw.headers.get('content-length'),
          contentType: c.req.raw.headers.get('content-type'),
          bodyLocked,
          oldStreamLocked,
          accessLogRead,
          firstRead,
          secondRead,
          parsedField: body.field as string,
          parsedBlobSize: (body.blob as File).size,
        }
        return c.text('ok')
      })

      const res = await app.request(await buildChunkedFormRequest())
      expect(res.status).toBe(200)
    })

    it('rewrites the framing headers of the rebuilt request', () => {
      expect(result.transferEncoding).toBeNull()
      expect(result.contentLength).toBe(String(new TextEncoder().encode(result.firstRead).length))
      expect(result.contentType).toMatch(/^multipart\/form-data; boundary=/)
    })

    it('leaves the rebuilt stream unlocked and keeps the body repeatable', () => {
      expect(result.bodyLocked).toBe(false)
      expect(result.oldStreamLocked).toBe(false)
      expect(result.accessLogRead).toBe(result.firstRead)
    })

    it('preserves the form type, fields and file after rebuilding', () => {
      expect(result.secondRead).toBe(result.firstRead)
      expect(result.firstRead.length).toBeGreaterThan(200 * 1024)
      expect(result.parsedField).toBe('value')
      expect(result.parsedBlobSize).toBe(200 * 1024)
    })
  })
})
