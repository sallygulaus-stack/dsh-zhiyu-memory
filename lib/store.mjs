import { randomUUID } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  CATEGORIES, CORE_CHARS, CORE_LIMIT, CORE_SHARED_CHARS, CORE_USER_CHARS, DAY, SUBJECTS, clamp, coreText, count, factKey, normalize,
  number, readVector, sameClaimValue, tagsFor, text, vectorBytes,
} from './domain.mjs'

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')
const TABLES = ['core_memories', 'observation_pool', 'episodic_memories', 'memory_tags', 'rejected_claims', 'meta_state']
const SPEAKERS = ['user', 'zhiyu']
const json = JSON.stringify
const diaryClaim = content => text(content).replace(
  /^(?:\d{4}-)?\d{2}-\d{2}\s+(?:(?:凌晨|早上|上午|中午|下午|傍晚|晚上|夜里|深夜|未标时段)\s+)?/u, '',
)
const episodeClaim = (id, content) => id.startsWith('note:') ? diaryClaim(content) : content

export class MemoryStore {
  #statements = new Map()
  #depth = 0
  #coreBlock = ''
  #coreDirty = true
  indexRevision = 0

  constructor(filename = ':memory:') {
    if (filename !== ':memory:') {
      mkdirSync(dirname(filename), { recursive: true, mode: 0o700 })
      filename = join(realpathSync(dirname(filename)), basename(filename))
      if (filename.split(/[\\/]/u).some(part => part.toLowerCase() === 'companion-memory')) throw new Error('v2 cannot write under the v1 directory')
      try { closeSync(openSync(filename, 'wx', 0o600)) }
      catch (error) { if (error?.code !== 'EEXIST') throw error }
      const info = lstatSync(filename)
      if (!info.isFile() || (process.platform !== 'win32' && (info.mode & 0o077))) throw new Error('v2 database must be owner-only and not linked')
    }
    this.db = new DatabaseSync(filename, { timeout: 100 })
    try {
      const version = this.db.prepare('PRAGMA user_version').get().user_version
      if (![0, 1, 2].includes(version)) throw new Error(`unsupported memory schema version ${version}`)
      if (version === 0 && this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get()) throw new Error('unrecognized SQLite database')
      if (version === 1) this.transaction(() => this.db.exec(`
        ALTER TABLE rejected_claims ADD COLUMN scope TEXT NOT NULL DEFAULT 'claim'
          CHECK(scope IN ('claim','key') AND (scope='claim' OR fact_key IS NOT NULL));
        UPDATE rejected_claims SET scope='key' WHERE fact_key IS NOT NULL
          AND reason NOT IN ('corrected','explicit replacement','superseded by corroboration');
        PRAGMA user_version = 2;
      `))
      this.db.exec(SCHEMA)
      this.db.function('memory_normalize', { deterministic: true }, normalize)
      this.db.function('memory_episode_claim', { deterministic: true }, (id, content) => normalize(episodeClaim(id, content)))
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  close() { this.db.close() }
  statement(sql) {
    if (!this.#statements.has(sql)) this.#statements.set(sql, this.db.prepare(sql))
    return this.#statements.get(sql)
  }
  all(sql, ...args) { return this.statement(sql).all(...args) }
  get(sql, ...args) { return this.statement(sql).get(...args) }
  run(sql, ...args) { return this.statement(sql).run(...args) }

  transaction(fn) {
    if (this.#depth > 0) return fn()
    this.db.exec('BEGIN IMMEDIATE')
    this.#depth++
    try {
      const result = fn()
      if (result?.then) throw new Error('async action inside SQLite transaction')
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      this.#coreDirty = true
      this.indexRevision++
      throw error
    } finally {
      this.#depth--
    }
  }

  meta(key, otherwise = null) {
    const row = this.get('SELECT value FROM meta_state WHERE key=?', key)
    return row ? JSON.parse(row.value) : otherwise
  }
  setMeta(key, value) {
    this.run('INSERT INTO meta_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, json(value))
  }
  metaKeys(prefix) {
    return this.all('SELECT key FROM meta_state WHERE substr(key,1,?)=? ORDER BY key', prefix.length, prefix).map(row => row.key)
  }
  dropMeta(key) { this.run('DELETE FROM meta_state WHERE key=?', key) }

  coreByKey(key) { return this.get('SELECT * FROM core_memories WHERE fact_key=?', key) }
  core(id) { return this.get('SELECT * FROM core_memories WHERE id=?', id) }
  episode(id) {
    const row = this.get('SELECT * FROM episodic_memories WHERE id=?', id)
    if (!row) return null
    const { embedding: _blob, legacy_json, ...rest } = row
    return { ...rest, tags: this.all('SELECT tag FROM memory_tags WHERE memory_id=? ORDER BY tag', id).map(({ tag }) => tag),
      ...(legacy_json ? { legacy: JSON.parse(legacy_json) } : {}) }
  }
  lookup(id) { return this.core(id) ?? this.episode(id) }
  activeCore() { return this.all("SELECT * FROM core_memories WHERE status='active' ORDER BY created_at,id") }

  coreBlock() {
    if (this.#coreDirty) {
      const rows = this.activeCore()
      const dad = rows.filter(row => row.subject === 'user')
      const shared = rows.filter(row => row.subject !== 'user')
      const blocks = []
      if (dad.length) blocks.push(`【鱼鱼眼里的爸爸】\n${dad.map(row => `- ${row.content}`).join('\n')}`)
      if (shared.length) blocks.push(`【鱼鱼与咱们俩】\n${shared.map(row => `- ${row.content}`).join('\n')}`)
      this.#coreBlock = blocks.join('\n\n')
      this.#coreDirty = false
    }
    return this.#coreBlock
  }

  hints(at = Date.now()) {
    const pending = this.all(`SELECT id,fact_key,subject,candidate_content FROM observation_pool
      WHERE status='pending' AND expires_at>? ORDER BY last_seen_at DESC,id LIMIT 80`, at)
    return {
      core: this.activeCore().map(({ id, fact_key, subject, category, content }) => ({ id, fact_key, subject, category, content })),
      pending,
      factKeys: [...new Set([...pending.map(row => row.fact_key), ...this.all(`SELECT fact_key FROM core_memories WHERE status='active' AND fact_key IS NOT NULL
        UNION SELECT fact_key FROM episodic_memories WHERE status='active' AND fact_key IS NOT NULL
        ORDER BY fact_key LIMIT 200`).map(row => row.fact_key)])],
      tags: this.all(`SELECT tag FROM memory_tags t JOIN episodic_memories m ON m.id=t.memory_id
        WHERE m.status='active' GROUP BY tag ORDER BY count(*) DESC,tag LIMIT 80`).map(row => row.tag),
    }
  }

  blocked(key, content, at) {
    const normalized = normalize(content)
    return Boolean(this.get(`SELECT 1 FROM rejected_claims AS v WHERE v.cooldown_until>? AND v.fact_key IS ?
      AND (v.normalized_claim=? OR (v.scope='key' AND NOT EXISTS (
        SELECT 1 FROM core_memories AS c WHERE c.fact_key=v.fact_key AND c.status='active'
        AND c.source_type='direct_tool' AND c.updated_at>=v.created_at AND memory_normalize(c.content)=?
      ))) LIMIT 1`, at, key ?? null, normalized, normalized))
  }

  recallVetoes(at) {
    const keys = new Map()
    const claims = new Map()
    for (const row of this.all(`SELECT v.fact_key,v.normalized_claim,v.scope,memory_normalize(c.content) AS allowed
      FROM rejected_claims v LEFT JOIN core_memories c ON c.fact_key=v.fact_key AND c.status='active'
        AND c.source_type='direct_tool' AND c.updated_at>=v.created_at
      WHERE v.cooldown_until>?`, at)) {
      if (!claims.has(row.fact_key)) claims.set(row.fact_key, new Set())
      claims.get(row.fact_key).add(row.normalized_claim)
      if (row.scope === 'key' && keys.get(row.fact_key) !== null) keys.set(row.fact_key, row.allowed ?? null)
    }
    return (key, normalized) => (keys.has(key) && keys.get(key) !== normalized) || claims.get(key ?? null)?.has(normalized)
  }

  veto(key, content, reason, at, { wholeKey = false } = {}) {
    const claim = normalize(content)
    const scope = wholeKey && key ? 'key' : 'claim'
    this.run(`INSERT INTO rejected_claims (id,fact_key,normalized_claim,reason,created_at,cooldown_until,scope)
      VALUES(?,?,?,?,?,?,?)`, randomUUID(), key ?? null, claim, reason, at, at + 30 * DAY, scope)
    this.run(`UPDATE observation_pool SET status='rejected' WHERE status='pending'
      AND fact_key IS ? AND (?='key' OR memory_normalize(candidate_content)=?)`, key ?? null, scope, claim)
    this.run(`UPDATE episodic_memories SET status='recall_blocked' WHERE status='active'
      AND fact_key IS ? AND (?='key' OR memory_normalize(content)=? OR memory_episode_claim(id,content)=?)`, key ?? null, scope, claim, claim)
    this.indexRevision++
  }

  #putCore(entry, at) {
    const { subject, category, source_type } = entry
    if (!SUBJECTS.includes(subject) || !CATEGORIES.includes(category)) throw new Error('invalid core subject or category')
    const key = entry.fact_key == null ? null : factKey(entry.fact_key, subject)
    const content = coreText(entry.content)
    const byKey = key ? this.coreByKey(key) : null
    const byId = entry.id ? this.core(entry.id) : null
    if (byKey && byId && byKey.id !== byId.id) throw new Error('fact key already belongs to another core')
    const previous = byId ?? byKey
    const id = previous?.id ?? entry.id ?? randomUUID()
    this.run(`INSERT INTO core_memories VALUES(?,?,?,?,?,?,?,?,?,?,?,'active')
      ON CONFLICT(id) DO UPDATE SET fact_key=excluded.fact_key,subject=excluded.subject,category=excluded.category,
      content=excluded.content,source_type=excluded.source_type,evidence_quote=excluded.evidence_quote,
      evidence_speaker=excluded.evidence_speaker,updated_at=excluded.updated_at,last_confirmed_at=excluded.last_confirmed_at,status='active'`,
    id, key, subject, category, content, source_type, text(entry.evidence_quote),
    SPEAKERS.includes(entry.evidence_speaker) ? entry.evidence_speaker : null,
    previous?.created_at ?? entry.created_at ?? at, at, entry.last_confirmed_at ?? at)
    if (key) {
      this.run(`UPDATE episodic_memories SET status='superseded' WHERE fact_key=?
        AND status='active' AND memory_episode_claim(id,content)<>?`, key, normalize(content))
      this.indexRevision++
    }
    if (!previous || previous.status !== 'active' || previous.content !== content || previous.category !== category) this.#coreDirty = true
    return id
  }

  remember(entry, at = Date.now(), { correction = false } = {}) {
    return this.transaction(() => {
      const key = entry.fact_key == null ? null : factKey(entry.fact_key, entry.subject)
      const duplicate = !key ? this.activeCore().find(row => row.subject === entry.subject && normalize(row.content) === normalize(entry.content)) : null
      const previous = entry.id ? this.core(entry.id) : duplicate ?? (key && this.coreByKey(key))
      const content = coreText(entry.content)
      if (entry.id && !previous) throw new Error('unknown core memory')
      if (correction && previous?.status === 'deleted') throw new Error('use explicit remember to restore a forgotten memory')
      const replaced = previous?.status === 'active' || correction ? previous : key && this.get(
        "SELECT id,fact_key,content FROM episodic_memories WHERE fact_key=? AND status='active'", key)
      const replacedClaim = replaced && (replaced.source_type ? replaced.content : episodeClaim(replaced.id, replaced.content))
      if (replacedClaim && normalize(replacedClaim) !== normalize(content)) {
        this.veto(replaced.fact_key, replacedClaim, correction ? 'corrected' : 'explicit replacement', at)
      }
      if (!correction) {
        this.run(`UPDATE rejected_claims SET cooldown_until=?
          WHERE cooldown_until>? AND fact_key IS ? AND normalized_claim=?`, at, at, key, normalize(content))
      }
      const id = this.#putCore({ ...entry, id: previous?.id, content, fact_key: key, source_type: 'direct_tool' }, at)
      if (key && entry.evidence_speaker === 'user') this.#supportEpisode(key, content, at)
      this.#enforceCapacity(at, id)
      return { stored: true, tier: 'core', id, factKey: key }
    })
  }

  rememberEpisode(entry, at = Date.now(), { sourceDate = null, downgradedFrom = null, downgradeReason = null } = {}) {
    return this.transaction(() => {
      const content = text(entry.content).replace(/\s+/gu, ' ')
      if (!content || !SUBJECTS.includes(entry.subject)) throw new Error('invalid episodic memory')
      const wantState = entry.record_type === 'state' || (Boolean(entry.fact_key) && entry.record_type !== 'episode')
      const key = wantState && entry.fact_key ? factKey(entry.fact_key, entry.subject) : null
      const recordType = key ? 'state' : 'episode'
      const id = randomUUID()
      const rawTags = [
        ...(Array.isArray(entry.tags) ? entry.tags : []),
        ...(downgradedFrom ? ['亲密'] : []),
        ...(key ? key.split('.').slice(1) : []),
      ]
      const ok = this.insertEpisode({
        id,
        record_type: recordType,
        fact_key: key,
        subject: entry.subject,
        content,
        evidence_quote: text(entry.evidence_quote),
        evidence_speaker: entry.evidence_speaker,
        source_date: sourceDate,
        occurred_at: at,
        last_supported_at: at,
        importance: 0.72,
        emotion_intensity: downgradedFrom ? 0.65 : 0.4,
        half_life_days: recordType === 'state' ? 365 : 180,
        tags: rawTags,
      }, { at, respectVeto: false })
      if (!ok) return { stored: false, reason: 'duplicate-or-rejected' }
      return {
        stored: true,
        tier: 'episodic',
        id,
        factKey: key,
        ...(downgradedFrom ? { downgradedFrom, reason: downgradeReason ?? 'intimate-content-episodic-only' } : {}),
      }
    })
  }

  migrateCore(entry, at) {
    const id = this.#putCore({ ...entry, source_type: 'migrated' }, at)
    this.#enforceCapacity(at, id)
    return id
  }

  demoteCore(id, at = Date.now()) {
    return this.transaction(() => {
      const row = this.core(id)
      if (!row || row.status !== 'active') return { ok: false, reason: 'core-not-found' }
      this.run("UPDATE core_memories SET status='demoted',updated_at=? WHERE id=?", at, row.id)
      this.#coreDirty = true
      this.insertEpisode({
        id: `demoted:${row.id}:${randomUUID()}`, record_type: row.fact_key ? 'state' : 'episode',
        fact_key: row.fact_key, subject: row.subject, content: row.content, evidence_quote: row.evidence_quote,
        evidence_speaker: row.evidence_speaker, occurred_at: row.created_at, last_supported_at: row.last_confirmed_at,
        importance: 0.78, half_life_days: 365, tags: row.fact_key?.split('.').slice(1),
      }, { at, respectVeto: false })
      return { ok: true, id: row.id }
    })
  }

  forget(id, reason = 'forgotten', at = Date.now()) {
    return this.transaction(() => {
      const row = this.lookup(id)
      if (!row) return { ok: false, reason: 'not-found' }
      this.veto(row.fact_key, row.source_type ? row.content : episodeClaim(row.id, row.content), reason, at, { wholeKey: true })
      if (row.source_type) {
        this.run("UPDATE core_memories SET status='deleted',updated_at=? WHERE id=?", at, id)
        this.#coreDirty = true
      } else {
        this.run("UPDATE episodic_memories SET status='deleted',embedding=NULL,embedding_dim=NULL,embedding_model=NULL WHERE id=?", id)
        this.indexRevision++
      }
      return { ok: true, id, coolsUntil: at + 30 * DAY }
    })
  }

  correctEpisode(id, entry, at) {
    return this.transaction(() => {
      const row = this.episode(id)
      if (!row || row.status !== 'active') return { ok: false, reason: 'not-found' }
      const next = { ...row, ...entry, id: randomUUID(), legacy: null, status: 'active' }
      if (next.record_type === 'episode') next.fact_key = null
      if (normalize(next.content) !== normalize(row.content) || next.fact_key !== row.fact_key) {
        this.veto(row.fact_key, episodeClaim(row.id, row.content), 'corrected', at)
      } else {
        this.run("UPDATE episodic_memories SET status='superseded' WHERE id=?", id)
      }
      this.insertEpisode(next, { at, respectVeto: false })
      this.run("UPDATE episodic_memories SET status='superseded',superseded_by=? WHERE id=?", next.id, id)
      return { ok: true, stored: true, id: next.id }
    })
  }

  #enforceCapacity(at, preserve) {
    const newest = this.all(`SELECT * FROM core_memories WHERE status='active'
      ORDER BY (source_type='migrated' OR id LIKE 'core:%') DESC,id=? DESC,last_confirmed_at DESC,updated_at DESC,id`, preserve)
    let kept = 0
    const used = { user: 0, shared: 0 }
    const countBy = { user: 0, shared: 0 }
    const limitBy = { user: CORE_USER_CHARS, shared: CORE_SHARED_CHARS }
    const fullBy = { user: false, shared: false }
    for (const row of newest) {
      const bucket = row.subject === 'user' ? 'user' : 'shared'
      const size = count(row.content) + (countBy[bucket] === 0 ? 2 : 3)
      if (!fullBy[bucket] && kept < CORE_LIMIT && used[bucket] + size <= limitBy[bucket]) {
        kept++
        countBy[bucket]++
        used[bucket] += size
        continue
      }
      fullBy[bucket] = true
      this.run("UPDATE core_memories SET status='demoted' WHERE id=?", row.id)
      this.#coreDirty = true
      this.insertEpisode({
        id: `demoted:${row.id}:${randomUUID()}`, record_type: row.fact_key ? 'state' : 'episode',
        fact_key: row.fact_key, subject: row.subject, content: row.content, evidence_quote: row.evidence_quote,
        evidence_speaker: row.evidence_speaker, occurred_at: row.created_at, last_supported_at: row.last_confirmed_at,
        importance: 0.75, half_life_days: 365, tags: row.fact_key?.split('.').slice(1),
      }, { at, respectVeto: false })
    }
  }

  expire(at) {
    return this.run("UPDATE observation_pool SET status='expired' WHERE status='pending' AND expires_at<=?", at).changes
  }

  #supportEpisode(key, content, at) {
    const row = this.get("SELECT id,content,last_supported_at FROM episodic_memories WHERE fact_key=? AND status='active'", key)
    if (row && row.last_supported_at < at && normalize(episodeClaim(row.id, row.content)) === normalize(content)) {
      this.run('UPDATE episodic_memories SET last_supported_at=? WHERE id=?', at, row.id)
      this.indexRevision++
    }
  }

  observe(entry, evidence, at) {
    return this.transaction(() => {
      const key = factKey(entry.fact_key, entry.subject)
      const content = coreText(entry.content)
      const category = entry.category
      if (!CATEGORIES.includes(category) || this.blocked(key, content, at)
        || evidence.at + 14 * DAY <= at) return 'ignored'
      this.#supportEpisode(key, content, evidence.at)
      const core = this.coreByKey(key)
      if (core?.status === 'active' && normalize(core.content) === normalize(content)) {
        this.run('UPDATE core_memories SET last_confirmed_at=max(last_confirmed_at,?) WHERE id=?', evidence.at, core.id)
        return 'confirmed'
      }
      this.expire(at)
      if (core?.status === 'active' && evidence.at <= core.updated_at) return 'ignored'
      const siblingClaims = this.all("SELECT * FROM observation_pool WHERE fact_key=? AND subject=? AND status='pending' ORDER BY first_seen_at,id", key, entry.subject)
      const exact = siblingClaims.find(row => normalize(row.candidate_content) === normalize(content))
      const referenced = siblingClaims.find(row => row.id === entry.pending_id)
      const plausible = siblingClaims.filter(row => sameClaimValue(row.candidate_content, content))
      const pending = exact ?? (referenced && sameClaimValue(referenced.candidate_content, content, { linked: true }) ? referenced : null)
        ?? (plausible.length === 1 ? plausible[0] : null)
      const items = pending ? JSON.parse(pending.evidence_items_json)
        .filter(item => core?.status !== 'active' || item.at > core.updated_at) : []
      if (items.some(item => item.turn_id === evidence.turn_id)) return 'duplicate'
      const candidateContent = pending && items.length ? pending.candidate_content : content
      if (this.blocked(key, candidateContent, at)) return 'ignored'
      items.push({ ...evidence, content })
      items.sort((a, b) => a.at - b.at)
      const days = [...new Set(items.map(item => item.date))]
      const first = items[0]
      const last = items.at(-1)
      const promotes = days.length >= 2 && last.at - first.at > DAY / 2
      const id = pending?.id ?? randomUUID()
      this.run(`INSERT INTO observation_pool VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET candidate_content=excluded.candidate_content,
        evidence_days_json=excluded.evidence_days_json,evidence_items_json=excluded.evidence_items_json,
        first_seen_at=excluded.first_seen_at,last_seen_at=excluded.last_seen_at,expires_at=excluded.expires_at,status=excluded.status`,
      id, key, entry.subject, core?.status === 'active' ? 'override' : 'add', core?.id ?? null,
      candidateContent, category, json(days), json(items), first.at, last.at, last.at + 14 * DAY, promotes ? 'promoted' : 'pending')
      if (!promotes) return 'pending'
      this.run("UPDATE observation_pool SET status='rejected' WHERE fact_key=? AND status='pending'", key)
      if (core?.status === 'active' && normalize(core.content) !== normalize(candidateContent)) this.veto(key, core.content, 'superseded by corroboration', at)
      const support = items.find(item => item.content === candidateContent) ?? first
      const coreId = this.#putCore({
        fact_key: key, subject: entry.subject, category, content: candidateContent, source_type: 'promoted', last_confirmed_at: last.at,
        evidence_quote: support.quote, evidence_speaker: support.speaker,
      }, at)
      this.#enforceCapacity(at, coreId)
      return 'promoted'
    })
  }

