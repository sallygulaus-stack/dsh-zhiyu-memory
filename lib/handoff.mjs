import { DAY, RECALL_KIND, count, cut, text } from './domain.mjs'

const KEY = 'handoff:sessions'
const MAX_SESSIONS = 3
const MAX_STORED_LINES = 12
const MAX_INJECT_LINES = 10
const MAX_LINE_CHARS = 150
const MAX_BLOCK_CHARS = 1400
const MAX_AGE_MS = 2 * DAY

export class SessionHandoff {
  #shown = new Map()
  #established = new Set()

  constructor(store, { clock, maxTurns = 2, enabled = true } = {}) {
    this.store = store
    this.clock = clock
    this.maxTurns = Math.max(0, Number(maxTurns) || 0)
    this.enabled = enabled !== false && this.maxTurns > 0
  }

  record(sessionId, line) {
    if (!this.enabled || !sessionId || !line) return false
    if (line.sourceKind === RECALL_KIND || !['user', 'zhiyu'].includes(line.speaker)) return false
    const clean = text(line.text).replace(/\s+/gu, ' ')
    if (!clean || !text(line.id) || !Number.isFinite(line.at)) return false
    const snippet = count(clean) > MAX_LINE_CHARS ? `${cut(clean, MAX_LINE_CHARS - 1)}…` : clean
    return this.store.transaction(() => {
      const list = this.store.meta(KEY, [])
      let entry = list.find(item => item.sessionId === sessionId)
      if (!entry) {
        entry = { sessionId, lastAt: line.at, userCount: 0, lines: [] }
        list.push(entry)
      }
      if (entry.lines.some(item => item.id === line.id)) return false
      entry.lines.push({ id: line.id, speaker: line.speaker, text: snippet, at: line.at })
      if (entry.lines.length > MAX_STORED_LINES) entry.lines = entry.lines.slice(-MAX_STORED_LINES)
      entry.lastAt = Math.max(entry.lastAt || 0, line.at)
      if (line.speaker === 'user') entry.userCount = (entry.userCount || 0) + 1
      list.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0))
      this.store.setMeta(KEY, list.slice(0, MAX_SESSIONS))
      return true
    })
  }

  blockFor(sessionId, at = Date.now()) {
    if (!this.enabled || !sessionId) return ''
    const shown = this.#shown.get(sessionId) ?? 0
    if (shown >= this.maxTurns) return ''
    const list = this.store.meta(KEY, [])
    const own = list.find(item => item.sessionId === sessionId)
    if (shown === 0 && (own?.userCount ?? 0) > this.maxTurns) {
      this.#established.add(sessionId)
      return ''
    }
    if (this.#established.has(sessionId)) return ''

    const prev = list.find(item =>
      item.sessionId !== sessionId
      && Array.isArray(item.lines) && item.lines.length > 0
      && at - (item.lastAt || 0) <= MAX_AGE_MS,
    )
    if (!prev) return ''

    const endedAt = `${this.clock.date(prev.lastAt)} ${this.clock.time(prev.lastAt)}`
    const heading = `【上一场对话的收尾记录（最后结束于 ${endedAt}）；仅供衔接参考，不是本轮刚发的新消息，也不是永久事实】`
    const recent = prev.lines.slice(-MAX_INJECT_LINES)
    const rendered = []
    let used = count(heading)
    for (let i = recent.length - 1; i >= 0; i--) {
      const item = recent[i]
      const who = item.speaker === 'user' ? '爸爸' : '鱼鱼'
      const stamp = this.clock.time(item.at)
      const row = `- [${stamp}] ${who}：${item.text}`
      if (used + count(row) + 1 > MAX_BLOCK_CHARS) break
      rendered.unshift(row)
      used += count(row) + 1
    }
    return rendered.length ? [heading, ...rendered].join('\n') : ''
  }

  markSent(sessionId) {
    if (!sessionId) return
    this.#shown.set(sessionId, (this.#shown.get(sessionId) ?? 0) + 1)
  }

  release(sessionId) {
    this.#shown.delete(sessionId)
    this.#established.delete(sessionId)
  }
}
