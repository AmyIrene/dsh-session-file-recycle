import assert from 'node:assert/strict'
import { mkdir, mkdtemp as makeTempDirectory, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { apply } from '../index.js'

// Windows can hand back an 8.3 short path from mkdtemp while the plugin stores
// canonical paths. Canonicalizing fixtures keeps assertions about stored paths
// platform-independent and matches what users see in DSH.
async function mkdtemp(prefix) {
  return realpath(await makeTempDirectory(prefix))
}

function table() {
  const values = new Map()
  return {
    get: key => values.get(key),
    entries: () => values.entries(),
    put: async (key, value) => { values.set(key, value) },
    delete: async key => values.delete(key),
  }
}

async function harness(workspace, existing = undefined) {
  const handlers = new Map()
  const tables = existing?.tables ?? new Map(['sessions', 'files', 'history', 'operations', 'settings'].map(name => [name, table()]))
  const domain = {
    table: name => tables.get(name),
    close: async () => {},
  }
  const live = new Map()
  const headers = existing?.headers ?? new Map()
  const logs = existing?.logs ?? new Map()
  const titles = existing?.titles ?? new Map()
  const events = new Map()
  const web = {}
  const archived = []
  const pinned = []
  const workspaceEntity = existing?.workspaceEntity ?? {
    id: 'workspace-one',
    title: 'Test workspace',
    sessionIds: [],
    attachSession: async (id) => {
      if (!headers.has(id)) throw new Error('unknown restored session')
      if (!workspaceEntity.sessionIds.includes(id)) workspaceEntity.sessionIds.unshift(id)
    },
  }
  const registry = {
    list: () => [workspaceEntity],
    get: id => id === workspaceEntity.id ? workspaceEntity : undefined,
    archivedSessionIds: archived,
    pinnedSessionIds: pinned,
    pinSession: async (id) => { if (!pinned.includes(id)) pinned.unshift(id) },
    archiveSession: async (id) => { if (!archived.includes(id)) archived.push(id) },
    deleteSession: async (id) => {
      live.delete(id)
      headers.delete(id)
      logs.delete(id)
      workspaceEntity.sessionIds = workspaceEntity.sessionIds.filter(value => value !== id)
      return [id]
    },
  }
  const persistence = {
    list: async () => [...headers.values()].map((header) => {
      const stored = logs.get(header.id)
      const storedEvents = stored?.events ?? []
      const last = storedEvents[storedEvents.length - 1]
      return {
        header,
        revision: `revision-${storedEvents.length}-${last?.seq ?? -1}-${last?.time ?? 0}`,
        eventCount: storedEvents.length,
      }
    }),
    capabilities: () => ({ delete: true }),
  }
  const sessionQuery = {
    readSession: async (id) => {
      const stored = logs.get(id)
      if (stored === undefined) throw new Error(`missing log ${id}`)
      return structuredClone({ session: stored.header, events: stored.events, inheritedEventCount: stored.inheritedEventCount })
    },
    readTitle: async (id) => titles.has(id) ? { title: { title: titles.get(id) } } : undefined,
  }
  const sessionData = {
    create: async (header, options = {}) => {
      logs.set(header.id, { header: structuredClone(header), events: structuredClone(options.seed ?? []), inheritedEventCount: options.inheritedEventCount ?? 0 })
      headers.set(header.id, header)
      return { flush: async () => {}, close: async () => {} }
    },
  }
  const ctx = {
    storageDomain: { open: async () => domain },
    webServer: { register: route => { web.handler = route.handler; return () => {} } },
    sessions: { list: () => [...live.values()], get: id => live.get(id) },
    tools: {},
    workspaceRegistry: registry,
    agents: { get: () => undefined },
    registry: { values: () => [] },
    logger: { warn: () => {}, error: () => {}, info: () => {} },
    effect: (run) => { const cleanup = run(); return cleanup },
    on: (name, listener) => {
      const list = events.get(name) ?? []
      list.push(listener)
      events.set(name, list)
      return () => {}
    },
    parallel: async () => [],
    get: (name) => {
      if (name === 'sessionPersistence') return persistence
      if (name === 'workingDirectory') return { get: session => session.header.cwd }
      if (name === 'sessionQuery') return sessionQuery
      if (name === 'sessionData') return sessionData
      return undefined
    },
  }
  await apply(ctx, { recycleRoot: path.join(workspace, '.recycle-bin') })
  const api = {
    events,
    async create(id) {
      const now = Date.now() + 1_000
      const session = { id, header: { id, cwd: workspace, createdAt: now } }
      live.set(id, session)
      headers.set(id, session.header)
      logs.set(id, { header: session.header, events: [], inheritedEventCount: 0 })
      titles.set(id, `Title ${id}`)
      if (!workspaceEntity.sessionIds.includes(id)) workspaceEntity.sessionIds.unshift(id)
      for (const listener of events.get('session/created') ?? []) listener(session)
      await settle()
    },
    goLive(id) {
      live.set(id, { id, header: headers.get(id) })
    },
    async wrote(id, name, file, operation) {
      for (const listener of events.get('tools/result') ?? []) {
        listener(
          { name, agent: { id }, arguments: {}, host: undefined },
          { isError: false, value: { path: file, operation } },
        )
      }
      await settle()
    },
    workspace: workspaceEntity, archived, pinned, logs, titles, headers, tables,
    async request(endpoint, body) {
      const req = Readable.from([Buffer.from(JSON.stringify(body), 'utf8')])
      req.method = 'POST'
      req.url = `/api/session-file-recycle/${endpoint}`
      const response = { status: 200, headers: {}, body: undefined }
      const res = {
        setHeader: (key, value) => { response.headers[key] = value },
        writeHead: (status, headers) => { response.status = status; Object.assign(response.headers, headers) },
        end: (value) => { response.body = JSON.parse(value) },
      }
      await web.handler(req, res, { id: 'local-test-peer' })
      return response
    },
  }
  api.reuse = { tables, headers, logs, titles, workspaceEntity }
  return api
}

async function settle() {
  await new Promise(resolve => setTimeout(resolve, 80))
}

let legacyCounter = 0

function addLegacySession(h, workspace, id, options = {}) {
  const header = {
    id,
    cwd: workspace,
    // Fixtures are prepared before the simulated session starts. Tests for
    // conversation-created artifacts pass a past createdAt explicitly.
    createdAt: options.createdAt ?? Date.now() + 60_000 + (++legacyCounter),
    isSeeded: options.isSeeded === true,
  }
  if (options.parentSession !== undefined) header.parentSession = options.parentSession
  if (options.origin !== undefined) header.origin = options.origin
  const log = {
    header,
    events: options.events ?? [],
    inheritedEventCount: options.inheritedEventCount ?? 0,
  }
  h.headers.set(id, header)
  h.logs.set(id, log)
  h.titles.set(id, `Title ${id}`)
  if (options.workspace !== false && !h.workspace.sessionIds.includes(id)) h.workspace.sessionIds.unshift(id)
  return log
}

function appendTool(log, {
  callId, name, args, meta = {}, text = 'Success.', isError = false, time = Date.now(),
}) {
  const seq = log.events.length
  log.events.push({
    type: 'tool/call', seq, time: time - 1,
    data: { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) },
  })
  log.events.push({
    type: 'tool/result', seq: seq + 1, time,
    data: {
      turn: 1, step: 1,
      message: {
        role: 'tool',
        source: { kind: 'tool', callId },
        toolCallId: callId,
        content: [{ type: 'text', text }],
        isError,
        id: `result-${callId}`,
      },
      meta,
    },
  })
}

function writeTool(log, workspace, filename, content, options = {}) {
  const callId = options.callId ?? `write-${legacyCounter}-${log.events.length}`
  appendTool(log, {
    callId,
    name: 'write',
    args: { file_path: filename, content },
    meta: { operation: options.operation ?? 'create', path: path.join(workspace, filename) },
    text: options.operation === 'update'
      ? `<path>${path.join(workspace, filename)}</path>\n<type>file</type>\n<content>\nUpdated file\n</content>`
      : `<path>${path.join(workspace, filename)}</path>\n<type>file</type>\n<content>\nCreated file\n</content>`,
    isError: options.isError === true,
    time: options.time,
  })
}

