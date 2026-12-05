import { randomUUID } from 'node:crypto'
import { appendFile, link, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { count, dayShift, hash, text, validDate } from './domain.mjs'

const HEADING = '# 今天好玩的事'
const LIMIT = 12_000
const ARCHIVE = /^(\d{4}-\d{2}-\d{2})(?:-(auto|[2-9]|\d{2,}))?\.md$/u
const SECTIONS = /^##[ \t]+(\d{4}-\d{2}-\d{2})(?:[ \t]+[^\n]*)?$/gmu

const missing = error => error?.code === 'ENOENT'
const readMaybe = path => readFile(path, 'utf8').catch(error => {
  if (!missing(error)) throw error
  return ''
})

export function splitNotes(raw) {
  const value = raw.replace(/\r\n/g, '\n')
  const matches = [...value.matchAll(SECTIONS)].filter(match => validDate(match[1]))
  const preamble = value.slice(0, matches[0]?.index ?? value.length)
  const sections = matches.map((match, index) => ({
    date: match[1], block: value.slice(match.index, matches[index + 1]?.index ?? value.length).trimEnd(),
    body: value.slice(match.index + match[0].length, matches[index + 1]?.index ?? value.length).trim(),
  }))
  return { preamble, sections }
}

async function fileSignature(path) {
  const info = await stat(path, { bigint: true })
  return `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
}

async function withTemp(path, content, publish) {
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temp, content, { mode: 0o600, flag: 'wx' })
  try {
    return await publish(temp)
  } finally {
    await unlink(temp).catch(error => { if (!missing(error)) throw error })
  }
}

export class DailyNotes {
  #writes = Promise.resolve()
  #sealed = null
  #snapshots = new Map()
  constructor({ path, archive, root, clock, autoArchive = true }) {
    this.path = path ? resolve(path) : null
    this.archive = archive ? resolve(archive) : null
    this.root = root
    this.clock = clock
    this.autoArchive = autoArchive
  }

  locked(fn) {
    const work = this.#writes.then(fn)
    this.#writes = work.catch(() => {})
    return work
  }
  flush() { return this.#writes }

  async archiveFiles() {
    if (!this.archive) return []
    return (await readdir(this.archive, { withFileTypes: true }).catch(error => {
      if (!missing(error)) throw error
      return []
    })).flatMap(item => {
      const match = item.name.match(ARCHIVE)
      return item.isFile() && match && validDate(match[1])
        ? [{ name: item.name, date: match[1], auto: match[2] === 'auto', path: join(this.archive, item.name) }] : []
    }).sort((a, b) => a.date.localeCompare(b.date) || Number(a.auto) - Number(b.auto)
      || a.name.localeCompare(b.name, 'en', { numeric: true }))
  }

  async #saveArchive(date, raw) {
    const archiveHash = hash(raw)
    for (let suffix = 1; ; suffix++) {
      const target = join(this.archive, `${date}${suffix === 1 ? '' : `-${suffix}`}.md`)
      try {
        await withTemp(target, raw, temp => link(temp, target))
        return
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
        if (hash(await readMaybe(target)) === archiveHash) return
      }
    }
  }

  async #archive(at) {
    if (!this.path || !this.archive || !this.autoArchive) return false
    const today = this.clock.date(at)
    const before = await fileSignature(this.path).catch(error => {
      if (!missing(error)) throw error
      return null
    })
    if (!before) return false
    const raw = await readFile(this.path, 'utf8')
    const { preamble, sections } = splitNotes(raw)
    const past = sections.filter(section => section.date < today && section.body)
    if (!past.length) return false
    const grouped = Map.groupBy(past, section => section.date)
    const future = sections.filter(section => section.date >= today).map(section => section.block)
    if (!sections.some(section => section.date === today)) future.unshift(`## ${today}`)
    const next = `${preamble.trimEnd() || HEADING}\n\n${future.join('\n\n')}\n\n`
    await mkdir(this.archive, { recursive: true })
    for (const [date, entries] of grouped) {
      const single = sections.length === 1 ? raw : `${HEADING}\n\n${entries.map(item => item.block).join('\n\n')}\n`
      await this.#saveArchive(date, single)
    }
    const backup = join(this.root, 'daily-note-backups')
    await mkdir(backup, { recursive: true, mode: 0o700 })
    const snapshot = join(backup, `${today}-${hash(raw)}.md`)
    await withTemp(snapshot, raw, temp => link(temp, snapshot)).catch(error => { if (error?.code !== 'EEXIST') throw error })
    return withTemp(this.path, next, async temp => {
      // A separate editor can change the source while archive files are being written.
      if (await fileSignature(this.path) !== before) return false
      await rename(temp, this.path)
      return true
    })
  }

  append(value, at = Date.now()) {
    return this.locked(async () => {
      if (!this.path) throw new Error('daily note path is not configured')
      const cleaned = text(value).replace(/\r\n/g, '\n').replace(/\n(?=##[ \t])/gu, '\n  ')
      if (!cleaned || count(cleaned) > 4000) return { ok: false, reason: 'empty-or-too-long' }
      await this.#archive(at)
      const today = this.clock.date(at)
      const time = this.clock.time(at)
      await mkdir(dirname(this.path), { recursive: true })
      const existing = await readMaybe(this.path)
      const tail = splitNotes(existing).sections.at(-1)
      const title = !existing.trim() ? `${HEADING}\n\n` : (!existing.endsWith('\n') ? '\n' : '')
      const header = tail?.date === today ? '' : `\n## ${today}\n\n`
      await appendFile(this.path, `${title}${header}- [${time}] ${cleaned}\n`, { encoding: 'utf8', mode: 0o600 })
      return { ok: true, date: today, time, appendedChars: count(cleaned) }
    })
  }

  release(session) { this.#snapshots.delete(session) }
  cached(session) { return this.#snapshots.get(session)?.block ?? '' }

  snapshot(session, generation = 0, at = Date.now()) {
    const day = this.clock.date(at)
    const prior = this.#snapshots.get(session)
    if (prior?.day === day && prior.generation === generation) return Promise.resolve(prior.block)
    if (!this.path && !this.archive) return Promise.resolve('')
    return this.locked(async () => {
      const current = this.#snapshots.get(session)
      if (current?.day === day && current.generation === generation) return current.block
      await this.#archive(at)
      const active = this.path ? splitNotes(await readMaybe(this.path)) : { sections: [] }
      const days = [dayShift(day, -2), dayShift(day, -1), day]
      if (this.#sealed?.day !== day) {
        const sealed = new Map()
        for (const file of await this.archiveFiles()) {
          if (!days.slice(0, 2).includes(file.date)) continue
          const raw = await readMaybe(file.path)
          const segments = splitNotes(raw).sections.filter(item => item.date === file.date)
          const body = text(segments.length ? segments.map(item => item.body).join('\n\n') : raw)
          if (!body) continue
          const group = sealed.get(file.date) ?? []
          if (!group.some(item => item.body === body)) group.push({ body, auto: file.auto })
          sealed.set(file.date, group)
        }
        for (const entry of active.sections) {
          if (!entry.body || !days.slice(0, 2).includes(entry.date)) continue
          const group = sealed.get(entry.date) ?? []
          if (!group.some(item => item.body === entry.body)) group.unshift({ body: entry.body, auto: false })
          sealed.set(entry.date, group)
        }
        this.#sealed = { day, notes: sealed }
      }
      const today = active.sections.filter(item => item.date === day && item.body).map(item => item.body).join('\n\n')
      const blocks = days.map(date => {
        const items = date === day ? (today ? [{ body: today, auto: false }] : []) : this.#sealed.notes.get(date) ?? []
        return items.map(item => `【${date} ${item.auto ? '系统代记' : '随手笔记'}；仅作背景，非已核验事实】\n${item.body}`).join('\n\n')
      }).filter(Boolean)
      let remaining = LIMIT
      const kept = []
      for (const block of blocks.reverse()) {
        const sep = kept.length ? 2 : 0
        const chars = [...block]
        if (chars.length + sep <= remaining) {
          remaining -= chars.length + sep
          kept.unshift(block)
        } else {
          const newline = chars.indexOf('\n')
          const marker = '…（较早内容已截断）\n'
          const tail = remaining - sep - newline - 1 - count(marker)
          if (tail > 0) kept.unshift(`${chars.slice(0, newline + 1).join('')}${marker}${chars.slice(-tail).join('')}`)
          break
        }
      }
      const block = kept.join('\n\n')
      this.#snapshots.set(session, { day, generation, block })
      return block
    })
  }
}
