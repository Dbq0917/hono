/**
 * @module
 * Language module for Hono.
 */
import type { Context } from '../../context'
import { setCookie, getCookie } from '../../helper/cookie'
import type { MiddlewareHandler } from '../../types'
import { parseAccept } from '../../utils/accept'

export type DetectorType = 'path' | 'querystring' | 'cookie' | 'header'
export type CacheType = 'cookie'

export interface DetectorOptions {
  /** Order of language detection strategies */
  order: DetectorType[]
  /** Query parameter name for language */
  lookupQueryString: string
  /** Cookie name for language */
  lookupCookie: string
  /** Index in URL path where language code appears */
  lookupFromPathIndex: number
  /** Header key for language detection */
  lookupFromHeaderKey: string
  /** Caching strategies */
  caches: CacheType[] | false
  /** Cookie configuration options */
  cookieOptions?: {
    domain?: string
    path?: string
    sameSite?: 'Strict' | 'Lax' | 'None'
    secure?: boolean
    maxAge?: number
    httpOnly?: boolean
  }
  /** Whether to ignore case in language codes */
  ignoreCase: boolean
  /** Default language if none detected */
  fallbackLanguage: string
  /** List of supported language codes */
  supportedLanguages: string[]
  /** Optional function to transform detected language codes */
  convertDetectedLanguage?: (lang: string) => string
  /** Enable debug logging */
  debug?: boolean
}

export interface LanguageVariables {
  language: string
}

export const DEFAULT_OPTIONS: DetectorOptions = {
  order: ['querystring', 'cookie', 'header'],
  lookupQueryString: 'lang',
  lookupCookie: 'language',
  lookupFromHeaderKey: 'accept-language',
  lookupFromPathIndex: 0,
  caches: ['cookie'],
  ignoreCase: true,
  fallbackLanguage: 'en',
  supportedLanguages: ['en'],
  cookieOptions: {
    sameSite: 'Strict',
    secure: true,
    maxAge: 365 * 24 * 60 * 60,
    httpOnly: true,
  },
  debug: false,
}
/**
 * Parse Accept-Language header values with quality scores
 * @param header Accept-Language header string
 * @returns Array of parsed languages with quality scores
 */
export function parseAcceptLanguage(header: string): Array<{ lang: string; q: number }> {
  return parseAccept(header).map(({ type, q }) => ({ lang: type, q }))
}

/**
 * Validate and normalize language codes
 * @param lang Language code to normalize
 * @param options Detector options
 * @returns Normalized language code or undefined
 */
export const normalizeLanguage = (
  lang: string | null | undefined,
  options: DetectorOptions
): string | undefined => {
  if (!lang) {
    return undefined
  }

  try {
    let normalizedLang = lang.trim()
    if (options.convertDetectedLanguage) {
      normalizedLang = options.convertDetectedLanguage(normalizedLang)
    }

    const compLang = options.ignoreCase ? normalizedLang.toLowerCase() : normalizedLang
    const compSupported = options.supportedLanguages.map((l) =>
      options.ignoreCase ? l.toLowerCase() : l
    )

    // Exact match
    const exactIndex = compSupported.indexOf(compLang)
    if (exactIndex !== -1) {
      return options.supportedLanguages[exactIndex]
    }

    // Progressive truncation (RFC 4647 Lookup)
    let longestMatchIndex = -1
    let longestMatchLength = -1
    for (let i = 0; i < compSupported.length; i++) {
      const candidate = compSupported[i]
      if (
        candidate.length < compLang.length &&
        candidate.length > longestMatchLength &&
        compLang.startsWith(candidate) &&
        compLang[candidate.length] === '-'
      ) {
        longestMatchIndex = i
        longestMatchLength = candidate.length
      }
    }
    if (longestMatchIndex !== -1) {
      return options.supportedLanguages[longestMatchIndex]
    }

    return undefined
  } catch {
    return undefined
  }
}

/**
 * Detects language from query parameter
 */
export const detectFromQuery = (c: Context, options: DetectorOptions): string | undefined => {
  const query = c.req.query(options.lookupQueryString)
  return normalizeLanguage(query, options)
}

/**
 * Detects language from cookie
 */
export const detectFromCookie = (c: Context, options: DetectorOptions): string | undefined => {
  const cookie = getCookie(c, options.lookupCookie)
  return normalizeLanguage(cookie, options)
}

