/**
 * Rebuild file provenance from DSH's canonical session log.
 *
 * Only a conversation's own events are replayed; a fork-inherited prefix is
 * recorded as a reference. A file is known only when complete file content can
 * be reconstructed from successful writes and patches. Unsupported mutations
 * that mention an already known path downgrade it to unknown.
 */
import { createHash } from 'node:crypto'
import path from 'node:path'

export const HISTORY_FORMAT = 'deepseek-harness-history-provenance'
export const HISTORY_VERSION = 2
const MAX_HISTORY_CONTENT_BYTES = 64 * 1024 * 1024
const MAX_HISTORY_REFERENCES = 20000
const SUPPORTED = new Set(['write', 'edit', 'apply_patch', 'str_replace_editor'])
const READ_ONLY_TOOLS = new Set([
  'read', 'read_image', 'glob', 'grep', 'list', 'ls', 'web_search', 'web_fetch', 'present',
  'ask_user', 'skill', 'todo_write', 'read_media', 'view_image', 'stat', 'search',
])

function normalized(value) {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function keyOfPath(value) {
  return createHash('sha256').update(normalized(value)).digest('hex')
}

function digest(content) {
  return createHash('sha256').update(content).digest('hex')
}

/** Stable identity of the immutable fields that change how a log is interpreted. */
export function historyHeaderFingerprint(header) {
  return digest(JSON.stringify([
    header?.id ?? '', header?.cwd ?? '', header?.createdAt ?? null,
    header?.parentSession ?? '', header?.origin ?? '', header?.isSeeded === true,
  ]))
}

// ---------------------------------------------------------------------------
// Patch parsing and application, adapted from @deepseek-ai/dsh-fs-patch and its
// OpenAI Codex parser/apply semantics. DeepSeek portions are MIT; OpenAI-derived
// portions are Apache-2.0. See THIRD_PARTY_NOTICES.md for the full notices.
// Keeping the pure implementation here lets historical provenance be checked
// without reading or mutating the filesystem.

const BEGIN = '*** Begin Patch'
const END = '*** End Patch'
const EOF = '*** End of File'
const MOVE = '*** Move to: '
const ADD = '*** Add File: '
const DELETE = '*** Delete File: '
const UPDATE = '*** Update File: '
const WHITE_SPACE = /\p{White_Space}/u

function trimEnd(value) {
  let end = value.length
  while (end > 0 && WHITE_SPACE.test(value.charAt(end - 1))) end--
  return value.slice(0, end)
}

function trim(value) {
  let start = 0
  while (start < value.length && WHITE_SPACE.test(value.charAt(start))) start++
  return trimEnd(value.slice(start))
}

function patchInputLines(patch) {
  const leading = patch.slice(0, patch.length - patch.replace(/^\p{White_Space}+/u, '').length)
  const offset = leading.split('\n').length - 1
  let lines = trim(patch).split(/\r?\n/u).map((text, index) => ({ text, number: offset + index + 1 }))
  const first = lines[0]
  const last = lines[lines.length - 1]
  if (['<<EOF', "<<'EOF'", '<<"EOF"'].includes(first.text) && last.text.endsWith('EOF') && lines.length >= 4) {
    lines = lines.slice(1, -1)
  }
  if (trim(lines[0].text) !== BEGIN || trim(lines[lines.length - 1].text) !== END) {
    throw new Error('The patch does not have complete Begin Patch / End Patch markers.')
  }
  return lines.map((line, index) => index < lines.length - 1
    ? { ...line, text: line.text.replace(/\r$/u, '') }
    : line)
}

function newHunk() {
  return { oldLines: [], newLines: [], isEndOfFile: false }
}

function emptyHunk(hunk) {
  return hunk.oldLines.length === 0 && hunk.newLines.length === 0
}

function ensureUpdate(operation) {
  if (operation?.kind !== 'update') return
  const last = operation.hunks[operation.hunks.length - 1]
  if (last === undefined) throw new Error(`The update for '${operation.path}' has no hunks.`)
  if (emptyHunk(last)) throw new Error('An update hunk must contain context, added, or removed lines.')
}

function readUpdate(operation, line) {
  const text = trimEnd(line.text)
  const previous = operation.hunks[operation.hunks.length - 1]
  const marker = text === '@@' || text.startsWith('@@ ')
  if (previous?.isEndOfFile && text !== '' && !marker) {
    throw new Error('Expected @@ after End of File.')
  }
  if (previous === undefined && operation.moveTo === undefined && text.startsWith(MOVE)) {
    operation.moveTo = text.slice(MOVE.length)
    return
  }
  if (marker) {
    if (previous !== undefined && emptyHunk(previous)) throw new Error('An update hunk must not be empty.')
    const hunk = newHunk()
    if (text.startsWith('@@ ')) hunk.context = text.slice(3)
    operation.hunks.push(hunk)
    return
  }
  if (text === EOF) {
    if (previous !== undefined) {
      if (emptyHunk(previous)) throw new Error('An update hunk must not be empty.')
      previous.isEndOfFile = true
    }
    return
  }
  const prefix = line.text[0]
  if (line.text !== '' && prefix !== ' ' && prefix !== '+' && prefix !== '-') {
    throw new Error('Expected a context, added, removed, or @@ line in a patch update.')
  }
  const hunk = previous ?? newHunk()
  if (previous === undefined) operation.hunks.push(hunk)
  const content = line.text.slice(1)
  if (prefix === '+') hunk.newLines.push(content)
  else if (prefix === '-') hunk.oldLines.push(content)
  else {
    hunk.oldLines.push(content)
    hunk.newLines.push(content)
  }
}

/** Parse the Codex-style patch accepted by DSH's apply_patch tool. */
export function parsePatch(patch) {
  if (typeof patch !== 'string') throw new Error('The patch input is not text.')
  const lines = patchInputLines(patch)
  const operations = []
  let ended = false
  for (const line of lines.slice(1)) {
    const operation = operations[operations.length - 1]
    const header = operation?.kind === 'update' && line !== lines[lines.length - 1]
      ? trimEnd(line.text) : trim(line.text)
    if (ended && line !== lines[lines.length - 1]) {
      if (trim(line.text) !== '') throw new Error('Unexpected content after End Patch.')
      continue
    }
    if (header === END) {
      ensureUpdate(operation)
      ended = true
    } else if (header.startsWith(ADD)) {
      ensureUpdate(operation)
      operations.push({ kind: 'add', path: header.slice(ADD.length), content: '' })
    } else if (header.startsWith(DELETE)) {
      ensureUpdate(operation)
      operations.push({ kind: 'delete', path: header.slice(DELETE.length) })
    } else if (header.startsWith(UPDATE)) {
      ensureUpdate(operation)
      operations.push({ kind: 'update', path: header.slice(UPDATE.length), hunks: [] })
    } else if (operations.length === 0 && header.startsWith('*** Environment ID:')) {
      throw new Error('Environment ID patch headers are unsupported.')
    } else if (operation?.kind === 'add' && line.text.startsWith('+')) {
      operation.content += `${line.text.slice(1)}\n`
    } else if (operation?.kind === 'update') {
      readUpdate(operation, line)
    } else {
      throw new Error('Expected a file header or added patch content.')
    }
  }
  return operations
}

const MATCH_PASSES = [
  value => value,
  value => trimEnd(value),
  value => trim(value),
  value => trim(value)
    .replace(/[\u2010-\u2015\u2212]/gu, '-')
    .replace(/[\u2018-\u201B]/gu, "'")
    .replace(/[\u201C-\u201F]/gu, '"')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/gu, ' '),
]

