/**
 * @module
 * Timeout Middleware for Hono.
 */

import type { Context } from '../../context'
import { HTTPException } from '../../http-exception'
import type { MiddlewareHandler } from '../../types'

export type HTTPExceptionFunction = (context: Context) => HTTPException

const defaultTimeoutException = new HTTPException(504, {
  message: 'Gateway Timeout',
})

/**
 * Timeout Middleware for Hono.
 *
 * @param {number} duration - The timeout duration in milliseconds.
 * @param {HTTPExceptionFunction | HTTPException} [exception=defaultTimeoutException] - The exception to throw when the timeout occurs. Can be a function that returns an HTTPException or an HTTPException object.
 * @returns {MiddlewareHandler} The middleware handler function.
 *
 * @example
 * ```ts
 * const app = new Hono()
 *
 * app.use(
 *   '/long-request',
 *   timeout(5000) // Set timeout to 5 seconds
 * )
 *
 * app.get('/long-request', async (c) => {
 *   await someLongRunningFunction()
 *   return c.text('Completed within time limit')
 * })
 * ```
 */
export const timeout = (
  duration: number,
  exception: HTTPExceptionFunction | HTTPException = defaultTimeoutException
): MiddlewareHandler => {
  return async function timeout(context, next) {
    // Propagate cancellation downstream: handlers see a request whose signal
    // fires when the deadline hits (or the client disconnects), so in-flight
    // work such as database queries or upstream fetches can be aborted.
    const controller = new AbortController()
    const requestSignal = context.req.raw.signal
    const abortOnRequestCancel = () => controller.abort(requestSignal.reason)
    if (requestSignal.aborted) {
      abortOnRequestCancel()
    } else {
      requestSignal.addEventListener('abort', abortOnRequestCancel, { once: true })
    }
    if (!context.req.raw.bodyUsed) {
      context.req.raw = new Request(context.req.raw, { signal: controller.signal })
    }

    let timer: number | undefined
    let timedOut = false
    const timeoutPromise = new Promise<void>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        const resolvedException = typeof exception === 'function' ? exception(context) : exception
        controller.abort(resolvedException)
        reject(resolvedException)
      }, duration) as unknown as number
    })

    const handlerPromise = next()
    try {
      await Promise.race([handlerPromise, timeoutPromise])
    } catch (error) {
      if (timedOut) {
        // The handler is still running after the response was sent. Observe
        // its late rejection so it cannot surface as an unhandled rejection.
        handlerPromise.catch(() => {})
      }
      throw error
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      requestSignal.removeEventListener('abort', abortOnRequestCancel)
    }
  }
}
