import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { RECALL_KIND } from './domain.mjs'

const METHOD = 'streamWithRegistration'
const OWNER = Symbol.for('dsh.zhiyu.memory-v2.request-tail')
const CORDIS_ORIGINAL = Symbol.for('cordis.original')

export async function hostApi() {
  const roots = []
  if (process.argv[1]) {
    try { roots.push(createRequire(realpathSync(process.argv[1]))) } catch { /* no host entry */ }
  }
  roots.push(createRequire(import.meta.url))
  for (const resolve of roots) {
    try {
      const entry = resolve.resolve('@deepseek-ai/dsh-llm')
      const api = await import(pathToFileURL(entry).href)
      if (['createUserMessage', 'isAgentLoopRequest', 'markAgentLoopRequest'].every(key => typeof api[key] === 'function')) return api
    } catch { /* try the next host path */ }
  }
  throw new Error('DSH LLM host contract is unavailable; use the verified DSH runtime')
}

export function installRequestTail(service, api, onSent) {
  const target = service?.[CORDIS_ORIGINAL] ?? service
  if (typeof target?.[METHOD] !== 'function' || target[OWNER]) throw new Error('DSH LLM request boundary is unavailable or already attached')
  const pending = new WeakMap()
  const own = Object.getOwnPropertyDescriptor(target, METHOD)
  const original = target[METHOD]
  // agent/pre-step decisions are persisted by DSH. Decorate only its outbound
  // request, preserving the prepared adapter, original messages and ownership mark.
  function dispatch(request, ...rest) {
    const item = request?.signal && pending.get(request.signal)
    const state = item?.state
    if (!item || !state || item.session !== request.sessionId || !api.isAgentLoopRequest(request) || request.signal.aborted) {
      return original.call(this, request, ...rest)
    }
    state.message ??= api.createUserMessage({
      content: [{ type: 'text', text: state.result.block }],
      source: { kind: RECALL_KIND, form: 'snapshot', sections: [{ name: RECALL_KIND, text: state.result.block }] },
    })
    const outgoing = api.markAgentLoopRequest(Object.freeze({
      ...request, messages: Object.freeze([...request.messages, state.message]),
    }))
    const stream = original.call(this, outgoing, ...rest)
    if (!state.sent) {
      state.sent = true
      onSent(state.result, item.session)
    }
    return stream
  }
  Object.defineProperty(target, METHOD, { configurable: true, writable: true, value: dispatch })
  Object.defineProperty(target, OWNER, { configurable: true, value: dispatch })
  return {
    arm(signal, session, result, state = { result, sent: false, message: null }) {
      if (signal) pending.set(signal, { session, state })
      return state
    },
    disarm(signal) { if (signal) pending.delete(signal) },
    dispose() {
      if (target[METHOD] === dispatch) {
        if (own) Object.defineProperty(target, METHOD, own)
        else delete target[METHOD]
      }
      if (target[OWNER] === dispatch) delete target[OWNER]
    },
  }
}