/**
 * Detects language from Accept-Language header
 */
export function detectFromHeader(c: Context, options: DetectorOptions): string | undefined {
  try {
    const acceptLanguage = c.req.header(options.lookupFromHeaderKey)
    if (!acceptLanguage) {
      return undefined
    }

    const languages = parseAcceptLanguage(acceptLanguage)
    for (const { lang, q } of languages) {
      // A quality value of 0 means the language is explicitly rejected
      // (RFC 9110 §12.5.4), so it must not be detected.
      if (q === 0) {
        continue
      }
      const normalizedLang = normalizeLanguage(lang, options)
      if (normalizedLang) {
        return normalizedLang
      }
    }
    return undefined
  } catch {
    return undefined
  }
}

/**
 * Detects language from URL path
 */
export function detectFromPath(c: Context, options: DetectorOptions): string | undefined {
  const url = new URL(c.req.url)
  const pathSegments = url.pathname.split('/').filter(Boolean)
  const langSegment = pathSegments[options.lookupFromPathIndex]
  return normalizeLanguage(langSegment, options)
}

/**
 * Collection of all language detection strategies
 */
export const detectors = {
  querystring: detectFromQuery,
  cookie: detectFromCookie,
  header: detectFromHeader,
  path: detectFromPath,
} as const

/** Type for detector functions */
export type DetectorFunction = (c: Context, options: DetectorOptions) => string | undefined

/** Type-safe detector map */
export type Detectors = Record<keyof typeof detectors, DetectorFunction>

/**
 * Validate detector options
 * @param options Detector options to validate
 * @throws Error if options are invalid
 */
export function validateOptions(options: DetectorOptions): void {
  if (!options.supportedLanguages.includes(options.fallbackLanguage)) {
    throw new Error('Fallback language must be included in supported languages')
  }

  if (options.lookupFromPathIndex < 0) {
    throw new Error('Path index must be non-negative')
  }

  if (!options.order.every((detector) => Object.keys(detectors).includes(detector))) {
    throw new Error('Invalid detector type in order array')
  }
}

/**
 * Cache detected language
 */
function cacheLanguage(c: Context, language: string, options: DetectorOptions): void {
  if (!Array.isArray(options.caches) || !options.caches.includes('cookie')) {
    return
  }

  try {
    setCookie(c, options.lookupCookie, language, options.cookieOptions)
  } catch (error) {
    if (options.debug) {
      console.error('Failed to cache language:', error)
    }
  }
}

const CONTENT_LANGUAGE_HEADER = 'Content-Language'
const VARY_HEADER = 'Vary'

/** RFC 9110 token characters, used to validate a request header field name */
const TOKEN_REGEXP = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/**
 * Detectors that represent an explicit language choice made in the URL.
 * Only those choices are persisted in the language cookie.
 */
const EXPLICIT_SELECTION_DETECTORS: readonly DetectorType[] = ['path', 'querystring']

const isExplicitLanguageSelection = (source: DetectorType): boolean =>
  EXPLICIT_SELECTION_DETECTORS.includes(source)

/**
 * Merge directives into a `Vary` header value. Directives already present on
 * the response (for example ones written by the application or another
 * middleware such as Compress) are preserved. Field names are
 * case-insensitive (RFC 9110), so de-duplication is case-insensitive while
 * the first spelling is kept. A wildcard `*` dominates every other directive.
 */
function mergeVaryHeader(headers: Headers, directives: string[]): void {
  const merged: string[] = []
  const seen = new Set<string>()

  const addDirective = (directive: string): void => {
    const token = directive.trim()
    if (!token || merged[0] === '*') {
      return
    }
    if (token === '*') {
      merged.length = 0
      seen.clear()
      merged.push('*')
      seen.add('*')
      return
    }
    const key = token.toLowerCase()
    if (seen.has(key)) {
      return
    }
    seen.add(key)
    merged.push(token)
  }

  for (const directive of (headers.get(VARY_HEADER) ?? '').split(',')) {
    addDirective(directive)
  }
  for (const directive of directives) {
    addDirective(directive)
  }

  if (merged.length > 0) {
    headers.set(VARY_HEADER, merged.join(', '))
  }
}

