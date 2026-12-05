import {
  CATEGORIES, SUBJECTS, asTime, coreText, factKey, hash, lexicalTerms, number, tagsFor, text, validDate,
} from './domain.mjs'

const STABLE_KINDS = new Set(['fact', 'preference', 'relationship', 'commitment', 'event'])
const TEMPORARY = /(?:^|\.)plan|情绪|打算|今天|明天|今晚|刚才|正在|准备|希望以后|等会|临时|以后想/u

function isDeleted(row) {
  return row.status === 'deleted' || ['soft-deleted', 'purged'].includes(row.deletionState)
}

function isReferenceOnly(row) {
  return ['hidden', 'evidence-only'].includes(row.visibility)
    || row.deletionState === 'recall-blocked' || row.migrationStatus === 'quarantined'
    || row.epistemicStatus === 'candidate' || row.status === 'review'
}

function legacySubject(row) {
  if (SUBJECTS.includes(row.subject)) return row.subject
  if (/^(?:爸爸|用户|主人|对方|我方)$/u.test(row.subject)) return 'user'
  if (/^(?:小鱼|沈知鱼|鱼鱼|assistant)$/u.test(row.subject)) return 'zhiyu'
  if (['agreement', 'relationship', 'event'].includes(row.subjectType) || ['both', 'shared'].includes(row.speaker)) return 'shared'
  return row.speaker === 'assistant' ? 'zhiyu' : 'user'
}

function isState(row) {
  return !['episode', 'event', 'emotion'].includes(row.kind)
    && !['episode', 'event', 'plan', 'affect', 'emotion'].includes(row.claimType)
    && (['state', 'entity', 'commitment', 'relationship'].includes(row.recordType)
      || ['fact', 'preference', 'relationship', 'commitment'].includes(row.kind))
}

function legacyKey(row, subject) {
  try { return factKey(row.factKey, subject) } catch { return `${subject}.legacy.${hash(String(row.factKey || row.id)).slice(0, 20)}` }
}

function userEvidence(row) {
  return row.sourceKind !== 'daily-note-archive' && (row.evidenceRefs ?? []).find(ref =>
    ref.speaker === 'user' && ref.evidenceRole === 'assertion' && text(ref.turnId) && text(ref.quote))
}

function reviewed(row) {
  return row.migrationStatus === 'human-reviewed' && row.humanReview?.reviewer === 'user'
}

function anchorEvidence(row) {
  const ref = userEvidence(row)
  return ref ? 'user-quote' : reviewed(row) ? 'human-reviewed' : null
}

function anchorCandidate(row) {
  if (isDeleted(row) || isReferenceOnly(row) || row.status === 'superseded'
    || row.retentionClass !== 'durable' || !STABLE_KINDS.has(row.kind) || !anchorEvidence(row)
    || ['plan', 'affect', 'emotion'].includes(row.claimType)) return false
  const claim = text(row.summary ?? row.content)
  const categoryHint = text(row.subcategory)
  return Boolean(claim) && !TEMPORARY.test(categoryHint) && !TEMPORARY.test(claim)
}

function seedTags(row, manual) {
  if (manual) return tagsFor(manual)
  const tokens = lexicalTerms(String(row.factKey ?? '')).filter(term => !['fact', 'preference', 'event', 'emotion', 'relationship',
    'commitment', 'person', 'user', 'assistant', 'shared', 'seed'].includes(term))
  const named = [...text(row.summary).matchAll(/[《「“]([^》」”]{2,16})[》」”]/gu)].map(match => match[1])
  const meaningful = lexicalTerms(row.summary).filter(term => /^[a-z]/iu.test(term))
  return tagsFor([...named, ...meaningful, ...tokens])
}