function seekSequence(lines, pattern, start, eof) {
  if (pattern.length === 0) return start
  if (pattern.length > lines.length) return undefined
  const last = lines.length - pattern.length
  const first = eof ? last : start
  for (const normalize of MATCH_PASSES) {
    const expected = pattern.map(normalize)
    for (let index = first; index <= last; index++) {
      if (expected.every((line, offset) => normalize(lines[index + offset]) === line)) return index
    }
  }
  return undefined
}

/** Reconstruct a complete updated file from parsed patch hunks. */
export function applyPatchHunks(before, hunks) {
  const original = before.split('\n')
  if (original[original.length - 1] === '') original.pop()
  const replacements = []
  let lineIndex = 0
  for (const hunk of hunks) {
    if (hunk.context !== undefined) {
      const found = seekSequence(original, [hunk.context], lineIndex, false)
      if (found === undefined) return { ok: false }
      lineIndex = found + 1
    }
    if (hunk.oldLines.length === 0) {
      const start = original[original.length - 1] === '' ? original.length - 1 : original.length
      replacements.push({ start, oldLength: 0, newLines: hunk.newLines })
      continue
    }
    let pattern = hunk.oldLines
    let newLines = hunk.newLines
    let found = seekSequence(original, pattern, lineIndex, hunk.isEndOfFile)
    if (found === undefined && pattern[pattern.length - 1] === '') {
      pattern = pattern.slice(0, -1)
      if (newLines[newLines.length - 1] === '') newLines = newLines.slice(0, -1)
      found = seekSequence(original, pattern, lineIndex, hunk.isEndOfFile)
    }
    if (found === undefined) return { ok: false }
    replacements.push({ start: found, oldLength: pattern.length, newLines })
    lineIndex = found + pattern.length
  }
  replacements.sort((left, right) => left.start - right.start)
  let lines = original
  for (const replacement of replacements.reverse()) {
    lines = [
      ...lines.slice(0, replacement.start),
      ...replacement.newLines,
      ...lines.slice(replacement.start + replacement.oldLength),
    ]
  }
  if (lines[lines.length - 1] !== '') lines.push('')
  return { ok: true, after: lines.join('\n') }
}

