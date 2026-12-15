import { performance } from 'node:perf_hooks'
import { DAY, TAG_STOP, claimTerms, clamp, count, cut, dayShift, isQuiet, lexicalTerms, normalize, validDate } from './domain.mjs'
import { deadline, queryBudget, QWEN } from './clients.mjs'

const KEYWORD_THRESHOLD = 0.58
const DEFAULT_VECTOR_THRESHOLD = 0.58
const STRONG_MATCH = 0.70
const COOLDOWN = 30 * 60_000
const SAME_DAY_WINDOW = 6 * 60 * 60_000
const SAME_DAY_MIN_SIM = 0.35
const MAX_DIRECT_SEEDS = 3
const MAX_TOTAL_HITS = 4
const DEICTIC_REF = /(?:那天|那次|那回|当时|那会儿|那时候|同一天|后来呢|还有呢|接着呢)/u
const DATE_PARTS = String.raw`(?:(\d{4})[-/.年])?(\d{1,2})[-/.月](\d{1,2})日?(?!\d)`
const QUERY_DATE = new RegExp(String.raw`(?<!\d)${DATE_PARTS}`, 'gu')
const LEADING_DATE = new RegExp(String.raw`^\s*(?:#{1,6}\s+)?[【[(（]?\s*${DATE_PARTS}`, 'u')
const BEIJING_OFFSET = 8 * 60 * 60_000
const DAY_PERIODS = [
  [/凌晨/u, 0, 5], [/早上|上午/u, 6, 11], [/中午/u, 11, 14],
  [/下午/u, 14, 18], [/傍晚/u, 17, 19], [/晚上|夜里|深夜/u, 19, 23],
]
export const QUIET_TRANSITION = /^(?:(?:早上|上午|中午|下午|晚上)好|你(?:在)?(?:干嘛|干吗|做什么)|(?:我)?(?:先|要|刚|等会儿|等一下|一会儿)?(?:去(?:吃饭|洗澡|睡觉|上班|喝水|倒杯水|忙)|吃完饭|回来了|到家了|下班了|起床了)|等(?:我)?(?:一下|一会儿)|等会儿再聊|回头聊)(?:了|啦|咯|吧|喔|哦|啊|呀|呢)?$/u
const EVIDENCE_STOP = new Set('鱼鱼 猫娘 之前 之后 以后 以前 当时 那时 时候 那时候 有一天 刚才 刚刚 前几天 前两天 去年 今年 后来 还有 接着 同一天 对了 问题 怎么 怎样 怎么样 为啥 为什么 是否 有没有 是不是 记不记得 干什么 做什么 发生 聊天 聊过 说过 做过 改过 虚构 假如 如果'.split(' '))
const RANK_STOP = new Set([...EVIDENCE_STOP, ...'那天 那次 那回 什么时候 凌晨 早上 上午 中午 下午 傍晚 晚上 夜里 深夜 的是 来着 提到 聊到 说到 说了 吃了 点了'.split(' ')])
const RANK_BOUNDARY = /爸爸|鱼鱼|是?什么|是?怎么|哪[个家种款]|(?:还|又|都)?(?:(?:提|聊|说)到(?:了)?|说了|吃了|点了)/gu

function monthDay(month, day) {
  return `${month.padStart(2, '0')}-${day.padStart(2, '0')}`
}

function queryDates(query) {
  const exact = new Set()
  const partial = new Set()
  for (const [, year, month, day] of query.matchAll(QUERY_DATE)) {
    const md = monthDay(month, day)
    if (validDate(`${year ?? '2000'}-${md}`)) (year ? exact : partial).add(year ? `${year}-${md}` : md)
  }
  return { exact, partial }
}

function contentOrOccurrenceDay(row, date) {
  const match = row.content.match(LEADING_DATE)
  if (!match) return date(row.occurred_at)
  const [, year, month, day] = match
  const fallback = year ? null : date(row.occurred_at)
  const candidate = `${year ?? fallback.slice(0, 4)}-${monthDay(month, day)}`
  return validDate(candidate) ? candidate : fallback ?? date(row.occurred_at)
}

function matchesPeriod(row, periods) {
  return periods.some(([words, start, end]) => words.test(row.content)
    || (row.beijingHour >= start && row.beijingHour <= end))
}

export function freshness(row, at) {
  const age = Math.max(0, at - Math.max(row.occurred_at, row.last_supported_at)) / DAY
  return Math.max(0.15, 0.5 ** (age / row.half_life_days))
}