function requireRows(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('legacy JSON must be a nonempty memory array')
  const ids = new Set()
  for (const row of rows) {
    if (!text(row?.id) || ids.has(row.id) || !text(row.summary ?? row.content)) throw new Error('legacy rows have invalid IDs, duplicates or empty content')
    if (!Number.isFinite(asTime(row.occurredAt)) && !Number.isFinite(asTime(row.recordedAt))) throw new Error(`legacy row lacks a valid date: ${row.id}`)
    ids.add(row.id)
  }
}

export function migrationPlan(rows, selection = null) {
  requireRows(rows)
  const candidates = rows.filter(anchorCandidate)
  if (selection !== null && (!Array.isArray(selection) || selection.length < 15 || selection.length > 20)) {
    throw new Error('review selection must contain 15 to 20 anchors')
  }
  const byId = new Map(candidates.map(row => [row.id, row]))
  const anchorIds = new Set()
  const keys = new Set()
  let chars = 0
  const anchors = (selection ?? []).map(spec => {
    const row = byId.get(spec?.id)
    if (!row || anchorIds.has(row.id)) throw new Error(`duplicate or ineligible anchor: ${spec?.id ?? '?'}`)
    if (!CATEGORIES.includes(spec.category) || !SUBJECTS.includes(spec.subject)) throw new Error(`invalid anchor category or subject: ${row.id}`)
    const content = coreText(spec.content ?? row.summary ?? row.content)
    const key = spec.factKey ? factKey(spec.factKey, spec.subject) : null
    if (!key && spec.category !== 'milestone') throw new Error(`anchor requires a stable fact key: ${row.id}`)
    if (key && keys.has(key)) throw new Error(`duplicated anchor fact key: ${key}`)
    const ref = userEvidence(row)
    const date = number(asTime(row.occurredAt), asTime(row.recordedAt))
    chars += [...content].length + (anchorIds.size ? 3 : 2)
    anchorIds.add(row.id)
    if (key) keys.add(key)
    return {
      legacyId: row.id, id: `core:${row.id}`, subject: spec.subject, category: spec.category, content, fact_key: key,
      evidence_quote: ref?.quote ?? '', evidence_speaker: ref ? 'user' : null, created_at: date,
      last_confirmed_at: number(asTime(row.lastSupportedAt), date),
    }
  })
  if (chars > 1500) throw new Error('reviewed anchor set exceeds 1500 characters')
  const live = rows.filter(row => !isDeleted(row))
  return {
    summary: { total: rows.length, live: live.length, deleted: rows.length - live.length, anchorCandidates: candidates.length,
      anchors: anchors.length, anchorCharacters: chars,
      liveByKind: Object.fromEntries(Object.entries(Object.groupBy(live, row => row.kind ?? 'unknown')).map(([kind, group]) => [kind, group.length])) },
    candidates: candidates.map(row => ({ id: row.id, kind: row.kind, subcategory: row.subcategory ?? null, basis: anchorEvidence(row) })),
    anchors,
  }
}