// ---------------------------------------------------------------------------

function argumentPath(args) {
  const value = args?.file_path ?? args?.filePath ?? args?.path ?? args?.target_file
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function patchPathsFromArgs(args) {
  if (typeof args?.input !== 'string') return []
  const paths = []
  for (const line of args.input.split(/\r?\n/)) {
    const match = line.match(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/)
    if (match !== null) paths.push(match[1].trim())
  }
  return paths
}

/** File paths explicitly named by a supported file-tool call. */
export function toolCallPaths(name, args) {
  if (name === 'apply_patch') return patchPathsFromArgs(args)
  if (!SUPPORTED.has(name)) return []
  const value = argumentPath(args)
  return value === undefined ? [] : [value]
}

const PATH_KEYS = new Set([
  'path', 'file_path', 'filePath', 'paths', 'target_file', 'target', 'file', 'filename',
  'output', 'output_path', 'outputPath', 'destination', 'image_path', 'imagePath',
  'source', 'src', 'artifact', 'assets', 'files', 'dest', 'to', 'from',
])

/** Whether a successful call is allowed to represent a file mutation window. */
export function mutationCapable(name) {
  return !READ_ONLY_TOOLS.has(String(name ?? '').toLowerCase())
}

function pathLikeToken(value) {
  if (typeof value !== 'string') return false
  const token = value.trim()
  if (token.length < 2 || token.length > 4096 || token.includes('\0')) return false
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token) || /^<[^>]+>$/.test(token)) return false
  if (/^\$\{[^}]+\}$/.test(token) || /^(?:true|false|null)$/i.test(token)) return false
  return /^[A-Za-z]:[\\/]/.test(token) || /^[/\\]{1,2}[^/\\]/.test(token)
    || /[\\/]/.test(token) || /\.[A-Za-z0-9_-]{1,12}$/.test(token)
}

