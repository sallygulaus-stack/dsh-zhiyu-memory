import { readFileSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { contentText, cut, text, unitVector } from './domain.mjs'

const SILICONFLOW = 'https://api.siliconflow.cn/v1'
const DEEPSEEK = 'https://api.deepseek.com/v1'
export const QWEN = 'Qwen/Qwen3-Embedding-8B'
export const DEFAULT_QUERY_TIMEOUT_MS = 1500
const MAX_QUERY_TIMEOUT_MS = 3000

export function queryBudget(value = DEFAULT_QUERY_TIMEOUT_MS) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('embedding.queryTimeoutMs must be a positive integer')
  return Math.min(value, MAX_QUERY_TIMEOUT_MS)
}

export function privateConfig(path) {
  if (!path) return {}
  if (!isAbsolute(path)) throw new Error('private config must use an absolute path')
  const info = statSync(path)
  if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o077))) {
    throw new Error('private config must be a file with owner-only permissions (0600)')
  }
  let value
  try { value = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, '')) }
  catch { throw new Error('invalid private configuration JSON') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid private configuration')
  return value
}

function endpoint(base, route) {
  const url = new URL(base)
  if (url.username || url.password || url.search || url.hash) throw new Error('API URL must not contain credentials, query or hash')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('API requires HTTPS or a loopback HTTP address')
  }
  const path = url.pathname.replace(/\/+$/u, '')
  url.pathname = path.endsWith(`/${route}`) ? path : `${path || '/v1'}/${route}`
  return url
}

class ApiError extends Error {
  constructor(status, dimensions) {
    super(`provider HTTP ${status}`)
    this.status = status
    this.dimensions = dimensions
  }
}

