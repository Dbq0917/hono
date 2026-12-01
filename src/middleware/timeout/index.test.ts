import type { HTTPExceptionFunction } from '.'
import { timeout } from '.'
import type { Context } from '../../context'
import { Hono } from '../../hono'
import { HTTPException } from '../../http-exception'

describe('Timeout API', () => {
  const app = new Hono()

  app.use('/slow-endpoint', timeout(1000))
  app.use(
    '/slow-endpoint/custom',
    timeout(
      1100,
      () => new HTTPException(408, { message: 'Request timeout. Please try again later.' })
    )
  )
  const exception500: HTTPExceptionFunction = (context: Context) =>
    new HTTPException(500, { message: `Internal Server Error at ${context.req.path}` })
  app.use('/slow-endpoint/error', timeout(1200, exception500))
  app.use('/normal-endpoint', timeout(1000))
  app.use('/slow-endpoint/late-error', timeout(1000))

  app.get('/slow-endpoint', async (c) => {
    await new Promise((resolve) => setTimeout(resolve, 1100))
    return c.text('This should not show up')
  })

  app.get('/slow-endpoint/custom', async (c) => {
    await new Promise((resolve) => setTimeout(resolve, 1200))
    return c.text('This should not show up')
  })

  app.get('/slow-endpoint/error', async (c) => {
    await new Promise((resolve) => setTimeout(resolve, 1300))
    return c.text('This should not show up')
  })

  app.get('/normal-endpoint', async (c) => {
    await new Promise((resolve) => setTimeout(resolve, 900))
    return c.text('This should not show up')
  })

  app.get('/slow-endpoint/late-error', async () => {
    await new Promise((resolve) => setTimeout(resolve, 1100))
    throw new Error('Handler failed after the timeout response was sent')
  })

  it('Should trigger default timeout exception', async () => {
    const res = await app.request('http://localhost/slow-endpoint')
    expect(res).not.toBeNull()
    expect(res.status).toBe(504)
    expect(await res.text()).toContain('Gateway Timeout')
  })

  it('Should apply custom exception with function', async () => {
    const res = await app.request('http://localhost/slow-endpoint/custom')
    expect(res).not.toBeNull()
    expect(res.status).toBe(408)
    expect(await res.text()).toContain('Request timeout. Please try again later.')
  })

  it('Error timeout with custom status code and message', async () => {
    const res = await app.request('http://localhost/slow-endpoint/error')
    expect(res).not.toBeNull()
    expect(res.status).toBe(500)
    expect(await res.text()).toContain('Internal Server Error at /slow-endpoint/error')
  })

  it('No Timeout should pass', async () => {
    const res = await app.request('http://localhost/normal-endpoint')
    expect(res).not.toBeNull()
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('This should not show up')
  })

  it('Should not raise an unhandled rejection when the handler throws after the timeout', async () => {
    const onUnhandledRejection = vi.fn()
    process.on('unhandledRejection', onUnhandledRejection)
    try {
      const res = await app.request('http://localhost/slow-endpoint/late-error')
      expect(res).not.toBeNull()
      expect(res.status).toBe(504)
      expect(await res.text()).toContain('Gateway Timeout')
      // Give the late handler error a chance to settle
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(onUnhandledRejection).not.toHaveBeenCalled()
    } finally {
      process.removeListener('unhandledRejection', onUnhandledRejection)
    }
  })
})

describe('Timeout abort signal', () => {
  const app = new Hono()

  let abortedReason: unknown = undefined
  let normalRequestAborted: boolean | undefined = undefined

  app.use('/abortable-endpoint', timeout(1000))
  app.use('/fast-endpoint', timeout(1000))

  app.get('/abortable-endpoint', async (c) => {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 2000)
      c.req.raw.signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer)
          abortedReason = c.req.raw.signal.reason
          resolve()
        },
        { once: true }
      )
    })
    return c.text('This should not show up')
  })

  app.get('/fast-endpoint', async (c) => {
    await new Promise((resolve) => setTimeout(resolve, 100))
    normalRequestAborted = c.req.raw.signal.aborted
    return c.text('Completed within time limit')
  })

  it('Should abort the request signal downstream when the timeout occurs', async () => {
    const res = await app.request('http://localhost/abortable-endpoint')
    expect(res).not.toBeNull()
    expect(res.status).toBe(504)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(abortedReason).toBeInstanceOf(HTTPException)
    expect((abortedReason as HTTPException).status).toBe(504)
  })

  it('Should not abort the request signal for requests within the time limit', async () => {
    const res = await app.request('http://localhost/fast-endpoint')
    expect(res).not.toBeNull()
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('Completed within time limit')
    expect(normalRequestAborted).toBe(false)
  })
})