function structuredPathStrings(value, key = '', depth = 0, output = []) {
  if (depth > 8 || output.length >= 2000) return output
  if (typeof value === 'string') {
    if (PATH_KEYS.has(key) && pathLikeToken(value)) output.push(value)
    return output
  }
  if (Array.isArray(value)) {
    if (PATH_KEYS.has(key)) {
      for (const item of value) {
        if (typeof item === 'string' && pathLikeToken(item)) output.push(item)
        else if (item !== null && typeof item === 'object') structuredPathStrings(item, 'files', depth + 1, output)
      }
    } else if (key === 'files' || key === 'operations' || key === 'changes') {
      for (const item of value) structuredPathStrings(item, key === 'operations' ? 'path' : 'files', depth + 1, output)
    }
    return output
  }
  if (value === null || typeof value !== 'object') return output
  for (const [name, item] of Object.entries(value)) {
    if (PATH_KEYS.has(name)) structuredPathStrings(item, name, depth + 1, output)
    else if (name === 'files' || name === 'operations' || name === 'changes') {
      structuredPathStrings(item, name, depth + 1, output)
    }
  }
  return output
}

function shellPathStrings(command) {
  if (typeof command !== 'string' || command.length === 0) return []
  const output = []
  const pattern = /"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"']+)/g
  let match
  while ((match = pattern.exec(command)) !== null) {
    let token = (match[1] ?? match[2] ?? match[3] ?? '').trim()
    token = token.replace(/^[([{]+/, '').replace(/[)\]},;]+$/, '')
    if (token.length === 0 || token.startsWith('-')) continue
    if (!pathLikeToken(token)) continue
    if (output.length >= 2000) break
    output.push(token)
  }
  return output
}

function outputPathStrings(text) {
  if (typeof text !== 'string' || text.length === 0) return []
  const output = []
  for (const line of text.split(/\r?\n/)) {
    if (!/\b(?:wrote|written|saved|created|generated|rendered|exported|downloaded|extracted|output|to file)\b/i.test(line)) continue
    for (const token of shellPathStrings(line)) if (output.length < 500) output.push(token)
  }
  return output
}

/** Extract explicit local paths from a successful tool call and its result. */
export function toolReferenceStrings(name, args, meta, text) {
  const output = []
  const add = values => { for (const value of values) if (output.length < 3000 && !output.includes(value)) output.push(value) }
  if (name === 'apply_patch') add(patchPathsFromArgs(args))
  add(structuredPathStrings(args))
  add(structuredPathStrings(meta))
  if (text && typeof text === 'string') {
    for (const match of text.matchAll(/<path>([^<\r\n]+)<\/path>/gi)) add([match[1]])
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('Presented ')) add([line.slice('Presented '.length).trim()])
    }
  }
  if (['bash', 'pwsh', 'shell', 'terminal', 'exec', 'sh', 'run_command', 'run_shell'].includes(String(name).toLowerCase())) {
    add(shellPathStrings(args?.command))
    add(outputPathStrings(text))
  }
  return output
}

function unsupportedMutatingTool(name) {
  const value = String(name).toLowerCase()
  return ['bash', 'pwsh', 'shell', 'terminal', 'exec', 'sh', 'run_command', 'run_shell'].includes(value)
    || value.startsWith('mcp') || /(^|[_-])mcp([_-]|$)/.test(value)
}

function messageText(event) {
  const content = event?.data?.message?.content
  if (!Array.isArray(content)) return ''
  return content.filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('\n')
}

function resolveOperation(cwd, raw, sessionRoot) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.includes('\0')) return undefined
  let absolute
  if (path.isAbsolute(raw)) absolute = path.resolve(raw)
  else {
    if (typeof cwd !== 'string' || cwd.length === 0) return undefined
    absolute = path.resolve(cwd, raw)
  }
  return { path: absolute, root: typeof cwd === 'string' ? path.resolve(cwd) : sessionRoot }
}

function knownContent(contents, entry, content) {
  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > MAX_HISTORY_CONTENT_BYTES) return false
  entry.state = 'known'
  entry.sha256 = digest(content)
  entry.size = bytes
  if (contents !== undefined) contents.set(entry.key, content)
  return true
}

