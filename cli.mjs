import { createServer } from 'node:http'
import { constants } from 'node:fs'
import { lstat, open, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { resetDiaryDigests } from './lib/background.mjs'
import { embeddingClient, privateConfig } from './lib/clients.mjs'
import { clock } from './lib/domain.mjs'
import { importLegacy, migrationPlan, reembed } from './lib/migrate.mjs'
import { DailyNotes } from './lib/notes.mjs'
import { STARMAP_PATH, applyConsoleAction, buildGraphPayload, readDiaryByDate, readStarmapBgm } from './lib/starmap.mjs'
import { renderStarmapPage } from './lib/starmap-ui.mjs'
import { MemoryStore } from './lib/store.mjs'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    legacy: { type: 'string' }, db: { type: 'string' }, anchors: { type: 'string' }, tags: { type: 'string' },
    config: { type: 'string' }, limit: { type: 'string' }, notes: { type: 'string' }, port: { type: 'string' },
    'dry-run': { type: 'boolean' }, 'show-candidates': { type: 'boolean' },
    'episodes-only': { type: 'boolean' }, date: { type: 'string' }, 'reset-empty': { type: 'boolean' }, help: { type: 'boolean' },
  },
})

async function jsonFile(file) {
  const data = file === '-' ? await Array.fromAsync(process.stdin) : [await readFile(file)]
  return JSON.parse(Buffer.concat(data).toString('utf8').replace(/^\uFEFF/u, ''))
}

async function safeDatabase(name, { offlineExisting = false } = {}) {
  if (!name || basename(name).toLowerCase() !== 'memory.db') throw new Error('--db must specify a v2 memory.db')
  const path = resolve(name)
  const parent = await realpath(dirname(path))
  const canonical = await realpath(path).catch(error => {
    if (offlineExisting || error?.code !== 'ENOENT') throw error
    return join(parent, basename(path))
  })
  if (canonical !== join(parent, basename(path)) || canonical.split(/[\\/]/u).some(part => part.toLowerCase() === 'companion-memory')) {
    throw new Error('refusing a linked database or the v1 memory directory')
  }
  if (offlineExisting) {
    if (canonical.split(/[\\/]/u).some(part => part.toLowerCase() === 'companion-memory-v2')) throw new Error('redigest requires an offline copy outside the runtime memory directory')
    const info = await lstat(canonical)
    if (!info.isFile() || info.nlink !== 1 || (process.platform !== 'win32' && (info.mode & 0o077))) {
      throw new Error('redigest requires an owner-only database file without links')
    }
    const db = new DatabaseSync(canonical, { readOnly: true })
    try {
      const tables = db.prepare("SELECT count(*) AS total FROM sqlite_schema WHERE type='table' AND name IN ('episodic_memories','meta_state')").get()
      if (db.prepare('PRAGMA user_version').get().user_version !== 2 || tables.total !== 2) {
        throw new Error('redigest requires an existing v2 database')
      }
    } finally { db.close() }
    return canonical
  }
  const file = await open(canonical, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600).catch(error => {
    if (error?.code !== 'EEXIST') throw error
    return null
  })
  await file?.close()
  return canonical
}

