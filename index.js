/**
 * Host half of the session deletion plugin.
 *
 * Conversation deletion is delegated to the native Workspace registry. File
 * deletion is deliberately narrower: eligibility comes from successful native
 * file-tool observations, or from canonical session logs replayed for older
 * conversations. Before native deletion, eligible files are renamed out of
 * place; they are restored if native deletion fails and removed only after it
 * succeeds.
 */
import { createHash, randomUUID } from 'node:crypto'
import { constants as fsConstants, createReadStream } from 'node:fs'
import { access, copyFile, link, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { HISTORY_VERSION, historyHeaderFingerprint, scanSessionHistory } from './history.js'

const MAX_FILE_BYTES = 64 * 1024 * 1024
const DIRECTORY_KINDS = new Set(['delivered', 'dependency'])
const CLASSIFIED_ROOT_LIMIT = 64
const PLAN_TTL_MS = 10 * 60 * 1000
const ROUTE = '/api/session-file-recycle'
const DOMAIN = 'session_delete'
const SETTINGS_DOMAIN = 'session_file_recycle_settings'
const RECYCLE_BIN_DIRECTORY = 'deepseekharness recycle bin'
const RECYCLE_ROOT_SETTING = 'recycleRoot'
const RECYCLE_ITEM_FORMAT = 'deepseek-harness-recycle-item'
const RECYCLE_SESSION_FORMAT = 'deepseek-harness-bin-session'
const SCHEMA = {
  parse(value) { return value },
  safeParse(value) { return { success: true, data: value } },
}
const DOMAIN_SPEC = {
  name: DOMAIN,
  version: 1,
  layout: 'per-record',
  tables: {
    sessions: { valueSchema: SCHEMA },
    files: { valueSchema: SCHEMA },
    history: { valueSchema: SCHEMA },
    operations: { valueSchema: SCHEMA },
  },
}
const SETTINGS_SPEC = {
  name: SETTINGS_DOMAIN,
  version: 1,
  layout: 'per-record',
  tables: {
    settings: { valueSchema: SCHEMA },
  },
}
const protectedRecycleRoots = new Map()

class Skip extends Error {
  constructor(reason) {
    super(reason)
    this.reason = reason
  }
}

class Failure extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

function hashText(value) {
  return createHash('sha256').update(value).digest('hex')
}

function normalized(value) {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function keyOfPath(value) {
  return hashText(normalized(value))
}

function keyOfSession(value) {
  return hashText(String(value))
}

function inside(parent, child) {
  const rel = path.relative(normalized(parent), normalized(child))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function same(a, b) {
  return normalized(a) === normalized(b)
}

function withinOrSame(parent, child) {
  return same(parent, child) || inside(parent, child)
}

function retainProtectedRecycleRoot(root) {
  const key = normalized(root)
  protectedRecycleRoots.set(key, (protectedRecycleRoots.get(key) ?? 0) + 1)
  return () => {
    const remaining = (protectedRecycleRoots.get(key) ?? 1) - 1
    if (remaining > 0) protectedRecycleRoots.set(key, remaining)
    else protectedRecycleRoots.delete(key)
  }
}

/**
 * On Windows the default bin sits beside the harness installation on that
 * drive. Other platforms have no drive letter, so writing to filesystem root
 * would be neither portable nor writable by a normal user.
 */
function defaultRecycleRoot(options = {}) {
  const platform = options.platform ?? process.platform
  const pathModule = platform === 'win32' ? path.win32 : path.posix
  if (platform === 'win32') {
    const installed = options.installDir ?? process.env.DSH_INSTALL_DIR
    const executable = options.executable ?? process.execPath
    const anchor = typeof installed === 'string' && pathModule.parse(installed).root
      ? installed
      : executable
    const drive = pathModule.parse(anchor).root
    if (drive) return pathModule.join(drive, RECYCLE_BIN_DIRECTORY)
  }
  return pathModule.join(options.home ?? homedir(), '.dsh-session-file-recycle', 'recycle-bin')
}

function staticProtectedBases() {
  const home = homedir()
  return [
    path.join(home, '.dsh'),
    process.env.DSH_PROFILE_DIR,
    process.env.DSH_INSTALL_DIR,
    process.env.SystemRoot,
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.ProgramData,
  ].filter(value => typeof value === 'string' && value.length > 0)
}

function protectedBases() {
  return [...staticProtectedBases(), ...protectedRecycleRoots.keys()]
}

function forbiddenRoot(root) {
  const home = homedir()
  if (same(root, path.parse(path.resolve(root)).root) || same(root, home)) return true
  return protectedBases().some(base => withinOrSame(base, root))
}

function forbiddenFile(file) {
  return protectedBases().some(base => withinOrSame(base, file))
}

async function fingerprintFile(file) {
  const info = await lstat(file)
  if (info.isSymbolicLink() || !info.isFile()) throw new Skip('unsafe')
  if (info.nlink > 1) throw new Skip('link')
  if (info.size > MAX_FILE_BYTES) throw new Skip('too-large')
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(file)) {
    size += chunk.length
    if (size > MAX_FILE_BYTES) throw new Skip('too-large')
    hash.update(chunk)
  }
  if (size !== info.size) throw new Skip('changed')
  return { sha256: hash.digest('hex'), size }
}

function sameFingerprint(a, b) {
  return a !== undefined && b !== undefined && a.sha256 === b.sha256 && a.size === b.size
}

/**
 * Inspect an explicitly selected category file. Unlike automatic file
 * candidates, category files are allowed to be pre-existing, external, or
 * delivered; the caller still decides whether the file is safe to remove one
 * file at a time. Hard links and oversized files are reported but never
 * silently included in a single-file category.
 */
async function inspectCategoryFile(file, preferredRoots) {
  let entry
  try { entry = await lstat(file) } catch { return undefined }
  if (entry.isSymbolicLink() || !entry.isFile() || forbiddenFile(file)) return undefined
  let canonical
  try { canonical = await realpath(file) } catch { return undefined }
  if (!same(canonical, file)) return undefined
  let info
  try { info = await stat(canonical) } catch { return undefined }
  let root
  const roots = [...new Set(preferredRoots)]
    .filter(value => typeof value === 'string' && value.length > 0)
    .sort((left, right) => right.length - left.length)
  for (const candidateRoot of roots) {
    try {
      const real = await realpath(candidateRoot)
      if (!(await stat(real)).isDirectory() || forbiddenRoot(real)) continue
      if (withinOrSame(real, canonical)) {
        root = real
        break
      }
    } catch {}
  }
  if (root === undefined) {
    try {
      const parent = await realpath(path.dirname(canonical))
      if (!(await stat(parent)).isDirectory() || forbiddenRoot(parent)) return undefined
      root = parent
    } catch {
      return undefined
    }
  }
  const size = Number(info.size)
  const selectable = entry.nlink === 1 && size <= MAX_FILE_BYTES
  return {
    path: canonical,
    root,
    size,
    birthtimeMs: Number(info.birthtimeMs) || 0,
    mtimeMs: Number(info.mtimeMs) || 0,
    selectable,
    reason: entry.nlink > 1 ? 'link' : size > MAX_FILE_BYTES ? 'too-large' : undefined,
  }
}

/**
 * Summarise a whole directory without following links inside it. The digest
 * covers names, entry kinds, sizes and mtimes so a plan can notice that a
 * classified directory changed before it is handed to the recycle machinery.
 */
async function directorySummary(rootPath) {
  const rootEntry = await lstat(rootPath)
  if (rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) throw new Error('Not a directory.')
  const canonical = await realpath(rootPath)
  const pending = [canonical]
  let fileCount = 0
  let totalBytes = 0
  let newestMtimeMs = 0
  const records = []
  while (pending.length > 0) {
    const directory = pending.pop()
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }
    for (const entry of entries) {
      const full = path.join(directory, entry.name)
      let info
      try {
        info = await lstat(full)
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        throw error
      }
      const relative = path.relative(canonical, full)
      const kind = info.isDirectory() ? 'd' : info.isSymbolicLink() ? 'l' : 'f'
      const mtimeMs = Number(info.mtimeMs) || 0
      records.push(`${relative}\u0000${kind}\u0000${info.size}\u0000${mtimeMs}`)
      newestMtimeMs = Math.max(newestMtimeMs, mtimeMs)
      if (info.isDirectory()) pending.push(full)
      else {
        fileCount += 1
        totalBytes += Number(info.size) || 0
      }
    }
  }
  records.sort()
  const digest = createHash('sha256')
  for (const record of records) {
    digest.update(record)
    digest.update('\n')
  }
  return {
    path: canonical,
    fileCount,
    totalBytes,
    newestMtimeMs,
    summaryHash: digest.digest('hex'),
  }
}

function sessionIdsOf(headers, rootId) {
  const children = new Map()
  for (const header of headers) {
    if (header.parentSession === undefined) continue
    if (header.origin !== 'subagent' && header.origin !== 'side') continue
    const list = children.get(header.parentSession) ?? []
    if (!list.includes(header.id)) list.push(header.id)
    children.set(header.parentSession, list)
  }
  const result = [rootId]
  const seen = new Set(result)
  for (let index = 0; index < result.length; index += 1) {
    for (const child of children.get(result[index]) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      result.push(child)
    }
  }
  return result
}

function mergeUnique(...lists) {
  return [...new Set(lists.flat())]
}

function finiteTimeout(promise, ms, message) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { reject(new Error(message)) }, ms)
  })
  return Promise.race([promise, timeout]).finally(() => { clearTimeout(timer) })
}

export const inject = [
  'storageDomain', 'webServer', 'sessions', 'tools', 'workspaceRegistry', 'agents',
  'sessionData', 'sessionQuery', 'sessionController',
]

// Small pure helpers are exported for the package's dependency-free unit tests.
export const __test = {
  sessionIdsOf, inside, withinOrSame, forbiddenRoot, fingerprintFile, sameFingerprint, defaultRecycleRoot,
  ROUTE, DOMAIN, SETTINGS_DOMAIN,
}

/**
 * Open the private ownership ledger, observe verified file mutations, and
 * serve the UI's preview/execute requests over the authenticated Web route.
 * @param ctx - Host context.
 */