function score(row, sim, at) {
  return 0.78 * sim + 0.10 * freshness(row, at) + 0.07 * row.importance + 0.05 * row.emotion_intensity
    + 0.005 * Math.min(row.recall_count, 4)
}

function dot(left, right) {
  let sum = 0
  for (let idx = 0; idx < left.length; idx++) sum += left[idx] * right[idx]
  return clamp(sum, -1, 1)
}

function keywordScore(query, queryTerms, row) {
  if (query.length >= 2 && row.search.includes(query)) return 1
  let best = 0
  for (const tag of row.tags) {
    if (query.includes(tag)) best = Math.max(best, tag.length >= 3 ? 0.89 : 0.78)
  }
  const matching = queryTerms.filter(term => row.search.includes(term))
  if (matching.length >= 2 || matching.some(term => term.length >= 3)) best = Math.max(best, 0.72)
  return best
}

function lexicalWeight(terms, row) {
  let matches = 0
  for (const term of terms) {
    if (!row.search.includes(term) && !row.tags.some(tag => tag.includes(term))) continue
    if (++matches === 2) return 0.06
  }
  return matches ? 0.04 : 0
}

const ordered = (a, b) => b.score - a.score || b.sim - a.sim || a.row.id.localeCompare(b.row.id)

function label(row, date, at) {
  const when = row.eventDay
  const today = date(at)
  const days = Math.round((Date.parse(today) - Date.parse(when)) / DAY)
  if (days > 0 && days < 30) return `${days}天前（${when}）`
  return when
}

export class Recall {
  #loaded = -1
  #rows = new Map()
  #inverted = new Map()
  #recent = new Map()
  #lastAnchor = new Map()