async function main() {
  const [command] = positionals
  if (!command || values.help) {
    console.log(`node cli.mjs migrate --legacy <memories.json|-> --dry-run [--show-candidates] [--anchors <review.json>]
node cli.mjs migrate --legacy <memories.json> --db <isolated/memory.db> --anchors <review.json> [--tags <tags.json>]
node cli.mjs reembed --db <offline/memory.db> [--config <absolute private.json>] [--limit <rows>]
node cli.mjs redigest --db <offline/memory.db> (--date YYYY-MM-DD | --reset-empty)
node cli.mjs preview --db <isolated/memory.db> [--notes <archive-dir>] [--port 46888]`)
    return
  }
  if (positionals.length !== 1 || !['migrate', 'reembed', 'redigest', 'preview'].includes(command)) throw new Error('unknown command')
  if (command === 'redigest') {
    if (Object.keys(values).some(key => !['db', 'date', 'reset-empty'].includes(key))) throw new Error('invalid redigest options')
    const store = new MemoryStore(await safeDatabase(values.db, { offlineExisting: true }))
    try {
      console.log(JSON.stringify(resetDiaryDigests(store, { date: values.date, resetEmpty: values['reset-empty'] }), null, 2))
    } finally { store.close() }
    return
  }
  if (command === 'preview') {
    const port = Number(values.port ?? 46888)
    const store = new MemoryStore(await safeDatabase(values.db))
    const localClock = clock('Asia/Shanghai')
    const notes = values.notes ? new DailyNotes({ archive: resolve(values.notes), root: dirname(resolve(values.db)), clock: localClock, autoArchive: false }) : null
    const server = createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://127.0.0.1:${port}`)
      if (url.pathname === '/' || url.pathname === STARMAP_PATH || url.pathname === '/companion-memory/starmap') {
        const html = renderStarmapPage({ apiBase: `${STARMAP_PATH}/api` })
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        res.end(html); return
      }
      if (url.pathname === `${STARMAP_PATH}/api/graph`) {
        const body = JSON.stringify(await buildGraphPayload({ store, notes, clock: localClock }))
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(body); return
      }
      if (url.pathname === `${STARMAP_PATH}/api/diary`) {
        const result = await readDiaryByDate({ notes, date: url.searchParams.get('date') || '', clock: localClock })
        res.writeHead(result.status, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(result)); return
      }
      if (url.pathname === `${STARMAP_PATH}/api/bgm`) {
        try {
          const buf = await readStarmapBgm()
          res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': buf.length, 'cache-control': 'public, max-age=604800' })
          res.end(req.method === 'HEAD' ? '' : buf)
        } catch {
          res.writeHead(404); res.end('bgm-not-available')
        }
        return
      }
      if (url.pathname === `${STARMAP_PATH}/api/action` && req.method === 'POST') {
        const chunks = []
        for await (const c of req) chunks.push(c)
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        const result = applyConsoleAction({ store, body })
        res.writeHead(result.status, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(result)); return
      }
      res.writeHead(404); res.end('not-found')
    })
    server.listen(port, '127.0.0.1', () => console.log(`starmap preview: http://127.0.0.1:${port}${STARMAP_PATH}`))
    return
  }
  if (command === 'migrate') {
    if (!values.legacy) throw new Error('migrate requires --legacy')
    const rows = await jsonFile(values.legacy)
    const anchors = values.anchors ? await jsonFile(values.anchors) : null
    const plan = migrationPlan(rows, anchors)
    if (values['dry-run']) {
      console.log(JSON.stringify({ ...plan.summary, ...(values['show-candidates'] ? { candidates: plan.candidates } : {}) }, null, 2))
      return
    }
    if (!anchors && !values['episodes-only']) throw new Error('provide --anchors or explicitly choose --episodes-only for a rehearsal')
    const tags = values.tags ? await jsonFile(values.tags) : {}
    const store = new MemoryStore(await safeDatabase(values.db))
    try { console.log(JSON.stringify(importLegacy(store, rows, plan, { tagMap: tags, allowNoCore: values['episodes-only'] }), null, 2)) }
    finally { store.close() }
  } else {
    const limit = values.limit === undefined ? Infinity : Number(values.limit)
    if (values['dry-run'] || (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1))) throw new Error('invalid reembed options')
    const embed = embeddingClient(privateConfig(values.config).embedding)
    if (!embed.enabled) throw new Error('configure the Embedding provider before reembed')
    await realpath(resolve(values.db ?? ''))
    const store = new MemoryStore(await safeDatabase(values.db))
    try { console.log(JSON.stringify(await reembed(store, embed, { limit }), null, 2)) }
    finally { store.close() }
  }
}

main().catch(error => {
  console.error(`memory-v2: ${error instanceof SyntaxError ? 'invalid JSON input' : error.message}`)
  process.exitCode = 1
})