export async function apply(ctx, options = {}) {
  const startedAt = Date.now()
  const domain = await ctx.storageDomain.open(DOMAIN_SPEC)
  ctx.effect(() => () => domain.close(), 'session-file-recycle: ownership store')
  const settingsDomain = await ctx.storageDomain.open(SETTINGS_SPEC)
  ctx.effect(() => () => settingsDomain.close(), 'session-file-recycle: recycle settings store')
  const sessionsTable = domain.table('sessions')
  const filesTable = domain.table('files')
  const historyTable = domain.table('history')
  const operationsTable = domain.table('operations')
  const settingsTable = settingsDomain.table('settings')
  let defaultBinRoot = path.resolve(options.recycleRoot ?? defaultRecycleRoot())
  const storedRoot = settingsTable.get(RECYCLE_ROOT_SETTING)
  let savedBinRoot = storedRoot !== null && storedRoot !== undefined
    && typeof storedRoot.path === 'string' && path.isAbsolute(storedRoot.path)
    ? path.resolve(storedRoot.path)
    : undefined
  try { defaultBinRoot = await canonicalTargetRoot(defaultBinRoot) } catch {}
  if (savedBinRoot !== undefined) {
    try { savedBinRoot = await canonicalTargetRoot(savedBinRoot) } catch {}
  }
  let binRoot = savedBinRoot ?? defaultBinRoot
  let binItems = path.join(binRoot, 'items')
  let binUnavailable
  const retainedRecycleRoots = new Map()
  const retainRecycleRoot = (root) => {
    const key = normalized(root)
    if (!retainedRecycleRoots.has(key)) {
      retainedRecycleRoots.set(key, retainProtectedRecycleRoot(root))
    }
  }
  retainRecycleRoot(binRoot)
  ctx.effect(() => () => {
    for (const release of retainedRecycleRoots.values()) release()
    retainedRecycleRoots.clear()
  }, 'session-file-recycle: recycle root protection')
  const plans = new Map()
  const inventoryCache = new Map()
  const DIRECTORY_DETAILS_TTL_MS = 30_000
  const DIRECTORY_DETAILS_LIMIT = 256
  const directoryDetailsCache = new Map()
  const directoryDetailsInFlight = new Map()
  let directoryDetailsEpoch = 0
  const log = ctx.logger
  let queue = Promise.resolve()
  let busy = false

  const enqueue = (job) => {
    const next = queue.then(job)
    queue = next.catch((error) => {
      log?.warn?.(`session-file-recycle: ${error instanceof Error ? error.message : String(error)}`)
    })
    return next
  }

  const putSession = (record) => sessionsTable.put(keyOfSession(record.id), record)
  const getSession = (id) => sessionsTable.get(keyOfSession(id))
  const putHistory = (record) => historyTable.put(keyOfSession(record.sessionId), record)
  const getHistory = (id) => historyTable.get(keyOfSession(id))

  function invalidateDirectoryDetailsCache() {
    directoryDetailsEpoch += 1
    directoryDetailsCache.clear()
    directoryDetailsInFlight.clear()
  }

  function cachedDirectorySummary(candidate) {
    const key = normalized(candidate)
    const cached = directoryDetailsCache.get(key)
    if (cached === undefined) return undefined
    if (Date.now() - cached.computedAt > DIRECTORY_DETAILS_TTL_MS) {
      directoryDetailsCache.delete(key)
      return undefined
    }
    return cached.summary
  }

  async function loadDirectorySummary(candidate, options = {}) {
    if (options.fresh === true) return directorySummary(candidate)
    const key = normalized(candidate)
    const cached = cachedDirectorySummary(candidate)
    if (cached !== undefined) return cached
    const pending = directoryDetailsInFlight.get(key)
    if (pending !== undefined) return pending
    const epoch = directoryDetailsEpoch
    const job = (async () => {
      const summary = await directorySummary(candidate)
      if (epoch === directoryDetailsEpoch) {
        directoryDetailsCache.delete(key)
        directoryDetailsCache.set(key, { summary, computedAt: Date.now() })
        while (directoryDetailsCache.size > DIRECTORY_DETAILS_LIMIT) {
          directoryDetailsCache.delete(directoryDetailsCache.keys().next().value)
        }
      }
      return summary
    })()
    directoryDetailsInFlight.set(key, job)
    try {
      return await job
    } finally {
      if (directoryDetailsInFlight.get(key) === job) directoryDetailsInFlight.delete(key)
    }
  }

  function classificationsFor(rootId) {
    const record = getSession(rootId)
    if (!Array.isArray(record?.classifiedRoots)) return []
    const output = []
    for (const entry of record.classifiedRoots) {
      if (!entry || typeof entry.path !== 'string' || !DIRECTORY_KINDS.has(entry.kind)) continue
      output.push({ path: path.resolve(entry.path), kind: entry.kind })
    }
    return output
  }

  function classifiedKindAt(filePath, classifications) {
    let found
    for (const root of classifications) {
      if (!withinOrSame(root.path, filePath)) continue
      if (found === undefined || root.path.length > found.path.length) found = root
    }
    return found?.kind
  }

  function deliveredReferenceMap(summaries, sessionIds) {
    const targets = new Set(sessionIds)
    const output = new Map()
    for (const summary of summaries.values()) {
      if (!targets.has(summary?.sessionId)) continue
      for (const reference of summary.references ?? []) {
        if (!reference || typeof reference.path !== 'string' || !Array.isArray(reference.evidence)) continue
        if (!reference.evidence.includes('delivered')) continue
        const existing = output.get(reference.key)
        if (existing === undefined) {
          output.set(reference.key, {
            key: reference.key,
            path: reference.path,
            evidence: [...new Set(reference.evidence)],
          })
        } else {
          for (const value of reference.evidence) {
            if (!existing.evidence.includes(value)) existing.evidence.push(value)
          }
        }
      }
    }
    return output
  }

  function preferredRootsForSummaries(summaries, sessionIds) {
    const targets = new Set(sessionIds)
    const roots = new Set()
    for (const summary of summaries.values()) {
      if (!targets.has(summary?.sessionId)) continue
      if (typeof summary.cwd === 'string' && summary.cwd.length > 0) roots.add(summary.cwd)
      for (const window of summary.windows ?? []) {
        if (typeof window.cwd === 'string' && window.cwd.length > 0) roots.add(window.cwd)
      }
    }
    return [...roots]
  }

  function isRestrictedAutoPath(filePath, key, restrictions) {
    if (restrictions.deliveredKeys.has(key)) return true
    return restrictions.classifiedRoots.some(root => withinOrSame(root.path, filePath))
  }

  function restrictionsFor(rootId, summaries, sessionIds) {
    const classifiedRoots = classificationsFor(rootId)
    const delivered = deliveredReferenceMap(summaries, sessionIds)
    return {
      classifiedRoots,
      deliveredKeys: new Set(delivered.keys()),
      delivered,
    }
  }

  async function headersNow() {
    const headers = new Map()
    for (const session of ctx.sessions.list()) headers.set(session.id, session.header)
    const persistence = ctx.get('sessionPersistence')
    if (persistence !== undefined) {
      for (const snapshot of await persistence.list()) {
        if (!headers.has(snapshot.header.id)) headers.set(snapshot.header.id, snapshot.header)
      }
    }
    return [...headers.values()]
  }

  async function workingDirectory(session) {
    const cwd = ctx.get('workingDirectory')?.get(session) ?? session.header.cwd
    return typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined
  }

  async function inspectOwnedPath(session, rawPath) {
    if (typeof rawPath !== 'string' || rawPath.trim() === '') throw new Skip('unsupported')
    const cwd = await workingDirectory(session)
    if (cwd === undefined) throw new Skip('outside')
    let root
    let rootInfo
    try {
      root = await realpath(cwd)
      rootInfo = await stat(root)
    } catch {
      throw new Skip('outside')
    }
    if (!rootInfo.isDirectory() || forbiddenRoot(root)) throw new Skip('outside')
    if (rawPath.includes('\0')) throw new Skip('unsupported')
    const candidate = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(root, rawPath)
    let entry
    try {
      entry = await lstat(candidate)
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Skip('missing')
      throw new Skip('unsafe')
    }
    if (entry.isSymbolicLink() || !entry.isFile()) throw new Skip('unsafe')
    let canonical
    try {
      canonical = await realpath(candidate)
    } catch {
      throw new Skip('missing')
    }
    if (!inside(root, canonical) || forbiddenFile(canonical)) throw new Skip('outside')
    const fingerprint = await fingerprintFile(canonical)
    return { root, path: canonical, fingerprint }
  }

  async function inspectStored(record) {
    const root = await realpath(record.root)
    if (forbiddenRoot(root) || !(await stat(root)).isDirectory()) throw new Skip('outside')
    let entry
    try {
      entry = await lstat(record.path)
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Skip('missing')
      throw new Skip('unsafe')
    }
    if (entry.isSymbolicLink() || !entry.isFile()) throw new Skip('unsafe')
    const canonical = await realpath(record.path)
    if (!same(canonical, record.path) || !withinOrSame(root, canonical) || forbiddenFile(canonical)) {
      throw new Skip('outside')
    }
    return { root, path: canonical, fingerprint: await fingerprintFile(canonical) }
  }

  async function registerFork(parentId, childId) {
    const writes = []
    for (const [key, record] of filesTable.entries()) {
      const related = record.createdBy === parentId
        || record.writers.includes(parentId)
        || record.refs.includes(parentId)
      if (!related || record.refs.includes(childId)) continue
      writes.push(filesTable.put(key, { ...record, refs: [...record.refs, childId], updatedAt: Date.now() }))
    }
    await Promise.all(writes)
  }

  function hasConversationHistory(session) {
    try {
      const events = session.snapshotEvents?.() ?? []
      return events.some(event => ['user/message', 'assistant/message', 'turn/start', 'tool/call'].includes(event.type))
    } catch {
      return true
    }
  }

  async function registerSession(session) {
    const existing = getSession(session.id)
    if (existing === undefined) {
      // A brand-new conversation may reuse a blank Session that was created
      // before this plugin started. Its wall-clock creation time is old, but
      // it has no conversation history, so it is safe to start tracking now.
      const isNew = Number(session.header.createdAt) >= startedAt - 2_000 || !hasConversationHistory(session)
      await putSession({
        id: session.id,
        tracked: isNew,
        parentSession: session.header.parentSession ?? null,
        origin: session.header.origin ?? null,
        createdAt: Number(session.header.createdAt),
        forkRefsApplied: false,
      })
      const parent = session.header.parentSession
      if (isNew && parent !== undefined && session.header.origin !== 'subagent' && session.header.origin !== 'side') {
        await registerFork(parent, session.id)
        await putSession({ ...(getSession(session.id) ?? { id: session.id, tracked: true }), forkRefsApplied: true })
      }
      return
    }
    if (!existing.tracked && !hasConversationHistory(session)) {
      await putSession({ ...existing, tracked: true })
    }
    if (!existing.forkRefsApplied && existing.tracked && existing.parentSession !== null
      && existing.origin !== 'subagent' && existing.origin !== 'side') {
      await registerFork(existing.parentSession, session.id)
      await putSession({ ...existing, forkRefsApplied: true })
    }
  }

  async function createOwned(session, rawPath) {
    let info
    try {
      info = await inspectOwnedPath(session, rawPath)
    } catch (error) {
      if (!(error instanceof Skip)) throw error
      return
    }
    const key = keyOfPath(info.path)
    const existing = filesTable.get(key)
    if (existing !== undefined) {
      await touchOwned(session, rawPath)
      return
    }
    const owner = getSession(session.id)
    if (owner?.tracked !== true) return
    await filesTable.put(key, {
      path: info.path,
      root: info.root,
      createdBy: session.id,
      writers: [session.id],
      refs: [],
      fingerprint: info.fingerprint,
      source: 'live',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  }

  async function touchOwned(session, rawPath) {
    let info
    try {
      info = await inspectOwnedPath(session, rawPath)
    } catch (error) {
      if (error instanceof Skip) return
      throw error
    }
    const key = keyOfPath(info.path)
    const record = filesTable.get(key)
    if (record === undefined) return
    await filesTable.put(key, {
      ...record,
      writers: mergeUnique(record.writers, [session.id]),
      fingerprint: info.fingerprint,
      source: 'live',
      updatedAt: Date.now(),
    })
  }

  function lookupRecord(session, rawPath) {
    if (typeof rawPath !== 'string' || rawPath.trim() === '') return undefined
    const cwd = ctx.get('workingDirectory')?.get(session) ?? session.header.cwd
    if (typeof cwd !== 'string') return undefined
    const candidate = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(cwd, rawPath)
    const key = keyOfPath(candidate)
    const direct = filesTable.get(key)
    if (direct !== undefined) return { key, record: direct }
    for (const [entryKey, record] of filesTable.entries()) {
      if (same(record.path, candidate)) return { key: entryKey, record }
    }
    return undefined
  }

  async function deleteOwned(session, rawPath) {
    const found = lookupRecord(session, rawPath)
    if (found !== undefined) await filesTable.delete(found.key)
  }

  async function moveOwned(session, fromPath, toPath) {
    const source = lookupRecord(session, fromPath)
    if (source === undefined) {
      await touchOwned(session, toPath)
      return
    }
    let info
    try {
      info = await inspectOwnedPath(session, toPath)
    } catch (error) {
      if (error instanceof Skip) return
      throw error
    }
    const key = keyOfPath(info.path)
    const existingDestination = filesTable.get(key)
    await filesTable.put(key, {
      ...(existingDestination ?? source.record),
      path: info.path,
      root: info.root,
      writers: mergeUnique(existingDestination?.writers ?? [], source.record.writers, [session.id]),
      refs: mergeUnique(existingDestination?.refs ?? [], source.record.refs),
      fingerprint: info.fingerprint,
      source: 'live',
      updatedAt: Date.now(),
    })
    if (source.key !== key) await filesTable.delete(source.key)
  }

  function verifiedEffects(exec, result) {
    const value = result.value
    if (value === null || typeof value !== 'object') return []
    if (exec.name === 'write' && typeof value.path === 'string') {
      if (value.operation === 'create') return [{ kind: 'create', path: value.path }]
      if (value.operation === 'update') return [{ kind: 'touch', path: value.path }]
      return []
    }
    if (exec.name === 'edit' && typeof value.path === 'string') {
      return [{ kind: 'touch', path: value.path }]
    }
    if (exec.name === 'apply_patch' && Array.isArray(value.operations)) {
      return value.operations.flatMap((operation) => {
        if (operation?.status !== 'completed') return []
        if (operation.kind === 'add') return [{ kind: 'create', path: operation.path }]
        if (operation.kind === 'update') return [{ kind: 'touch', path: operation.path }]
        if (operation.kind === 'delete') return [{ kind: 'delete', path: operation.path }]
        if (operation.kind === 'move' && typeof operation.destination === 'string') {
          return [{ kind: 'move', from: operation.path, to: operation.destination }]
        }
        return []
      })
    }
    return []
  }

  async function applyEffects(sessionId, effects) {
    const session = ctx.sessions.get(sessionId)
    if (session === undefined) return
    for (const effect of effects) {
      if (effect.kind === 'create') await createOwned(session, effect.path)
      else if (effect.kind === 'touch') await touchOwned(session, effect.path)
      else if (effect.kind === 'delete') await deleteOwned(session, effect.path)
      else if (effect.kind === 'move') await moveOwned(session, effect.from, effect.to)
    }
  }

  function historySummaryFromLog(sessionId, header, snapshot, previous) {
    const log = snapshot
    if (!Array.isArray(log?.events)) return undefined
    let incremental
    if (previous?.version === HISTORY_VERSION && previous.complete === true
      && previous.headerFingerprint === historyHeaderFingerprint(header)
      && previous.inheritedEventCount === log.inheritedEventCount
      && Number.isInteger(previous.eventCount) && previous.eventCount <= log.events.length) {
      const lastIndex = previous.eventCount - 1
      const last = lastIndex >= 0 ? log.events[lastIndex] : undefined
      if (lastIndex < 0 && previous.lastSeq === -1) {
        incremental = { fromSeq: 0 }
      } else if (last !== undefined && last.seq === previous.lastSeq
        && last.type === previous.lastType && last.time === previous.lastTime) {
        incremental = { fromSeq: Number(previous.lastSeq) + 1 }
      }
    }
    return scanSessionHistory({
      sessionId,
      header,
      events: log.events,
      inheritedEventCount: log.inheritedEventCount,
      previous: incremental === undefined ? undefined : previous,
      fromSeq: incremental?.fromSeq ?? 0,
    })
  }

  function historySnapshotRevision(snapshot) {
    return snapshot?.revision === undefined ? null : String(snapshot.revision)
  }

  function latestHistoryEntry(entries) {
    let latest
    for (const entry of entries) {
      if (!entry || !Array.isArray(entry.writers) || entry.writers.length === 0) continue
      if (latest === undefined) {
        latest = entry
        continue
      }
      const time = Number(entry.modifiedTime) || 0
      const latestTime = Number(latest.modifiedTime) || 0
      if (time > latestTime) latest = entry
      else if (time === latestTime && Number(entry.modifiedSeq) > Number(latest.modifiedSeq)) latest = entry
    }
    return latest
  }

  function historicalCandidates(summaries, sessionIds, restrictions = { classifiedRoots: [], deliveredKeys: new Set() }) {
    const deleting = new Set(sessionIds)
    const survivorWriters = new Set()
    const survivorRefs = new Set()
    const targetEntries = new Map()
    const targetRefs = new Map()
    for (const summary of summaries.values()) {
      if (summary?.complete !== true) return []
      if (deleting.has(summary.sessionId)) {
        for (const entry of summary.entries ?? []) {
          if (!entry || typeof entry.key !== 'string' || !Array.isArray(entry.writers)) continue
          const collected = targetEntries.get(entry.key) ?? []
          collected.push({ ...entry, sessionId: summary.sessionId })
          targetEntries.set(entry.key, collected)
        }
        for (const ref of summary.refs ?? []) {
          if (typeof ref.key !== 'string') continue
          const collected = targetRefs.get(ref.key) ?? []
          collected.push(summary.sessionId)
          targetRefs.set(ref.key, collected)
        }
      } else {
        for (const entry of summary.entries ?? []) {
          if (entry && typeof entry.key === 'string' && Array.isArray(entry.writers) && entry.writers.length > 0) {
            survivorWriters.add(entry.key)
          }
        }
        for (const ref of summary.refs ?? []) {
          if (typeof ref?.key === 'string') survivorRefs.add(ref.key)
        }
      }
    }
    const candidates = []
    for (const [key, entries] of targetEntries) {
      if (survivorWriters.has(key) || survivorRefs.has(key)) continue
      const latest = latestHistoryEntry(entries)
      if (latest === undefined || latest.state !== 'known' || typeof latest.sha256 !== 'string'
        || typeof latest.path !== 'string' || typeof latest.root !== 'string' || !Number.isInteger(latest.size)) continue
      if (isRestrictedAutoPath(latest.path, key, restrictions)) continue
      const time = Number(latest.modifiedTime) || 0
      const seq = Number(latest.modifiedSeq)
      const leaders = entries.filter(entry => (Number(entry.modifiedTime) || 0) === time
        && Number(entry.modifiedSeq) === seq)
      if (leaders.some(entry => entry.state !== 'known' || typeof entry.sha256 !== 'string'
        || entry.sha256 !== latest.sha256 || entry.size !== latest.size)) continue
      const created = entries.filter(entry => entry.state !== 'deleted' && entry.created === true)
        .sort((left, right) => (Number(left.createdTime) || 0) - (Number(right.createdTime) || 0)
          || Number(left.createdSeq) - Number(right.createdSeq))
      if (created.length === 0) continue
      const artifactRoot = withinOrSame(latest.root, latest.path) ? latest.root : path.dirname(latest.path)
      candidates.push({
        key,
        path: latest.path,
        root: artifactRoot,
        createdBy: created[0].sessionId,
        writers: mergeUnique(entries.flatMap(entry => entry.writers ?? [])),
        refs: mergeUnique(targetRefs.get(key) ?? []),
        fingerprint: { sha256: latest.sha256, size: latest.size },
        modifiedSeq: seq,
        modifiedTime: time,
      })
    }
    return candidates.sort((left, right) => left.path.localeCompare(right.path))
  }

  async function syncHistoryLedger(deletingIds, candidates, restrictions = { classifiedRoots: [], deliveredKeys: new Set() }) {
    const deleting = new Set(deletingIds)
    const wanted = new Map(candidates.map(candidate => [candidate.key, candidate]))
    for (const [key, record] of [...filesTable.entries()]) {
      if (record?.source !== 'history') continue
      const related = deleting.has(record.createdBy) || (record.writers ?? []).some(id => deleting.has(id))
      if (related && !wanted.has(key)) {
        if (typeof record.path === 'string' && isRestrictedAutoPath(record.path, key, restrictions)) continue
        await filesTable.delete(key)
      }
    }
    for (const candidate of candidates) {
      const existing = filesTable.get(candidate.key)
      if (existing !== undefined && existing.source === 'live') continue
      if (existing?.source === 'history'
        && !deleting.has(existing.createdBy)
        && !(existing.writers ?? []).some(id => deleting.has(id))) continue
      await filesTable.put(candidate.key, {
        path: candidate.path,
        root: candidate.root,
        createdBy: candidate.createdBy,
        writers: candidate.writers,
        refs: candidate.refs,
        fingerprint: candidate.fingerprint,
        source: 'history',
        history: {
          format: 'deepseek-harness-history-provenance',
          version: HISTORY_VERSION,
          seq: candidate.modifiedSeq,
          time: candidate.modifiedTime,
          rebuiltAt: Date.now(),
        },
        createdAt: existing?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      })
    }
  }

  const ARTIFACT_TIME_SLOP_MS = 2_000

  function inArtifactWindow(time, windows) {
    return windows.some(window => time >= Number(window.startTime) - ARTIFACT_TIME_SLOP_MS
      && time <= Number(window.endTime) + ARTIFACT_TIME_SLOP_MS)
  }

  async function inspectArtifactPath(file, preferredRoots, allowMissingCreation = false) {
    let entry
    try {
      entry = await lstat(file)
      if (entry.isSymbolicLink() || !entry.isFile() || entry.nlink > 1 || entry.size > MAX_FILE_BYTES) return undefined
      if (forbiddenFile(file)) return undefined
      const canonical = await realpath(file)
      if (!same(canonical, file)) return undefined
      const info = await stat(canonical)
      const birthtimeMs = Number(info.birthtimeMs)
      const mtimeMs = Number(info.mtimeMs)
      const reliableCreation = Number.isFinite(birthtimeMs) && birthtimeMs > 0
        && Number.isFinite(mtimeMs) && mtimeMs >= birthtimeMs
      if (!reliableCreation && !allowMissingCreation) {
        return { skip: 'no-creation-time', path: canonical, size: info.size }
      }
      let root
      const roots = [...new Set(preferredRoots)].sort((left, right) => right.length - left.length)
      for (const candidateRoot of roots) {
        try {
          const real = await realpath(candidateRoot)
          if (!(await stat(real)).isDirectory() || forbiddenRoot(real)) continue
          if (withinOrSame(real, canonical)) {
            root = real
            break
          }
        } catch {}
      }
      if (root === undefined) {
        const parent = await realpath(path.dirname(canonical))
        if (!(await stat(parent)).isDirectory() || forbiddenRoot(parent)) return undefined
        root = parent
      }
      return {
        path: canonical,
        root,
        size: info.size,
        birthtimeMs: reliableCreation ? birthtimeMs : 0,
        mtimeMs: Number.isFinite(mtimeMs) ? mtimeMs : 0,
      }
    } catch {
      return undefined
    }
  }

  async function inventoryCreatedFiles(root, windows, recursive = true, excludedRoots = []) {
    const resolvedRoot = path.resolve(root)
    const excluded = [...new Set(excludedRoots.map(value => path.resolve(value)))].sort()
    const signature = hashText(JSON.stringify({
      root: resolvedRoot,
      recursive,
      windows: windows.map(window => [window.startTime, window.endTime]),
      excluded,
    }))
    if (inventoryCache.has(signature)) return inventoryCache.get(signature)
    if (excluded.some(excludedRoot => withinOrSame(excludedRoot, resolvedRoot))) return []
    const found = []
    const pending = [resolvedRoot]
    let visited = 0
    try {
      if (forbiddenRoot(root) || !(await stat(root)).isDirectory()) return []
      while (pending.length > 0 && visited < 250000 && found.length < 20000) {
        const directory = pending.pop()
        let entries
        try { entries = await readdir(directory, { withFileTypes: true }) } catch { continue }
        for (const entry of entries) {
          if (++visited > 250000 || found.length >= 20000) break
          if (entry.name === '.git' || entry.name === '.dsh') continue
          const full = path.join(directory, entry.name)
          if (excluded.some(excludedRoot => withinOrSame(excludedRoot, full))) continue
          if (protectedEntry(full)) continue
          if (entry.isSymbolicLink()) continue
          if (entry.isDirectory()) {
            if (recursive) pending.push(full)
            continue
          }
          if (!entry.isFile()) continue
          let info
          try { info = await lstat(full) } catch { continue }
          if (info.nlink > 1 || info.size > MAX_FILE_BYTES) continue
          const birthtimeMs = Number(info.birthtimeMs)
          const mtimeMs = Number(info.mtimeMs)
          if (!Number.isFinite(birthtimeMs) || birthtimeMs <= 0 || mtimeMs < birthtimeMs) continue
          if (!inArtifactWindow(birthtimeMs, windows) || !inArtifactWindow(mtimeMs, windows)) continue
          found.push(full)
        }
      }
    } catch {}
    if (inventoryCache.size >= 8) inventoryCache.delete(inventoryCache.keys().next().value)
    inventoryCache.set(signature, found)
    return found
  }

  async function collectArtifactFacts(
    summaries,
    sessionIds,
    strongKeys,
    restrictions = { classifiedRoots: [], deliveredKeys: new Set() },
  ) {
    const deleting = new Set(sessionIds)
    const excludedRoots = (restrictions.classifiedRoots ?? []).map(root => root.path)
    const targetSummaries = []
    const survivorSummaries = []
    for (const summary of summaries.values()) {
      if (summary?.complete !== true) continue
      if (deleting.has(summary.sessionId)) targetSummaries.push(summary)
      else survivorSummaries.push(summary)
    }
    const targetWindows = targetSummaries.flatMap(summary => summary.windows ?? [])
    if (targetWindows.length === 0) return []
    const allReferences = new Map()
    for (const summary of summaries.values()) {
      if (deleting.has(summary.sessionId)) {
        for (const reference of summary.references ?? []) {
          if (isRestrictedAutoPath(reference.path, reference.key, restrictions)) continue
          const ids = allReferences.get(reference.key) ?? new Set()
          ids.add(summary.sessionId)
          allReferences.set(reference.key, ids)
        }
      }
      for (const reference of summary.refs ?? []) {
        const ids = allReferences.get(reference.key) ?? new Set()
        ids.add(summary.sessionId)
        allReferences.set(reference.key, ids)
      }
    }
    const survivorEntries = new Map()
    for (const summary of survivorSummaries) {
      for (const entry of summary.entries ?? []) {
        if (!entry || typeof entry.key !== 'string' || !Array.isArray(entry.writers) || entry.writers.length === 0) continue
        const ids = survivorEntries.get(entry.key) ?? new Set()
        ids.add(summary.sessionId)
        survivorEntries.set(entry.key, ids)
      }
    }
    const referenceById = new Map()
    for (const summary of targetSummaries) {
      for (const reference of summary.references ?? []) {
        if (isRestrictedAutoPath(reference.path, reference.key, restrictions)) continue
        const target = referenceById.get(reference.key) ?? new Set()
        target.add(summary.sessionId)
        referenceById.set(reference.key, target)
      }
    }
    const preferredRoots = [...new Set([
      ...targetSummaries.flatMap(summary => (summary.windows ?? []).map(window => window.cwd)),
      ...targetSummaries.map(summary => summary.cwd),
    ].filter(value => typeof value === 'string' && value.length > 0))]
    const discovered = new Map()
    for (const [key, ids] of referenceById) {
      const reference = targetSummaries.flatMap(summary => summary.references ?? [])
        .find(entry => entry.key === key)
      if (reference === undefined) continue
      discovered.set(key, { path: reference.path, references: new Set(ids), evidence: new Set(reference.evidence ?? ['reference']) })
    }
    const inventoryTools = new Set(targetWindows.map(window => window.name))
    const needsInventory = [...inventoryTools].some(name => !['write', 'edit', 'apply_patch', 'str_replace_editor'].includes(name))
    if (needsInventory) {
      for (const root of new Set(preferredRoots)) {
        const files = await inventoryCreatedFiles(root, targetWindows, true, excludedRoots)
        for (const file of files) {
          const key = keyOfPath(file)
          const existing = discovered.get(key)
          if (existing !== undefined) existing.evidence.add('created-window')
          else discovered.set(key, { path: file, references: new Set(), evidence: new Set(['created-window']) })
        }
      }
    }
    // Windows can report TEMP as an 8.3 short path (for example RUNNER~1),
    // while references and the filesystem inventory use canonical long paths.
    // Canonicalize the temporary root before containment checks so sibling
    // artifacts created in the same temporary directory are discovered.
    const resolvedTemporaryRoot = path.resolve(tmpdir())
    let temporaryRoot = resolvedTemporaryRoot
    try { temporaryRoot = await realpath(resolvedTemporaryRoot) } catch {}
    const externalRoots = new Set()
    for (const summary of targetSummaries) {
      for (const reference of summary.references ?? []) {
        if (isRestrictedAutoPath(reference.path, reference.key, restrictions)) continue
        const referencePath = path.resolve(reference.path)
        if (!withinOrSame(temporaryRoot, referencePath) || same(referencePath, temporaryRoot)) continue
        const directory = path.dirname(referencePath)
        if (forbiddenRoot(directory)) continue
        externalRoots.add(directory)
      }
    }
    for (const root of externalRoots) {
      const files = await inventoryCreatedFiles(root, targetWindows, false, excludedRoots)
      for (const file of files) {
        const key = keyOfPath(file)
        const existing = discovered.get(key)
        if (existing !== undefined) existing.evidence.add('created-window')
        else discovered.set(key, { path: file, references: new Set(), evidence: new Set(['created-window']) })
      }
    }
    const candidates = []
    for (const [key, item] of discovered) {
      if (strongKeys.has(key)) continue
      if (isRestrictedAutoPath(item.path, key, restrictions)) continue
      const inspected = await inspectArtifactPath(item.path, preferredRoots)
      if (inspected === undefined || inspected.skip !== undefined) continue
      if (!inArtifactWindow(inspected.birthtimeMs, targetWindows)
        || !inArtifactWindow(inspected.mtimeMs, targetWindows)) continue
      let createdBy
      for (const summary of targetSummaries) {
        if (inspected.birthtimeMs < Number(summary.sessionCreatedAt) - ARTIFACT_TIME_SLOP_MS) continue
        if ((summary.windows ?? []).some(window => inspected.birthtimeMs >= Number(window.startTime) - ARTIFACT_TIME_SLOP_MS
          && inspected.birthtimeMs <= Number(window.endTime) + ARTIFACT_TIME_SLOP_MS)) {
          createdBy = summary.sessionId
          break
        }
      }
      if (createdBy === undefined) continue
      const refs = new Set(item.references)
      for (const id of allReferences.get(key) ?? []) refs.add(id)
      for (const id of survivorEntries.get(key) ?? []) refs.add(id)
      for (const summary of survivorSummaries) {
        const overlapping = (summary.windows ?? []).some(window => {
          if (typeof window.cwd !== 'string' || !withinOrSame(window.cwd, inspected.path)) return false
          return (inspected.birthtimeMs >= Number(window.startTime) - ARTIFACT_TIME_SLOP_MS
              && inspected.birthtimeMs <= Number(window.endTime) + ARTIFACT_TIME_SLOP_MS)
            || (inspected.mtimeMs >= Number(window.startTime) - ARTIFACT_TIME_SLOP_MS
              && inspected.mtimeMs <= Number(window.endTime) + ARTIFACT_TIME_SLOP_MS)
        })
        if (overlapping) refs.add(summary.sessionId)
      }
      candidates.push({
        key,
        path: inspected.path,
        root: inspected.root,
        createdBy,
        refs: [...refs],
        birthtimeMs: inspected.birthtimeMs,
        mtimeMs: inspected.mtimeMs,
        evidence: [...item.evidence],
      })
    }
    return candidates.sort((left, right) => left.path.localeCompare(right.path))
  }

  async function syncArtifactLedger(deletingIds, candidates, summaries) {
    const deleting = new Set(deletingIds)
    const wanted = new Map(candidates.map(candidate => [candidate.key, candidate]))
    const refsByKey = new Map()
    for (const summary of summaries.values()) {
      if (deleting.has(summary.sessionId)) {
        for (const reference of summary.references ?? []) {
          const ids = refsByKey.get(reference.key) ?? new Set()
          ids.add(summary.sessionId)
          refsByKey.set(reference.key, ids)
        }
      }
      for (const reference of summary.refs ?? []) {
        const ids = refsByKey.get(reference.key) ?? new Set()
        ids.add(summary.sessionId)
        refsByKey.set(reference.key, ids)
      }
    }
    for (const [key, ids] of refsByKey) {
      for (const summary of summaries.values()) {
        if (deleting.has(summary.sessionId)) continue
        if ((summary.entries ?? []).some(entry => entry?.key === key
          && Array.isArray(entry.writers) && entry.writers.length > 0)) ids.add(summary.sessionId)
      }
    }
    for (const [key, record] of [...filesTable.entries()]) {
      if (record?.source !== 'artifact') continue
      const related = deleting.has(record.createdBy) || (record.writers ?? []).some(id => deleting.has(id))
      if (!related) continue
      const candidate = wanted.get(key)
      const refs = new Set(refsByKey.get(key) ?? [])
      if (candidate !== undefined) {
        for (const id of candidate.refs) refs.add(id)
        for (const id of candidate.refs) {
          const summary = summaries.get(id)
          if (summary === undefined) continue
          for (const window of summary.windows ?? []) {
            if (typeof window.cwd !== 'string' || !withinOrSame(window.cwd, record.path)) continue
            const birthtime = Number(record.artifact?.birthtimeMs)
            const mtime = Number(record.artifact?.mtimeMs)
            if ((birthtime >= Number(window.startTime) - ARTIFACT_TIME_SLOP_MS
                && birthtime <= Number(window.endTime) + ARTIFACT_TIME_SLOP_MS)
              || (mtime >= Number(window.startTime) - ARTIFACT_TIME_SLOP_MS
                && mtime <= Number(window.endTime) + ARTIFACT_TIME_SLOP_MS)) refs.add(id)
          }
        }
      }
      const nextRefs = [...refs].filter(id => typeof id === 'string')
      if (JSON.stringify(nextRefs.sort()) !== JSON.stringify([...(record.refs ?? [])].sort())) {
        await filesTable.put(key, { ...record, refs: nextRefs, updatedAt: Date.now() })
      }
    }
    for (const candidate of candidates) {
      const existing = filesTable.get(candidate.key)
      if (existing !== undefined && existing.source !== 'artifact' && existing.source !== 'history') continue
      if (existing?.source === 'artifact') {
        const refs = [...new Set([...(existing.refs ?? []), ...candidate.refs])].filter(id => typeof id === 'string')
        if (JSON.stringify(refs.sort()) !== JSON.stringify([...(existing.refs ?? [])].sort())) {
          await filesTable.put(candidate.key, { ...existing, refs, updatedAt: Date.now() })
        }
        continue
      }
      let fingerprint
      try { fingerprint = await fingerprintFile(candidate.path) } catch { continue }
      await filesTable.put(candidate.key, {
        path: candidate.path,
        root: candidate.root,
        createdBy: candidate.createdBy,
        writers: [candidate.createdBy],
        refs: [...new Set([...candidate.refs, ...(refsByKey.get(candidate.key) ?? [])])],
        fingerprint,
        source: 'artifact',
        artifact: {
          evidence: candidate.evidence,
          birthtimeMs: candidate.birthtimeMs,
          mtimeMs: candidate.mtimeMs,
          capturedAt: Date.now(),
        },
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    }
  }

  async function reconcileHistory(rootId, headers) {
    const query = ctx.get('sessionQuery')
    const persistence = ctx.get('sessionPersistence')
    const sessionIds = sessionIdsOf(headers, rootId)
    const summaries = new Map()
    const snapshots = new Map()
    if (persistence?.list !== undefined) {
      try {
        for (const snapshot of await persistence.list()) {
          if (typeof snapshot?.header?.id === 'string') snapshots.set(snapshot.header.id, snapshot)
        }
      } catch {
        // A missing metadata listing only loses the cache fast path.
      }
    }
    const liveIds = new Set(ctx.sessions.list().map(session => session.id))
    const readable = new Set()
    if (query?.readSession !== undefined) {
      for (const header of headers) {
        const id = header.id
        const previous = getHistory(id)
        const snapshot = snapshots.get(id)
        const revision = historySnapshotRevision(snapshot)
        const canReuse = !liveIds.has(id) && previous?.version === HISTORY_VERSION && previous.complete === true
          && previous.headerFingerprint === historyHeaderFingerprint(header)
          && revision !== null && previous.revision === revision
          && (snapshot.eventCount === undefined || previous.eventCount === snapshot.eventCount)
        if (canReuse) {
          summaries.set(id, previous)
          readable.add(id)
          continue
        }
        let log
        try { log = await query.readSession(id) } catch { continue }
        let summary
        try { summary = historySummaryFromLog(id, header, log, previous) } catch {
          summary = undefined
        }
        if (summary === undefined) continue
        summary.revision = revision
        summary.scannedAt = Date.now()
        summaries.set(id, summary)
        readable.add(id)
        await putHistory(summary)
      }
    }
    const knownIds = new Set(headers.map(header => header.id))
    for (const [key, record] of [...historyTable.entries()]) {
      if (!knownIds.has(record?.sessionId)) await historyTable.delete(key)
    }
    const allReadable = readable.size === headers.length
    const restrictions = restrictionsFor(rootId, summaries, sessionIds)
    const candidates = allReadable ? historicalCandidates(summaries, sessionIds, restrictions) : []
    await syncHistoryLedger(sessionIds, candidates, restrictions)
    const artifactCandidates = allReadable
      ? await collectArtifactFacts(
        summaries,
        sessionIds,
        new Set(candidates.map(candidate => candidate.key)),
        restrictions,
      )
      : []
    await syncArtifactLedger(sessionIds, artifactCandidates, summaries)
    for (const id of sessionIds) {
      const summary = summaries.get(id)
      if (summary === undefined) continue
      const header = headers.find(entry => entry.id === id)
      if (header === undefined) continue
      const existing = getSession(id)
      let record = existing ?? {
        id,
        parentSession: header.parentSession ?? null,
        origin: header.origin ?? null,
        createdAt: Number(header.createdAt),
        forkRefsApplied: false,
      }
      if (record.tracked !== true || record.historyReconciled !== true || record.historySeq !== summary.lastSeq) {
        record = { ...record, tracked: true, historyReconciled: true, historySeq: summary.lastSeq }
        await putSession(record)
      }
      if (record.forkRefsApplied !== true && record.parentSession !== null
        && record.origin !== 'subagent' && record.origin !== 'side') {
        await registerFork(record.parentSession, id)
        record = { ...record, forkRefsApplied: true }
        await putSession(record)
      }
    }
    return { summaries, allReadable, restrictions }
  }

  async function analyze(rootId) {
    const headers = await headersNow()
    const known = new Set(headers.map(header => header.id))
    const root = headers.find(header => header.id === rootId)
    if (root === undefined) throw new Failure('not-found', 'This conversation no longer exists.', 404)
    const persistence = ctx.get('sessionPersistence')
    if (persistence === undefined || persistence.capabilities().delete !== true) {
      throw new Failure('unsupported', 'The configured session storage does not support permanent deletion.', 409)
    }
    if (root.origin === 'subagent' && root.parentSession !== undefined && known.has(root.parentSession)) {
      throw new Failure('unsupported-origin', 'A subagent conversation can only be deleted together with the conversation that created it.', 409)
    }
    const sessionIds = sessionIdsOf(headers, rootId)
    const reconciled = await reconcileHistory(rootId, headers)
    const { summaries, restrictions } = reconciled
    const deleting = new Set(sessionIds)
    const eligible = []
    const kept = []
    for (const [key, record] of filesTable.entries()) {
      if (!record || typeof record.path !== 'string' || !Array.isArray(record.writers) || !Array.isArray(record.refs)) continue
      if (isRestrictedAutoPath(record.path, key, restrictions)) continue
      const touched = deleting.has(record.createdBy)
        || record.writers.some(id => deleting.has(id))
        || record.refs.some(id => deleting.has(id))
      if (!touched) continue
      if (!deleting.has(record.createdBy)) {
        kept.push({ path: record.path, reason: 'other-creator' })
        continue
      }
      const survivorWriter = record.writers.find(id => !deleting.has(id) && known.has(id))
      if (survivorWriter !== undefined) {
        kept.push({ path: record.path, reason: 'shared-writer' })
        continue
      }
      const survivorRef = record.refs.find(id => !deleting.has(id) && known.has(id))
      if (survivorRef !== undefined) {
        kept.push({ path: record.path, reason: record.source === 'artifact' ? 'shared-artifact' : 'shared-fork' })
        continue
      }
      try {
        const info = await inspectStored(record)
        if (!sameFingerprint(info.fingerprint, record.fingerprint)) {
          kept.push({ path: record.path, reason: 'changed' })
          continue
        }
        eligible.push({
          key,
          path: record.path,
          size: info.fingerprint.size,
          fingerprint: info.fingerprint,
          source: record.source === 'history' ? 'history' : record.source === 'artifact' ? 'artifact' : 'live',
        })
      } catch (error) {
        if (error instanceof Skip) {
          if (error.reason !== 'missing') kept.push({ path: record.path, reason: error.reason })
          continue
        }
        kept.push({ path: record.path, reason: 'unreadable' })
      }
    }
    eligible.sort((a, b) => a.path.localeCompare(b.path))
    kept.sort((a, b) => a.path.localeCompare(b.path))
    return {
      headers,
      known,
      root,
      sessionIds,
      eligible,
      kept,
      summaries,
      allReadable: reconciled.allReadable,
      restrictions,
      classifications: restrictions.classifiedRoots,
      deliveredReferences: restrictions.delivered,
    }
  }

  async function sessionRoot(rootId) {
    const headers = await headersNow()
    const header = headers.find(entry => entry.id === rootId)
    if (header === undefined || typeof header.cwd !== 'string' || header.cwd.length === 0) {
      throw new Failure('no-workspace', 'This conversation has no accessible working directory for manual file selection.', 409)
    }
    let root
    try {
      root = await realpath(header.cwd)
      if (!(await stat(root)).isDirectory()) throw new Error('not a directory')
    } catch {
      throw new Failure('no-workspace', 'The original working directory no longer exists.', 409)
    }
    if (forbiddenRoot(root)) {
      throw new Failure('unsafe-root', 'Manual file selection is not allowed for this working directory.', 409)
    }
    return root
  }

  async function saveClassifications(rootId, input) {
    if (!Array.isArray(input) || input.length > CLASSIFIED_ROOT_LIMIT) {
      throw new Failure('bad-request', 'The directory classification list is invalid.', 400)
    }
    const primaryRoot = await sessionRoot(rootId)
    const output = []
    const seen = new Set()
    for (const entry of input) {
      if (entry === null || typeof entry !== 'object' || typeof entry.path !== 'string'
        || !DIRECTORY_KINDS.has(entry.kind)) {
        throw new Failure('bad-request', 'Each directory classification needs a path and a known kind.', 400)
      }
      const raw = entry.path.trim()
      if (raw.length === 0) throw new Failure('bad-request', 'A classified directory path is empty.', 400)
      const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(primaryRoot, raw)
      if (same(candidate, primaryRoot)) {
        throw new Failure('bad-request', 'The conversation workspace itself cannot be classified as a protected directory.', 400)
      }
      if (!inside(primaryRoot, candidate)) {
        throw new Failure('bad-request', 'Classified directories must stay inside the conversation workspace.', 400)
      }
      let entryInfo
      let canonical
      let info
      try {
        entryInfo = await lstat(candidate)
        canonical = await realpath(candidate)
        info = await stat(canonical)
      } catch {
        throw new Failure('not-found', `The directory does not exist: ${raw}`, 404)
      }
      if (entryInfo.isSymbolicLink() || !info.isDirectory()) {
        throw new Failure('bad-request', `Only plain directories can be classified: ${raw}`, 400)
      }
      if (!same(canonical, candidate)) {
        throw new Failure('bad-request', `Symbolic link directories cannot be classified: ${raw}`, 400)
      }
      if (forbiddenRoot(canonical)) {
        throw new Failure('bad-request', `The directory is in a protected location: ${raw}`, 400)
      }
      const key = normalized(canonical)
      if (seen.has(key)) {
        throw new Failure('bad-request', `The directory is classified more than once: ${raw}`, 400)
      }
      seen.add(key)
      output.push({ path: canonical, kind: entry.kind })
    }
    output.sort((left, right) => left.path.localeCompare(right.path))
    for (let index = 0; index < output.length; index += 1) {
      for (let other = index + 1; other < output.length; other += 1) {
        if (withinOrSame(output[index].path, output[other].path)
          || withinOrSame(output[other].path, output[index].path)) {
          throw new Failure('bad-request', 'Classified directories cannot contain each other.', 400)
        }
      }
    }
    const existing = getSession(rootId)
    const header = (await headersNow()).find(item => item.id === rootId)
    const record = existing ?? {
      id: rootId,
      tracked: true,
      parentSession: header?.parentSession ?? null,
      origin: header?.origin ?? null,
      createdAt: Number(header?.createdAt) || 0,
      forkRefsApplied: true,
    }
    await putSession({
      ...record,
      classifiedRoots: output,
      classificationsUpdatedAt: Date.now(),
    })
    invalidateDirectoryDetailsCache()
    return output
  }

  function protectedEntry(candidate) {
    return protectedBases().some(base => withinOrSame(base, candidate))
  }

  async function conversationCatalog(rootId, suppliedAnalysis) {
    let sessionIds
    let summaries
    let restrictions
    if (suppliedAnalysis !== undefined) {
      sessionIds = suppliedAnalysis.sessionIds
      summaries = suppliedAnalysis.summaries
      restrictions = restrictionsFor(rootId, summaries, sessionIds)
    } else {
      const headers = await headersNow()
      sessionIds = sessionIdsOf(headers, rootId)
      const reconciled = await reconcileHistory(rootId, headers)
      summaries = reconciled.summaries
      restrictions = reconciled.restrictions
    }
    const grouped = new Map()
    const add = (rawPath, evidence, priority = false) => {
      if (typeof rawPath !== 'string' || rawPath.length === 0) return
      const key = keyOfPath(rawPath)
      const existing = grouped.get(key)
      if (existing === undefined) grouped.set(key, { path: path.resolve(rawPath), evidence: new Set(evidence), priority })
      else {
        for (const value of evidence) existing.evidence.add(value)
        existing.priority = existing.priority || priority
      }
    }
    const target = new Set(sessionIds)
    const preferredRoots = []
    for (const id of sessionIds) {
      const summary = summaries.get(id)
      if (summary === undefined) continue
      if (typeof summary.cwd === 'string') preferredRoots.push(summary.cwd)
      for (const window of summary.windows ?? []) if (typeof window.cwd === 'string') preferredRoots.push(window.cwd)
      for (const reference of summary.references ?? []) {
        if (isRestrictedAutoPath(reference.path, reference.key, restrictions)) continue
        add(reference.path, reference.evidence ?? ['log'])
      }
    }
    for (const [key, record] of filesTable.entries()) {
      if (!record || typeof record.path !== 'string') continue
      if (isRestrictedAutoPath(record.path, key, restrictions)) continue
      const related = target.has(record.createdBy) || (record.writers ?? []).some(id => target.has(id))
      if (!related) continue
      add(record.path, record.source === 'artifact' ? ['artifact-record'] : ['ownership-record'])
    }
    let primaryRoot
    try { primaryRoot = await sessionRoot(rootId) } catch {}
    const entries = []
    for (const [key, item] of grouped) {
      const inspected = await inspectArtifactPath(item.path, preferredRoots, true)
      if (inspected === undefined || inspected.skip !== undefined) continue
      entries.push({
        id: key,
        key,
        path: inspected.path,
        root: inspected.root,
        relative: primaryRoot !== undefined && withinOrSame(primaryRoot, inspected.path)
          ? path.relative(primaryRoot, inspected.path) : inspected.path,
        name: path.basename(inspected.path),
        size: inspected.size,
        mtimeMs: inspected.mtimeMs,
        birthtimeMs: inspected.birthtimeMs,
        evidence: [...item.evidence],
      })
    }
    entries.sort((left, right) => left.path.localeCompare(right.path))
    return { root: primaryRoot ?? null, entries, preferredRoots: [...new Set(preferredRoots)] }
  }

  async function inspectManualSelections(rootId, selections, analysis) {
    if (!Array.isArray(selections) || selections.length === 0) return { valid: [], rejected: [] }
    const catalog = await conversationCatalog(rootId, analysis)
    const byId = new Map(catalog.entries.map(entry => [entry.id, entry]))
    let root
    try { root = await sessionRoot(rootId) } catch {}
    const valid = []
    const rejected = []
    const seen = new Set()
    for (const selection of selections) {
      let identifier = typeof selection?.id === 'string' ? selection.id : undefined
      if (identifier === undefined && typeof selection?.relative === 'string' && root !== undefined
        && selection.relative.length > 0 && !path.isAbsolute(selection.relative)) {
        identifier = keyOfPath(path.resolve(root, selection.relative))
      }
      const entry = identifier === undefined ? undefined : byId.get(identifier)
      try {
        if (entry === undefined) throw new Skip('outside')
        const inspected = await inspectArtifactPath(entry.path, catalog.preferredRoots, true)
        if (inspected === undefined || inspected.skip !== undefined) throw new Skip('missing')
        const info = await fingerprintFile(inspected.path)
        if (selection.fingerprint !== undefined && !sameFingerprint(info, selection.fingerprint)) {
          throw new Skip('changed')
        }
        const key = keyOfPath(inspected.path)
        if (seen.has(key)) continue
        seen.add(key)
        valid.push({
          id: key,
          key,
          path: inspected.path,
          root: inspected.root,
          relative: root !== undefined && withinOrSame(root, inspected.path)
            ? path.relative(root, inspected.path) : inspected.path,
          size: info.size,
          fingerprint: info,
          mtimeMs: inspected.mtimeMs,
          manual: true,
        })
      } catch (error) {
        const reason = error instanceof Skip ? error.reason : error?.code === 'ENOENT' ? 'missing' : 'unreadable'
        rejected.push({ path: identifier ?? selection?.relative ?? 'unknown', reason })
      }
    }
    return { valid, rejected }
  }

  function emptySelection() {
    return {
      intermediate: true,
      deliveredFiles: [],
      deliveredDirs: [],
      dependencyDirs: [],
      manualFiles: [],
    }
  }

  const SELECTION_PRESETS = new Set(['all', 'keep-delivered'])

  function normalizePreset(value) {
    if (value === undefined || value === null) return null
    if (typeof value !== 'string' || !SELECTION_PRESETS.has(value)) {
      throw new Failure('bad-request', 'The file selection preset is invalid.', 400)
    }
    return value
  }

  function normalizeSelection(value, options = {}) {
    const input = value !== null && typeof value === 'object' ? value : {}
    if (input.intermediate !== undefined && typeof input.intermediate !== 'boolean') {
      throw new Failure('bad-request', 'The intermediate-file selection is invalid.', 400)
    }
    const output = { intermediate: input.intermediate === true }
    const maximum = options.unlimited === true ? Infinity : 5000
    for (const field of ['deliveredFiles', 'deliveredDirs', 'dependencyDirs', 'manualFiles']) {
      const list = input[field]
      if (list === undefined) {
        output[field] = []
        continue
      }
      if (!Array.isArray(list) || list.length > maximum || list.some(item => typeof item !== 'string')) {
        throw new Failure('bad-request', 'The file category selection is invalid.', 400)
      }
      output[field] = [...new Set(list)]
    }
    return output
  }

  async function collectDeliveredItems(analysis, preferredRoots, primaryRoot) {
    const items = []
    let missing = 0
    for (const reference of analysis.deliveredReferences.values()) {
      const info = await inspectCategoryFile(reference.path, preferredRoots)
      if (info === undefined) {
        missing += 1
        continue
      }
      const insideRoots = analysis.classifications
        .filter(root => withinOrSame(root.path, info.path))
        .map(root => ({ path: root.path, kind: root.kind }))
      items.push({
        id: keyOfPath(info.path),
        type: 'file',
        path: info.path,
        name: path.basename(info.path),
        relative: primaryRoot !== undefined && withinOrSame(primaryRoot, info.path)
          ? path.relative(primaryRoot, info.path)
          : info.path,
        size: info.size,
        root: info.root,
        mtimeMs: info.mtimeMs,
        evidence: [...reference.evidence],
        selectable: info.selectable,
        reason: info.reason,
        insideRoots,
      })
    }
    items.sort((left, right) => left.path.localeCompare(right.path))
    return {
      items,
      missing,
      totalBytes: items.reduce((sum, item) => sum + Number(item.size || 0), 0),
    }
  }

  async function applyDeliveredPresetEligibility(analysis, delivered) {
    if (delivered.items.length === 0) return
    const deleting = new Set(analysis.sessionIds)
    const ownershipSources = new Set(['live', 'history', 'artifact'])
    const historyEvidence = new Map(
      historicalCandidates(analysis.summaries, analysis.sessionIds, {
        classifiedRoots: analysis.classifications,
        deliveredKeys: new Set(),
      }).map(candidate => [candidate.key, candidate]),
    )
    for (const item of delivered.items) {
      let reason
      if (!item.selectable) {
        reason = item.reason ?? 'unsafe'
      } else if (analysis.classifications.some(root => withinOrSame(root.path, item.path))) {
        reason = 'classified'
      } else {
        const record = filesTable.get(item.id)
        const hasRecord = record !== undefined
          && typeof record.createdBy === 'string'
          && ownershipSources.has(record.source)
          && Array.isArray(record.writers)
          && Array.isArray(record.refs)
          && record.fingerprint !== undefined
        if (hasRecord && !deleting.has(record.createdBy)) {
          reason = 'other-creator'
        } else if (hasRecord && record.writers.some(id => !deleting.has(id) && analysis.known.has(id))) {
          reason = 'shared-writer'
        } else if (hasRecord && record.refs.some(id => !deleting.has(id) && analysis.known.has(id))) {
          reason = 'shared-reference'
        } else if (hasRecord) {
          try {
            const fingerprint = await fingerprintFile(item.path)
            if (!sameFingerprint(fingerprint, record.fingerprint)) reason = 'changed'
          } catch {
            reason = 'unreadable'
          }
        } else {
          const candidate = historyEvidence.get(item.id)
          if (candidate === undefined) {
            reason = 'no-ownership'
          } else if (!deleting.has(candidate.createdBy)) {
            reason = 'other-creator'
          } else if (candidate.writers.some(id => !deleting.has(id) && analysis.known.has(id))) {
            reason = 'shared-writer'
          } else if (candidate.refs.some(id => !deleting.has(id) && analysis.known.has(id))) {
            reason = 'shared-reference'
          } else {
            try {
              const fingerprint = await fingerprintFile(item.path)
              if (!sameFingerprint(fingerprint, candidate.fingerprint)) reason = 'changed'
            } catch {
              reason = 'unreadable'
            }
          }
        }
      }
      item.presetEligible = reason === undefined
      item.presetReason = reason ?? null
    }
  }

  function presetSelectionFor(delivered, preset) {
    const selection = emptySelection()
    if (preset === 'all') {
      selection.deliveredFiles = delivered.items
        .filter(item => item.presetEligible === true)
        .map(item => item.id)
    } else if (preset !== 'keep-delivered') {
      throw new Failure('bad-request', 'The file selection preset is invalid.', 400)
    }
    return selection
  }

  async function inspectClassifiedRoot(root, summaryMode = 'cached') {
    let available = false
    let error = null
    try {
      const entry = await lstat(root.path)
      if (entry.isSymbolicLink() || !entry.isDirectory()) throw new Error('Not a directory.')
      if (forbiddenRoot(root.path)) throw new Error('The directory is in a protected location.')
      const canonical = await realpath(root.path)
      if (!same(canonical, root.path)) throw new Error('The directory path changed.')
      available = true
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure)
    }
    let summary
    if (available && summaryMode !== 'none') {
      try {
        if (summaryMode === 'fresh') summary = await directorySummary(root.path)
        else if (summaryMode === 'cached') summary = cachedDirectorySummary(root.path)
        else summary = await loadDirectorySummary(root.path)
      } catch (failure) {
        error = failure instanceof Error ? failure.message : String(failure)
      }
    }
    return { available, error, summary }
  }

  async function collectClassifiedDirectories(analysis, delivered, primaryRoot, options = {}) {
    const directoryIds = new Set(Array.isArray(options.directoryIds) ? options.directoryIds : [])
    const freshDirectoryIds = new Set(Array.isArray(options.freshDirectoryIds) ? options.freshDirectoryIds : [])
    const classifications = []
    const available = []
    for (const root of analysis.classifications) {
      const relative = primaryRoot !== undefined && withinOrSame(primaryRoot, root.path)
        ? path.relative(primaryRoot, root.path)
        : root.path
      const id = hashText(`${normalized(root.path)}|${root.kind}`)
      const summaryMode = freshDirectoryIds.has(id) ? 'fresh'
        : directoryIds.has(id) ? 'ensure' : 'cached'
      const info = await inspectClassifiedRoot(root, summaryMode)
      const summary = info.summary
      const item = {
        id,
        type: 'directory',
        path: root.path,
        relative,
        kind: root.kind,
        available: info.available,
        error: info.error,
        summaryReady: summary !== undefined,
        fileCount: summary?.fileCount ?? null,
        totalBytes: summary?.totalBytes ?? null,
        newestMtimeMs: summary?.newestMtimeMs ?? 0,
        summaryHash: summary?.summaryHash ?? null,
        recycleSupported: same(path.parse(root.path).root, path.parse(binRoot).root),
        deliveredCount: delivered.items.filter(itemValue => withinOrSame(root.path, itemValue.path)).length,
      }
      classifications.push(item)
      if (item.available) available.push(item)
    }
    classifications.sort((left, right) => left.path.localeCompare(right.path) || left.kind.localeCompare(right.kind))
    const deliveredDirs = available.filter(item => item.kind === 'delivered')
    const dependencyDirs = available.filter(item => item.kind === 'dependency')
    return { classifications, deliveredDirs, dependencyDirs }
  }

  async function directoryDetailsForSession(rootId, ids) {
    await sessionRoot(rootId)
    const wanted = Array.isArray(ids) ? new Set(ids) : null
    const directories = []
    for (const root of classificationsFor(rootId)) {
      const id = hashText(`${normalized(root.path)}|${root.kind}`)
      if (wanted !== null && !wanted.has(id)) continue
      const info = await inspectClassifiedRoot(root, 'ensure')
      directories.push({
        id,
        path: root.path,
        kind: root.kind,
        available: info.available,
        error: info.error,
        summaryReady: info.summary !== undefined,
        fileCount: info.summary?.fileCount ?? null,
        totalBytes: info.summary?.totalBytes ?? null,
        newestMtimeMs: info.summary?.newestMtimeMs ?? 0,
        summaryHash: info.summary?.summaryHash ?? null,
        recycleSupported: same(path.parse(root.path).root, path.parse(binRoot).root),
      })
    }
    directories.sort((left, right) => left.path.localeCompare(right.path) || left.kind.localeCompare(right.kind))
    return directories
  }

  async function relatedDirectoryCandidates(analysis, delivered, primaryRoot) {
    if (primaryRoot === undefined) return []
    const targets = new Set(analysis.sessionIds)
    const discovered = new Map()
    const add = (raw) => {
      if (typeof raw !== 'string' || raw.length === 0) return
      const full = path.resolve(raw)
      if (!inside(primaryRoot, full)) return
      const relative = path.relative(primaryRoot, full)
      if (relative.length === 0 || path.isAbsolute(relative)) return
      const first = relative.split(path.sep)[0]
      const top = path.join(primaryRoot, first)
      if (!same(top, primaryRoot)) discovered.set(normalized(top), top)
    }
    for (const summary of analysis.summaries.values()) {
      if (!targets.has(summary.sessionId)) continue
      for (const reference of summary.references ?? []) add(reference.path)
      for (const entry of summary.entries ?? []) add(entry.path)
    }
    for (const [, record] of filesTable.entries()) {
      if (!record || typeof record.path !== 'string') continue
      const related = targets.has(record.createdBy) || (record.writers ?? []).some(id => targets.has(id))
      if (related) add(record.path)
    }
    for (const item of delivered.items) add(item.path)
    for (const root of analysis.classifications) add(root.path)
    const candidates = []
    for (const full of discovered.values()) {
      try {
        const entry = await lstat(full)
        if (entry.isSymbolicLink() || !entry.isDirectory() || forbiddenRoot(full)) continue
        const canonical = await realpath(full)
        if (!same(canonical, full)) continue
        const exact = analysis.classifications.find(root => same(root.path, full))
        candidates.push({
          path: full,
          relative: path.relative(primaryRoot, full),
          kind: exact?.kind ?? null,
          classified: exact !== undefined,
        })
      } catch {}
    }
    candidates.sort((left, right) => left.path.localeCompare(right.path))
    return candidates
  }

  function classificationsSignature(classifications) {
    return hashText(JSON.stringify([...classifications]
      .map(item => ({ path: item.path, kind: item.kind }))
      .sort((left, right) => left.path.localeCompare(right.path) || left.kind.localeCompare(right.kind))))
  }

  function categoryRevision(analysis, delivered) {
    const payload = {
      classifications: [...analysis.classifications]
        .sort((left, right) => left.path.localeCompare(right.path) || left.kind.localeCompare(right.kind)),
      delivered: delivered.items
        .map(item => ({
          id: item.id,
          path: item.path,
          size: item.size,
          selectable: item.selectable,
          reason: item.reason ?? null,
          presetEligible: item.presetEligible === true,
          presetReason: item.presetReason ?? null,
        }))
        .sort((left, right) => left.path.localeCompare(right.path)),
    }
    return hashText(JSON.stringify(payload))
  }

  async function resolvePlanSelection(rootId, analysis, delivered, dirs, requestedSelection, options = {}) {
    const selection = normalizeSelection(requestedSelection, options)
    const deliveredById = new Map(delivered.items.map(item => [item.id, item]))
    const deliveredDirsById = new Map(dirs.deliveredDirs.map(item => [item.id, item]))
    const dependencyDirsById = new Map(dirs.dependencyDirs.map(item => [item.id, item]))
    const selectedDeliveredDirs = selection.deliveredDirs.map((id) => {
      const item = deliveredDirsById.get(id)
      if (item === undefined || item.summaryReady !== true) {
        throw new Failure('selection-invalid', 'A selected delivered directory is no longer available.', 409)
      }
      return item
    })
    const selectedDependencyDirs = selection.dependencyDirs.map((id) => {
      const item = dependencyDirsById.get(id)
      if (item === undefined || item.summaryReady !== true) {
        throw new Failure('selection-invalid', 'A selected dependency directory is no longer available.', 409)
      }
      return item
    })
    const selectedDirs = [...selectedDeliveredDirs, ...selectedDependencyDirs]
    const isCovered = filePath => selectedDirs.some(directory => withinOrSame(directory.path, filePath))
    const selectedDeliveredItems = selection.deliveredFiles.map((id) => {
      const item = deliveredById.get(id)
      if (item === undefined) throw new Failure('selection-invalid', 'A selected delivered file is no longer available.', 409)
      if (!item.selectable && !isCovered(item.path)) {
        throw new Failure('selection-invalid', `${item.path}: ${item.reason ?? 'unsafe'}`, 409)
      }
      return item
    })
    const checked = await inspectManualSelections(
      rootId,
      selection.manualFiles.map(id => ({ id })),
      analysis,
    )
    if (checked.rejected.length > 0) {
      const detail = checked.rejected.slice(0, 3).map(item => `${item.path}: ${item.reason}`).join('; ')
      throw new Failure('selection-invalid', `Some selected files are not available for manual selection. ${detail}`, 409)
    }
    const autoKeys = new Set(analysis.eligible.map(file => file.key))
    if (checked.valid.some(file => autoKeys.has(file.key))) {
      throw new Failure('selection-invalid', 'An automatic intermediate file cannot be selected as a manual exception.', 409)
    }
    const manualFiles = checked.valid
    const uncoveredDelivered = selectedDeliveredItems.filter(item => !isCovered(item.path) && item.selectable)
    const deliveredFiles = []
    for (const item of uncoveredDelivered) {
      let fingerprint
      try {
        fingerprint = await fingerprintFile(item.path)
      } catch (failure) {
        throw new Failure('selection-invalid', `${item.path}: ${failure instanceof Error ? failure.message : String(failure)}`, 409)
      }
      deliveredFiles.push({ ...item, fingerprint })
    }
    const intermediateItems = selection.intermediate ? analysis.eligible : []
    const coveredDeliveredFiles = delivered.items.filter(item => selectedDirs.some(directory => withinOrSame(directory.path, item.path)))
    const counts = {
      files: intermediateItems.length
        + selectedDirs.reduce((sum, directory) => sum + directory.fileCount, 0)
        + uncoveredDelivered.length
        + manualFiles.length,
      directories: selectedDirs.length,
      bytes: intermediateItems.reduce((sum, file) => sum + Number(file.size || 0), 0)
        + selectedDirs.reduce((sum, directory) => sum + Number(directory.totalBytes || 0), 0)
        + uncoveredDelivered.reduce((sum, file) => sum + Number(file.size || 0), 0)
        + manualFiles.reduce((sum, file) => sum + Number(file.size || 0), 0),
      intermediateFiles: intermediateItems.length,
      deliveredFiles: uncoveredDelivered.length,
      deliveredDirs: selectedDeliveredDirs.length,
      dependencyDirs: selectedDependencyDirs.length,
      manualFiles: manualFiles.length,
      coveredDeliveredFiles: coveredDeliveredFiles.length,
    }
    return {
      selection,
      manualFiles,
      deliveredFiles,
      deliveredDirs: selectedDeliveredDirs,
      dependencyDirs: selectedDependencyDirs,
      counts,
    }
  }

  function directoryIdsFromSelection(value) {
    if (value === null || typeof value !== 'object') return []
    const ids = []
    for (const field of ['deliveredDirs', 'dependencyDirs']) {
      if (!Array.isArray(value[field])) continue
      for (const id of value[field]) if (typeof id === 'string') ids.push(id)
    }
    return [...new Set(ids)]
  }

  function applyDirectorySummaryToItem(item, summary) {
    item.summaryReady = true
    item.fileCount = summary.fileCount
    item.totalBytes = summary.totalBytes
    item.newestMtimeMs = summary.newestMtimeMs
    item.summaryHash = summary.summaryHash
    item.error = null
  }

  function hydrateDirectoryDetailsFromCache(dirs) {
    for (const item of dirs.classifications ?? []) {
      if (item.available !== true) continue
      const summary = cachedDirectorySummary(item.path)
      if (summary !== undefined) applyDirectorySummaryToItem(item, summary)
    }
  }

  async function ensureDirectorySummaries(dirs, ids) {
    const wanted = new Set(ids)
    if (wanted.size === 0) return
    for (const item of dirs.classifications ?? []) {
      if (!wanted.has(item.id) || item.available !== true) continue
      try {
        applyDirectorySummaryToItem(item, await loadDirectorySummary(item.path))
      } catch (failure) {
        item.summaryReady = false
        item.fileCount = null
        item.totalBytes = null
        item.newestMtimeMs = 0
        item.summaryHash = null
        item.error = failure instanceof Error ? failure.message : String(failure)
      }
    }
  }

  async function inspectPlanData(rootId, options = {}) {
    const analysis = await analyze(rootId)
    const preferredRoots = preferredRootsForSummaries(analysis.summaries, analysis.sessionIds)
    let primaryRoot
    try { primaryRoot = await sessionRoot(rootId) } catch {}
    const delivered = await collectDeliveredItems(analysis, preferredRoots, primaryRoot)
    await applyDeliveredPresetEligibility(analysis, delivered)
    const dirs = await collectClassifiedDirectories(analysis, delivered, primaryRoot, {
      directoryIds: options.directoryIds,
      freshDirectoryIds: options.freshDirectoryIds,
    })
    const directoryCandidates = await relatedDirectoryCandidates(analysis, delivered, primaryRoot)
    const revision = categoryRevision(analysis, delivered)
    return {
      analysis,
      preferredRoots,
      primaryRoot,
      delivered,
      dirs,
      directoryCandidates,
      revision,
    }
  }

  async function preparePlan(rootId, requestedSelection, options = {}) {
    const preset = normalizePreset(options.preset)
    const neededDirectoryIds = preset === null ? directoryIdsFromSelection(requestedSelection) : []
    const data = await inspectPlanData(rootId, { directoryIds: neededDirectoryIds })
    if (options.expectedRevision !== undefined && options.expectedRevision !== null
      && options.expectedRevision !== data.revision) {
      throw new Failure('stale-plan', 'The file categories changed. Open Delete conversation again.', 409)
    }
    const requested = preset === null
      ? requestedSelection
      : presetSelectionFor(data.delivered, preset)
    const resolved = await resolvePlanSelection(
      rootId,
      data.analysis,
      data.delivered,
      data.dirs,
      requested,
      { unlimited: preset !== null || options.trustedSelection === true },
    )
    const record = getSession(rootId)
    const tracking = record?.tracked === true
      ? { enabled: true, reason: data.analysis.eligible.length > 0 ? 'available' : 'no-auto-files' }
      : { enabled: false, reason: 'untracked' }
    const now = Date.now()
    const snapshot = {
      data,
      tracking,
      createdAt: now,
      expiresAt: now + PLAN_TTL_MS,
      classificationSignature: classificationsSignature(data.analysis.classifications),
    }
    return {
      ...data,
      resolved: { ...resolved, selectionPreset: preset },
      tracking,
      snapshot,
    }
  }

  function storePlan(rootId, prepared) {
    const now = Date.now()
    for (const [oldToken, plan] of plans) {
      if (now - plan.createdAt > PLAN_TTL_MS) plans.delete(oldToken)
    }
    const token = randomUUID()
    plans.set(token, {
      sessionId: rootId,
      createdAt: prepared.snapshot?.createdAt ?? now,
      revision: prepared.revision,
      selection: prepared.resolved.selection,
      selectionPreset: prepared.resolved.selectionPreset ?? null,
      snapshot: prepared.snapshot,
      manualSelections: prepared.resolved.manualFiles.map(file => ({
        id: file.id,
        relative: file.relative,
        fingerprint: file.fingerprint,
      })),
      deliveredFiles: prepared.resolved.deliveredFiles.map(file => ({
        id: file.id,
        path: file.path,
        root: file.root,
        size: file.size,
        fingerprint: file.fingerprint,
      })),
      deliveredDirs: prepared.resolved.deliveredDirs.map(item => ({
        id: item.id,
        path: item.path,
        kind: item.kind,
        summaryHash: item.summaryHash,
        fileCount: item.fileCount,
        totalBytes: item.totalBytes,
        newestMtimeMs: item.newestMtimeMs,
        recycleSupported: item.recycleSupported,
      })),
      dependencyDirs: prepared.resolved.dependencyDirs.map(item => ({
        id: item.id,
        path: item.path,
        kind: item.kind,
        summaryHash: item.summaryHash,
        fileCount: item.fileCount,
        totalBytes: item.totalBytes,
        newestMtimeMs: item.newestMtimeMs,
        recycleSupported: item.recycleSupported,
      })),
    })
    return token
  }

  function buildPlanPayload(prepared, token, compact) {
    const { analysis, delivered, dirs, resolved, tracking } = prepared
    const selectedDirs = [...resolved.deliveredDirs, ...resolved.dependencyDirs]
    const selectedDeliveredFileIds = new Set(resolved.selection.deliveredFiles)
    const selectedDeliveredDirIds = new Set(resolved.selection.deliveredDirs)
    const selectedDependencyDirIds = new Set(resolved.selection.dependencyDirs)
    const coveredBySelectedDir = filePath => selectedDirs.some(directory => withinOrSame(directory.path, filePath))
    const sources = { live: 0, history: 0, artifact: 0 }
    for (const file of analysis.eligible) sources[file.source] = (sources[file.source] ?? 0) + 1
    const categories = {
      intermediate: {
        id: 'intermediate',
        count: analysis.eligible.length,
        totalBytes: analysis.eligible.reduce((sum, file) => sum + Number(file.size || 0), 0),
        sources,
        selected: resolved.selection.intermediate,
      },
      deliveredFiles: {
        id: 'deliveredFiles',
        count: delivered.items.length,
        totalBytes: delivered.totalBytes,
        missing: delivered.missing,
        items: delivered.items.map(item => ({
          id: item.id,
          type: 'file',
          path: item.path,
          name: item.name,
          relative: item.relative,
          size: item.size,
          selectable: item.selectable,
          reason: item.reason ?? null,
          presetEligible: item.presetEligible === true,
          presetReason: item.presetReason ?? null,
          insideRoots: item.insideRoots,
          selected: selectedDeliveredFileIds.has(item.id),
          covered: coveredBySelectedDir(item.path),
        })),
      },
      deliveredDirs: {
        id: 'deliveredDirs',
        count: dirs.deliveredDirs.length,
        totalBytes: dirs.deliveredDirs.reduce((sum, directory) => sum + Number(directory.totalBytes || 0), 0),
        items: dirs.deliveredDirs.map(item => ({
          id: item.id,
          type: 'directory',
          path: item.path,
          relative: item.relative,
          kind: item.kind,
          available: item.available,
          error: item.error,
          summaryReady: item.summaryReady === true,
          fileCount: item.fileCount,
          totalBytes: item.totalBytes,
          recycleSupported: item.recycleSupported,
          deliveredCount: item.deliveredCount,
          selected: selectedDeliveredDirIds.has(item.id),
        })),
      },
      dependencyDirs: {
        id: 'dependencyDirs',
        count: dirs.dependencyDirs.length,
        totalBytes: dirs.dependencyDirs.reduce((sum, directory) => sum + Number(directory.totalBytes || 0), 0),
        items: dirs.dependencyDirs.map(item => ({
          id: item.id,
          type: 'directory',
          path: item.path,
          relative: item.relative,
          kind: item.kind,
          available: item.available,
          error: item.error,
          summaryReady: item.summaryReady === true,
          fileCount: item.fileCount,
          totalBytes: item.totalBytes,
          recycleSupported: item.recycleSupported,
          deliveredCount: item.deliveredCount,
          selected: selectedDependencyDirIds.has(item.id),
        })),
      },
      manualFiles: {
        id: 'manualFiles',
        selectedCount: resolved.manualFiles.length,
      },
      protected: {
        id: 'protected',
        count: analysis.kept.length,
        items: analysis.kept,
      },
    }
    const selectableDelivered = delivered.items.filter(item => item.selectable).length
    const selectableDirs = dirs.deliveredDirs.length + dirs.dependencyDirs.length
    const canDeleteFiles = analysis.eligible.length > 0 || selectableDelivered > 0
      || selectableDirs > 0 || resolved.manualFiles.length > 0
    const payload = {
      token,
      sessionId: prepared.analysis.root.id,
      sessionIds: analysis.sessionIds,
      sessionCount: analysis.sessionIds.length,
      manualFiles: resolved.manualFiles.map(file => ({
        id: file.id,
        path: file.path,
        relative: file.relative,
        size: file.size,
        manual: true,
      })),
      kept: analysis.kept,
      tracking,
      canDeleteFiles,
      recycle: recycleSettings(),
      categories,
      classifications: dirs.classifications.map(item => ({
        id: item.id,
        path: item.path,
        relative: item.relative,
        kind: item.kind,
        available: item.available,
        error: item.error,
        summaryReady: item.summaryReady === true,
        fileCount: item.fileCount,
        totalBytes: item.totalBytes,
        recycleSupported: item.recycleSupported,
        deliveredCount: item.deliveredCount,
      })),
      directoryCandidates: prepared.directoryCandidates,
      selection: resolved.selection,
      selectionPreset: resolved.selectionPreset ?? null,
      selectedCounts: resolved.counts,
    }
    if (compact === true) return payload
    payload.eligible = analysis.eligible.map(file => ({
      path: file.path,
      size: file.size,
      manual: false,
      source: file.source,
      historical: file.source === 'history',
      artifact: file.source === 'artifact',
    }))
    return payload
  }

  async function browseSessionFiles(sessionId, relative = '') {
    const root = await sessionRoot(sessionId)
    let directory
    if (typeof relative === 'string' && relative.length > 0) {
      if (relative.includes('\0') || path.isAbsolute(relative)) throw new Failure('bad-path', 'The directory path is invalid.', 400)
      directory = path.resolve(root, relative)
      if (!withinOrSame(root, directory)) throw new Failure('bad-path', 'The directory is outside the conversation workspace.', 403)
    } else {
      directory = root
    }
    let canonical
    let info
    try {
      canonical = await realpath(directory)
      info = await stat(canonical)
    } catch {
      throw new Failure('not-found', 'The directory no longer exists.', 404)
    }
    if (!info.isDirectory() || !withinOrSame(root, canonical) || protectedEntry(canonical)) {
      throw new Failure('bad-path', 'The directory is not available for manual selection.', 403)
    }
    const rawEntries = await readdir(canonical, { withFileTypes: true })
    const entries = []
    let truncated = false
    for (const rawEntry of rawEntries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entries.length >= 2000) { truncated = true; break }
      const full = path.join(canonical, rawEntry.name)
      try {
        if (protectedEntry(full)) continue
        const entryInfo = await lstat(full)
        if (entryInfo.isSymbolicLink()) continue
        if (entryInfo.isDirectory()) {
          entries.push({ name: rawEntry.name, relative: path.relative(root, full), type: 'directory' })
        } else if (entryInfo.isFile()) {
          entries.push({
            name: rawEntry.name,
            relative: path.relative(root, full),
            type: 'file',
            size: entryInfo.size,
            mtimeMs: entryInfo.mtimeMs,
          })
        }
      } catch {}
    }
    entries.sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1)
    return {
      root,
      relative: path.relative(root, canonical),
      parent: same(canonical, root) ? null : path.relative(root, path.dirname(canonical)),
      entries,
      truncated,
    }
  }

  function patchTouchedPaths(input) {
    if (typeof input !== 'string') return []
    const paths = []
    for (const line of input.split(/\r?\n/)) {
      const match = line.match(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/)
      if (match !== null) paths.push(match[1].trim())
    }
    return paths
  }

  function toolTouchedPaths(name, args) {
    if (args === null || typeof args !== 'object') return []
    if (name === 'apply_patch') return patchTouchedPaths(args.input)
    if (!['write', 'edit', 'str_replace_editor'].includes(name)) return []
    const value = args.file_path ?? args.filePath ?? args.path ?? args.target_file
    return typeof value === 'string' ? [value] : []
  }

  async function conversationCandidates(rootId) {
    const catalog = await conversationCatalog(rootId)
    return { root: catalog.root, valid: catalog.entries, rejected: [] }
  }

  async function conversationFiles(rootId) {
    const catalog = await conversationCatalog(rootId)
    const { root, entries } = catalog
    const auto = await analyze(rootId)
    const autoKeys = new Set(auto.eligible.map(file => file.key))
    return {
      root,
      entries: entries
        .filter(file => !autoKeys.has(file.key))
        .map(file => ({
          id: file.id,
          name: path.basename(file.path),
          relative: file.relative,
          path: file.path,
          type: 'file',
          size: file.size,
          mtimeMs: file.mtimeMs,
          evidence: file.evidence,
        })),
      missing: 0,
    }
  }

  async function createPlanPayload(sessionId, requestedSelection = emptySelection(), options = {}) {
    const prepared = await preparePlan(sessionId, requestedSelection, options)
    const token = storePlan(sessionId, prepared)
    return buildPlanPayload(prepared, token, options.compact === true)
  }

  async function createPlanPayloadFromPlan(plan, requestedSelection, options = {}) {
    const snapshot = plan.snapshot
    if (snapshot === undefined) {
      return createPlanPayload(plan.sessionId, requestedSelection, options)
    }
    const now = Date.now()
    if (now > snapshot.expiresAt
      || snapshot.classificationSignature !== classificationsSignature(classificationsFor(plan.sessionId))) {
      throw new Failure('stale-plan', 'The file categories changed. Open Delete conversation again.', 409)
    }
    const preset = normalizePreset(options.preset)
    const requested = preset === null
      ? requestedSelection
      : presetSelectionFor(snapshot.data.delivered, preset)
    const neededDirectoryIds = directoryIdsFromSelection(requested)
    hydrateDirectoryDetailsFromCache(snapshot.data.dirs)
    await ensureDirectorySummaries(snapshot.data.dirs, neededDirectoryIds)
    const resolved = await resolvePlanSelection(
      plan.sessionId,
      snapshot.data.analysis,
      snapshot.data.delivered,
      snapshot.data.dirs,
      requested,
      { unlimited: preset !== null || options.trustedSelection === true },
    )
    const prepared = {
      ...snapshot.data,
      resolved: { ...resolved, selectionPreset: preset },
      tracking: snapshot.tracking,
      snapshot,
    }
    const token = storePlan(plan.sessionId, prepared)
    return buildPlanPayload(prepared, token, options.compact === true)
  }

  async function cleanupLedger(sessionIds) {
    const ids = new Set(sessionIds)
    for (const [key, record] of filesTable.entries()) {
      if (!record || typeof record.createdBy !== 'string') continue
      if (ids.has(record.createdBy) || record.writers?.some(id => ids.has(id)) || record.refs?.some(id => ids.has(id))) {
        await filesTable.delete(key)
      }
    }
    for (const id of ids) {
      await sessionsTable.delete(keyOfSession(id))
      await historyTable.delete(keyOfSession(id))
    }
  }

  function recycleRootProblem(root) {
    if (same(root, path.parse(root).root) || same(root, homedir())) {
      return 'The recycle bin cannot be a filesystem root or the home directory.'
    }
    if (staticProtectedBases().some(base => withinOrSame(base, root))) {
      return 'The recycle bin cannot be inside a protected DSH or system directory.'
    }
    for (const protectedRoot of protectedRecycleRoots.keys()) {
      if (same(protectedRoot, root)) continue
      if (withinOrSame(protectedRoot, root) || withinOrSame(root, protectedRoot)) {
        return 'The recycle bin cannot overlap another recycle-bin directory.'
      }
    }
    return null
  }

  async function canonicalTargetRoot(root) {
    let candidate = path.resolve(root)
    const missing = []
    while (true) {
      try {
        const info = await stat(candidate)
        if (!info.isDirectory()) throw new Error('A parent of the recycle-bin path is not a directory.')
        const real = await realpath(candidate)
        return missing.length === 0 ? real : path.resolve(real, ...missing)
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
        const parent = path.dirname(candidate)
        if (same(parent, candidate)) throw error
        missing.unshift(path.basename(candidate))
        candidate = parent
      }
    }
  }

  async function prepareBinRoot(candidate) {
    const root = path.resolve(candidate)
    try {
      try {
        const current = await lstat(root)
        if (current.isSymbolicLink() || !current.isDirectory()) {
          throw new Error('The recycle-bin path is not a real directory.')
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
      const target = await canonicalTargetRoot(root)
      const problem = recycleRootProblem(target)
      if (problem !== null) throw new Failure('bad-recycle-root', problem, 400)
      const items = path.join(target, 'items')
      try {
        const currentItems = await lstat(items)
        if (currentItems.isSymbolicLink() || !currentItems.isDirectory()) {
          throw new Error('The recycle-bin items path is not a real directory.')
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
      await mkdir(items, { recursive: true })
      const rootInfo = await lstat(target)
      if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
        throw new Error('The recycle-bin path is not a real directory.')
      }
      const canonicalRoot = await realpath(target)
      const itemsInfo = await lstat(items)
      if (itemsInfo.isSymbolicLink() || !itemsInfo.isDirectory()) {
        throw new Error('The recycle-bin items path is not a real directory.')
      }
      const canonicalItems = await realpath(items)
      if (!withinOrSame(canonicalRoot, canonicalItems)) {
        throw new Error('The recycle-bin items directory does not belong to the selected location.')
      }
      await access(items, fsConstants.W_OK)
      return { root: canonicalRoot, items: canonicalItems }
    } catch (error) {
      if (error instanceof Failure) throw error
      const reason = error instanceof Error ? error.message : String(error)
      throw new Failure('bin-unwritable', `The recycle bin at ${root} is not usable: ${reason}`, 409)
    }
  }

  async function ensureBin() {
    try {
      const prepared = await prepareBinRoot(binRoot)
      binRoot = prepared.root
      binItems = prepared.items
      binUnavailable = undefined
    } catch (error) {
      binUnavailable = error instanceof Failure ? error.message : error instanceof Error ? error.message : String(error)
    }
    return binUnavailable === undefined
  }

  async function saveRecycleRoot(input) {
    if (typeof input !== 'string' || input.trim() === '') {
      throw new Failure('bad-recycle-root', 'A recycle-bin directory is required.', 400)
    }
    const supplied = input.trim()
    if (!path.isAbsolute(supplied)) {
      throw new Failure('bad-recycle-root', 'The recycle-bin path must be absolute.', 400)
    }
    const candidate = path.resolve(supplied)
    const problem = recycleRootProblem(candidate)
    if (problem !== null) throw new Failure('bad-recycle-root', problem, 400)
    if (same(candidate, binRoot)) {
      if (same(candidate, defaultBinRoot) && savedBinRoot !== undefined) {
        await settingsTable.delete(RECYCLE_ROOT_SETTING)
        savedBinRoot = undefined
      }
      return recycleSettings()
    }
    const prepared = await prepareBinRoot(candidate)
    const usingDefault = same(prepared.root, defaultBinRoot)
    if (usingDefault) await settingsTable.delete(RECYCLE_ROOT_SETTING)
    else await settingsTable.put(RECYCLE_ROOT_SETTING, { path: prepared.root, updatedAt: Date.now() })
    savedBinRoot = usingDefault ? undefined : prepared.root
    retainRecycleRoot(prepared.root)
    binRoot = prepared.root
    binItems = prepared.items
    binUnavailable = undefined
    plans.clear()
    return recycleSettings()
  }

  async function resetRecycleRoot() {
    if (same(binRoot, defaultBinRoot)) {
      if (savedBinRoot !== undefined) {
        await settingsTable.delete(RECYCLE_ROOT_SETTING)
        savedBinRoot = undefined
      }
      return recycleSettings()
    }
    const prepared = await prepareBinRoot(defaultBinRoot)
    await settingsTable.delete(RECYCLE_ROOT_SETTING)
    savedBinRoot = undefined
    retainRecycleRoot(prepared.root)
    binRoot = prepared.root
    binItems = prepared.items
    binUnavailable = undefined
    plans.clear()
    return recycleSettings()
  }

  function safeName(value) {
    const cleaned = String(value)
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .replace(/[. ]+$/g, '')
      .slice(0, 100)
    return cleaned.length > 0 ? cleaned : 'item'
  }

  function itemDirectory(id) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) {
      throw new Failure('bad-item', 'The recycle-bin item is not valid.', 400)
    }
    return path.join(binItems, id)
  }

  function itemFile(directory, relative) {
    if (typeof relative !== 'string' || relative.length === 0 || path.isAbsolute(relative)) {
      throw new Failure('corrupt-item', 'The recycle-bin manifest contains an invalid file path.', 409)
    }
    const resolved = path.resolve(directory, relative)
    if (!inside(directory, resolved)) throw new Failure('corrupt-item', 'The recycle-bin manifest points outside its item.', 409)
    return resolved
  }

  async function writeManifest(manifest) {
    const directory = itemDirectory(manifest.id)
    await mkdir(directory, { recursive: true })
    const temporary = path.join(directory, `.manifest-${randomUUID()}.tmp`)
    await writeFile(temporary, JSON.stringify(manifest, null, 2), 'utf8')
    await rename(temporary, path.join(directory, 'manifest.json'))
  }

  async function readManifest(id) {
    const directory = itemDirectory(id)
    let manifest
    try {
      manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'))
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Failure('not-found', 'This recycle-bin item no longer exists.', 404)
      throw new Failure('corrupt-item', 'The recycle-bin manifest could not be read.', 409)
    }
    if (manifest?.format !== RECYCLE_ITEM_FORMAT || (manifest.version !== 1 && manifest.version !== 2)
      || manifest.id !== id) {
      throw new Failure('corrupt-item', 'The recycle-bin manifest has an unsupported format.', 409)
    }
    if (!Array.isArray(manifest.files) || !manifest.ledger || typeof manifest.ledger !== 'object') {
      throw new Failure('corrupt-item', 'The recycle-bin manifest is incomplete.', 409)
    }
    return manifest
  }

  async function removeItemDirectory(id) {
    await rm(itemDirectory(id), { recursive: true, force: true })
  }

  function publicItem(manifest) {
    const storedFiles = manifest.files.filter(entry => entry.state === 'stored')
    const storedEntries = storedFiles
    const conversationStored = manifest.conversationState === 'stored' && manifest.conversation !== null
    return {
      id: manifest.id,
      title: manifest.title,
      createdAt: manifest.createdAt,
      phase: manifest.phase,
      conversationState: manifest.conversationState,
      conversationCount: conversationStored ? manifest.conversation.sessions.length : 0,
      workspaceId: manifest.workspaceId ?? null,
      workspaceTitle: manifest.workspaceTitle ?? null,
      archived: manifest.archived === true,
      pinned: manifest.pinned === true,
      files: storedEntries.map(entry => ({
        id: entry.id,
        type: entry.type === 'directory' ? 'directory' : 'file',
        path: entry.originalPath,
        originalRoot: entry.originalRoot,
        size: entry.size,
        fileCount: entry.type === 'directory' ? Number(entry.fileCount || 0) : 1,
        provenance: entry.provenance ?? 'live',
        pendingOriginalRemoval: entry.pendingOriginalRemoval === true,
      })),
      fileCount: storedEntries.reduce((sum, entry) => sum + (entry.type === 'directory' ? 0 : 1), 0),
      directoryCount: storedEntries.filter(entry => entry.type === 'directory').length,
      containedFileCount: storedEntries.reduce((sum, entry) => sum + (entry.type === 'directory' ? Number(entry.fileCount || 0) : 1), 0),
      totalBytes: storedEntries.reduce((sum, entry) => sum + Number(entry.size || 0), 0),
      conversationAvailable: conversationStored,
      filesAvailable: storedEntries.length > 0,
    }
  }

  async function listRecycleItems() {
    await ensureBin()
    const settings = recycleSettings()
    if (binUnavailable !== undefined) {
      return { root: binRoot, available: false, error: binUnavailable, items: [], corrupt: 0, settings }
    }
    const items = []
    let corrupt = 0
    let names = []
    try { names = await readdir(binItems) } catch (error) {
      return { root: binRoot, available: false, error: String(error), items: [], corrupt: 0, settings }
    }
    for (const name of names) {
      if (!/^[a-f0-9-]{36}$/i.test(name)) continue
      try {
        const manifest = await readManifest(name)
        if (manifest.phase !== 'stored') continue
        const view = publicItem(manifest)
        if (view.conversationAvailable || view.filesAvailable) items.push(view)
      } catch {
        corrupt += 1
      }
    }
    items.sort((a, b) => b.createdAt - a.createdAt)
    return { root: binRoot, available: true, error: null, items, corrupt, settings }
  }

  function recycleSettings() {
    return {
      root: binRoot,
      defaultRoot: defaultBinRoot,
      custom: !same(binRoot, defaultBinRoot),
      available: binUnavailable === undefined,
      error: binUnavailable ?? null,
    }
  }

  async function snapshotConversation(analysis, directory, title) {
    const query = ctx.get('sessionQuery')
    if (query === undefined) throw new Failure('unsupported', 'Session snapshots are unavailable in this composition.', 409)
    await mkdir(path.join(directory, 'sessions'), { recursive: true })
    const sessions = []
    for (const [index, id] of analysis.sessionIds.entries()) {
      const snapshot = await query.readSession(id)
      const document = {
        format: RECYCLE_SESSION_FORMAT,
        version: 1,
        header: snapshot.session,
        inheritedEventCount: snapshot.inheritedEventCount,
        events: snapshot.events,
      }
      const text = JSON.stringify(document)
      const fileName = `${String(index).padStart(3, '0')}-${hashText(id).slice(0, 16)}.json`
      await writeFile(path.join(directory, 'sessions', fileName), text, 'utf8')
      sessions.push({ id, fileName, sha256: hashText(text), bytes: Buffer.byteLength(text) })
    }
    return { format: RECYCLE_SESSION_FORMAT, version: 1, sessions, title }
  }

  async function createRecycleManifest(rootId, analysis, conversationChoice, title) {
    const registry = ctx.workspaceRegistry
    const workspace = registry.list().find(entry => Array.isArray(entry.sessionIds) && entry.sessionIds.includes(rootId))
    const workspaceId = workspace?.id ?? null
    const workspaceTitle = typeof workspace?.title === 'string' ? workspace.title : null
    const archivedIds = Array.isArray(registry.archivedSessionIds) ? registry.archivedSessionIds : []
    const pinnedIds = Array.isArray(registry.pinnedSessionIds) ? registry.pinnedSessionIds : []
    const manifest = {
      format: RECYCLE_ITEM_FORMAT,
      version: 2,
      id: randomUUID(),
      phase: 'prepared',
      createdAt: Date.now(),
      rootSessionId: rootId,
      sessionIds: [...analysis.sessionIds],
      title: title || rootId,
      source: 'session-file-recycle',
      conversationState: conversationChoice === 'recycle' ? 'stored' : 'none',
      conversation: null,
      workspaceId,
      workspaceTitle,
      archived: archivedIds.includes(rootId),
      pinned: pinnedIds.includes(rootId),
      files: [],
      ledger: {},
    }
    const directory = itemDirectory(manifest.id)
    await mkdir(directory, { recursive: true })
    if (conversationChoice === 'recycle') {
      manifest.conversation = await snapshotConversation(analysis, directory, manifest.title)
    }
    await writeManifest(manifest)
    return manifest
  }

  async function moveFileToRecycle(item, record, expected, options = {}) {
    const metadata = typeof options === 'boolean' ? { manual: options } : (options ?? {})
    const manual = metadata.manual === true
    const directory = itemDirectory(item.id)
    const entryId = randomUUID()
    const relative = `files/${entryId}-${safeName(path.basename(record.path))}`
    const target = itemFile(directory, relative)
    await mkdir(path.dirname(target), { recursive: true })
    const originalInfo = await lstat(record.path)
    const sameVolume = same(path.parse(record.path).root, path.parse(binRoot).root)
    const entry = {
      id: entryId,
      type: 'file',
      originalPath: record.path,
      originalRoot: record.root,
      storedPath: relative,
      mode: sameVolume ? 'renamed' : 'copied',
      state: 'stored',
      sha256: expected.sha256,
      size: expected.size,
      mtimeMs: originalInfo.mtimeMs,
      ledgerKey: manual ? null : keyOfPath(record.path),
      ledgerRecord: manual ? null : record,
      provenance: metadata.provenance ?? (manual ? 'manual' : record.source === 'history' ? 'history'
        : record.source === 'artifact' ? 'artifact' : 'live'),
      manual,
    }
    // Record the intent first so an interrupted rename/copy can always be
    // rolled back from the item's own manifest.
    item.files.push(entry)
    if (!manual) item.ledger[entry.id] = record
    await writeManifest(item)
    let performed = false
    try {
      if (sameVolume) {
        await rename(record.path, target)
        performed = true
      } else {
        await copyFile(record.path, target)
        performed = true
        const sourceAfterCopy = await fingerprintFile(record.path)
        if (!sameFingerprint(sourceAfterCopy, expected)) throw new Skip('changed')
      }
      const storedFingerprint = await fingerprintFile(target)
      if (!sameFingerprint(storedFingerprint, expected)) throw new Error('The staged file did not match its recorded content.')
      return entry
    } catch (error) {
      if (performed) {
        if (sameVolume) await rename(target, record.path).catch(() => {})
        else await unlink(target).catch(() => {})
      }
      item.files = item.files.filter(entryValue => entryValue.id !== entryId)
      delete item.ledger[entryId]
      await writeManifest(item)
      if (error instanceof Skip) return null
      throw error
    }
  }

  async function moveDirectoryToRecycle(item, directory, expected, options = {}) {
    const current = await directorySummary(directory.path)
    if (expected?.summaryHash !== undefined && current.summaryHash !== expected.summaryHash) {
      throw new Skip('changed')
    }
    const entryId = randomUUID()
    const relative = `directories/${entryId}-${safeName(path.basename(directory.path))}`
    const target = itemFile(itemDirectory(item.id), relative)
    await mkdir(path.dirname(target), { recursive: true })
    const normalizedTarget = path.resolve(directory.path)
    const sameVolume = same(path.parse(normalizedTarget).root, path.parse(binRoot).root)
    if (!sameVolume) {
      throw new Failure('cross-volume', 'A whole directory can only be moved to a recycle bin on the same volume.', 409)
    }
    const info = await lstat(directory.path)
    if (info.isSymbolicLink() || !info.isDirectory() || forbiddenRoot(directory.path)) {
      throw new Skip('unsafe')
    }
    const entry = {
      id: entryId,
      type: 'directory',
      originalPath: path.resolve(directory.path),
      originalRoot: options.originalRoot ?? path.dirname(path.resolve(directory.path)),
      storedPath: relative,
      mode: 'renamed',
      state: 'stored',
      size: current.totalBytes,
      fileCount: current.fileCount,
      summaryHash: current.summaryHash,
      newestMtimeMs: current.newestMtimeMs,
      mtimeMs: current.newestMtimeMs,
      ledgerKey: null,
      ledgerRecord: null,
      provenance: options.provenance ?? (directory.kind === 'delivered' ? 'delivered-directory' : 'dependency'),
      manual: false,
      kind: directory.kind,
    }
    item.files.push(entry)
    await writeManifest(item)
    try {
      await rename(entry.originalPath, target)
      const stored = await lstat(target)
      if (stored.isSymbolicLink() || !stored.isDirectory()) throw new Error('The staged directory is invalid.')
      return entry
    } catch (error) {
      const storedExists = await lstat(target).then(() => true, () => false)
      if (storedExists) await rename(target, entry.originalPath).catch(() => {})
      item.files = item.files.filter(value => value.id !== entryId)
      await writeManifest(item)
      throw error
    }
  }

  async function rollbackRecycleItem(manifest) {
    const directory = itemDirectory(manifest.id)
    for (const entry of [...manifest.files].reverse()) {
      if (entry.state !== 'stored') continue
      const stored = itemFile(directory, entry.storedPath)
      try {
        if (entry.type === 'directory') {
          const storedExists = await lstat(stored).then(() => true, () => false)
          if (!storedExists) continue
          const originalExists = await lstat(entry.originalPath).then(() => true, () => false)
          if (originalExists) {
            throw new Error(`Restore conflict: ${entry.originalPath} already exists.`)
          }
          await rename(stored, entry.originalPath)
          continue
        }
        if (entry.mode === 'copied') {
          await unlink(stored).catch(error => { if (error?.code !== 'ENOENT') throw error })
        } else {
          const storedExists = await lstat(stored).then(() => true, () => false)
          if (!storedExists) continue
          const originalExists = await lstat(entry.originalPath).then(() => true, () => false)
          if (originalExists) {
            const current = await fingerprintFile(entry.originalPath)
            if (!sameFingerprint(current, { sha256: entry.sha256, size: entry.size })) {
              throw new Error(`Restore conflict: ${entry.originalPath} already exists with different content.`)
            }
            await unlink(stored)
          } else {
            await rename(stored, entry.originalPath)
          }
        }
      } catch (error) {
        log?.warn?.(`session-file-recycle: rolling back ${entry.originalPath} failed: ${String(error)}`)
        throw error
      }
    }
    await removeItemDirectory(manifest.id)
  }

  async function finalizeMovedCopies(manifest) {
    let pending = false
    for (const entry of manifest.files) {
      if (entry.state !== 'stored' || entry.mode !== 'copied') continue
      try {
        const current = await fingerprintFile(entry.originalPath)
        if (!sameFingerprint(current, { sha256: entry.sha256, size: entry.size })) {
          entry.pendingOriginalRemoval = true
          pending = true
          continue
        }
        await unlink(entry.originalPath)
        entry.pendingOriginalRemoval = false
      } catch (error) {
        if (error?.code === 'ENOENT') continue
        entry.pendingOriginalRemoval = true
        pending = true
        log?.warn?.(`session-file-recycle: copied file cleanup pending for ${entry.originalPath}: ${String(error)}`)
      }
    }
    return pending
  }

  async function reactivateLedger(manifest, entry) {
    const record = entry.ledgerRecord ?? manifest.ledger?.[entry.id]
    if (record === undefined || getSession(record.createdBy) === undefined) return
    await filesTable.put(entry.ledgerKey ?? keyOfPath(entry.originalPath), {
      ...record,
      path: entry.originalPath,
      root: entry.originalRoot,
      fingerprint: { sha256: entry.sha256, size: entry.size },
      updatedAt: Date.now(),
    })
  }

  async function restoreConversationFromBin(id) {
    const manifest = await readManifest(id)
    if (manifest.phase !== 'stored' || manifest.conversationState !== 'stored' || manifest.conversation === null) {
      throw new Failure('not-available', 'This conversation is no longer available in the recycle bin.', 409)
    }
    const registry = ctx.workspaceRegistry
    const workspace = manifest.workspaceId === null ? undefined : registry.get(manifest.workspaceId)
    if (workspace === undefined) {
      throw new Failure('workspace-missing', 'The original workspace no longer exists. The conversation stays in the recycle bin.', 409)
    }
    const headers = await headersNow()
    const known = new Set(headers.map(header => header.id))
    if (manifest.conversation.sessions.some(entry => known.has(entry.id))) {
      throw new Failure('session-exists', 'A conversation with the original identifier already exists. The recycle-bin item was not changed.', 409)
    }
    const directory = itemDirectory(id)
    const documents = []
    for (const entry of manifest.conversation.sessions) {
      const fileName = itemFile(path.join(directory, 'sessions'), entry.fileName)
      const text = await readFile(fileName, 'utf8')
      if (hashText(text) !== entry.sha256) throw new Failure('corrupt-item', `The snapshot for ${entry.id} failed its checksum.`, 409)
      const document = JSON.parse(text)
      if (document?.format !== RECYCLE_SESSION_FORMAT || document.version !== 1
        || document.header?.id !== entry.id || !Array.isArray(document.events)) {
        throw new Failure('corrupt-item', `The snapshot for ${entry.id} is invalid.`, 409)
      }
      documents.push(document)
    }
    if (documents[0]?.header.id !== manifest.rootSessionId) {
      throw new Failure('corrupt-item', 'The conversation snapshot does not contain its root session.', 409)
    }
    const created = []
    let committed = false
    try {
      const sessionData = ctx.get('sessionData')
      if (sessionData === undefined) throw new Error('Session data creation is unavailable.')
      for (const document of documents) {
        const writable = await sessionData.create(document.header, {
          seed: document.events,
          inheritedEventCount: document.inheritedEventCount,
        })
        created.push(document.header.id)
        try {
          await writable.flush()
        } finally {
          await writable.close()
        }
        await putSession({
          id: document.header.id,
          tracked: true,
          parentSession: document.header.parentSession ?? null,
          origin: document.header.origin ?? null,
          createdAt: Number(document.header.createdAt),
          forkRefsApplied: true,
        })
      }
      await workspace.attachSession(manifest.rootSessionId)
      if (manifest.pinned === true) await registry.pinSession(manifest.rootSessionId)
      if (manifest.archived === true) await registry.archiveSession(manifest.rootSessionId, {})
      manifest.conversationState = 'restored'
      manifest.conversation = null
      await writeManifest(manifest)
      committed = true
    } catch (error) {
      if (!committed) {
        for (const sessionId of [...created].reverse()) {
          try { await ctx.workspaceRegistry.deleteSession(sessionId) } catch {}
        }
        await cleanupLedger(created)
      }
      throw new Failure('restore-failed', `The conversation could not be restored. ${error instanceof Error ? error.message : String(error)}`, 409)
    }
    for (const entry of manifest.files) {
      if (entry.state === 'restored') await reactivateLedger(manifest, entry).catch(error => {
        log?.warn?.(`session-file-recycle: reactivating file ownership failed: ${String(error)}`)
      })
    }
    let activated = false
    try {
      const controller = ctx.get('sessionController')
      if (controller?.resolveAgent !== undefined) {
        const resolved = await controller.resolveAgent(manifest.rootSessionId)
        activated = resolved?.error === undefined
      }
    } catch (error) {
      log?.warn?.(`session-file-recycle: restoring the conversation succeeded, but activating it for the session list failed: ${String(error)}`)
    }
    await rm(path.join(directory, 'sessions'), { recursive: true, force: true }).catch(() => {})
    if (!manifest.files.some(entry => entry.state === 'stored')) await removeItemDirectory(id)
    return {
      rootSessionId: manifest.rootSessionId,
      conversationState: manifest.conversationState,
      filesRemaining: manifest.files.filter(entry => entry.state === 'stored').length,
      activated,
    }
  }

  async function restoreFilesFromBin(id) {
    const manifest = await readManifest(id)
    if (manifest.phase !== 'stored') throw new Failure('not-available', 'This recycle-bin item is not ready.', 409)
    const directory = itemDirectory(id)
    const restored = []
    const restoredFiles = []
    const restoredDirectories = []
    const conflicts = []
    for (const entry of manifest.files) {
      if (entry.state !== 'stored') continue
      const source = itemFile(directory, entry.storedPath)
      let temporary
      try {
        if (entry.type === 'directory') {
          if (forbiddenRoot(entry.originalRoot) || forbiddenRoot(entry.originalPath)) {
            throw new Error('The original location is not allowed.')
          }
          const sourceInfo = await lstat(source)
          if (sourceInfo.isSymbolicLink() || !sourceInfo.isDirectory()) {
            throw new Error('The recycle-bin directory is invalid.')
          }
          const existing = await lstat(entry.originalPath).then(() => true, () => false)
          if (existing) throw new Error('The original path already exists; nothing was overwritten.')
          await mkdir(path.dirname(entry.originalPath), { recursive: true })
          const root = await realpath(entry.originalRoot)
          const parent = await realpath(path.dirname(entry.originalPath))
          if (!withinOrSame(root, parent)) throw new Error('The restore target escaped its original directory.')
          await rename(source, entry.originalPath)
          entry.state = 'restored'
          entry.restoredAt = Date.now()
          restored.push(entry.originalPath)
          restoredDirectories.push(entry.originalPath)
          continue
        }
        if (forbiddenRoot(entry.originalRoot) || forbiddenFile(entry.originalPath)) throw new Error('The original location is not allowed.')
        const existing = await lstat(entry.originalPath).then(() => true, () => false)
        if (existing) throw new Error('The original path already exists; nothing was overwritten.')
        const sourceFingerprint = await fingerprintFile(source)
        if (!sameFingerprint(sourceFingerprint, { sha256: entry.sha256, size: entry.size })) {
          throw new Error('The recycle-bin copy failed its checksum.')
        }
        await mkdir(path.dirname(entry.originalPath), { recursive: true })
        const root = await realpath(entry.originalRoot)
        const parent = await realpath(path.dirname(entry.originalPath))
        if (!withinOrSame(root, parent)) throw new Error('The restore target escaped its original directory.')
        temporary = `${entry.originalPath}.dsh-restore-${randomUUID()}`
        await copyFile(source, temporary)
        const copied = await fingerprintFile(temporary)
        if (!sameFingerprint(copied, { sha256: entry.sha256, size: entry.size })) throw new Error('The restored copy failed its checksum.')
        await link(temporary, entry.originalPath)
        await unlink(temporary).catch(() => {})
        if (Number.isFinite(entry.mtimeMs)) {
          const date = new Date(entry.mtimeMs)
          await utimes(entry.originalPath, date, date).catch(() => {})
        }
        await unlink(source).catch(error => { if (error?.code !== 'ENOENT') log?.warn?.(`session-file-recycle: removing restored bin copy failed: ${String(error)}`) })
        entry.state = 'restored'
        entry.restoredAt = Date.now()
        restored.push(entry.originalPath)
        restoredFiles.push(entry.originalPath)
        if (manifest.conversationState === 'restored') await reactivateLedger(manifest, entry)
      } catch (error) {
        if (temporary !== undefined) await unlink(temporary).catch(() => {})
        conflicts.push({ path: entry.originalPath, reason: error instanceof Error ? error.message : String(error) })
      }
    }
    await writeManifest(manifest)
    if (manifest.conversationState !== 'stored' && !manifest.files.some(entry => entry.state === 'stored')) {
      await removeItemDirectory(id)
    }
    return { restored, restoredFiles, restoredDirectories, conflicts }
  }

  async function permanentlyDeleteConversation(id) {
    const manifest = await readManifest(id)
    if (manifest.conversationState === 'stored') {
      manifest.conversationState = 'deleted'
      manifest.conversation = null
      await writeManifest(manifest)
      await rm(path.join(itemDirectory(id), 'sessions'), { recursive: true, force: true })
    }
    if (manifest.conversationState !== 'stored' && !manifest.files.some(entry => entry.state === 'stored')) {
      await removeItemDirectory(id)
    }
  }

  async function permanentlyDeleteFiles(id) {
    const manifest = await readManifest(id)
    const directory = itemDirectory(id)
    for (const entry of manifest.files) {
      if (entry.state !== 'stored') continue
      const stored = itemFile(directory, entry.storedPath)
      if (entry.type === 'directory') {
        await rm(stored, { recursive: true, force: true }).catch(error => { if (error?.code !== 'ENOENT') throw error })
      } else {
        await unlink(stored).catch(error => { if (error?.code !== 'ENOENT') throw error })
      }
    }
    const removed = manifest.files.filter(entry => entry.state === 'stored')
    manifest.files = manifest.files.filter(entry => entry.state !== 'stored')
    for (const entry of removed) delete manifest.ledger[entry.id]
    await writeManifest(manifest)
    if (manifest.conversationState !== 'stored' && !manifest.files.some(entry => entry.state === 'stored')) {
      await removeItemDirectory(id)
    }
  }

  async function emptyRecycleBin() {
    await ensureBin()
    if (binUnavailable !== undefined) throw new Failure('bin-unavailable', binUnavailable, 409)
    const names = await readdir(binItems)
    for (const name of names) {
      if (/^[a-f0-9-]{36}$/i.test(name)) await rm(path.join(binItems, name), { recursive: true, force: true })
    }
  }

  async function stopSessions(sessionIds) {
    try {
      await finiteTimeout(
        Promise.resolve(ctx.parallel('workspace/session-stop', { sessionIds })),
        15_000,
        'Timed out while stopping conversation activity.',
      )
    } catch (error) {
      throw new Failure(
        'stop-failed',
        `Could not stop the conversation's running work; nothing was deleted. ${error instanceof Error ? error.message : String(error)}`,
        409,
      )
    }
  }

  /**
   * The public Agent registry can start an Agent but intentionally exposes
   * only a bare Agent afterwards; the lifecycle disposer remains on the Cordis
   * fiber that started it. Native workspace deletion relies on that lifecycle
   * having released its write handle, so for a live conversation we release
   * exactly the same labeled lifecycle effect before asking the registry to
   * delete the stored records. No other conversation is touched.
   */
  async function releaseLiveAgents(sessionIds) {
    for (const sessionId of [...sessionIds].reverse()) {
      if (ctx.agents.get(sessionId) === undefined) continue
      const label = `agentLoop.lifecycle(${sessionId})`
      let release
      try {
        for (const runtime of ctx.registry.values?.() ?? []) {
          for (const fiber of runtime?.fibers ?? []) {
            for (const disposable of fiber?._disposables ?? []) {
              for (const symbol of Object.getOwnPropertySymbols(disposable)) {
                if (disposable[symbol]?.label === label) {
                  release = disposable
                  break
                }
              }
              if (release !== undefined) break
            }
            if (release !== undefined) break
          }
          if (release !== undefined) break
        }
        if (release === undefined) throw new Error(`no live lifecycle disposer was found for ${sessionId}`)
        await release()
        const deadline = Date.now() + 5_000
        while (ctx.agents.get(sessionId) !== undefined && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 25))
        }
        if (ctx.agents.get(sessionId) !== undefined) throw new Error(`the live Agent for ${sessionId} did not close`)
      } catch (error) {
        throw new Failure(
          'release-failed',
          `Could not release the live conversation before deletion; nothing was deleted. ${error instanceof Error ? error.message : String(error)}`,
          409,
        )
      }
    }
  }

  async function restoreOperation(operation) {
    const unresolved = []
    const errors = []
    for (const entry of [...operation.entries].reverse()) {
      try {
        const trashExists = await lstat(entry.trash).then(() => true, () => false)
        if (!trashExists) continue
        const originalExists = await lstat(entry.path).then(() => true, () => false)
        if (originalExists) {
          unresolved.push(entry)
          errors.push(`${entry.path}: the original path already exists`)
          continue
        }
        await rename(entry.trash, entry.path)
      } catch (error) {
        unresolved.push(entry)
        errors.push(`${entry.path}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (unresolved.length === 0) {
      await operationsTable.delete(operation.id)
      return { ok: true, errors: [] }
    }
    await operationsTable.put(operation.id, { ...operation, entries: unresolved, updatedAt: Date.now() })
    return { ok: false, errors }
  }

  async function purgeOperation(operation) {
    const remaining = []
    for (const entry of operation.entries) {
      try {
        if (entry.type === 'directory') await rm(entry.trash, { recursive: true, force: true })
        else await unlink(entry.trash)
      } catch (error) {
        if (error?.code !== 'ENOENT') remaining.push(entry)
      }
    }
    if (remaining.length === 0) {
      await operationsTable.delete(operation.id)
      return { ok: true, pending: [], id: operation.id }
    }
    await operationsTable.put(operation.id, { ...operation, phase: 'deleted', entries: remaining, updatedAt: Date.now() })
    return { ok: false, pending: remaining, id: operation.id }
  }

  async function recoverOperations() {
    for (const operation of [...operationsTable.entries()].map(([, value]) => value)) {
      if (!operation || !Array.isArray(operation.entries)) continue
      if (operation.kind === 'recycle') {
        try {
          const known = (await headersNow()).some(header => header.id === operation.rootSessionId)
          let manifest
          if (operation.itemId !== null) {
            manifest = await readManifest(operation.itemId)
          }
          if (known) {
            if (manifest !== undefined) await rollbackRecycleItem(manifest)
            await restoreOperation(operation)
          } else {
            if (manifest !== undefined && manifest.phase !== 'stored') {
              await finalizeMovedCopies(manifest)
              manifest.phase = 'stored'
              await writeManifest(manifest)
            }
            const purged = await purgeOperation(operation)
            if (purged.ok) await cleanupLedger(operation.sessionIds ?? [])
          }
        } catch (error) {
          log?.warn?.(`session-file-recycle: recycle transaction ${operation.id} needs manual recovery: ${String(error)}`)
        }
        continue
      }
      const headers = await headersNow()
      const known = new Set(headers.map(header => header.id))
      if (operation.phase === 'deleted' || !known.has(operation.rootSessionId)) {
        const purged = await purgeOperation(operation)
        if (purged.ok) await cleanupLedger(operation.sessionIds ?? [])
      } else {
        const restored = await restoreOperation(operation)
        if (!restored.ok) log?.warn?.(`session-file-recycle: could not restore all files for ${operation.id}: ${restored.errors.join('; ')}`)
      }
    }
  }

  async function recycleTitle(rootId) {
    try {
      const snapshot = await ctx.get('sessionQuery')?.readTitle(rootId)
      if (typeof snapshot?.title === 'string') return snapshot.title
      if (typeof snapshot?.title?.title === 'string') return snapshot.title.title
    } catch {}
    return rootId
  }

  async function rollbackPrepared(manifest, operation) {
    if (manifest !== undefined) {
      try {
        await rollbackRecycleItem(manifest)
      } catch (error) {
        throw new Failure('restore-failed', `The deletion could not be completed and the staged file restore needs recovery. ${error instanceof Error ? error.message : String(error)}`, 500)
      }
    }
    if (operation?.entries?.length > 0) {
      const restored = await restoreOperation(operation)
      if (!restored.ok) {
        throw new Failure('restore-failed', `The deletion could not be completed and some staged files need recovery. ${restored.errors.join('; ')}`, 500)
      }
    } else if (operation !== undefined) {
      await operationsTable.delete(operation.id)
    }
  }

  async function executeChoice(rootId, conversationChoice, fileChoice, plan) {
    const initial = await analyze(rootId)
    const title = await recycleTitle(rootId)
    await stopSessions(initial.sessionIds)
    await releaseLiveAgents(initial.sessionIds)
    const keepFiles = fileChoice === 'keep'
    let prepared
    let analysis
    if (keepFiles) {
      analysis = await analyze(rootId)
      prepared = {
        delivered: { items: [] },
        dirs: { deliveredDirs: [], dependencyDirs: [] },
        primaryRoot: undefined,
      }
    } else {
      const selectedDirectoryIds = [
        ...(Array.isArray(plan?.deliveredDirs) ? plan.deliveredDirs : []),
        ...(Array.isArray(plan?.dependencyDirs) ? plan.dependencyDirs : []),
      ].map(item => item?.id).filter(id => typeof id === 'string')
      invalidateDirectoryDetailsCache()
      prepared = await inspectPlanData(rootId, {
        directoryIds: selectedDirectoryIds,
        freshDirectoryIds: selectedDirectoryIds,
      })
      analysis = prepared.analysis
      if (plan?.revision !== undefined && plan.revision !== prepared.revision) {
        throw new Failure('stale-plan', 'The file categories changed. Open Delete conversation again.', 409)
      }
    }
    const sessionIds = analysis.sessionIds
    const selection = normalizeSelection(
      keepFiles ? {} : (plan?.selection ?? emptySelection()),
      { unlimited: true },
    )
    const deliveredById = new Map(prepared.delivered.items.map(item => [item.id, item]))
    const deliveredDirsById = new Map(prepared.dirs.deliveredDirs.map(item => [item.id, item]))
    const dependencyDirsById = new Map(prepared.dirs.dependencyDirs.map(item => [item.id, item]))
    const selectedDeliveredDirs = keepFiles ? [] : (plan?.deliveredDirs ?? []).map((item) => {
      const currentItem = deliveredDirsById.get(item.id)
      if (currentItem === undefined || currentItem.summaryHash !== item.summaryHash) {
        throw new Failure('stale-plan', 'A selected delivered directory changed. Open Delete conversation again.', 409)
      }
      return currentItem
    })
    const selectedDependencyDirs = keepFiles ? [] : (plan?.dependencyDirs ?? []).map((item) => {
      const currentItem = dependencyDirsById.get(item.id)
      if (currentItem === undefined || currentItem.summaryHash !== item.summaryHash) {
        throw new Failure('stale-plan', 'A selected dependency directory changed. Open Delete conversation again.', 409)
      }
      return currentItem
    })
    const manualSelections = keepFiles ? [] : (Array.isArray(plan?.manualSelections) ? plan.manualSelections : [])
    const checked = keepFiles
      ? { valid: [], rejected: [] }
      : await inspectManualSelections(rootId, manualSelections, analysis)
    const autoKeys = new Set(analysis.eligible.map(file => file.key))
    const manualFiles = checked.valid.filter(file => !autoKeys.has(file.key))
    const manualKeys = new Set(manualFiles.map(file => file.key))
    const kept = [
      ...analysis.kept.filter(file => !manualKeys.has(keyOfPath(file.path))),
      ...checked.rejected,
    ]
    const fileTargets = []
    if (selection.intermediate) {
      for (const file of analysis.eligible) fileTargets.push({ targetKind: 'tracked', ...file })
    }
    for (const item of keepFiles ? [] : (Array.isArray(plan?.deliveredFiles) ? plan.deliveredFiles : [])) {
      const currentItem = deliveredById.get(item.id)
      if (currentItem === undefined) {
        kept.push({ path: item.path, reason: 'missing' })
        continue
      }
      if (currentItem.selectable !== true) {
        kept.push({ path: currentItem.path, reason: currentItem.reason ?? 'unsafe' })
        continue
      }
      let fingerprint
      try {
        fingerprint = await fingerprintFile(currentItem.path)
      } catch (failure) {
        kept.push({ path: currentItem.path, reason: failure instanceof Skip ? failure.reason : 'unreadable' })
        continue
      }
      if (!sameFingerprint(fingerprint, item.fingerprint)) {
        kept.push({ path: currentItem.path, reason: 'changed' })
        continue
      }
      fileTargets.push({
        targetKind: 'explicit',
        manual: true,
        provenance: 'delivered',
        path: currentItem.path,
        root: currentItem.root,
        size: currentItem.size,
        fingerprint,
      })
    }
    for (const file of manualFiles) {
      fileTargets.push({
        targetKind: 'explicit',
        manual: true,
        provenance: 'manual',
        path: file.path,
        root: file.root,
        size: file.size,
        fingerprint: file.fingerprint,
      })
    }
    const directoryTargets = [
      ...selectedDeliveredDirs.map(item => ({ ...item, provenance: 'delivered-directory' })),
      ...selectedDependencyDirs.map(item => ({ ...item, provenance: 'dependency' })),
    ]
    const directoryPaths = directoryTargets.map(item => item.path)
    const uncoveredFileTargets = fileTargets.filter(file => !directoryPaths.some(directory => withinOrSame(directory, file.path)))
    const needsItem = conversationChoice === 'recycle'
      || (fileChoice === 'recycle' && (uncoveredFileTargets.length > 0 || directoryTargets.length > 0))
    const needsBin = needsItem
    if (fileChoice === 'recycle' && directoryTargets.some(directory => directory.recycleSupported !== true)) {
      throw new Failure('cross-volume', 'A selected directory cannot be moved to a recycle bin on another volume.', 409)
    }
    const operationId = randomUUID()
    const operation = {
      kind: 'recycle',
      id: operationId,
      rootSessionId: rootId,
      sessionIds,
      itemId: null,
      phase: 'prepared',
      entries: [],
      createdAt: Date.now(),
    }
    let manifest
    let committed = false
    let rolledBack = false
    try {
      if (needsBin && !await ensureBin()) {
        throw new Failure('bin-unavailable', `The recycle bin is unavailable at ${binRoot}: ${binUnavailable}`, 409)
      }
      if (needsItem) {
        manifest = await createRecycleManifest(rootId, analysis, conversationChoice, title)
        operation.itemId = manifest.id
      }
      await operationsTable.put(operationId, operation)

      if (fileChoice === 'recycle' && manifest !== undefined) {
        for (const file of uncoveredFileTargets) {
          if (file.targetKind === 'tracked') {
            const record = filesTable.get(file.key)
            if (record === undefined) continue
            let liveInfo
            try {
              liveInfo = await inspectStored(record)
            } catch (error) {
              if (error instanceof Skip && error.reason !== 'missing') {
                kept.push({ path: record.path, reason: error.reason })
              }
              continue
            }
            if (!sameFingerprint(liveInfo.fingerprint, file.fingerprint)) {
              kept.push({ path: record.path, reason: 'changed' })
              continue
            }
            let moved
            try {
              moved = await moveFileToRecycle(manifest, record, file.fingerprint, { manual: false })
            } catch (error) {
              if (error instanceof Skip) {
                kept.push({ path: record.path, reason: error.reason })
                continue
              }
              throw error
            }
            if (moved === null) kept.push({ path: record.path, reason: 'changed' })
          } else {
            let currentFingerprint
            try {
              currentFingerprint = await fingerprintFile(file.path)
            } catch (error) {
              kept.push({ path: file.path, reason: error instanceof Skip ? error.reason : 'unreadable' })
              continue
            }
            if (!sameFingerprint(currentFingerprint, file.fingerprint)) {
              kept.push({ path: file.path, reason: 'changed' })
              continue
            }
            let moved
            try {
              moved = await moveFileToRecycle(
                manifest,
                { path: file.path, root: file.root },
                file.fingerprint,
                { manual: true, provenance: file.provenance },
              )
            } catch (error) {
              if (error instanceof Skip) {
                kept.push({ path: file.path, reason: error.reason })
                continue
              }
              throw error
            }
            if (moved === null) kept.push({ path: file.path, reason: 'changed' })
          }
        }
        for (const directory of directoryTargets) {
          try {
            await moveDirectoryToRecycle(manifest, directory, directory, {
              originalRoot: prepared.primaryRoot ?? path.dirname(directory.path),
              provenance: directory.provenance,
            })
          } catch (error) {
            if (error instanceof Skip) {
              throw new Failure('stale-plan', 'A selected directory changed. Open Delete conversation again.', 409)
            }
            throw error
          }
        }
        await writeManifest(manifest)
      }

      if (fileChoice === 'delete') {
        const planned = []
        for (const file of uncoveredFileTargets) {
          planned.push({
            type: 'file',
            targetKind: file.targetKind,
            path: file.path,
            trash: path.join(path.dirname(file.path), `.dsh-delete-${operationId.slice(0, 8)}-${path.basename(file.path)}`),
            fingerprint: file.fingerprint,
          })
        }
        for (const directory of directoryTargets) {
          planned.push({
            type: 'directory',
            path: directory.path,
            trash: path.join(path.dirname(directory.path), `.dsh-delete-${operationId.slice(0, 8)}-${path.basename(directory.path)}`),
            summaryHash: directory.summaryHash,
            fileCount: directory.fileCount,
            totalBytes: directory.totalBytes,
          })
        }
        operation.entries = planned
        await operationsTable.put(operationId, operation)
        const moved = []
        try {
          for (const entry of planned) {
            if (entry.type === 'directory') {
              let currentSummary
              try {
                currentSummary = await directorySummary(entry.path)
              } catch {
                throw new Failure('stale-plan', 'A selected directory changed. Open Delete conversation again.', 409)
              }
              if (currentSummary.summaryHash !== entry.summaryHash) {
                throw new Failure('stale-plan', 'A selected directory changed. Open Delete conversation again.', 409)
              }
              await rename(entry.path, entry.trash)
              moved.push(entry)
              continue
            }
            let currentFingerprint
            if (entry.targetKind === 'tracked') {
              const record = filesTable.get(keyOfPath(entry.path))
              if (record === undefined) {
                kept.push({ path: entry.path, reason: 'missing' })
                continue
              }
              let info
              try {
                info = await inspectStored(record)
              } catch (error) {
                kept.push({ path: entry.path, reason: error instanceof Skip ? error.reason : 'changed' })
                continue
              }
              currentFingerprint = info.fingerprint
            } else {
              try {
                currentFingerprint = await fingerprintFile(entry.path)
              } catch (error) {
                kept.push({ path: entry.path, reason: error instanceof Skip ? error.reason : 'unreadable' })
                continue
              }
            }
            if (!sameFingerprint(currentFingerprint, entry.fingerprint)) {
              kept.push({ path: entry.path, reason: 'changed' })
              continue
            }
            await rename(entry.path, entry.trash)
            const after = await fingerprintFile(entry.trash)
            if (!sameFingerprint(after, entry.fingerprint)) {
              await rename(entry.trash, entry.path)
              kept.push({ path: entry.path, reason: 'changed' })
              continue
            }
            moved.push(entry)
          }
          if (moved.length !== planned.length) {
            operation.entries = moved
            await operationsTable.put(operationId, operation)
          }
        } catch (error) {
          const unresolved = []
          for (const entry of [...moved].reverse()) {
            try {
              if (await lstat(entry.trash).then(() => true, () => false)) {
                if (await lstat(entry.path).then(() => true, () => false)) unresolved.push(entry)
                else await rename(entry.trash, entry.path)
              }
            } catch (restoreError) {
              unresolved.push(entry)
              log?.warn?.(`session-file-recycle: restoring ${entry.path} failed: ${String(restoreError)}`)
            }
          }
          if (unresolved.length === 0) await operationsTable.delete(operationId)
          else await operationsTable.put(operationId, {
            ...operation,
            entries: unresolved,
            phase: 'quarantining',
            updatedAt: Date.now(),
          })
          if (error instanceof Failure) throw error
          throw new Failure(
            'quarantine-failed',
            `Could not safely stage the files; nothing was deleted. ${error instanceof Error ? error.message : String(error)}`,
            409,
          )
        }
      }

      let deleted
      try {
        deleted = await ctx.workspaceRegistry.deleteSession(rootId)
      } catch (error) {
        try {
          await rollbackPrepared(manifest, operation)
        } finally {
          rolledBack = true
        }
        throw new Failure(
          'native-delete-failed',
          `Conversation deletion failed; staged files were restored. ${error instanceof Error ? error.message : String(error)}`,
          409,
        )
      }
      committed = true

      let pendingCleanup = []
      if (manifest !== undefined) {
        try {
          await finalizeMovedCopies(manifest)
          manifest.phase = 'stored'
          await writeManifest(manifest)
        } catch (error) {
          log?.warn?.(`session-file-recycle: finalizing recycle item ${manifest.id} needs recovery: ${String(error)}`)
        }
      }
      const remaining = []
      for (const entry of operation.entries) {
        try {
          if (entry.type === 'directory') await rm(entry.trash, { recursive: true, force: true })
          else await unlink(entry.trash)
        } catch (error) {
          if (error?.code !== 'ENOENT') remaining.push(entry)
        }
      }
      pendingCleanup = remaining
      if (remaining.length > 0) {
        await operationsTable.put(operationId, {
          ...operation,
          phase: 'cleanup',
          entries: remaining,
          updatedAt: Date.now(),
        })
      } else {
        await operationsTable.delete(operationId)
      }
      await cleanupLedger(mergeUnique(sessionIds, deleted))
      const storedEntries = manifest?.files.filter(entry => entry.state === 'stored') ?? []
      const recycledFileEntries = storedEntries.filter(entry => entry.type !== 'directory')
      const recycledDirectoryEntries = storedEntries.filter(entry => entry.type === 'directory')
      const deletedFileEntries = operation.entries
        .filter(entry => entry.type !== 'directory' && !remaining.some(pending => pending.path === entry.path))
      const deletedDirectoryEntries = operation.entries
        .filter(entry => entry.type === 'directory' && !remaining.some(pending => pending.path === entry.path))
      const recycledFiles = recycledFileEntries.map(entry => entry.originalPath)
      const recycledDirectories = recycledDirectoryEntries.map(entry => entry.originalPath)
      const deletedFilePaths = deletedFileEntries.map(entry => entry.path)
      const deletedDirectories = deletedDirectoryEntries.map(entry => entry.path)
      return {
        deletedSessionIds: [...deleted],
        deletedFiles: [...recycledFiles, ...deletedFilePaths],
        keptFiles: kept,
        pendingCleanup,
        retryableOperations: remaining.length > 0 ? [operationId] : [],
        itemId: manifest?.id ?? null,
        recycledFiles,
        recycledDirectories,
        deletedFilePaths,
        deletedDirectories,
        conversationChoice,
        fileChoice,
      }
    } catch (error) {
      if (!committed && !rolledBack) await rollbackPrepared(manifest, operation)
      if (error instanceof Failure) throw error
      throw new Failure('delete-failed', error instanceof Error ? error.message : String(error), 409)
    }
  }

  async function executeFileDeletion(rootId) {
    const stopped = await analyze(rootId)
    const sessionIds = stopped.sessionIds
    await stopSessions(sessionIds)
    await releaseLiveAgents(sessionIds)
    const current = await analyze(rootId)
    const eligible = current.eligible
    const kept = [...current.kept]
    if (eligible.length === 0) {
      const deleted = await ctx.workspaceRegistry.deleteSession(rootId)
      await cleanupLedger(mergeUnique(sessionIds, deleted))
      return { deletedSessionIds: [...deleted], deletedFiles: [], keptFiles: kept, pendingCleanup: [] }
    }
    const operationId = randomUUID()
    const entries = eligible.map((file) => {
      const suffix = `.dsh-delete-${operationId.slice(0, 8)}-${path.basename(file.path)}`
      return { path: file.path, trash: path.join(path.dirname(file.path), suffix), fingerprint: file.fingerprint }
    })
    const operation = {
      id: operationId,
      rootSessionId: rootId,
      sessionIds,
      phase: 'quarantining',
      entries,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    await operationsTable.put(operationId, operation)
    const moved = []
    const readdedKept = []
    try {
      for (const entry of entries) {
        let info
        try {
          info = await inspectStored({ root: path.dirname(entry.path), path: entry.path, fingerprint: entry.fingerprint })
        } catch {
          // The real record supplies the root; the fallback below re-inspects
          // using this entry's original root from analyze's current record.
          readdedKept.push({ path: entry.path, reason: 'changed' })
          continue
        }
        if (!sameFingerprint(info.fingerprint, entry.fingerprint)) {
          readdedKept.push({ path: entry.path, reason: 'changed' })
          continue
        }
        const originalExists = await lstat(entry.path).then(() => true, () => false)
        if (!originalExists) {
          readdedKept.push({ path: entry.path, reason: 'changed' })
          continue
        }
        await rename(entry.path, entry.trash)
        const after = await fingerprintFile(entry.trash)
        if (!sameFingerprint(after, entry.fingerprint)) {
          await rename(entry.trash, entry.path)
          readdedKept.push({ path: entry.path, reason: 'changed' })
          continue
        }
        moved.push(entry)
      }
      if (moved.length !== entries.length) {
        // A file that became ineligible after the last stop is preserved, not
        // forced. The operation journal still describes only genuinely moved files.
        await operationsTable.put(operationId, { ...operation, entries: moved, updatedAt: Date.now() })
      }
    } catch (error) {
      const unresolved = []
      for (const entry of moved.reverse()) {
        try {
          if (await lstat(entry.trash).then(() => true, () => false)) {
            if (await lstat(entry.path).then(() => true, () => false)) unresolved.push(entry)
            else await rename(entry.trash, entry.path)
          }
        } catch (restoreError) {
          unresolved.push(entry)
          log?.warn?.(`session-file-recycle: restoring ${entry.path} failed: ${String(restoreError)}`)
        }
      }
      if (unresolved.length === 0) await operationsTable.delete(operationId)
      else await operationsTable.put(operationId, {
        ...operation,
        entries: unresolved,
        phase: 'quarantining',
        updatedAt: Date.now(),
      })
      throw new Failure('quarantine-failed', `Could not safely stage the files; nothing was deleted. ${error instanceof Error ? error.message : String(error)}`, 409)
    }
    let deleted
    try {
      deleted = await ctx.workspaceRegistry.deleteSession(rootId)
    } catch (error) {
      const restored = await restoreOperation({ ...operation, entries: moved })
      if (!restored.ok) {
        throw new Failure('restore-failed', `Conversation deletion failed and some files could not be restored. ${restored.errors.join('; ')}`, 500)
      }
      throw new Failure('native-delete-failed', `Conversation deletion failed; staged files were restored. ${error instanceof Error ? error.message : String(error)}`, 409)
    }
    const committed = { ...operation, entries: moved, phase: 'deleted', updatedAt: Date.now() }
    try {
      await operationsTable.put(operationId, committed)
    } catch (error) {
      log?.warn?.(`session-file-recycle: final journal update failed: ${String(error)}`)
    }
    const purged = await purgeOperation(committed)
    await cleanupLedger(mergeUnique(sessionIds, deleted))
    return {
      deletedSessionIds: [...deleted],
      deletedFiles: moved.filter(entry => !purged.pending.some(pending => pending.trash === entry.trash)).map(entry => entry.path),
      keptFiles: [...kept, ...readdedKept],
      pendingCleanup: purged.pending,
      retryableOperations: purged.ok ? [] : [operationId],
    }
  }

  async function execute(rootId, mode) {
    await queue
    if (mode === 'conversation') {
      const analysis = await analyze(rootId)
      await stopSessions(analysis.sessionIds)
      await releaseLiveAgents(analysis.sessionIds)
      const deleted = await ctx.workspaceRegistry.deleteSession(rootId)
      await cleanupLedger(deleted)
      return { deletedSessionIds: [...deleted], deletedFiles: [], keptFiles: [], pendingCleanup: [], retryableOperations: [] }
    }
    return executeFileDeletion(rootId)
  }

  function jsonResponse(res, status, value) {
    const body = JSON.stringify(value)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    res.end(body)
  }

  async function readJson(req) {
    let size = 0
    const chunks = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > 64 * 1024) throw new Failure('bad-request', 'The request is too large.', 413)
      chunks.push(chunk)
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    } catch {
      throw new Failure('bad-request', 'The request is not valid JSON.', 400)
    }
  }

  async function handle(req, res, peer) {
    if (peer === undefined) {
      jsonResponse(res, 401, { ok: false, code: 'unauthorized', message: 'Authentication is required.' })
      return
    }
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      jsonResponse(res, 405, { ok: false, code: 'method', message: 'POST is required.' })
      return
    }
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    const endpoint = pathname.slice(ROUTE.length + 1)
    try {
      const body = await readJson(req)
      if (endpoint === 'preview') {
        await queue
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
        if (sessionId === '') throw new Failure('bad-request', 'A conversation is required.', 400)
        const preset = normalizePreset(body.preset)
        const options = { compact: body.compact === true }
        if (preset !== null) options.preset = preset
        jsonResponse(res, 200, {
          ok: true,
          plan: await createPlanPayload(sessionId, emptySelection(), options),
        })
        return
      }
      if (endpoint === 'dirs/classify') {
        await queue
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
        if (sessionId === '') throw new Failure('bad-request', 'A conversation is required.', 400)
        const classifications = await saveClassifications(sessionId, body.roots)
        jsonResponse(res, 200, { ok: true, classifications })
        return
      }
      if (endpoint === 'dirs/details') {
        await queue
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
        if (sessionId === '') throw new Failure('bad-request', 'A conversation is required.', 400)
        if (body.ids !== undefined
          && (!Array.isArray(body.ids) || body.ids.length > CLASSIFIED_ROOT_LIMIT
            || body.ids.some(value => typeof value !== 'string'))) {
          throw new Failure('bad-request', 'The directory list is invalid.', 400)
        }
        jsonResponse(res, 200, {
          ok: true,
          directories: await directoryDetailsForSession(sessionId, body.ids),
        })
        return
      }
      if (endpoint === 'files/list') {
        await queue
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
        if (sessionId === '') throw new Failure('bad-request', 'A conversation is required.', 400)
        jsonResponse(res, 200, { ok: true, ...(await conversationFiles(sessionId)) })
        return
      }
      if (endpoint === 'files/category') {
        await queue
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
        if (sessionId === '') throw new Failure('bad-request', 'A conversation is required.', 400)
        if (body.category !== 'intermediate') {
          throw new Failure('bad-request', 'Only the intermediate category is listed on demand.', 400)
        }
        const offset = Number.isInteger(body.offset) && body.offset >= 0 ? body.offset : 0
        const limit = Number.isInteger(body.limit)
          ? Math.min(Math.max(body.limit, 1), 500)
          : 200
        const analysis = await analyze(sessionId)
        const files = analysis.eligible.slice(offset, offset + limit).map(file => ({
          path: file.path,
          size: file.size,
          source: file.source,
          historical: file.source === 'history',
          artifact: file.source === 'artifact',
        }))
        jsonResponse(res, 200, {
          ok: true,
          total: analysis.eligible.length,
          offset,
          limit,
          files,
        })
        return
      }
      if (endpoint === 'selection/set') {
        await queue
        const token = typeof body.token === 'string' ? body.token : ''
        const plan = plans.get(token)
        if (plan === undefined || Date.now() - plan.createdAt > PLAN_TTL_MS) {
          throw new Failure('stale-plan', 'The confirmation has expired. Open Delete conversation again.', 409)
        }
        if (body.selection !== undefined && body.preset !== undefined) {
          throw new Failure('bad-request', 'Choose a file selection preset or an explicit selection, not both.', 400)
        }
        const preset = normalizePreset(body.preset)
        const options = {
          expectedRevision: plan.revision,
          compact: body.compact === true,
        }
        if (preset !== null) options.preset = preset
        const next = await createPlanPayloadFromPlan(
          plan,
          preset === null ? body.selection : emptySelection(),
          options,
        )
        plans.delete(token)
        jsonResponse(res, 200, { ok: true, plan: next })
        return
      }
      if (endpoint === 'files/select') {
        await queue
        const token = typeof body.token === 'string' ? body.token : ''
        const plan = plans.get(token)
        if (plan === undefined || Date.now() - plan.createdAt > PLAN_TTL_MS) {
          throw new Failure('stale-plan', 'The confirmation has expired. Open Delete conversation again.', 409)
        }
        const supplied = Array.isArray(body.ids)
          ? body.ids.map(id => ({ id }))
          : Array.isArray(body.paths) ? body.paths.map(relative => ({ relative })) : undefined
        if (supplied === undefined || supplied.length > 500
          || supplied.some(value => typeof (value.id ?? value.relative) !== 'string')) {
          throw new Failure('bad-request', 'The manual file selection is invalid.', 400)
        }
        let checked = await inspectManualSelections(
          plan.sessionId,
          supplied,
          plan.snapshot?.data.analysis,
        )
        let reuseSnapshot = plan.snapshot !== undefined
        if (checked.rejected.length > 0 && plan.snapshot !== undefined) {
          checked = await inspectManualSelections(plan.sessionId, supplied)
          reuseSnapshot = false
        }
        if (checked.rejected.length > 0) {
          const detail = checked.rejected.slice(0, 3).map(item => `${item.path}: ${item.reason}`).join('; ')
          throw new Failure('selection-invalid', `Some selected files are not available for manual selection. ${detail}`, 409)
        }
        const selection = normalizeSelection(plan.selection ?? emptySelection(), { unlimited: true })
        selection.manualFiles = checked.valid.map(file => file.key)
        const nextOptions = {
          expectedRevision: plan.revision,
          compact: body.compact === true,
          trustedSelection: true,
        }
        const next = reuseSnapshot
          ? await createPlanPayloadFromPlan(plan, selection, nextOptions)
          : await createPlanPayload(plan.sessionId, selection, nextOptions)
        plans.delete(token)
        jsonResponse(res, 200, { ok: true, plan: next })
        return
      }
      if (endpoint === 'execute') {
        if (busy) throw new Failure('busy', 'Another deletion is already in progress.', 409)
        const token = typeof body.token === 'string' ? body.token : ''
        const conversationChoice = body.conversation === 'recycle' || body.conversation === 'delete'
          ? body.conversation
          : body.mode === 'files' || body.mode === 'conversation' ? 'delete' : undefined
        const fileChoice = body.files === 'keep' || body.files === 'recycle' || body.files === 'delete'
          ? body.files
          : body.mode === 'files' ? 'delete' : body.mode === 'conversation' ? 'keep' : undefined
        const plan = plans.get(token)
        if (plan === undefined || Date.now() - plan.createdAt > PLAN_TTL_MS
          || conversationChoice === undefined || fileChoice === undefined) {
          throw new Failure('stale-plan', 'The confirmation has expired. Open Delete conversation again.', 409)
        }
        plans.delete(token)
        busy = true
        try {
          const result = await executeChoice(
            plan.sessionId, conversationChoice, fileChoice, plan,
          )
          jsonResponse(res, 200, { ok: true, ...result })
        } catch (error) {
          if (error instanceof Failure) throw error
          throw new Failure('delete-failed', error instanceof Error ? error.message : String(error), 409)
        } finally {
          busy = false
        }
        return
      }
      if (endpoint === 'retry-cleanup') {
        if (busy) throw new Failure('busy', 'Another deletion is already in progress.', 409)
        const operationId = typeof body.operationId === 'string' ? body.operationId : ''
        busy = true
        try {
          const operation = operationsTable.get(operationId)
          if (operation === undefined) {
            jsonResponse(res, 200, { ok: true, pendingCleanup: [], retryableOperations: [] })
            return
          }
          if (operation.phase !== 'deleted' && operation.phase !== 'cleanup') {
            throw new Failure('stale-plan', 'These files are no longer in final removal.', 409)
          }
          const retried = await purgeOperation(operation)
          jsonResponse(res, 200, {
            ok: true,
            pendingCleanup: retried.pending,
            retryableOperations: retried.ok ? [] : [operationId],
          })
        } finally {
          busy = false
        }
        return
      }
      if (endpoint === 'recycle/list') {
        await queue
        jsonResponse(res, 200, { ok: true, ...(await listRecycleItems()) })
        return
      }
      if (endpoint === 'recycle/settings/save' || endpoint === 'recycle/settings/reset') {
        if (busy) throw new Failure('busy', 'Another deletion is already in progress.', 409)
        busy = true
        try {
          await queue
          const settings = endpoint === 'recycle/settings/save'
            ? await saveRecycleRoot(body.path)
            : await resetRecycleRoot()
          jsonResponse(res, 200, { ok: true, settings })
        } finally { busy = false }
        return
      }
      if (endpoint === 'recycle/empty') {
        if (busy) throw new Failure('busy', 'Another deletion is already in progress.', 409)
        busy = true
        try {
          await emptyRecycleBin()
          jsonResponse(res, 200, { ok: true })
        } finally { busy = false }
        return
      }
      if (endpoint.startsWith('recycle/')) {
        if (busy) throw new Failure('busy', 'Another deletion is already in progress.', 409)
        const itemId = typeof body.itemId === 'string' ? body.itemId : ''
        busy = true
        try {
          await queue
          if (endpoint === 'recycle/restore-conversation') {
            const result = await restoreConversationFromBin(itemId)
            jsonResponse(res, 200, { ok: true, ...result })
          } else if (endpoint === 'recycle/restore-files') {
            const result = await restoreFilesFromBin(itemId)
            jsonResponse(res, 200, { ok: true, ...result })
          } else if (endpoint === 'recycle/delete-conversation') {
            await permanentlyDeleteConversation(itemId)
            jsonResponse(res, 200, { ok: true })
          } else if (endpoint === 'recycle/delete-files') {
            await permanentlyDeleteFiles(itemId)
            jsonResponse(res, 200, { ok: true })
          } else {
            throw new Failure('not-found', 'Unknown session-file-recycle endpoint.', 404)
          }
        } finally { busy = false }
        return
      }
      throw new Failure('not-found', 'Unknown session-file-recycle endpoint.', 404)
    } catch (error) {
      if (error instanceof Failure) jsonResponse(res, error.status, { ok: false, code: error.code, message: error.message })
      else jsonResponse(res, 500, { ok: false, code: 'internal', message: error instanceof Error ? error.message : String(error) })
    }
  }

  await ensureBin()
  await recoverOperations()
  for (const live of ctx.sessions.list()) {
    if (getSession(live.id) === undefined) {
      await putSession({
        id: live.id,
        tracked: !hasConversationHistory(live),
        parentSession: live.header.parentSession ?? null,
        origin: live.header.origin ?? null,
        createdAt: Number(live.header.createdAt),
        forkRefsApplied: true,
      })
    }
  }

  ctx.on('session/created', (session) => {
    void enqueue(() => registerSession(session))
  })
  ctx.on('tools/result', (exec, result) => {
    if (result.isError === true || exec.agent === undefined) return
    const effects = verifiedEffects(exec, result)
    if (effects.length === 0) return
    void enqueue(() => applyEffects(exec.agent.id, effects))
  })
  ctx.effect(() => () => {
    queue = Promise.resolve()
  }, 'session-file-recycle: observer teardown')
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    auth: 'required',
    handler: handle,
  }), 'session-file-recycle: Web route')
}