/**
 * Request headers that participated in language negotiation and must be
 * advertised through `Vary` so shared caches (CDNs) keep language variants
 * separate. Path segments and query parameters are part of the URL and already
 * distinguish cache keys, so they need no `Vary` directive.
 */
function getLanguageVaryDirectives(options: DetectorOptions): string[] {
  const directives: string[] = []
  for (const detectorName of options.order) {
    if (detectorName === 'header') {
      const headerKey = options.lookupFromHeaderKey.trim()
      if (!TOKEN_REGEXP.test(headerKey)) {
        directives.push('Accept-Language')
      } else if (headerKey.toLowerCase() === 'accept-language') {
        // Use the canonical field-name spelling so Vary reads as the standard
        // language negotiation directive regardless of the configured casing.
        directives.push('Accept-Language')
      } else {
        directives.push(headerKey)
      }
    }
  }
  return directives
}

/**
 * Make the negotiated language visible to clients and shared caches.
 * `Content-Language` carries the resolved language and `Vary` declares the
 * negotiation dimensions. Headers the application already wrote are merged
 * with rather than overwritten.
 */
function exposeLanguageHeaders(c: Context, options: DetectorOptions, language: string): void {
  const headers = c.res.headers

  if (!headers.has(CONTENT_LANGUAGE_HEADER)) {
    headers.set(CONTENT_LANGUAGE_HEADER, language)
  }

  mergeVaryHeader(headers, getLanguageVaryDirectives(options))
}

/**
 * Detect language from request
 */
const detectLanguage = (c: Context, options: DetectorOptions): string => {
  let detectedLang: string | undefined
  let detectedSource: DetectorType | undefined

  for (const detectorName of options.order) {
    const detector = detectors[detectorName]

    try {
      detectedLang = detector(c, options)
      if (detectedLang) {
        detectedSource = detectorName
        if (options.debug) {
          console.log(`Language detected from ${detectorName}: ${detectedLang}`)
        }
        break
      }
    } catch (error) {
      if (options.debug) {
        console.error(`Error in ${detectorName} detector:`, error)
      }
      continue
    }
  }

  const finalLang = detectedLang || options.fallbackLanguage

  // The cookie persists an explicit visitor choice expressed through the URL
  // (a language path segment or a query parameter). A language negotiated from
  // Accept-Language or read from an existing cookie is scoped to this request:
  // emitting Set-Cookie on that shared response could let a CDN cache and
  // replay one visitor's language to other users.
  if (
    detectedLang &&
    detectedSource &&
    isExplicitLanguageSelection(detectedSource) &&
    options.caches
  ) {
    cacheLanguage(c, finalLang, options)
  }

  return finalLang
}

/**
 * Language detector middleware factory
 * @param userOptions Configuration options for the language detector
 * @returns Hono middleware function
 *
 * @example
 * ```ts
 * type Variables = LanguageVariables
 * const app = new Hono<{ Variables: Variables }>()
 *
 * app.use(
 *   languageDetector({
 *     supportedLanguages: ['en', 'ja'], // Must include fallback
 *     fallbackLanguage: 'en', // Required
 *   })
 * )
 *
 * app.get('/', (c) => {
 *   const lang = c.get('language')
 *   return c.text(`Current language: ${lang}`)
 * })
 * ```
 *
 * The resolved language is also exposed on the response as
 * `Content-Language`, and `Vary` is merged with the negotiation request
 * headers (for example `Accept-Language`) so shared caches such as CDNs can
 * keep language variants separate. Headers already set by the application are
 * preserved. The `language` cookie is only written when the language was
 * explicitly selected through a path segment or a query parameter; languages
 * negotiated from `Accept-Language` or an existing cookie do not set it, so
 * public responses are not polluted with a per-visitor cookie.
 */
export const languageDetector = (userOptions: Partial<DetectorOptions>): MiddlewareHandler => {
  const options: DetectorOptions = {
    ...DEFAULT_OPTIONS,
    ...userOptions,
    cookieOptions: {
      ...DEFAULT_OPTIONS.cookieOptions,
      ...userOptions.cookieOptions,
    },
  }

  validateOptions(options)

  return async function languageDetector(ctx, next) {
    const lang = detectLanguage(ctx, options)
    ctx.set('language', lang)
    await next()
    exposeLanguageHeaders(ctx, options, lang)
  }
}