export async function deadline(ms, external, operation) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(Object.assign(new Error(`request timeout (${ms} ms)`), { code: 'timeout' })), ms)
  const signal = external ? AbortSignal.any([external, controller.signal]) : controller.signal
  let onAbort
  try {
    signal.throwIfAborted()
    const aborted = new Promise((_resolve, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    return await Promise.race([operation(signal), aborted])
  } finally {
    clearTimeout(timeout)
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

async function post(fetchImpl, url, apiKey, body, signal) {
  const response = await fetchImpl(url, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const couldBeDimension = (response.status === 400 || response.status === 422) && body.dimensions
    const raw = couldBeDimension ? await response.text() : ''
    if (!couldBeDimension) await response.body?.cancel()
    throw new ApiError(response.status, /dimension|维度/iu.test(raw))
  }
  return response.json()
}

export function embeddingClient(options = {}, fetchImpl = fetch) {
  const url = endpoint(options.baseUrl ?? SILICONFLOW, 'embeddings')
  const model = text(options.model ?? QWEN)
  const apiKey = options.apiKey ?? (url.origin === new URL(SILICONFLOW).origin ? process.env.SILICONFLOW_API_KEY : undefined)
  const dimensions = options.dimensions === null ? null : options.dimensions ?? 1024
  const maxDimensions = options.maxStoredDimensions ?? 1536
  const queryTimeoutMs = queryBudget(options.queryTimeoutMs)
  const localMrl = /^Qwen\/Qwen3-Embedding-(?:8B|4B|0\.6B)$/u.test(model)
  const instruction = text(options.queryInstruction)
  if (!model || !Number.isInteger(maxDimensions) || maxDimensions < 2 || maxDimensions > 2048
    || (dimensions !== null && (!Number.isInteger(dimensions) || dimensions < 2 || dimensions > maxDimensions))) {
    throw new Error('invalid embedding model or dimension budget')
  }
  let omitDimension = false
  return {
    model, queryTimeoutMs,
    profile: `${url.origin}${url.pathname}|${model}|${dimensions ?? 'native'}|${maxDimensions}`,
    enabled: Boolean(apiKey || options.enabled === true || url.protocol === 'http:'),
    async embed(input, { query = false, signal, timeoutMs = query ? queryTimeoutMs : 30_000 } = {}) {
      const values = input.map(item => cut(text(item), query ? 1600 : 8000))
      if (!values.length || values.length > 32 || values.some(item => !item)) throw new Error('invalid embedding batch')
      const payload = { model, input: query && instruction ? values.map(value => `${instruction}\n${value}`) : values, encoding_format: 'float' }
      return deadline(query ? queryBudget(timeoutMs) : timeoutMs, signal, async bounded => {
        let answer
        try {
          answer = await post(fetchImpl, url, apiKey, dimensions && !omitDimension ? { ...payload, dimensions } : payload, bounded)
        } catch (error) {
          if (!dimensions || omitDimension || !(error instanceof ApiError) || !error.dimensions) throw error
          bounded.throwIfAborted()
          answer = await post(fetchImpl, url, apiKey, payload, bounded)
          omitDimension = true
        }
        const vectors = Array(values.length).fill(null)
        let length
        if (!Array.isArray(answer?.data) || answer.data.length !== values.length) throw new Error('embedding batch size mismatch')
        for (const row of answer.data) {
          if (!Number.isInteger(row.index) || row.index < 0 || row.index >= values.length || vectors[row.index]
            || !Array.isArray(row.embedding)) throw new Error('invalid embedding response index')
          let coordinates = row.embedding
          if (localMrl && dimensions && coordinates.length > dimensions) coordinates = coordinates.slice(0, dimensions)
          if (coordinates.length > maxDimensions) throw new Error('returned embedding exceeds storage budget')
          length ??= coordinates.length
          if (coordinates.length !== length) throw new Error('mixed embedding dimensions')
          vectors[row.index] = unitVector(coordinates)
        }
        return vectors
      })
    },
  }
}

export class ExtractionError extends Error {
  constructor(reason) {
    super(reason)
    this.reason = reason
  }
}

export function extractionReason(error) {
  if (error instanceof ExtractionError) return error.reason
  if (error?.code === 'timeout' || error?.name === 'TimeoutError') return 'timeout'
  if (error instanceof SyntaxError) return 'invalid-json'
  return 'http-error'
}

export function backgroundClient(options = {}, fetchImpl = fetch, { fallback = false, timeoutMs = 25_000 } = {}) {
  const url = endpoint(options.baseUrl ?? 'http://127.0.0.1:18088/v1', 'chat/completions')
  const model = text(options.model ?? 'gemini-3.5-flash-lite')
  if (!model) throw new Error('invalid background model')
  const disableThinking = options.disableThinking ?? (fallback ? !/gemini/iu.test(model) : /deepseek-flash/iu.test(model))
  return {
    async extract(instructions, input, signal) {
      const body = {
        model, temperature: 0, max_tokens: 8192,
        ...(disableThinking ? { thinking: { type: 'disabled' } } : {}),
        messages: [{ role: 'system', content: instructions }, { role: 'user', content: JSON.stringify(input) }],
      }
      const answer = await deadline(timeoutMs, signal, bounded => post(fetchImpl, url, options.apiKey, body, bounded))
      const choice = answer?.choices?.[0]
      if (!choice) throw new ExtractionError('invalid-json')
      if (choice.finish_reason !== 'stop') throw new ExtractionError('bad-finish-reason')
      const value = contentText(choice.message).replace(/^```(?:json)?\s*|\s*```$/giu, '')
      const parsed = JSON.parse(value)
      if (!Array.isArray(parsed?.items)) throw new ExtractionError('invalid-json')
      return parsed.items
    },
  }
}

export function backgroundFallbackClient(options = {}, fetchImpl = fetch, env = process.env) {
  const baseUrl = options.baseUrl ?? env.DSH_MEMORY_FALLBACK_BASE_URL ?? DEEPSEEK
  const apiKey = text(options.apiKey ?? env.DSH_MEMORY_FALLBACK_API_KEY)
  const model = options.model ?? env.DSH_MEMORY_FALLBACK_MODEL ?? 'deepseek-flash'
  if (!apiKey && !/^http:/iu.test(baseUrl)) return null
  return backgroundClient({ baseUrl, apiKey, model }, fetchImpl, { fallback: true })
}
