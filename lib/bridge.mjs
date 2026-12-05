import { contentText, text, validDate } from './domain.mjs'

const WAIT = 'mcp__snowluma__qq_wait_for_messages'
const SEND = 'mcp__snowluma__qq_send_message'
const UNREAD = 'mcp__snowluma__qq_get_unread_messages'
const BRIDGE = /^【当前(?:时间|角色)】/u

function ownerMessages(messages) {
  if (!Array.isArray(messages)) return []
  return messages.flatMap(item => {
    if (item?.isOwner !== true || item.isSelf === true || !text(item.text)) return []
    const id = item.messageId
    return (typeof id === 'string' || Number.isSafeInteger(id)) && String(id).trim()
      ? [{ id: `qq:${id}`, qqId: String(id), text: text(item.text), qqTime: item.time, qqStamp: item.at }] : []
  })
}

export function sourceTime(input, received, clock) {
  if (!input.qqId) return received
  if (Number.isFinite(input.qqTime) && input.qqTime > 0 && input.qqTime <= received + 60_000) return input.qqTime
  const stamp = text(input.qqStamp).match(/^(?:(\d{2}-\d{2}) )?((?:[01]\d|2[0-3]):[0-5]\d)$/u)
  if (!stamp) return null
  const local = clock.date(received)
  let date = local
  if (stamp[1]) {
    const year = Number(local.slice(0, 4))
    date = `${year}-${stamp[1]}`
    if (date > local) date = `${year - 1}-${stamp[1]}`
  }
  if (!validDate(date)) return null
  const at = clock.instant(date, stamp[2])
  return Number.isFinite(at) && at <= received + 60_000 ? at : null
}

function firstObject(value) {
  const start = value.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let quoted = false
  let escaped = false
  for (let idx = start; idx < value.length; idx++) {
    const char = value[idx]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
    } else if (char === '"') quoted = true
    else if (char === '{') depth++
    else if (char === '}' && --depth === 0) {
      try { return JSON.parse(value.slice(start, idx + 1)) } catch { return null }
    }
  }
  return null
}

export function userInputs(message) {
  if (message?.role !== 'user' || message.source?.kind !== 'user') return []
  const value = contentText(message)
  if (!value || typeof message.id !== 'string') return []
  if (!BRIDGE.test(value)) return [{ id: `user:${message.id}`, text: value }]
  const marker = '【本次消息快照】'
  const index = value.indexOf(marker)
  return index < 0 ? [] : ownerMessages(firstObject(value.slice(index + marker.length))?.messages)
}

function json(value) {
  try { return JSON.parse(value) } catch { return null }
}

function outbound(value) {
  if (typeof value === 'string' && ['[', '"'].includes(value.trim()[0])) {
    const parsed = json(value)
    if (Array.isArray(parsed) || typeof parsed === 'string') value = parsed
  }
  return (Array.isArray(value) ? value : [value]).map(item => text(item)).filter(Boolean)
}

export class Bridge {
  #pending = new WeakMap()
  #ownerMode = new WeakSet()

  ownerMode(session) { return this.#ownerMode.has(session) }
  noteOwnerMode(session, message) {
    if (message?.source?.kind === 'user' && BRIDGE.test(contentText(message))) this.#ownerMode.add(session)
  }

  event(session, event) {
    const { type, data } = event
    if (type === 'turn/end') this.#pending.delete(session)
    if (type === 'tool/call' && [WAIT, SEND, UNREAD].includes(data?.name)) {
      this.#ownerMode.add(session)
      let pending = this.#pending.get(session)
      if (!pending) this.#pending.set(session, pending = new Map())
      const args = json(data.arguments) ?? {}
      pending.set(data.callId, { name: data.name, turn: data.turn, step: data.step,
        messages: data.name === SEND ? outbound(args.messages ?? args.message ?? args.text ?? args.content) : [] })
    }
    if (type !== 'tool/result' || event.surfaceOp !== 'append') return []
    const message = data?.message
    const callId = message?.toolCallId
    const pending = this.#pending.get(session)
    const call = pending?.get(callId)
    if (!call || call.turn !== data.turn || call.step !== data.step) return []
    pending.delete(callId)
    if (message.role !== 'tool' || message.isError || message.content?.length !== 1) return []
    const result = json(contentText(message))
    if (result?.ok !== true) return []
    if (call.name !== SEND) {
      return ownerMessages(call.name === WAIT ? result.newMessages : result.messages).map(item => ({ ...item, speaker: 'user' }))
    }
    if (result.failed !== 0 || result.sent !== call.messages.length) return []
    return call.messages.map((value, idx) => ({ id: `qq-send:${callId}:${idx}`, text: value, speaker: 'zhiyu' }))
  }
}