/**
 * Replay one session's complete log, or only events after a verified checkpoint.
 * `previous` supplies prior file states and pending calls; full replay uses the
 * inherited prefix only to collect references and the starting directory.
 */
export function scanSessionHistory({
  sessionId, header, events, inheritedEventCount, previous = undefined, fromSeq = 0,
}) {
  const inherited = Math.min(Number.isInteger(inheritedEventCount) ? inheritedEventCount : 0, events.length)
  const prefix = events.slice(0, inherited)
  let cwd = typeof header?.cwd === 'string' ? header.cwd : undefined
  let refs
  let references
  let windows
  let entries
  let pending
  let contents
  let startSeq
  if (previous !== undefined && previous.version === HISTORY_VERSION && previous.complete === true) {
    entries = new Map((previous.entries ?? []).map(entry => [entry.key, { ...entry, writers: [...(entry.writers ?? [])] }]))
    refs = new Map((previous.refs ?? []).map(ref => [ref.key, { ...ref }]))
    references = new Map((previous.references ?? []).map(ref => [ref.key, {
      ...ref, evidence: [...(ref.evidence ?? [])],
    }]))
    windows = (previous.windows ?? []).map(window => ({ ...window }))
    pending = new Map((previous.pendingCalls ?? []).map(call => [call.callId, call]))
    cwd = typeof previous.cwd === 'string' ? previous.cwd : cwd
    contents = new Map()
    startSeq = Math.max(Number.isInteger(fromSeq) ? fromSeq : 0, inherited)
  } else {
    refs = new Map()
    references = new Map()
    windows = []
    entries = new Map()
    pending = new Map()
    contents = new Map()
    for (const event of prefix) {
      if (event.type === 'workspace-root/change' && typeof event.data?.cwd === 'string') {
        cwd = event.data.cwd
        continue
      }
      if (event.type !== 'tool/call') continue
      let args
      try { args = JSON.parse(event.data.arguments) } catch { continue }
      for (const raw of toolReferenceStrings(event.data.name, args, undefined, '')) {
        const resolved = resolveOperation(cwd, raw, header?.cwd)
        if (resolved === undefined) continue
        const key = keyOfPath(resolved.path)
        refs.set(key, { key, path: resolved.path })
      }
    }
    startSeq = inherited
  }
  const sessionRoot = typeof header?.cwd === 'string' ? path.resolve(header.cwd) : undefined

  function ensure(entryKey, resolved) {
    let entry = entries.get(entryKey)
    if (entry === undefined) {
      entry = {
        key: entryKey,
        path: resolved.path,
        root: resolved.root ?? sessionRoot,
        created: false,
        state: 'unknown',
        writers: [],
        modifiedSeq: -1,
        modifiedTime: 0,
      }
      entries.set(entryKey, entry)
    } else {
      entry.path = resolved.path
      entry.root = resolved.root ?? entry.root ?? sessionRoot
    }
    return entry
  }

  function touch(entry, event) {
    const time = Number(event.time) || 0
    if (!entry.writers.includes(sessionId)) entry.writers.push(sessionId)
    if (time > entry.modifiedTime || (time === entry.modifiedTime && Number(event.seq) > entry.modifiedSeq)) {
      entry.modifiedTime = time
      entry.modifiedSeq = Number(event.seq)
    }
    if (contents !== undefined) contents.delete(entry.key)
  }

  function at(cwdValue, raw) {
    const resolved = resolveOperation(cwdValue, raw, sessionRoot)
    return resolved === undefined ? undefined : { entryKey: keyOfPath(resolved.path), resolved }
  }

  function addReference(raw, evidence, event, cwdValue = cwd) {
    if (typeof raw !== 'string' || references.size >= MAX_HISTORY_REFERENCES) return
    const resolved = resolveOperation(cwdValue, raw.trim(), sessionRoot)
    if (resolved === undefined) return
    const key = keyOfPath(resolved.path)
    const time = Number(event.time) || 0
    const existing = references.get(key)
    if (existing !== undefined) {
      if (!existing.evidence.includes(evidence)) existing.evidence.push(evidence)
      if (time >= existing.lastTime) {
        existing.lastTime = time
        existing.lastSeq = Number(event.seq)
        existing.path = resolved.path
        existing.root = resolved.root ?? existing.root ?? sessionRoot
      }
      return
    }
    references.set(key, {
      key,
      path: resolved.path,
      root: resolved.root ?? sessionRoot,
      evidence: [evidence],
      firstSeq: Number(event.seq),
      firstTime: time,
      lastSeq: Number(event.seq),
      lastTime: time,
    })
  }

  function collectToolReferences(call, event, text) {
    const meta = event.data?.meta
    const technical = toolReferenceStrings(call.name, call.args, meta, text)
    for (const raw of technical) {
      let evidence = 'tool-path'
      if (call.name === 'read_image' || call.name === 'view_image' || call.name === 'read_media') evidence = 'preview'
      else if (call.name === 'present') evidence = 'delivered'
      else if (call.name === 'bash' || call.name === 'pwsh' || call.name === 'shell'
        || call.name === 'terminal' || call.name === 'exec') evidence = 'command-path'
      addReference(raw, evidence, event, call.cwd)
    }
  }

  function markUnknown(target, event) {
    if (target === undefined) return
    const entry = ensure(target.entryKey, target.resolved)
    touch(entry, event)
    if (entry.state !== 'deleted') entry.state = 'unknown'
    entry.sha256 = undefined
    entry.size = undefined
  }

  function writeContent(target, event, operation, content) {
    if (target === undefined) return
    const entry = ensure(target.entryKey, target.resolved)
    touch(entry, event)
    if (operation === 'create') {
      entry.created = true
      entry.createdSeq = Number(event.seq)
      entry.createdTime = Number(event.time) || 0
    }
    if (typeof content !== 'string' || !knownContent(contents, entry, content)) {
      entry.state = 'unknown'
      entry.sha256 = undefined
      entry.size = undefined
    }
  }

  function applyEdit(target, event, oldString, newString, replaceAll) {
    if (target === undefined) return
    const entry = ensure(target.entryKey, target.resolved)
    const before = contents?.get(entry.key)
    touch(entry, event)
    if (entry.state !== 'known' || typeof oldString !== 'string' || oldString.length === 0
      || typeof newString !== 'string' || contents === undefined) {
      entry.state = 'unknown'
      entry.sha256 = undefined
      entry.size = undefined
      return
    }
    if (typeof before !== 'string') {
      entry.state = 'unknown'
      entry.sha256 = undefined
      entry.size = undefined
      return
    }
    const parts = before.split(oldString)
    if (parts.length < 2 || (replaceAll !== true && parts.length !== 2)) {
      entry.state = 'unknown'
      entry.sha256 = undefined
      entry.size = undefined
      return
    }
    const after = parts.join(newString)
    if (!knownContent(contents, entry, after)) {
      entry.state = 'unknown'
      entry.sha256 = undefined
      entry.size = undefined
    }
  }

  function deleteEntry(target, event) {
    if (target === undefined) return
    const entry = ensure(target.entryKey, target.resolved)
    touch(entry, event)
    entry.state = 'deleted'
    entry.sha256 = undefined
    entry.size = undefined
  }

  function applyPatch(targetCwd, event, operations) {
    for (const operation of operations) {
      if (operation.kind === 'add') {
        const target = at(targetCwd, operation.path)
        writeContent(target, event, 'create', operation.content)
      } else if (operation.kind === 'delete') {
        deleteEntry(at(targetCwd, operation.path), event)
      } else {
        const sourceTarget = at(targetCwd, operation.path)
        if (sourceTarget === undefined) continue
        const source = ensure(sourceTarget.entryKey, sourceTarget.resolved)
        const before = contents?.get(source.key)
        const previousState = source.state
        touch(source, event)
        let after
        if (operation.hunks.length === 0) {
          after = { ok: true, same: true }
        } else if (previousState === 'known' && contents !== undefined) {
          after = typeof before === 'string'
            ? applyPatchHunks(before, operation.hunks)
            : { ok: false }
        } else {
          after = { ok: false }
        }
        let nextState = 'unknown'
        let nextContent
        if (after.ok) {
          if (after.same === true) {
            nextState = previousState
            nextContent = before
          } else {
            nextState = 'known'
            nextContent = after.after
          }
        }
        if (operation.moveTo === undefined) {
          source.state = nextState
          if (nextState === 'known' && typeof nextContent === 'string' && contents !== undefined) {
            if (!knownContent(contents, source, nextContent)) {
              source.state = 'unknown'
              source.sha256 = undefined
              source.size = undefined
            }
          } else if (nextState !== 'known') {
            source.state = 'unknown'
            source.sha256 = undefined
            source.size = undefined
          }
        } else {
          const destinationTarget = at(targetCwd, operation.moveTo)
          if (destinationTarget === undefined) {
            source.state = 'unknown'
            continue
          }
          const destination = ensure(destinationTarget.entryKey, destinationTarget.resolved)
          touch(destination, event)
          destination.created = source.created
          destination.createdSeq = source.createdSeq
          destination.createdTime = source.createdTime
          if (nextState === 'known' && typeof nextContent === 'string' && contents !== undefined) {
            if (knownContent(contents, destination, nextContent)) {
              source.state = 'deleted'
              source.sha256 = undefined
              source.size = undefined
              contents.delete(source.key)
            } else {
              destination.state = 'unknown'
            }
          } else if (nextState === 'known') {
            destination.state = 'known'
            destination.sha256 = source.sha256
            destination.size = source.size
            contents?.delete(destination.key)
            source.state = 'deleted'
            source.sha256 = undefined
            source.size = undefined
          } else {
            destination.state = 'unknown'
            destination.sha256 = undefined
            destination.size = undefined
          }
        }
      }
    }
  }

  function mentions(entry, value) {
    if (entry.state === 'deleted' || typeof value !== 'string') return false
    const forms = new Set([normalized(entry.path)])
    const relative = path.relative(entry.root, entry.path)
    if (relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`)) {
      forms.add(process.platform === 'win32' ? relative.toLowerCase() : relative)
    }
    const haystack = process.platform === 'win32' ? value.toLowerCase() : value
    for (const form of forms) {
      if (haystack.includes(form)) return true
      if (haystack.includes(form.replaceAll('\\', '/'))) return true
    }
    return false
  }

  function markUnsupported(call, event) {
    const strings = []
    const collect = (value) => {
      if (typeof value === 'string') strings.push(value)
      else if (Array.isArray(value)) for (const item of value) collect(item)
      else if (value !== null && typeof value === 'object') for (const item of Object.values(value)) collect(item)
    }
    collect(call.args)
    const text = strings.join('\n')
    if (text.length === 0) return
    for (const entry of entries.values()) {
      if (!mentions(entry, text)) continue
      touch(entry, event)
      entry.state = 'unknown'
      entry.sha256 = undefined
      entry.size = undefined
    }
  }

  function applyResult(call, event) {
    const message = event.data?.message
    const isError = message?.isError === true || event.data?.error !== undefined
    if (isError) return
    const text = messageText(event)
    collectToolReferences(call, event, text)
    if (mutationCapable(call.name)) {
      windows.push({
        name: call.name,
        callSeq: Number(call.seq),
        resultSeq: Number(event.seq),
        startTime: Number(call.time) || 0,
        endTime: Number(event.time) || 0,
        cwd: call.cwd ?? sessionRoot,
      })
    }
    if (!SUPPORTED.has(call.name)) {
      if (unsupportedMutatingTool(call.name)) markUnsupported(call, event)
      return
    }
    const meta = event.data?.meta ?? {}
    if (call.name === 'write') {
      const target = at(call.cwd, argumentPath(call.args) ?? meta.path)
      let operation = meta.operation
      if (operation !== 'create' && operation !== 'update') {
        if (text.includes('Created file')) operation = 'create'
        else if (text.includes('Updated file')) operation = 'update'
      }
      if (operation !== 'create' && operation !== 'update') {
        markUnknown(target, event)
        return
      }
      writeContent(target, event, operation, call.args?.content)
      return
    }
    if (call.name === 'edit') {
      const target = at(call.cwd, argumentPath(call.args) ?? meta.path)
      const oldString = call.args?.old_string ?? call.args?.oldString
      const newString = call.args?.new_string ?? call.args?.newString
      const replaceAll = call.args?.replace_all ?? call.args?.replaceAll
      applyEdit(target, event, oldString, newString, replaceAll)
      return
    }
    if (call.name === 'str_replace_editor') {
      markUnknown(at(call.cwd, argumentPath(call.args) ?? meta.path), event)
      return
    }
    if (call.name === 'apply_patch') {
      const input = call.args?.input
      let operations
      try { operations = parsePatch(input) } catch {
        for (const raw of patchPathsFromArgs(call.args)) markUnknown(at(call.cwd, raw), event)
        return
      }
      const stopped = meta.stopped
      const complete = stopped === false || (stopped !== true && text.startsWith('Success.'))
      const partial = stopped === true || (stopped !== false && text.startsWith('Patch stopped'))
      if (complete && !partial) {
        applyPatch(call.cwd, event, operations)
      } else {
        for (const operation of operations) {
          markUnknown(at(call.cwd, operation.path), event)
          if (operation.kind === 'update' && operation.moveTo !== undefined) {
            markUnknown(at(call.cwd, operation.moveTo), event)
          }
        }
      }
    }
  }

  for (const event of events) {
    if (!Number.isInteger(event.seq) || event.seq < startSeq) continue
    if (event.type === 'workspace-root/change') {
      if (typeof event.data?.cwd === 'string') cwd = event.data.cwd
      continue
    }
    if (event.type === 'deliverables/presented') {
      for (const file of event.data?.files ?? []) addReference(file?.path, 'delivered', event)
      continue
    }
    if (event.type === 'tool/call') {
      if (typeof event.data?.callId !== 'string') continue
      let args
      try { args = JSON.parse(event.data.arguments) } catch { args = undefined }
      for (const raw of toolReferenceStrings(event.data.name, args, undefined, '')) {
        addReference(raw, 'tool-call', event)
      }
      pending.set(event.data.callId, {
        callId: event.data.callId,
        name: event.data.name,
        args,
        cwd,
        seq: event.seq,
        time: event.time,
      })
      continue
    }
    if (event.type === 'tool/result') {
      const callId = event.data?.message?.toolCallId
      const call = pending.get(callId)
      if (call === undefined) continue
      pending.delete(callId)
      applyResult(call, event)
    }
  }

  const last = events[events.length - 1]
  return {
    format: HISTORY_FORMAT,
    version: HISTORY_VERSION,
    sessionId,
    headerFingerprint: historyHeaderFingerprint(header),
    sessionCreatedAt: Number(header?.createdAt) || 0,
    inheritedEventCount: inherited,
    cwd,
    entries: [...entries.values()].sort((a, b) => a.key.localeCompare(b.key)),
    refs: [...refs.values()].sort((a, b) => a.key.localeCompare(b.key)),
    references: [...references.values()].sort((a, b) => a.key.localeCompare(b.key)),
    windows: [...windows].sort((a, b) => Number(a.startTime) - Number(b.startTime)),
    pendingCalls: [...pending.values()].sort((a, b) => Number(a.seq) - Number(b.seq)),
    eventCount: events.length,
    lastSeq: last === undefined ? -1 : Number(last.seq),
    lastType: last?.type ?? null,
    lastTime: last?.time ?? null,
    complete: true,
    contentReplayAvailable: contents !== undefined,
  }
}