export function importLegacy(store, rows, plan, { at = Date.now(), tagMap = {}, allowNoCore = false } = {}) {
  if (plan.anchors.length === 0 && !allowNoCore) throw new Error('applying migration requires reviewed anchors; use --episodes-only for an isolated rehearsal')
  const marker = hash(JSON.stringify([rows, plan.anchors, tagMap]))
  const anchors = new Map(plan.anchors.map(row => [row.legacyId, row]))
  return store.transaction(() => {
    const prior = store.meta('migration:legacy')
    if (prior) {
      if (prior.hash !== marker) throw new Error('target was migrated from a different source or review selection')
      return { ...prior.summary, idempotent: true }
    }
    const counters = store.stats()
    if (counters.episodic_memories || counters.core_memories || counters.observation_pool || counters.rejected_claims
      || counters.memory_tags || counters.meta_state) throw new Error('migration requires a clean v2 database')
    const known = new Set(rows.map(row => row.id))
    for (const row of rows) {
      const anchor = anchors.get(row.id)
      const subject = anchor?.subject ?? legacySubject(row)
      const occurred = number(asTime(row.occurredAt), asTime(row.recordedAt))
      const recorded = number(asTime(row.recordedAt), occurred)
      const supported = number(asTime(row.lastSupportedAt), occurred)
      const state = isState(row) || Boolean(anchor?.fact_key)
      const sourceDate = row.sourceKind === 'daily-note-archive' ? String(row.sourceSessionId ?? '').slice(-10) : ''
      const status = isDeleted(row) ? 'deleted' : isReferenceOnly(row) ? 'recall_blocked'
        : row.status === 'superseded' ? 'superseded' : 'active'
      store.insertEpisode({
        id: row.id, record_type: state ? 'state' : 'episode', fact_key: state ? anchor?.fact_key ?? legacyKey(row, subject) : null,
        subject, content: row.summary ?? row.content, evidence_quote: row.evidence,
        evidence_speaker: row.speaker === 'assistant' ? 'zhiyu' : row.speaker === 'user' && (!reviewed(row) || userEvidence(row)) ? 'user' : null,
        source_date: validDate(sourceDate) ? sourceDate : null, occurred_at: occurred, last_supported_at: supported,
        created_at: recorded, last_recalled_at: number(asTime(row.lastRecalledAt), null),
        recall_count: Math.max(0, Math.floor(number(row.recallCount, 0))), importance: number(row.importance, 0.5),
        emotion_intensity: row.kind === 'emotion' ? 0.75 : 0,
        half_life_days: state ? 365 : number(row.importance, 0) >= 0.75 ? 180 : 30,
        status, tags: seedTags(row, known.has(row.id) && Object.hasOwn(tagMap, row.id) ? tagMap[row.id] : null), legacy: row,
      }, { at, respectVeto: false })
    }
    for (const anchor of plan.anchors) store.migrateCore(anchor, at)
    const summary = { ...plan.summary,
      dispositions: Object.fromEntries(store.all('SELECT status,count(*) AS total FROM episodic_memories GROUP BY status')
        .map(row => [row.status, row.total])) }
    store.setMeta('migration:legacy', { hash: marker, at, summary })
    return { ...summary, idempotent: false }
  })
}

export async function reembed(store, client, { limit = Infinity, signal } = {}) {
  if (!client?.enabled) throw new Error('embedding service is not configured')
  const key = 'embedding:rebuild'
  let pending = store.meta(key)
  if (pending && pending.profile !== client.profile) throw new Error('finish the previously started rebuild with the same embedding configuration')
  if (!pending) {
    pending = { profile: client.profile, cursor: '', total: 0, dimension: null }
    store.setMeta(key, pending)
  }
  let processed = 0
  for (;;) {
    signal?.throwIfAborted()
    const remaining = limit - processed
    const rows = store.all(`SELECT id,content FROM episodic_memories
      WHERE status='active' AND id>? ORDER BY id LIMIT ?`, pending.cursor, Math.min(16, Math.max(1, remaining)))
    if (!rows.length) {
      store.transaction(() => {
        store.setMeta('embedding:profile', client.profile)
        store.dropMeta(key)
      })
      return { complete: true, processed, total: pending.total, dimension: pending.dimension, model: client.model }
    }
    if (remaining <= 0) return { complete: false, processed, total: pending.total, dimension: pending.dimension, model: client.model }
    const vectors = await client.embed(rows.map(row => row.content), { signal })
    signal?.throwIfAborted()
    const dimension = vectors[0]?.length
    if (vectors.length !== rows.length || !dimension || vectors.some(vector => vector.length !== dimension)
      || (pending.dimension && pending.dimension !== dimension)) throw new Error('embedding dimensions changed during rebuild')
    const next = { ...pending, cursor: rows.at(-1).id, total: pending.total + rows.length, dimension }
    store.transaction(() => {
      for (const [index, row] of rows.entries()) {
        if (!store.setEmbedding(row.id, row.content, vectors[index], client.model)) throw new Error('database changed during offline rebuild')
      }
      store.setMeta(key, next)
    })
    pending = next
    processed += rows.length
  }
}