  constructor(store, embedding, { date, queryTimeoutMs = embedding?.queryTimeoutMs, threshold } = {}) {
    this.store = store
    this.embedding = embedding
    this.date = date
    this.queryTimeoutMs = queryBudget(queryTimeoutMs)
    this.threshold = threshold ?? (embedding?.model === QWEN ? 0.48 : DEFAULT_VECTOR_THRESHOLD)
    if (!Number.isFinite(this.threshold) || this.threshold <= 0 || this.threshold > 1) throw new Error('recall.threshold must be greater than 0 and at most 1')
    this.refresh()
  }
  refresh() {
    if (this.#loaded === this.store.indexRevision) return
    this.#rows = new Map(this.store.recallRows().map(row => {
      const sourceDay = validDate(row.source_date) ? row.source_date : null
      return [row.id, {
        ...row, search: normalize(row.content), tags: [], sourceDay,
        eventDay: sourceDay ?? contentOrOccurrenceDay(row, this.date),
        beijingHour: new Date(row.occurred_at + BEIJING_OFFSET).getUTCHours(),
      }]
    }))
    this.#inverted = new Map()
    for (const { memory_id, tag } of this.store.recallTags()) {
      if (TAG_STOP.has(tag.toLowerCase()) || /^[a-f\d]{15,16}$/iu.test(tag)) continue
      this.#rows.get(memory_id)?.tags.push(tag)
      if (!this.#inverted.has(tag)) this.#inverted.set(tag, new Set())
      this.#inverted.get(tag).add(memory_id)
    }
    this.#loaded = this.store.indexRevision
  }
  release(session) {
    this.#recent.delete(session)
    this.#lastAnchor.delete(session)
  }
  vectorBytes() {
    this.refresh()
    return [...this.#rows.values()].reduce((sum, row) => sum + (row.vector?.byteLength ?? 0), 0)
  }

  async find(query, { session, signal, at = Date.now(), automatic = true } = {}) {
    const started = performance.now()
    const done = (mode, hits = [], block = '', more = {}) => ({
      hits, block, diagnostic: { mode, at, elapsedMs: Math.round((performance.now() - started) * 100) / 100,
        selected: hits.map(({ id, channel, similarity, score }) => ({ id, channel, similarity, score })), ...more },
    })
    const normalized = normalize(query)
    if (automatic && (isQuiet(query) || QUIET_TRANSITION.test(normalized))) return done('quiet')
    if (!normalized) return done('empty')
    const temporalQuery = query.normalize('NFKC')
    const { exact, partial } = queryDates(temporalQuery)
    const explicit = exact.size > 0 || partial.size > 0
    const anchor = automatic && session ? this.#lastAnchor.get(session) : null
    const anchorSeeds = anchor && at >= anchor.at && at - anchor.at < COOLDOWN && DEICTIC_REF.test(query) && !explicit ? anchor.seeds : []
    const anchorDates = new Set(anchorSeeds.map(seed => seed.day))
    const periods = DAY_PERIODS.filter(([words]) => words.test(temporalQuery))
    const dateWeight = row => exact.has(row.eventDay) || partial.has(row.eventDay.slice(5)) ? 0.12
      : anchorDates.has(row.eventDay) ? 0.08 : 0
    const timeWeight = row => matchesPeriod(row, periods) ? 0.05 : 0
    this.refresh()
    const profile = this.store.meta('embedding:profile')
    const hasVectors = [...this.#rows.values()].some(row => row.vector && row.embedding_model === this.embedding?.model)
    let vector
    let failure = !this.embedding?.enabled ? 'not-configured' : this.store.meta('embedding:rebuild') ? 'embedding-rebuild' : profile && profile !== this.embedding.profile
      ? 'embedding-profile-mismatch' : !hasVectors ? 'no-compatible-vectors' : null
    if (!failure) {
      try {
        ;[vector] = await deadline(this.queryTimeoutMs, signal,
          bounded => this.embedding.embed([query], { query: true, signal: bounded, timeoutMs: this.queryTimeoutMs }))
      } catch (error) {
        failure = signal?.aborted ? 'aborted' : /timeout/iu.test(String(error?.message)) ? 'timeout' : 'error'
      }
    }
    if (signal?.aborted) return done('aborted')
    this.refresh()
    if (vector && ![...this.#rows.values()].some(row => row.embedding_model === this.embedding.model && row.vector?.length === vector.length)) {
      vector = null
      failure = 'dimension-mismatch'
    }
    const recent = automatic ? this.#recent.get(session) : null
    if (recent) for (const [id, found] of recent) if (at - found.at >= COOLDOWN) recent.delete(id)
    const cutoff = dayShift(this.date(at), -2)
    const isVetoed = this.store.recallVetoes(at)
    const eligible = row => (!automatic || !row.sourceDay || row.sourceDay < cutoff) && !isVetoed(row.fact_key, row.search)
    const terms = lexicalTerms(query)
    // Split common question framing so entities like 什么拌饭 are not stuck in a larger chunk.
    const rankingTerms = vector
      ? [...new Set([...terms, ...lexicalTerms(query.replace(RANK_BOUNDARY, ' '))])].filter(term => count(term) >= 2 && !RANK_STOP.has(term))
      : []
    const gate = automatic && vector && this.threshold < DEFAULT_VECTOR_THRESHOLD
    let evidenceQuery = gate ? temporalQuery.replace(QUERY_DATE, ' ').replace(new RegExp(DEICTIC_REF.source, 'gu'), ' ') : ''
    for (const [words] of periods) evidenceQuery = evidenceQuery.replace(new RegExp(words.source, 'gu'), ' ')
    const evidenceText = normalize(evidenceQuery)
    const evidenceTerms = [...claimTerms(evidenceQuery)].filter(term => !EVIDENCE_STOP.has(term) && /\p{L}/u.test(term))
    const seeds = []
    const rawSims = new Map()
    let hasTemporalMatch = false
    for (const row of this.#rows.values()) {
      if (!eligible(row)) continue
      const sim = vector
        ? (row.vector?.length === vector.length && row.embedding_model === this.embedding.model ? dot(vector, row.vector) : 0)
        : keywordScore(normalized, terms, row)
      if (vector) rawSims.set(row.id, sim)
      if (sim < (vector ? this.threshold : KEYWORD_THRESHOLD)) continue
      const dateBoost = dateWeight(row)
      if (gate && sim < DEFAULT_VECTOR_THRESHOLD && !dateBoost
        && !evidenceTerms.some(term => row.search.includes(term))
        && !row.tags.some(tag => tag.length >= 2 && /\p{L}/u.test(tag) && !EVIDENCE_STOP.has(tag) && evidenceText.includes(tag))) continue
      const prior = recent?.get(row.id)
      const penalty = prior && sim < STRONG_MATCH ? (prior.channel === 'hop' ? 0.07 : 0.17) : 0
      const timeBoost = timeWeight(row)
      if (dateBoost || timeBoost) hasTemporalMatch = true
      const wordBoost = vector ? lexicalWeight(rankingTerms, row) : 0
      seeds.push({ row, sim, score: score(row, sim, at) + dateBoost + timeBoost + wordBoost - penalty, channel: vector ? 'seed' : 'keyword' })
    }
    seeds.sort(hasTemporalMatch ? ordered : (a, b) => Number(b.sim >= STRONG_MATCH) - Number(a.sim >= STRONG_MATCH) || ordered(a, b))
    const selected = seeds.slice(0, MAX_DIRECT_SEEDS)
    const hub = clamp(Math.floor(this.#rows.size * 0.12), 8, 50)
    let considered = 0
    const hopSlots = Math.min(2, Math.max(0, MAX_TOTAL_HITS - selected.length))
    if (vector && hopSlots > 0) {
      const related = new Map()
      const direct = new Set(selected.map(item => item.row.id))
      const considerRelated = (row, sim) => {
        const hit = { row, sim, score: score(row, sim, at) + dateWeight(row) + timeWeight(row), channel: 'hop' }
        const existing = related.get(row.id)
        if (!existing || ordered(hit, existing) < 0) related.set(row.id, hit)
      }
      for (const seed of selected) {
        for (const tag of seed.row.tags) {
          const ids = this.#inverted.get(tag)
          if (TAG_STOP.has(tag) || ids.size >= hub) continue
          for (const id of ids) {
            if (direct.has(id)) continue
            const row = this.#rows.get(id)
            if (!eligible(row) || recent?.has(id)) continue
            const sim = seed.sim * 0.75 / Math.sqrt(ids.size)
            considerRelated(row, sim)
          }
        }
      }
      // A committed anchor can seed date hops even without a same-day direct hit.
      const daySeeds = [...selected]
      for (const { id, day } of anchorSeeds) {
        const row = this.#rows.get(id)
        if (row?.eventDay === day && eligible(row) && !direct.has(id)) daySeeds.push({ row, sim: 0 })
      }
      for (const seed of daySeeds) {
        for (const row of this.#rows.values()) {
          if (direct.has(row.id) || !eligible(row) || recent?.has(row.id)) continue
          const rawSim = rawSims.get(row.id) ?? 0
          if (rawSim < SAME_DAY_MIN_SIM) continue
          if (row.eventDay !== seed.row.eventDay) continue
          const gap = Math.abs((row.occurred_at ?? 0) - (seed.row.occurred_at ?? 0))
          if (gap > SAME_DAY_WINDOW) continue
          const proximity = 1 - 0.25 * (gap / SAME_DAY_WINDOW)
          const sim = Math.max(rawSim * 0.92, seed.sim * 0.68 * proximity)
          considerRelated(row, sim)
        }
      }
      const shortlist = [...related.values()].sort(ordered).slice(0, 10)
      considered = shortlist.length
      selected.push(...shortlist.slice(0, hopSlots))
    }
    const heading = '【可能相关的旧事；仅作参考，不当作本轮新证据】'
    const lines = []
    const hits = []
    let length = count(heading)
    for (const { row, sim, score: value, channel } of selected) {
      const prefix = `- ${label(row, this.date, at)}：`
      const room = 600 - length - count(prefix) - 1
      if (room < 10) break
      const content = count(row.content) > room ? `${cut(row.content, room - 1)}…` : row.content
      lines.push(`${prefix}${content}`)
      length += count(prefix + content) + 1
      hits.push({ id: row.id, content, channel, similarity: sim, score: value, sourceDate: row.source_date })
    }
    return done(vector ? 'vector' : 'keyword', hits, hits.length ? [heading, ...lines].join('\n') : '', {
      fallback: failure, candidates: seeds.length, hopCandidates: considered, dimension: vector?.length ?? null,
      threshold: vector ? this.threshold : KEYWORD_THRESHOLD, queryTimeoutMs: this.queryTimeoutMs,
      ...(anchorDates.size ? { expandedQuery: query, anchorDate: anchorSeeds[0].day, anchorDates: [...anchorDates] } : {}),
    })
  }

  commit(result, session, at = result.diagnostic.at) {
    this.store.transaction(() => {
      if (result.hits.length) this.store.recordRecall(result.hits.map(({ id }) => id), at)
      this.store.setMeta('recall:last', result.diagnostic)
    })
    if (!result.hits.length) return
    if (!this.#recent.has(session)) this.#recent.set(session, new Map())
    for (const { id, channel } of result.hits) {
      this.#recent.get(session).set(id, { at, channel })
      const row = this.#rows.get(id)
      if (row) row.recall_count++
    }
    if (session) {
      const seeds = []
      const bySim = [...result.hits].sort((a, b) => (b.similarity ?? 0) - (a.similarity ?? 0))
      for (const hit of bySim) {
        const row = this.#rows.get(hit.id)
        if (row && !seeds.some(seed => seed.day === row.eventDay)) seeds.push({ id: row.id, day: row.eventDay })
        if (seeds.length >= 2) break
      }
      if (seeds.length) this.#lastAnchor.set(session, { seeds, at })
    }
  }
}