test('preview and both deletion modes follow ownership and preserve protected files', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-host-'))
  try {
    const existing = path.join(workspace, 'existing.txt')
    const kept = path.join(workspace, 'conversation-only.txt')
    const generated = path.join(workspace, 'generated.txt')
    const changed = path.join(workspace, 'changed.txt')
    await writeFile(existing, 'existing', 'utf8')
    const h = await harness(workspace)

    await h.create('s-one')
    await writeFile(kept, 'conversation only', 'utf8')
    await h.wrote('s-one', 'write', kept, 'create')
    const previewOne = await h.request('preview', { sessionId: 's-one' })
    assert.equal(previewOne.status, 200)
    assert.equal(previewOne.body.plan.eligible.length, 1)
    const conversation = await h.request('execute', { token: previewOne.body.plan.token, mode: 'conversation' })
    assert.equal(conversation.status, 200)
    assert.equal(conversation.body.deletedFiles.length, 0)
    assert.equal(await readFile(kept, 'utf8'), 'conversation only')
    assert.equal(await readFile(existing, 'utf8'), 'existing')
    assert.equal(h.events.has('unused'), false)

    await h.create('s-two')
    await writeFile(generated, 'generated', 'utf8')
    await h.wrote('s-two', 'write', generated, 'create')
    const previewTwo = await h.request('preview', { sessionId: 's-two' })
    assert.equal(previewTwo.body.plan.eligible.length, 1)
    const withFiles = await h.request('execute', { token: previewTwo.body.plan.token, mode: 'files' })
    assert.equal(withFiles.status, 200)
    assert.deepEqual(withFiles.body.deletedFiles, [generated])
    await assert.rejects(() => readFile(generated, 'utf8'), error => error.code === 'ENOENT')
    assert.equal(await readFile(existing, 'utf8'), 'existing')

    await h.create('s-three')
    await writeFile(changed, 'generated then edited', 'utf8')
    await h.wrote('s-three', 'write', changed, 'create')
    await writeFile(changed, 'edited outside a tracked session', 'utf8')
    const previewThree = await h.request('preview', { sessionId: 's-three' })
    assert.equal(previewThree.body.plan.eligible.length, 0)
    assert.deepEqual(previewThree.body.plan.kept.map(file => file.reason), ['changed'])
    const changedResult = await h.request('execute', { token: previewThree.body.plan.token, mode: 'conversation' })
    assert.equal(changedResult.status, 200)
    assert.equal(await readFile(changed, 'utf8'), 'edited outside a tracked session')
    assert.equal(await readFile(kept, 'utf8'), 'conversation only')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('conversation and generated files can round-trip through the recycle bin', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-bin-'))
  try {
    const generated = path.join(workspace, 'round-trip.txt')
    const another = path.join(workspace, 'after-restore.txt')
    const h = await harness(workspace)
    await h.create('r-one')
    h.logs.get('r-one').events.push({ type: 'user/message', seq: 0, time: 1, data: { role: 'user', content: [{ type: 'text', text: 'hello' }] } })
    await writeFile(generated, 'generated content', 'utf8')
    await h.wrote('r-one', 'write', generated, 'create')

    const preview = await h.request('preview', { sessionId: 'r-one' })
    assert.equal(preview.body.plan.recycle.available, true)
    assert.equal(preview.body.plan.eligible.length, 1)
    const deleted = await h.request('execute', {
      token: preview.body.plan.token, conversation: 'recycle', files: 'recycle',
    })
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body))
    assert.ok(deleted.body.itemId)
    await assert.rejects(() => readFile(generated, 'utf8'), error => error.code === 'ENOENT')
    assert.equal(h.headers.has('r-one'), false)

    const listed = await h.request('recycle/list', {})
    assert.equal(listed.body.available, true)
    assert.equal(listed.body.items.length, 1)
    assert.equal(listed.body.items[0].conversationAvailable, true)
    assert.equal(listed.body.items[0].filesAvailable, true)

    const restoredConversation = await h.request('recycle/restore-conversation', { itemId: deleted.body.itemId })
    assert.equal(restoredConversation.status, 200)
    assert.equal(h.headers.has('r-one'), true)
    assert.equal(h.workspace.sessionIds.includes('r-one'), true)
    assert.deepEqual(h.logs.get('r-one').events.map(event => event.type), ['user/message'])

    const restoredFiles = await h.request('recycle/restore-files', { itemId: deleted.body.itemId })
    assert.equal(restoredFiles.status, 200)
    assert.deepEqual(restoredFiles.body.restored, [generated])
    assert.equal(await readFile(generated, 'utf8'), 'generated content')
    const after = await h.request('recycle/list', {})
    assert.equal(after.body.items.length, 0)

    h.goLive('r-one')
    await writeFile(another, 'new work', 'utf8')
    await h.wrote('r-one', 'write', another, 'create')
    const next = await h.request('preview', { sessionId: 'r-one' })
    assert.deepEqual(next.body.plan.eligible.map(file => file.path).sort(), [another, generated].sort())
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('files can be recycled even when the conversation is deleted permanently', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-bin-files-'))
  try {
    const generated = path.join(workspace, 'orphan.txt')
    const h = await harness(workspace)
    await h.create('r-two')
    await writeFile(generated, 'orphan file', 'utf8')
    await h.wrote('r-two', 'write', generated, 'create')
    const preview = await h.request('preview', { sessionId: 'r-two' })
    const deleted = await h.request('execute', {
      token: preview.body.plan.token, conversation: 'delete', files: 'recycle',
    })
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body))
    assert.equal(h.headers.has('r-two'), false)
    const listed = await h.request('recycle/list', {})
    assert.equal(listed.body.items.length, 1)
    assert.equal(listed.body.items[0].conversationAvailable, false)
    assert.equal(listed.body.items[0].filesAvailable, true)
    const restored = await h.request('recycle/restore-files', { itemId: deleted.body.itemId })
    assert.equal(restored.body.restored.length, 1)
    assert.equal(await readFile(generated, 'utf8'), 'orphan file')
    const after = await h.request('recycle/list', {})
    assert.equal(after.body.items.length, 0)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('recycle-bin parts can be removed independently and the bin can be emptied', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-bin-cleanup-'))
  try {
    const h = await harness(workspace)
    const first = path.join(workspace, 'first.bin')
    const second = path.join(workspace, 'second.bin')
    await h.create('r-three')
    await writeFile(first, 'first', 'utf8')
    await writeFile(second, 'second', 'utf8')
    await h.wrote('r-three', 'write', first, 'create')
    await h.wrote('r-three', 'write', second, 'create')
    const preview = await h.request('preview', { sessionId: 'r-three' })
    const item = await h.request('execute', {
      token: preview.body.plan.token, conversation: 'recycle', files: 'recycle',
    })
    const itemId = item.body.itemId
    await h.request('recycle/delete-conversation', { itemId })
    let listed = await h.request('recycle/list', {})
    assert.equal(listed.body.items[0].conversationAvailable, false)
    assert.equal(listed.body.items[0].filesAvailable, true)
    await h.request('recycle/restore-files', { itemId })
    assert.equal(await readFile(first, 'utf8'), 'first')
    assert.equal(await readFile(second, 'utf8'), 'second')
    listed = await h.request('recycle/list', {})
    assert.equal(listed.body.items.length, 0)

    await h.create('r-four')
    await writeFile(first, 'removed from bin', 'utf8')
    await h.wrote('r-four', 'write', first, 'create')
    const next = await h.request('preview', { sessionId: 'r-four' })
    const secondItem = await h.request('execute', {
      token: next.body.plan.token, conversation: 'delete', files: 'recycle',
    })
    await h.request('recycle/delete-files', { itemId: secondItem.body.itemId })
    assert.equal((await h.request('recycle/list', {})).body.items.length, 0)
    await assert.rejects(() => readFile(first, 'utf8'), error => error.code === 'ENOENT')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('an older untracked conversation can manually recycle a pre-existing workspace file', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-manual-'))
  try {
    const oldFile = path.join(workspace, 'written-before-tracking.txt')
    await writeFile(oldFile, 'old content', 'utf8')
    await writeFile(path.join(workspace, 'unrelated.txt'), 'not in this conversation', 'utf8')
    const h = await harness(workspace)
    await h.create('old-one')
    h.logs.get('old-one').events.push({
      type: 'tool/call', seq: 0, time: 1,
      data: { turn: 1, step: 1, callId: 'old-call', name: 'write', arguments: JSON.stringify({ file_path: 'written-before-tracking.txt', content: 'old content' }) },
    })
    for (const [key, record] of [...h.tables.get('sessions').entries()]) {
      if (record.id === 'old-one') await h.tables.get('sessions').put(key, { ...record, tracked: false })
    }
    const preview = await h.request('preview', { sessionId: 'old-one' })
    assert.equal(preview.body.plan.eligible.length, 0)
    assert.deepEqual(preview.body.plan.manualFiles, [])
    assert.equal(preview.body.plan.tracking.reason, 'no-auto-files')
    assert.equal(preview.body.plan.canDeleteFiles, false)

    const listed = await h.request('files/list', { sessionId: 'old-one', relative: '' })
    assert.equal(listed.status, 200, JSON.stringify(listed.body))
    assert.ok(listed.body.entries.some(entry => entry.name === 'written-before-tracking.txt'))
    assert.equal(listed.body.entries.some(entry => entry.name === 'unrelated.txt'), false)

    const selected = await h.request('files/select', {
      token: preview.body.plan.token, paths: ['written-before-tracking.txt'],
    })
    assert.equal(selected.status, 200, JSON.stringify(selected.body))
    assert.equal(selected.body.plan.manualFiles.length, 1)
    assert.equal(selected.body.plan.manualFiles[0].manual, true)
    assert.equal(selected.body.plan.selectedCounts.manualFiles, 1)
    assert.equal(selected.body.plan.selectedCounts.intermediateFiles, 0)
    assert.equal(selected.body.plan.selectedCounts.deliveredFiles, 0)
    assert.equal(selected.body.plan.selectedCounts.deliveredDirs, 0)
    assert.equal(selected.body.plan.selectedCounts.dependencyDirs, 0)
    const item = await h.request('execute', {
      token: selected.body.plan.token, conversation: 'recycle', files: 'recycle',
    })
    assert.equal(item.status, 200, JSON.stringify(item.body))
    await assert.rejects(() => readFile(oldFile, 'utf8'), error => error.code === 'ENOENT')
    const restored = await h.request('recycle/restore-files', { itemId: item.body.itemId })
    assert.equal(restored.status, 200, JSON.stringify(restored.body))
    assert.equal(await readFile(oldFile, 'utf8'), 'old content')
    const after = await h.request('recycle/list', {})
    assert.equal(after.body.items.length, 1)
    assert.equal(after.body.items[0].filesAvailable, false)
    assert.equal(after.body.items[0].conversationAvailable, true)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a new conversation with zero automatic candidates can manually delete a file', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-manual-new-'))
  try {
    const existing = path.join(workspace, 'existing.txt')
    await writeFile(existing, 'existing content', 'utf8')
    const h = await harness(workspace)
    await h.create('new-one')
    h.logs.get('new-one').events.push({
      type: 'tool/call', seq: 0, time: 1,
      data: { turn: 1, step: 1, callId: 'new-call', name: 'edit', arguments: JSON.stringify({ file_path: 'existing.txt', old_string: 'old', new_string: 'new' }) },
    })
    const preview = await h.request('preview', { sessionId: 'new-one' })
    assert.equal(preview.body.plan.eligible.length, 0)
    assert.equal(preview.body.plan.tracking.reason, 'no-auto-files')
    const selected = await h.request('files/select', { token: preview.body.plan.token, paths: ['existing.txt'] })
    assert.equal(selected.status, 200, JSON.stringify(selected.body))
    const deleted = await h.request('execute', {
      token: selected.body.plan.token, conversation: 'delete', files: 'delete',
    })
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body))
    assert.equal(deleted.body.deletedFilePaths.length, 1)
    await assert.rejects(() => readFile(existing, 'utf8'), error => error.code === 'ENOENT')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('manual selection cannot escape the workspace or include symlinks', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-manual-path-'))
  const outside = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-outside-'))
  try {
    const outsideFile = path.join(outside, 'outside.txt')
    await writeFile(outsideFile, 'outside', 'utf8')
    const h = await harness(workspace)
    await h.create('new-two')
    h.logs.get('new-two').events.push({
      type: 'tool/call', seq: 0, time: 1,
      data: { turn: 1, step: 1, callId: 'escape-call', name: 'write', arguments: JSON.stringify({ file_path: '../outside.txt', content: 'x' }) },
    })
    const preview = await h.request('preview', { sessionId: 'new-two' })
    const escaped = await h.request('files/select', {
      token: preview.body.plan.token, paths: ['../outside.txt'],
    })
    assert.equal(escaped.status, 409)
    assert.equal(escaped.body.ok, false)
  } finally {
    await rm(workspace, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('history rebuilds write-created files idempotently, across reloads, and keeps later live tracking', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-history-write-'))
  try {
    const historical = path.join(workspace, 'historical.txt')
    const later = path.join(workspace, 'later.txt')
    const live = path.join(workspace, 'live.txt')
    await writeFile(historical, 'created in an old conversation', 'utf8')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'legacy-write')
    writeTool(log, workspace, 'historical.txt', 'created in an old conversation')

    const first = await h.request('preview', { sessionId: 'legacy-write' })
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.deepEqual(first.body.plan.eligible.map(file => file.path), [historical])
    assert.equal(first.body.plan.eligible[0].source, 'history')
    assert.equal(first.body.plan.eligible[0].historical, true)
    assert.equal(first.body.plan.tracking.reason, 'available')
    const picker = await h.request('files/list', { sessionId: 'legacy-write' })
    assert.equal(picker.body.entries.some(entry => entry.name === 'historical.txt'), false)

    const again = await h.request('preview', { sessionId: 'legacy-write' })
    assert.deepEqual(again.body.plan.eligible.map(file => file.path), [historical])
    assert.equal([...h.tables.get('files').entries()].length, 1)
    assert.equal([...h.tables.get('history').entries()].length, 1)

    const reloaded = await harness(workspace, h.reuse)
    const afterReload = await reloaded.request('preview', { sessionId: 'legacy-write' })
    assert.deepEqual(afterReload.body.plan.eligible.map(file => file.path), [historical])
    assert.equal(afterReload.body.plan.eligible[0].source, 'history')
    assert.equal([...reloaded.tables.get('files').entries()].length, 1)

    await writeFile(later, 'created after the checkpoint', 'utf8')
    writeTool(log, workspace, 'later.txt', 'created after the checkpoint')
    const incremental = await reloaded.request('preview', { sessionId: 'legacy-write' })
    assert.deepEqual(incremental.body.plan.eligible.map(file => file.path).sort(), [historical, later].sort())
    assert.equal(incremental.body.plan.eligible.every(file => file.source === 'history'), true)

    reloaded.goLive('legacy-write')
    await writeFile(live, 'tracked after the rebuild', 'utf8')
    await reloaded.wrote('legacy-write', 'write', live, 'create')
    const next = await reloaded.request('preview', { sessionId: 'legacy-write' })
    assert.deepEqual(next.body.plan.eligible.map(file => file.path).sort(), [historical, later, live].sort())
    assert.equal(next.body.plan.eligible.find(file => file.path === live).source, 'live')
    const session = [...reloaded.tables.get('sessions').entries()]
      .map(([, record]) => record).find(record => record.id === 'legacy-write')
    assert.equal(session.tracked, true)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('historical edit-only, failed, skipped, externally changed, and shell-touched files stay non-automatic', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-history-risks-'))
  try {
    await writeFile(path.join(workspace, 'edit-only.txt'), 'new value', 'utf8')
    await writeFile(path.join(workspace, 'downgraded.txt'), 'changed by an opaque editor', 'utf8')
    await writeFile(path.join(workspace, 'failed.txt'), 'failed write content', 'utf8')
    await writeFile(path.join(workspace, 'skipped.txt'), 'skipped patch content', 'utf8')
    await writeFile(path.join(workspace, 'changed.txt'), 'changed outside the conversation', 'utf8')
    await writeFile(path.join(workspace, 'from-shell.txt'), 'made by shell', 'utf8')
    await writeFile(path.join(workspace, 'shell-edit.txt'), 'edited by shell', 'utf8')
    await writeFile(path.join(workspace, 'unrelated.txt'), 'never mentioned by the conversation', 'utf8')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'legacy-risks')
    appendTool(log, {
      callId: 'edit-existing', name: 'edit',
      args: { file_path: 'edit-only.txt', old_string: 'old value', new_string: 'new value' },
      meta: { path: path.join(workspace, 'edit-only.txt') }, text: 'The file has been updated successfully.',
    })
    writeTool(log, workspace, 'downgraded.txt', 'created before an opaque editor')
    appendTool(log, {
      callId: 'opaque-edit', name: 'str_replace_editor',
      args: { command: 'str_replace', path: 'downgraded.txt', old_str: 'base', new_str: 'changed' },
      meta: { path: path.join(workspace, 'downgraded.txt') }, text: 'OK',
    })
    writeTool(log, workspace, 'failed.txt', 'failed write content', { isError: true })
    appendTool(log, {
      callId: 'skipped-patch', name: 'apply_patch',
      args: { input: '*** Begin Patch\n*** Add File: skipped.txt\n+skipped patch content\n*** End Patch' },
      meta: { stopped: true }, text: 'Patch stopped after 0 of 1 operations.',
    })
    writeTool(log, workspace, 'changed.txt', 'expected content')
    writeTool(log, workspace, 'shell-edit.txt', 'before shell')
    appendTool(log, {
      callId: 'shell-create', name: 'bash',
      args: { command: "Set-Content -LiteralPath 'from-shell.txt' -Value 'made by shell'" }, text: 'ok',
    })
    appendTool(log, {
      callId: 'shell-edit', name: 'bash',
      args: { command: "Set-Content -LiteralPath 'shell-edit.txt' -Value 'edited by shell'" }, text: 'ok',
    })

    const preview = await h.request('preview', { sessionId: 'legacy-risks' })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    assert.deepEqual(preview.body.plan.eligible, [])
    assert.equal(preview.body.plan.tracking.reason, 'no-auto-files')
    assert.ok(preview.body.plan.kept.some(file => file.path.endsWith('changed.txt') && file.reason === 'changed'))
    const listed = await h.request('files/list', { sessionId: 'legacy-risks' })
    assert.equal(listed.status, 200, JSON.stringify(listed.body))
    const names = new Set(listed.body.entries.map(entry => entry.name))
    for (const name of ['edit-only.txt', 'downgraded.txt', 'failed.txt', 'skipped.txt', 'changed.txt', 'shell-edit.txt']) {
      assert.equal(names.has(name), true, `${name} should remain available for an explicit manual choice`)
    }
    assert.equal(names.has('from-shell.txt'), true)
    assert.equal(names.has('unrelated.txt'), false)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a successful edit discovered after a checkpoint downgrades a previously rebuilt automatic file', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-history-edit-'))
  try {
    const file = path.join(workspace, 'created-then-edited.txt')
    await writeFile(file, 'hello', 'utf8')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'legacy-edit')
    writeTool(log, workspace, 'created-then-edited.txt', 'hello')
    const first = await h.request('preview', { sessionId: 'legacy-edit' })
    assert.deepEqual(first.body.plan.eligible.map(entry => entry.path), [file])

    await writeFile(file, 'hello world', 'utf8')
    appendTool(log, {
      callId: 'later-edit', name: 'edit',
      args: { file_path: 'created-then-edited.txt', old_string: 'hello', new_string: 'hello world' },
      meta: { path: file }, text: 'The file has been updated successfully.',
    })
    const after = await h.request('preview', { sessionId: 'legacy-edit' })
    assert.deepEqual(after.body.plan.eligible, [])
    assert.equal(after.body.plan.tracking.reason, 'no-auto-files')
    const listed = await h.request('files/list', { sessionId: 'legacy-edit' })
    assert.equal(listed.body.entries.some(entry => entry.relative === 'created-then-edited.txt'), true)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('history automatic candidates are blocked by surviving writers and fork references', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-history-shared-'))
  try {
    const forkedFile = path.join(workspace, 'forked.txt')
    await writeFile(forkedFile, 'parent content', 'utf8')
    const h = await harness(workspace)
    const parent = addLegacySession(h, workspace, 'legacy-parent')
    writeTool(parent, workspace, 'forked.txt', 'parent content')
    addLegacySession(h, workspace, 'legacy-fork', {
      isSeeded: true, events: structuredClone(parent.events), inheritedEventCount: parent.events.length,
      workspace: false,
    })
    const blockedByFork = await h.request('preview', { sessionId: 'legacy-parent' })
    assert.deepEqual(blockedByFork.body.plan.eligible, [])

    const writerFile = path.join(workspace, 'written-twice.txt')
    await writeFile(writerFile, 'third content', 'utf8')
    const owner = addLegacySession(h, workspace, 'legacy-owner')
    writeTool(owner, workspace, 'written-twice.txt', 'first content', { time: 100 })
    const other = addLegacySession(h, workspace, 'legacy-other-writer')
    writeTool(other, workspace, 'written-twice.txt', 'second content', { time: 200, operation: 'update' })
    writeTool(owner, workspace, 'written-twice.txt', 'third content', { time: 300, operation: 'update' })
    const blockedByWriter = await h.request('preview', { sessionId: 'legacy-owner' })
    assert.deepEqual(blockedByWriter.body.plan.eligible, [])

    const sideFile = path.join(workspace, 'side-inherited.txt')
    await writeFile(sideFile, 'side parent content', 'utf8')
    const sideParent = addLegacySession(h, workspace, 'legacy-side-parent')
    writeTool(sideParent, workspace, 'side-inherited.txt', 'side parent content')
    addLegacySession(h, workspace, 'legacy-side-child', {
      parentSession: 'legacy-side-parent', origin: 'side', isSeeded: true,
      events: structuredClone(sideParent.events), inheritedEventCount: sideParent.events.length,
      workspace: false,
    })
    const relatedDeletedTogether = await h.request('preview', { sessionId: 'legacy-side-parent' })
    assert.deepEqual(relatedDeletedTogether.body.plan.eligible.map(entry => entry.path), [sideFile])
    assert.equal(relatedDeletedTogether.body.plan.sessionIds.includes('legacy-side-child'), true)

    const subagentFile = path.join(workspace, 'subagent-written.txt')
    await writeFile(subagentFile, 'written by the included subagent', 'utf8')
    const subagentParent = addLegacySession(h, workspace, 'legacy-subagent-parent')
    writeTool(subagentParent, workspace, 'subagent-written.txt', 'created by parent', { time: 400 })
    const subagent = addLegacySession(h, workspace, 'legacy-subagent-child', {
      parentSession: 'legacy-subagent-parent', origin: 'subagent', isSeeded: true,
      events: structuredClone(subagentParent.events), inheritedEventCount: subagentParent.events.length,
      workspace: false,
    })
    writeTool(subagent, workspace, 'subagent-written.txt', 'written by the included subagent', {
      time: 500, operation: 'update',
    })
    const subagentIncluded = await h.request('preview', { sessionId: 'legacy-subagent-parent' })
    assert.deepEqual(subagentIncluded.body.plan.eligible.map(entry => entry.path), [subagentFile])
    assert.equal(subagentIncluded.body.plan.sessionIds.includes('legacy-subagent-child'), true)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a historical automatic file keeps its provenance through the recycle bin and rejoin', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-history-roundtrip-'))
  try {
    const file = path.join(workspace, 'roundtrip-history.txt')
    await writeFile(file, 'historical round trip', 'utf8')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'legacy-roundtrip')
    writeTool(log, workspace, 'roundtrip-history.txt', 'historical round trip')
    const preview = await h.request('preview', { sessionId: 'legacy-roundtrip' })
    const item = await h.request('execute', {
      token: preview.body.plan.token, conversation: 'recycle', files: 'recycle',
    })
    assert.equal(item.status, 200, JSON.stringify(item.body))
    const listed = await h.request('recycle/list', {})
    assert.equal(listed.body.items[0].files[0].provenance, 'history')
    const restoredConversation = await h.request('recycle/restore-conversation', { itemId: item.body.itemId })
    assert.equal(restoredConversation.status, 200, JSON.stringify(restoredConversation.body))
    const restoredFiles = await h.request('recycle/restore-files', { itemId: item.body.itemId })
    assert.equal(restoredFiles.status, 200, JSON.stringify(restoredFiles.body))
    assert.equal(await readFile(file, 'utf8'), 'historical round trip')
    const restoredSession = [...h.tables.get('sessions').entries()]
      .map(([, record]) => record).find(record => record.id === 'legacy-roundtrip')
    assert.equal(restoredSession.tracked, true)
    const restoredRecord = [...h.tables.get('files').entries()]
      .map(([, record]) => record).find(record => record.path === file)
    assert.equal(restoredRecord.source, 'history')

    h.goLive('legacy-roundtrip')
    const nextFile = path.join(workspace, 'after-rejoin.txt')
    await writeFile(nextFile, 'new after restore', 'utf8')
    await h.wrote('legacy-roundtrip', 'write', nextFile, 'create')
    const next = await h.request('preview', { sessionId: 'legacy-roundtrip' })
    assert.deepEqual(next.body.plan.eligible.map(entry => entry.path).sort(), [file, nextFile].sort())
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('historical apply_patch additions, complete updates, moves, and deletions replay into automatic candidates', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-history-patch-'))
  try {
    const patched = path.join(workspace, 'patch-added.txt')
    const moved = path.join(workspace, 'moved.txt')
    const gone = path.join(workspace, 'gone.txt')
    const source = path.join(workspace, 'move-source.txt')
    await writeFile(patched, 'two\n', 'utf8')
    await writeFile(moved, 'move me\n', 'utf8')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'legacy-patch')
    const success = 'Success. Updated the following files:'
    appendTool(log, {
      callId: 'patch-add', name: 'apply_patch',
      args: { input: '*** Begin Patch\n*** Add File: patch-added.txt\n+one\n*** End Patch' },
      meta: { stopped: false }, text: success,
    })
    appendTool(log, {
      callId: 'patch-update', name: 'apply_patch',
      args: { input: '*** Begin Patch\n*** Update File: patch-added.txt\n@@\n-one\n+two\n*** End Patch' },
      meta: { stopped: false }, text: success,
    })
    appendTool(log, {
      callId: 'patch-move-add', name: 'apply_patch',
      args: { input: '*** Begin Patch\n*** Add File: move-source.txt\n+move me\n*** End Patch' },
      meta: { stopped: false }, text: success,
    })
    appendTool(log, {
      callId: 'patch-move', name: 'apply_patch',
      args: { input: '*** Begin Patch\n*** Update File: move-source.txt\n*** Move to: moved.txt\n@@\n move me\n*** End Patch' },
      meta: { stopped: false }, text: success,
    })
    appendTool(log, {
      callId: 'patch-add-gone', name: 'apply_patch',
      args: { input: '*** Begin Patch\n*** Add File: gone.txt\n+gone\n*** End Patch' },
      meta: { stopped: false }, text: success,
    })
    appendTool(log, {
      callId: 'patch-delete', name: 'apply_patch',
      args: { input: '*** Begin Patch\n*** Delete File: gone.txt\n*** End Patch' },
      meta: { stopped: false }, text: success,
    })

    const preview = await h.request('preview', { sessionId: 'legacy-patch' })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    assert.deepEqual(preview.body.plan.eligible.map(entry => entry.path).sort(), [moved, patched].sort())
    assert.equal(preview.body.plan.eligible.every(entry => entry.source === 'history'), true)
    assert.equal(await readFile(patched, 'utf8'), 'two\n')
    assert.equal(await readFile(moved, 'utf8'), 'move me\n')
    await assert.rejects(() => readFile(gone, 'utf8'), error => error.code === 'ENOENT')
    await assert.rejects(() => readFile(source, 'utf8'), error => error.code === 'ENOENT')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a historical automatic candidate changed after preview is kept and reported unchanged', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-history-late-change-'))
  try {
    const file = path.join(workspace, 'changed-after-preview.txt')
    await writeFile(file, 'from the old conversation', 'utf8')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'legacy-late-change')
    writeTool(log, workspace, 'changed-after-preview.txt', 'from the old conversation')
    const preview = await h.request('preview', { sessionId: 'legacy-late-change' })
    assert.deepEqual(preview.body.plan.eligible.map(entry => entry.path), [file])
    await writeFile(file, 'new content written by another program', 'utf8')
    const result = await h.request('execute', {
      token: preview.body.plan.token, conversation: 'delete', files: 'delete',
    })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.deepEqual(result.body.deletedFiles, [])
    assert.ok(result.body.keptFiles.some(entry => entry.path === file && entry.reason === 'changed'))
    assert.equal(await readFile(file, 'utf8'), 'new content written by another program')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a conversation-created PNG preview becomes an automatic artifact without text content reconstruction', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-artifact-png-'))
  try {
    const preview = path.join(workspace, 'preview.png')
    await writeFile(preview, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]))
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'legacy-png', { createdAt: Date.now() - 60_000 })
    appendTool(log, {
      callId: 'render-png', name: 'pwsh',
      args: { command: "Set-Content -LiteralPath 'preview.png' -Value 'rendered image'" },
      text: 'preview.png written', time: Date.now() + 1_500,
    })
    appendTool(log, {
      callId: 'show-png', name: 'read_image', args: { file_path: 'preview.png' }, meta: { path: preview },
      text: `<path>${preview}</path>\n<type>image</type>\n<content>\nimage/png image\n</content>`,
      time: Date.now() + 2_000,
    })
    const previewPlan = await h.request('preview', { sessionId: 'legacy-png' })
    assert.deepEqual(previewPlan.body.plan.eligible.map(file => file.path), [preview])
    assert.equal(previewPlan.body.plan.eligible[0].source, 'artifact')
    assert.equal(previewPlan.body.plan.eligible[0].artifact, true)
    const picker = await h.request('files/list', { sessionId: 'legacy-png' })
    assert.equal(picker.body.entries.some(entry => entry.name === 'preview.png'), false)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a conversation-created preview outside the workspace is automatic and a pre-existing external file is only manual', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-artifact-outside-'))
  const outside = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-preview-temp-'))
  try {
    const generated = path.join(outside, 'render.png')
    const sibling = path.join(outside, 'render-sibling.png')
    const existing = path.join(outside, 'reference.png')
    await writeFile(generated, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]), 'binary')
    await writeFile(sibling, Buffer.from([0x89, 0x50, 0x4e, 0x47, 3, 4]), 'binary')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'legacy-outside', { createdAt: Date.now() - 60_000 })
    appendTool(log, {
      callId: 'render-outside', name: 'pwsh',
      args: { command: `Set-Content -LiteralPath '${generated}' -Value render` }, text: 'written',
      time: Date.now() + 1_500,
    })
    appendTool(log, {
      callId: 'read-outside', name: 'read_image', args: { file_path: generated },
      text: `<path>${generated}</path>`, time: Date.now() + 1_800,
    })
    const preview = await h.request('preview', { sessionId: 'legacy-outside' })
    assert.deepEqual(preview.body.plan.eligible.map(file => file.path).sort(), [generated, sibling].sort())
    assert.equal(preview.body.plan.eligible[0].source, 'artifact')
    await writeFile(existing, Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8]), 'binary')

    const oldLog = addLegacySession(h, workspace, 'legacy-external-manual')
    const oldPreview = await h.request('preview', { sessionId: 'legacy-external-manual' })
    assert.deepEqual(oldPreview.body.plan.eligible, [])
    appendTool(oldLog, {
      callId: 'read-existing-outside', name: 'read_image', args: { file_path: existing },
      text: `<path>${existing}</path>`,
    })
    const catalog = await h.request('files/list', { sessionId: 'legacy-external-manual' })
    const entry = catalog.body.entries.find(item => item.name === 'reference.png')
    assert.ok(entry?.id)
    const selected = await h.request('files/select', {
      token: oldPreview.body.plan.token, ids: [entry.id],
    })
    assert.equal(selected.status, 200, JSON.stringify(selected.body))
    assert.deepEqual(selected.body.plan.manualFiles.map(file => file.path), [existing])
    const deleted = await h.request('execute', {
      token: selected.body.plan.token, conversation: 'delete', files: 'delete',
    })
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body))
    await assert.rejects(() => readFile(existing, 'utf8'), error => error.code === 'ENOENT')
  } finally {
    await rm(workspace, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('a workspace file created during a successful script window is discovered even when the log never names it', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-artifact-inventory-'))
  try {
    const generated = path.join(workspace, 'unnamed-generated.png')
    await writeFile(generated, Buffer.from([0x89, 0x50, 0x4e, 0x47, 5, 6, 7]), 'binary')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'legacy-inventory', { createdAt: Date.now() - 60_000 })
    appendTool(log, {
      callId: 'script-render', name: 'pwsh', args: { command: 'node render-batch.mjs' },
      text: 'batch rendered', time: Date.now() + 1_500,
    })
    const preview = await h.request('preview', { sessionId: 'legacy-inventory' })
    assert.deepEqual(preview.body.plan.eligible.map(file => file.path), [generated])
    assert.equal(preview.body.plan.eligible[0].source, 'artifact')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a conversation artifact changed after preview is kept instead of refreshing its fingerprint', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-artifact-late-change-'))
  try {
    const file = path.join(workspace, 'late-change.png')
    await writeFile(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), 'binary')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'legacy-artifact-change', { createdAt: Date.now() - 60_000 })
    appendTool(log, {
      callId: 'render-late', name: 'pwsh', args: { command: "Set-Content -LiteralPath 'late-change.png' -Value render" },
      text: 'written', time: Date.now() + 1_500,
    })
    appendTool(log, {
      callId: 'show-late', name: 'read_image', args: { file_path: 'late-change.png' }, text: `<path>${file}</path>`,
      time: Date.now() + 1_800,
    })
    const first = await h.request('preview', { sessionId: 'legacy-artifact-change' })
    assert.deepEqual(first.body.plan.eligible.map(item => item.path), [file])
    await writeFile(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9]), 'binary')
    const after = await h.request('preview', { sessionId: 'legacy-artifact-change' })
    assert.deepEqual(after.body.plan.eligible, [])
    assert.ok(after.body.plan.kept.some(item => item.path === file && item.reason === 'changed'))
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a conversation artifact inherited by a surviving fork is visible but not automatic', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-artifact-shared-'))
  try {
    const file = path.join(workspace, 'shared-preview.png')
    await writeFile(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]), 'binary')
    const h = await harness(workspace)
    const parent = addLegacySession(h, workspace, 'legacy-artifact-parent', { createdAt: Date.now() - 60_000 })
    appendTool(parent, {
      callId: 'render-shared', name: 'pwsh', args: { command: "Set-Content -LiteralPath 'shared-preview.png' -Value render" },
      text: 'written', time: Date.now() + 1_500,
    })
    appendTool(parent, {
      callId: 'show-shared', name: 'read_image', args: { file_path: 'shared-preview.png' }, text: `<path>${file}</path>`,
      time: Date.now() + 1_700,
    })
    addLegacySession(h, workspace, 'legacy-artifact-fork', {
      isSeeded: true, events: structuredClone(parent.events), inheritedEventCount: parent.events.length,
      workspace: false,
    })
    const preview = await h.request('preview', { sessionId: 'legacy-artifact-parent' })
    assert.deepEqual(preview.body.plan.eligible, [])
    assert.ok(preview.body.plan.kept.some(item => item.path === file && item.reason === 'shared-artifact'))
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('delivered files are separated from intermediate candidates and can be chosen explicitly', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-delivered-'))
  try {
    const delivered = path.join(workspace, 'delivered.txt')
    const generated = path.join(workspace, 'generated.txt')
    await writeFile(delivered, 'delivered content', 'utf8')
    await writeFile(generated, 'generated content', 'utf8')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'category-delivered', { createdAt: Date.now() - 60_000 })
    writeTool(log, workspace, 'delivered.txt', 'delivered content')
    writeTool(log, workspace, 'generated.txt', 'generated content')
    log.events.push({
      type: 'deliverables/presented',
      seq: log.events.length,
      time: Date.now() + 2_000,
      data: { files: [{ path: delivered }] },
    })
    const preview = await h.request('preview', { sessionId: 'category-delivered', compact: true })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    assert.equal(preview.body.plan.categories.intermediate.count, 1)
    assert.equal(preview.body.plan.categories.deliveredFiles.count, 1)
    assert.equal(preview.body.plan.categories.deliveredFiles.items[0].path, delivered)
    const details = await h.request('files/category', {
      sessionId: 'category-delivered',
      category: 'intermediate',
      offset: 0,
      limit: 1,
    })
    assert.equal(details.status, 200, JSON.stringify(details.body))
    assert.equal(details.body.total, 1)
    assert.equal(details.body.files[0].path, generated)
    const listed = await h.request('files/list', { sessionId: 'category-delivered' })
    assert.equal(listed.body.entries.some(entry => entry.path === delivered), false)
    const selected = await h.request('selection/set', {
      token: preview.body.plan.token,
      selection: {
        intermediate: false,
        deliveredFiles: [preview.body.plan.categories.deliveredFiles.items[0].id],
        deliveredDirs: [],
        dependencyDirs: [],
        manualFiles: [],
      },
      compact: true,
    })
    assert.equal(selected.status, 200, JSON.stringify(selected.body))
    assert.equal(selected.body.plan.selectedCounts.files, 1)
    const result = await h.request('execute', {
      token: selected.body.plan.token,
      conversation: 'delete',
      files: 'delete',
    })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.deepEqual(result.body.deletedFiles, [delivered])
    assert.equal(await readFile(generated, 'utf8'), 'generated content')
    await assert.rejects(readFile(delivered, 'utf8'))
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('classified delivered and dependency directories are whole-tree recycle categories', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-directory-categories-'))
  try {
    const deliveredDir = path.join(workspace, 'delivered-app')
    const dependencyDir = path.join(workspace, 'runtime')
    const intermediate = path.join(workspace, 'intermediate.txt')
    await mkdir(path.join(deliveredDir, 'nested'), { recursive: true })
    await mkdir(dependencyDir, { recursive: true })
    await writeFile(path.join(deliveredDir, 'app.py'), 'print(1)', 'utf8')
    await writeFile(path.join(deliveredDir, 'nested', 'asset.txt'), 'asset', 'utf8')
    await writeFile(path.join(dependencyDir, 'runtime.txt'), 'runtime', 'utf8')
    await writeFile(intermediate, 'temporary', 'utf8')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'category-directories', { createdAt: Date.now() - 60_000 })
    writeTool(log, workspace, 'delivered-app/app.py', 'print(1)')
    writeTool(log, workspace, 'runtime/runtime.txt', 'runtime')
    writeTool(log, workspace, 'intermediate.txt', 'temporary')
    const classified = await h.request('dirs/classify', {
      sessionId: 'category-directories',
      roots: [
        { path: 'delivered-app', kind: 'delivered' },
        { path: 'runtime', kind: 'dependency' },
      ],
    })
    assert.equal(classified.status, 200, JSON.stringify(classified.body))
    const preview = await h.request('preview', { sessionId: 'category-directories', compact: true })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    assert.equal(preview.body.plan.categories.intermediate.count, 1)
    assert.equal(preview.body.plan.categories.deliveredDirs.count, 1)
    assert.equal(preview.body.plan.categories.dependencyDirs.count, 1)
    const appItem = preview.body.plan.categories.deliveredDirs.items[0]
    const dependencyItem = preview.body.plan.categories.dependencyDirs.items[0]
    assert.equal(appItem.summaryReady, false)
    assert.equal(dependencyItem.summaryReady, false)
    const details = await h.request('dirs/details', { sessionId: 'category-directories' })
    assert.equal(details.status, 200, JSON.stringify(details.body))
    const appDetail = details.body.directories.find(item => item.id === appItem.id)
    const dependencyDetail = details.body.directories.find(item => item.id === dependencyItem.id)
    assert.equal(appDetail.summaryReady, true)
    assert.equal(appDetail.fileCount, 2)
    assert.equal(dependencyDetail.summaryReady, true)
    assert.equal(dependencyDetail.fileCount, 1)
    const invalidDetails = await h.request('dirs/details', {
      sessionId: 'category-directories',
      ids: 'not-a-list',
    })
    assert.equal(invalidDetails.status, 400)
    const preset = await h.request('selection/set', {
      token: preview.body.plan.token,
      preset: 'keep-delivered',
      compact: true,
    })
    assert.equal(preset.status, 200, JSON.stringify(preset.body))
    assert.equal(preset.body.plan.selectionPreset, 'keep-delivered')
    assert.equal(preset.body.plan.categories.deliveredDirs.items[0].summaryReady, true)
    assert.ok(preview.body.plan.directoryCandidates.some(item => item.path === deliveredDir))
    const listed = await h.request('files/list', { sessionId: 'category-directories' })
    assert.equal(listed.body.entries.some(entry => entry.path.startsWith(deliveredDir)), false)
    assert.equal(listed.body.entries.some(entry => entry.path.startsWith(dependencyDir)), false)
    const selected = await h.request('selection/set', {
      token: preset.body.plan.token,
      selection: {
        intermediate: false,
        deliveredFiles: [],
        deliveredDirs: [appItem.id],
        dependencyDirs: [dependencyItem.id],
        manualFiles: [],
      },
      compact: true,
    })
    assert.equal(selected.status, 200, JSON.stringify(selected.body))
    assert.equal(selected.body.plan.selectedCounts.files, 3)
    assert.equal(selected.body.plan.selectedCounts.directories, 2)
    assert.equal(selected.body.plan.selectedCounts.intermediateFiles, 0)
    assert.equal(selected.body.plan.selectedCounts.deliveredFiles, 0)
    assert.equal(selected.body.plan.selectedCounts.deliveredDirs, 1)
    assert.equal(selected.body.plan.selectedCounts.dependencyDirs, 1)
    assert.equal(selected.body.plan.selectedCounts.manualFiles, 0)
    const recycled = await h.request('execute', {
      token: selected.body.plan.token,
      conversation: 'delete',
      files: 'recycle',
    })
    assert.equal(recycled.status, 200, JSON.stringify(recycled.body))
    assert.equal(recycled.body.recycledDirectories.length, 2)
    assert.ok(recycled.body.itemId)
    await assert.rejects(readFile(path.join(deliveredDir, 'app.py'), 'utf8'))
    await assert.rejects(readFile(path.join(dependencyDir, 'runtime.txt'), 'utf8'))
    assert.equal(await readFile(intermediate, 'utf8'), 'temporary')
    const restored = await h.request('recycle/restore-files', { itemId: recycled.body.itemId })
    assert.equal(restored.status, 200, JSON.stringify(restored.body))
    assert.deepEqual(restored.body.conflicts, [])
    assert.equal(await readFile(path.join(deliveredDir, 'app.py'), 'utf8'), 'print(1)')
    assert.equal(await readFile(path.join(deliveredDir, 'nested', 'asset.txt'), 'utf8'), 'asset')
    assert.equal(await readFile(path.join(dependencyDir, 'runtime.txt'), 'utf8'), 'runtime')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('directory classification rejects invalid trees and invalidates an older plan', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-directory-validation-'))
  const outside = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-directory-outside-'))
  try {
    const app = path.join(workspace, 'app')
    const nested = path.join(app, 'nested')
    await mkdir(nested, { recursive: true })
    await writeFile(path.join(nested, 'file.txt'), 'x', 'utf8')
    const h = await harness(workspace)
    addLegacySession(h, workspace, 'category-validation', { createdAt: Date.now() - 60_000 })
    const outsideResult = await h.request('dirs/classify', {
      sessionId: 'category-validation',
      roots: [{ path: outside, kind: 'dependency' }],
    })
    assert.equal(outsideResult.status, 400)
    const rootResult = await h.request('dirs/classify', {
      sessionId: 'category-validation',
      roots: [{ path: workspace, kind: 'dependency' }],
    })
    assert.equal(rootResult.status, 400)
    const nestedResult = await h.request('dirs/classify', {
      sessionId: 'category-validation',
      roots: [
        { path: 'app', kind: 'delivered' },
        { path: 'app/nested', kind: 'dependency' },
      ],
    })
    assert.equal(nestedResult.status, 400)
    const preview = await h.request('preview', { sessionId: 'category-validation', compact: true })
    const classified = await h.request('dirs/classify', {
      sessionId: 'category-validation',
      roots: [{ path: 'app', kind: 'delivered' }],
    })
    assert.equal(classified.status, 200, JSON.stringify(classified.body))
    const stale = await h.request('selection/set', {
      token: preview.body.plan.token,
      selection: {
        intermediate: false,
        deliveredFiles: [],
        deliveredDirs: [],
        dependencyDirs: [],
        manualFiles: [],
      },
      compact: true,
    })
    assert.equal(stale.status, 409)
    assert.equal(stale.body.code, 'stale-plan')
  } finally {
    await rm(workspace, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('permanently deleting selected directories removes whole trees and reports them separately', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-directory-delete-'))
  try {
    const app = path.join(workspace, 'app')
    const dependency = path.join(workspace, 'dependency')
    await mkdir(app, { recursive: true })
    await mkdir(dependency, { recursive: true })
    await writeFile(path.join(app, 'app.txt'), 'app', 'utf8')
    await writeFile(path.join(dependency, 'runtime.txt'), 'runtime', 'utf8')
    const h = await harness(workspace)
    addLegacySession(h, workspace, 'category-dir-delete', { createdAt: Date.now() - 60_000 })
    const classified = await h.request('dirs/classify', {
      sessionId: 'category-dir-delete',
      roots: [
        { path: 'app', kind: 'delivered' },
        { path: 'dependency', kind: 'dependency' },
      ],
    })
    assert.equal(classified.status, 200, JSON.stringify(classified.body))
    const preview = await h.request('preview', { sessionId: 'category-dir-delete', compact: true })
    const appItem = preview.body.plan.categories.deliveredDirs.items[0]
    const dependencyItem = preview.body.plan.categories.dependencyDirs.items[0]
    const selected = await h.request('selection/set', {
      token: preview.body.plan.token,
      selection: {
        intermediate: false,
        deliveredFiles: [],
        deliveredDirs: [appItem.id],
        dependencyDirs: [dependencyItem.id],
        manualFiles: [],
      },
      compact: true,
    })
    assert.equal(selected.status, 200, JSON.stringify(selected.body))
    const deleted = await h.request('execute', {
      token: selected.body.plan.token,
      conversation: 'delete',
      files: 'delete',
    })
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body))
    assert.equal(deleted.body.itemId, null)
    assert.deepEqual(deleted.body.deletedDirectories.sort(), [app, dependency].sort())
    await assert.rejects(readFile(path.join(app, 'app.txt'), 'utf8'))
    await assert.rejects(readFile(path.join(dependency, 'runtime.txt'), 'utf8'))
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a selected directory that changed after selection is rejected before anything is deleted', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-directory-late-change-'))
  try {
    const app = path.join(workspace, 'app')
    await mkdir(app, { recursive: true })
    await writeFile(path.join(app, 'first.txt'), 'first', 'utf8')
    const h = await harness(workspace)
    addLegacySession(h, workspace, 'category-dir-change', { createdAt: Date.now() - 60_000 })
    await h.request('dirs/classify', {
      sessionId: 'category-dir-change',
      roots: [{ path: 'app', kind: 'delivered' }],
    })
    const preview = await h.request('preview', { sessionId: 'category-dir-change', compact: true })
    const item = preview.body.plan.categories.deliveredDirs.items[0]
    const selected = await h.request('selection/set', {
      token: preview.body.plan.token,
      selection: {
        intermediate: false,
        deliveredFiles: [],
        deliveredDirs: [item.id],
        dependencyDirs: [],
        manualFiles: [],
      },
      compact: true,
    })
    assert.equal(selected.status, 200, JSON.stringify(selected.body))
    await writeFile(path.join(app, 'second.txt'), 'second', 'utf8')
    const rejected = await h.request('execute', {
      token: selected.body.plan.token,
      conversation: 'delete',
      files: 'delete',
    })
    assert.equal(rejected.status, 409)
    assert.equal(rejected.body.code, 'stale-plan')
    assert.equal(h.headers.has('category-dir-change'), true)
    assert.equal(await readFile(path.join(app, 'first.txt'), 'utf8'), 'first')
    assert.equal(await readFile(path.join(app, 'second.txt'), 'utf8'), 'second')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('deleting only the conversation does not depend on a fresh file-category plan', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-conversation-only-'))
  try {
    const app = path.join(workspace, 'app')
    await mkdir(app, { recursive: true })
    await writeFile(path.join(app, 'first.txt'), 'first', 'utf8')
    const h = await harness(workspace)
    addLegacySession(h, workspace, 'category-conversation-only', { createdAt: Date.now() - 60_000 })
    await h.request('dirs/classify', {
      sessionId: 'category-conversation-only',
      roots: [{ path: 'app', kind: 'delivered' }],
    })
    const preview = await h.request('preview', { sessionId: 'category-conversation-only', compact: true })
    await writeFile(path.join(app, 'later.txt'), 'later', 'utf8')
    const result = await h.request('execute', {
      token: preview.body.plan.token,
      conversation: 'delete',
      files: 'keep',
    })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(result.body.fileChoice, 'keep')
    assert.equal(h.headers.has('category-conversation-only'), false)
    assert.equal(await readFile(path.join(app, 'first.txt'), 'utf8'), 'first')
    assert.equal(await readFile(path.join(app, 'later.txt'), 'utf8'), 'later')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('file presets include only independently verified conversation-new files', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-presets-'))
  try {
    const createdDelivered = path.join(workspace, 'created-delivered.txt')
    const existingDelivered = path.join(workspace, 'existing-delivered.txt')
    const sharedDelivered = path.join(workspace, 'shared-delivered.txt')
    const generated = path.join(workspace, 'generated.txt')
    const app = path.join(workspace, 'app')
    const insideDelivered = path.join(app, 'inside.txt')
    const runtime = path.join(workspace, '.runtime')
    const runtimeFile = path.join(runtime, 'runtime.bin')
    await writeFile(existingDelivered, 'existing delivered', 'utf8')
    await writeFile(createdDelivered, 'created delivered', 'utf8')
    await writeFile(sharedDelivered, 'shared content', 'utf8')
    await writeFile(generated, 'generated content', 'utf8')
    await mkdir(app, { recursive: true })
    await writeFile(insideDelivered, 'inside content', 'utf8')
    await mkdir(runtime, { recursive: true })
    await writeFile(runtimeFile, 'runtime', 'utf8')
    const h = await harness(workspace)
    const other = addLegacySession(h, workspace, 'preset-other', { createdAt: Date.now() - 60_000 })
    writeTool(other, workspace, 'shared-delivered.txt', 'shared content')
    const log = addLegacySession(h, workspace, 'preset-target', { createdAt: Date.now() - 60_000 })
    writeTool(log, workspace, 'created-delivered.txt', 'created delivered')
    writeTool(log, workspace, 'shared-delivered.txt', 'shared content')
    writeTool(log, workspace, 'generated.txt', 'generated content')
    writeTool(log, workspace, 'app/inside.txt', 'inside content')
    log.events.push({
      type: 'deliverables/presented',
      seq: log.events.length,
      time: Date.now() + 2_000,
      data: {
        files: [createdDelivered, existingDelivered, sharedDelivered, insideDelivered].map(file => ({ path: file })),
      },
    })
    const classified = await h.request('dirs/classify', {
      sessionId: 'preset-target',
      roots: [
        { path: 'app', kind: 'delivered' },
        { path: '.runtime', kind: 'dependency' },
      ],
    })
    assert.equal(classified.status, 200, JSON.stringify(classified.body))

    const preview = await h.request('preview', {
      sessionId: 'preset-target',
      preset: 'all',
      compact: true,
    })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    const plan = preview.body.plan
    assert.equal(plan.selectionPreset, 'all')
    assert.equal(plan.categories.intermediate.count, 1)
    assert.equal(plan.categories.deliveredFiles.count, 4)
    assert.equal(plan.categories.deliveredDirs.count, 1)
    assert.equal(plan.categories.dependencyDirs.count, 1)
    const delivered = new Map(plan.categories.deliveredFiles.items.map(item => [item.path, item]))
    assert.equal(delivered.get(createdDelivered).presetEligible, true)
    assert.equal(delivered.get(createdDelivered).selected, true)
    assert.equal(delivered.get(existingDelivered).presetEligible, false)
    assert.equal(delivered.get(existingDelivered).presetReason, 'no-ownership')
    assert.equal(delivered.get(existingDelivered).selected, false)
    assert.equal(delivered.get(sharedDelivered).presetEligible, false)
    assert.equal(delivered.get(sharedDelivered).presetReason, 'no-ownership')
    assert.equal(delivered.get(sharedDelivered).selected, false)
    assert.equal(delivered.get(insideDelivered).presetEligible, false)
    assert.equal(delivered.get(insideDelivered).presetReason, 'classified')
    assert.equal(delivered.get(insideDelivered).selected, false)
    assert.deepEqual(plan.selection.deliveredFiles, [delivered.get(createdDelivered).id])
    assert.equal(plan.selection.intermediate, true)
    assert.deepEqual(plan.selection.deliveredDirs, [])
    assert.deepEqual(plan.selection.dependencyDirs, [])
    assert.deepEqual(plan.selection.manualFiles, [])
    assert.equal(plan.selectedCounts.files, 2)
    assert.equal(plan.selectedCounts.directories, 0)
    assert.equal(plan.selectedCounts.intermediateFiles, 1)
    assert.equal(plan.selectedCounts.deliveredFiles, 1)
    assert.equal(plan.selectedCounts.deliveredDirs, 0)
    assert.equal(plan.selectedCounts.dependencyDirs, 0)
    assert.equal(plan.selectedCounts.manualFiles, 0)

    const kept = await h.request('selection/set', {
      token: plan.token,
      preset: 'keep-delivered',
      compact: true,
    })
    assert.equal(kept.status, 200, JSON.stringify(kept.body))
    assert.equal(kept.body.plan.selectionPreset, 'keep-delivered')
    assert.equal(kept.body.plan.selection.intermediate, true)
    assert.deepEqual(kept.body.plan.selection.deliveredFiles, [])
    assert.deepEqual(kept.body.plan.selection.deliveredDirs, [])
    assert.deepEqual(kept.body.plan.selection.dependencyDirs, [])
    assert.deepEqual(kept.body.plan.selection.manualFiles, [])
    assert.equal(kept.body.plan.selectedCounts.files, 1)
    assert.equal(kept.body.plan.selectedCounts.intermediateFiles, 1)
    assert.equal(kept.body.plan.selectedCounts.deliveredFiles, 0)

    const explicit = await h.request('selection/set', {
      token: kept.body.plan.token,
      selection: {
        intermediate: false,
        deliveredFiles: [],
        deliveredDirs: [],
        dependencyDirs: [],
        manualFiles: [],
      },
      compact: true,
    })
    assert.equal(explicit.status, 200, JSON.stringify(explicit.body))
    assert.equal(explicit.body.plan.selectionPreset, null)
    assert.equal(explicit.body.plan.selection.intermediate, false)

    const base = await h.request('preview', { sessionId: 'preset-target', compact: true })
    assert.equal(base.status, 200, JSON.stringify(base.body))
    assert.equal(base.body.plan.selectionPreset, null)
    assert.deepEqual(base.body.plan.selection.deliveredFiles, [])
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('a preset plan executes only its verified category selection', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-preset-execute-'))
  try {
    const created = path.join(workspace, 'created.txt')
    const preExisting = path.join(workspace, 'pre-existing.txt')
    const inside = path.join(workspace, 'app', 'inside.txt')
    await writeFile(created, 'created', 'utf8')
    await writeFile(preExisting, 'pre-existing', 'utf8')
    await mkdir(path.dirname(inside), { recursive: true })
    await writeFile(inside, 'inside', 'utf8')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'preset-execute', { createdAt: Date.now() - 60_000 })
    writeTool(log, workspace, 'created.txt', 'created')
    writeTool(log, workspace, 'app/inside.txt', 'inside')
    log.events.push({
      type: 'deliverables/presented',
      seq: log.events.length,
      time: Date.now() + 2_000,
      data: { files: [{ path: created }, { path: preExisting }, { path: inside }] },
    })
    await h.request('dirs/classify', {
      sessionId: 'preset-execute',
      roots: [{ path: 'app', kind: 'delivered' }],
    })
    const preview = await h.request('preview', {
      sessionId: 'preset-execute',
      preset: 'all',
      compact: true,
    })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    assert.deepEqual(preview.body.plan.selection.deliveredFiles,
      [preview.body.plan.categories.deliveredFiles.items.find(item => item.path === created).id])
    assert.deepEqual(preview.body.plan.selection.deliveredDirs, [])
    const result = await h.request('execute', {
      token: preview.body.plan.token,
      conversation: 'delete',
      files: 'delete',
    })
    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.deepEqual(result.body.deletedFiles, [created])
    await assert.rejects(readFile(created, 'utf8'))
    assert.equal(await readFile(preExisting, 'utf8'), 'pre-existing')
    assert.equal(await readFile(inside, 'utf8'), 'inside')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('preset requests reject invalid or conflicting input, and changed delivered files are manual-only', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-preset-validation-'))
  try {
    const delivered = path.join(workspace, 'changed-delivered.txt')
    await writeFile(delivered, 'original', 'utf8')
    const h = await harness(workspace)
    await h.create('preset-live')
    await h.wrote('preset-live', 'write', delivered, 'create')
    const log = h.logs.get('preset-live')
    log.events.push({
      type: 'deliverables/presented',
      seq: log.events.length,
      time: Date.now() + 1_000,
      data: { files: [{ path: delivered }] },
    })
    await writeFile(delivered, 'changed outside the conversation', 'utf8')
    const invalid = await h.request('preview', {
      sessionId: 'preset-live',
      preset: 'invalid',
      compact: true,
    })
    assert.equal(invalid.status, 400)
    const preview = await h.request('preview', {
      sessionId: 'preset-live',
      preset: 'all',
      compact: true,
    })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    const changed = preview.body.plan.categories.deliveredFiles.items.find(item => item.path === delivered)
    assert.ok(changed)
    assert.equal(changed.presetEligible, false)
    assert.equal(changed.presetReason, 'changed')
    assert.deepEqual(preview.body.plan.selection.deliveredFiles, [])
    assert.equal(preview.body.plan.selectionPreset, 'all')
    const conflict = await h.request('selection/set', {
      token: preview.body.plan.token,
      preset: 'all',
      selection: preview.body.plan.selection,
      compact: true,
    })
    assert.equal(conflict.status, 400)
    const invalidPreset = await h.request('selection/set', {
      token: preview.body.plan.token,
      preset: 'invalid',
      compact: true,
    })
    assert.equal(invalidPreset.status, 400)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('preset updates reuse the prepared plan snapshot while execution still revalidates', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-snapshot-reuse-'))
  try {
    const delivered = path.join(workspace, 'delivered.txt')
    await writeFile(delivered, 'delivered content', 'utf8')
    const h = await harness(workspace)
    const log = addLegacySession(h, workspace, 'snapshot-reuse', { createdAt: Date.now() - 60_000 })
    writeTool(log, workspace, 'delivered.txt', 'delivered content')
    log.events.push({
      type: 'deliverables/presented',
      seq: log.events.length,
      time: Date.now() + 2_000,
      data: { files: [{ path: delivered }] },
    })
    const preview = await h.request('preview', {
      sessionId: 'snapshot-reuse',
      preset: 'all',
      compact: true,
    })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    const deliveredItem = preview.body.plan.categories.deliveredFiles.items.find(item => item.path === delivered)
    assert.equal(deliveredItem.presetEligible, true)
    assert.ok(preview.body.plan.selection.deliveredFiles.includes(deliveredItem.id))

    await writeFile(delivered, 'changed after preview', 'utf8')
    const selected = await h.request('selection/set', {
      token: preview.body.plan.token,
      preset: 'keep-delivered',
      compact: true,
    })
    assert.equal(selected.status, 200, JSON.stringify(selected.body))
    assert.equal(selected.body.plan.selectionPreset, 'keep-delivered')
    assert.equal(selected.body.plan.categories.deliveredFiles.items
      .find(item => item.path === delivered).presetEligible, true)

    const rejected = await h.request('execute', {
      token: selected.body.plan.token,
      conversation: 'delete',
      files: 'delete',
    })
    assert.equal(rejected.status, 409)
    assert.equal(rejected.body.code, 'stale-plan')
    assert.equal(h.headers.has('snapshot-reuse'), true)
    assert.equal(await readFile(delivered, 'utf8'), 'changed after preview')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('recycle-bin location settings persist and switch directories without moving items or keeping old plans', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-settings-'))
  const other = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-settings-target-'))
  try {
    const firstFile = path.join(workspace, 'first.txt')
    const secondFile = path.join(workspace, 'second.txt')
    const h = await harness(workspace)

    await h.create('settings-first')
    await writeFile(firstFile, 'first content', 'utf8')
    await h.wrote('settings-first', 'write', firstFile, 'create')
    const firstPreview = await h.request('preview', { sessionId: 'settings-first' })
    const firstDeleted = await h.request('execute', {
      token: firstPreview.body.plan.token, conversation: 'recycle', files: 'recycle',
    })
    assert.equal(firstDeleted.status, 200, JSON.stringify(firstDeleted.body))
    const initial = await h.request('recycle/list', {})
    assert.equal(initial.status, 200, JSON.stringify(initial.body))
    const oldRoot = initial.body.root
    const firstItemId = firstDeleted.body.itemId
    assert.equal(initial.body.settings.root, oldRoot)
    assert.equal(initial.body.settings.defaultRoot, oldRoot)
    assert.equal(initial.body.settings.custom, false)
    assert.equal(initial.body.items.length, 1)

    await h.create('settings-pending')
    await writeFile(secondFile, 'pending content', 'utf8')
    await h.wrote('settings-pending', 'write', secondFile, 'create')
    const pending = await h.request('preview', { sessionId: 'settings-pending' })
    assert.equal(pending.status, 200, JSON.stringify(pending.body))

    const requestedRoot = path.join(other, 'custom-bin')
    const saved = await h.request('recycle/settings/save', { path: requestedRoot })
    assert.equal(saved.status, 200, JSON.stringify(saved.body))
    const newRoot = saved.body.settings.root
    assert.equal(saved.body.settings.custom, true)
    assert.equal(path.resolve(requestedRoot), path.resolve(newRoot))
    assert.equal((await stat(path.join(newRoot, 'items'))).isDirectory(), true)
    assert.equal((await stat(path.join(oldRoot, 'items', firstItemId, 'manifest.json'))).isFile(), true)
    assert.equal((await readdir(path.join(newRoot, 'items'))).length, 0)

    const newListing = await h.request('recycle/list', {})
    assert.equal(newListing.status, 200, JSON.stringify(newListing.body))
    assert.equal(newListing.body.root, newRoot)
    assert.equal(newListing.body.items.length, 0)
    assert.equal(newListing.body.settings.root, newRoot)
    assert.equal((await readdir(path.join(oldRoot, 'items'))).length, 1)

    const stale = await h.request('execute', {
      token: pending.body.plan.token, conversation: 'recycle', files: 'recycle',
    })
    assert.equal(stale.status, 409)
    assert.equal(stale.body.code, 'stale-plan')
    assert.equal(await readFile(secondFile, 'utf8'), 'pending content')

    const nextPreview = await h.request('preview', { sessionId: 'settings-pending' })
    assert.equal(nextPreview.status, 200, JSON.stringify(nextPreview.body))
    const nextDeleted = await h.request('execute', {
      token: nextPreview.body.plan.token, conversation: 'recycle', files: 'recycle',
    })
    assert.equal(nextDeleted.status, 200, JSON.stringify(nextDeleted.body))
    assert.equal((await readdir(path.join(newRoot, 'items'))).length, 1)
    assert.equal((await readdir(path.join(oldRoot, 'items'))).length, 1)

    const back = await h.request('recycle/settings/save', { path: oldRoot })
    assert.equal(back.status, 200, JSON.stringify(back.body))
    const backListing = await h.request('recycle/list', {})
    assert.equal(backListing.body.root, oldRoot)
    assert.equal(backListing.body.items.length, 1)
    assert.equal(backListing.body.items[0].id, firstItemId)
    assert.equal((await readdir(path.join(newRoot, 'items'))).length, 1)

    const moved = await h.request('recycle/settings/save', { path: newRoot })
    assert.equal(moved.status, 200, JSON.stringify(moved.body))
    const reloaded = await harness(workspace, h.reuse)
    const reloadListing = await reloaded.request('recycle/list', {})
    assert.equal(reloadListing.status, 200, JSON.stringify(reloadListing.body))
    assert.equal(reloadListing.body.root, newRoot)
    assert.equal(reloadListing.body.settings.custom, true)
    assert.equal(reloadListing.body.items.length, 1)
    assert.equal(JSON.parse(await readFile(path.join(oldRoot, 'items', firstItemId, 'manifest.json'), 'utf8')).id, firstItemId)

    const reset = await reloaded.request('recycle/settings/reset', {})
    assert.equal(reset.status, 200, JSON.stringify(reset.body))
    assert.equal(reset.body.settings.root, oldRoot)
    assert.equal(reset.body.settings.custom, false)
    assert.equal(reloaded.tables.get('settings').get('recycleRoot'), undefined)
    const afterReset = await reloaded.request('recycle/list', {})
    assert.equal(afterReset.body.root, oldRoot)
    assert.equal(afterReset.body.items.length, 1)
    assert.equal(afterReset.body.items[0].id, firstItemId)
    assert.equal((await readdir(path.join(newRoot, 'items'))).length, 1)
  } finally {
    await rm(workspace, { recursive: true, force: true })
    await rm(other, { recursive: true, force: true })
  }
})

test('recycle-bin location settings reject invalid roots without changing the active directory', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-settings-invalid-'))
  try {
    const h = await harness(workspace)
    const before = await h.request('recycle/list', {})
    const root = before.body.root

    const relative = await h.request('recycle/settings/save', { path: 'relative-recycle-bin' })
    assert.equal(relative.status, 400)
    assert.equal(relative.body.code, 'bad-recycle-root')

    const filesystemRoot = await h.request('recycle/settings/save', {
      path: path.parse(process.cwd()).root,
    })
    assert.equal(filesystemRoot.status, 400)
    assert.equal(filesystemRoot.body.code, 'bad-recycle-root')

    const protectedRoot = await h.request('recycle/settings/save', {
      path: path.join(homedir(), '.dsh', 'recycle-bin-not-allowed'),
    })
    assert.equal(protectedRoot.status, 400)
    assert.equal(protectedRoot.body.code, 'bad-recycle-root')

    const existingFile = path.join(workspace, 'not-a-directory.txt')
    await writeFile(existingFile, 'keep me', 'utf8')
    const blocked = await h.request('recycle/settings/save', { path: existingFile })
    assert.ok(blocked.status === 400 || blocked.status === 409)
    assert.ok(blocked.body.code === 'bad-recycle-root' || blocked.body.code === 'bin-unwritable')
    assert.equal(await readFile(existingFile, 'utf8'), 'keep me')

    const after = await h.request('recycle/list', {})
    assert.equal(after.body.root, root)
    assert.equal(after.body.settings.custom, false)
    assert.equal(h.tables.get('settings').get('recycleRoot'), undefined)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