  insertEpisode(entry, { at = Date.now(), respectVeto = true, claim } = {}) {
    return this.transaction(() => {
      const id = entry.id ?? randomUUID()
      if (this.get('SELECT 1 FROM episodic_memories WHERE id=?', id)) return false
      const key = entry.record_type === 'state' ? factKey(entry.fact_key, entry.subject) : null
      const content = text(entry.content)
      let status = entry.status ?? 'active'
      let supersededBy = null
      const occurred = number(entry.occurred_at, at)
      const supported = number(entry.last_supported_at, occurred)
      if (!content || !SUBJECTS.includes(entry.subject)) throw new Error('invalid episodic memory')
      if (status === 'active' && respectVeto && (this.blocked(key, content, at)
        || (claim !== undefined && this.blocked(key, claim, at)))) status = 'recall_blocked'
      if (status === 'active' && key && entry.source_date) {
        const core = this.coreByKey(key)
        if (core?.status === 'active' && normalize(core.content) !== normalize(claim ?? content)) status = 'recall_blocked'
      }
      if (status === 'active' && key) {
        const old = this.get("SELECT * FROM episodic_memories WHERE fact_key=? AND status='active'", key)
        if (old && Math.max(old.last_supported_at, old.occurred_at) > Math.max(occurred, supported)) {
          status = 'superseded'
          supersededBy = old.id
        } else if (old) {
          this.run("UPDATE episodic_memories SET status='superseded',superseded_by=? WHERE id=?", id, old.id)
        }
      }
      const embedding = status === 'active' ? entry.vector : null
      const halfLife = entry.half_life_days ?? (key ? 365 : 30)
      this.run(`INSERT INTO episodic_memories VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, entry.record_type, key, entry.subject, content, text(entry.evidence_quote),
        SPEAKERS.includes(entry.evidence_speaker) ? entry.evidence_speaker : null, entry.source_date ?? null,
        occurred, supported, number(entry.created_at, at), entry.last_recalled_at ?? null, entry.recall_count ?? 0,
        clamp(number(entry.importance, 0.5), 0.1, 1), clamp(number(entry.emotion_intensity, 0), 0, 1),
        halfLife, status, supersededBy, embedding ? vectorBytes(embedding) : null,
        embedding?.length ?? null, embedding ? entry.embedding_model : null, entry.legacy ? json(entry.legacy) : null)
      for (const tag of tagsFor(entry.tags)) this.run('INSERT INTO memory_tags VALUES(?,?)', id, tag)
      this.indexRevision++
      return true
    })
  }

  setEmbedding(id, content, vector, model) {
    const result = this.run(`UPDATE episodic_memories SET embedding=?,embedding_dim=?,embedding_model=?
      WHERE id=? AND content=? AND status='active'`, vectorBytes(vector), vector.length, model, id, content)
    if (result.changes) this.indexRevision++
    return Boolean(result.changes)
  }

  diaryDuplicate(entry) {
    const key = entry.fact_key ?? null
    if (this.get('SELECT 1 FROM episodic_memories WHERE id=?', entry.id)) return true
    if (this.get(`SELECT 1 FROM episodic_memories WHERE id LIKE 'note:%' AND status<>'active'
      AND subject=? AND record_type=? AND fact_key IS ? AND source_date=? AND evidence_quote=? LIMIT 1`,
    entry.subject, entry.record_type, key, entry.source_date, entry.evidence_quote)) return true
    const claim = normalize(diaryClaim(entry.content))
    return Boolean(this.get(`SELECT 1 FROM episodic_memories WHERE status='active'
      AND subject=? AND record_type=? AND fact_key IS ? AND (record_type='state'
        OR coalesce(source_date, date(occurred_at / 1000.0, 'unixepoch', '+8 hours'))=?)
      AND (memory_normalize(content)=? OR memory_episode_claim(id,content)=?) LIMIT 1`,
    entry.subject, entry.record_type, key, entry.source_date, claim, claim))
  }

  writeDiaryEpisode(entry, { at, target } = {}) {
    return this.transaction(() => {
      const claim = diaryClaim(entry.content)
      if (this.diaryDuplicate(entry) || this.blocked(entry.fact_key, claim, at)
        || this.blocked(entry.fact_key, entry.content, at)) return 'skipped'
      const core = entry.fact_key && this.coreByKey(entry.fact_key)
      if (core?.status === 'active' && normalize(core.content) !== normalize(claim)) return 'skipped'
      if (target) {
        const old = this.episode(target.id)
        if (old?.status !== 'active' || old.content !== target.content || old.last_supported_at !== target.last_supported_at
          || old.subject !== entry.subject || old.record_type !== entry.record_type || old.fact_key !== (entry.fact_key ?? null)) {
          throw new Error('diary episode target changed')
        }
        if (Math.max(old.occurred_at, old.last_supported_at) > entry.last_supported_at) return 'skipped'
      }
      if (!this.insertEpisode(entry, { at, claim }) || this.episode(entry.id)?.status !== 'active') return 'skipped'
      if (!target) return 'inserted'
      // State inserts already supersede by fact key; an episode has no key.
      this.run("UPDATE episodic_memories SET status='superseded',superseded_by=? WHERE id=? AND status='active'", entry.id, target.id)
      return 'updated'
    })
  }

  recallRows() {
    return this.all(`SELECT id,record_type,fact_key,subject,content,source_date,occurred_at,last_supported_at,
      importance,emotion_intensity,half_life_days,recall_count,embedding,embedding_dim,embedding_model
      FROM episodic_memories WHERE status='active'`).map(({ embedding, ...row }) => ({
      ...row, vector: readVector(embedding, row.embedding_dim),
    }))
  }

  recallTags() {
    return this.all(`SELECT memory_id,tag FROM memory_tags JOIN episodic_memories ON id=memory_id WHERE status='active'`)
  }

  recordRecall(ids, at) {
    this.transaction(() => {
      for (const id of ids) this.run(`UPDATE episodic_memories SET recall_count=recall_count+1,last_recalled_at=?
        WHERE id=? AND status='active'`, at, id)
    })
  }

  stats() {
    return Object.fromEntries(TABLES.map(table => [table, this.get(`SELECT count(*) AS count FROM ${table}`).count]))
  }
}
