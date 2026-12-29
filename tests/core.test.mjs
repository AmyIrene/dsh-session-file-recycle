import assert from 'node:assert/strict'
import { link, mkdtemp as makeTempDirectory, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { __test } from '../index.js'

// Match the canonical paths the plugin stores on Windows, where mkdtemp may
// return an 8.3 short path such as RUNNER~1.
async function mkdtemp(prefix) {
  return realpath(await makeTempDirectory(prefix))
}

test('native deletion set includes subagents and side conversations, not forks or rewinds', () => {
  const headers = [
    { id: 'root' },
    { id: 'fork', parentSession: 'root' },
    { id: 'rewind', parentSession: 'root', origin: 'rewind' },
    { id: 'sub', parentSession: 'root', origin: 'subagent' },
    { id: 'side', parentSession: 'root', origin: 'side' },
    { id: 'nested', parentSession: 'sub', origin: 'subagent' },
    { id: 'unrelated' },
  ]
  assert.deepEqual(__test.sessionIdsOf(headers, 'root'), ['root', 'sub', 'side', 'nested'])
  assert.deepEqual(__test.sessionIdsOf(headers, 'fork'), ['fork'])
})

test('path containment rejects siblings, parents and absolute escapes', () => {
  assert.equal(__test.inside('/work/project', '/work/project/a.txt'), true)
  assert.equal(__test.inside('/work/project', '/work/project-two/a.txt'), false)
  assert.equal(__test.inside('/work/project', '/work'), false)
  assert.equal(__test.inside('/work/project', '/work/project'), false)
})

test('filesystem roots, home directories and DSH data directories are not tracked roots', () => {
  const previousProfile = process.env.DSH_PROFILE_DIR
  const profile = path.join(tmpdir(), 'dsh-session-file-recycle-profile-sentinel')
  process.env.DSH_PROFILE_DIR = profile
  try {
    assert.equal(__test.forbiddenRoot(path.parse(process.cwd()).root), true)
    assert.equal(__test.forbiddenRoot(homedir()), true)
    assert.equal(__test.forbiddenRoot(path.join(profile, 'nested')), true)
  } finally {
    if (previousProfile === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = previousProfile
  }
})

test('fingerprints detect changes and linked files are refused', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dsh-session-file-recycle-test-'))
  try {
    const file = path.join(directory, 'a.txt')
    await writeFile(file, 'alpha', 'utf8')
    const first = await __test.fingerprintFile(file)
    const again = await __test.fingerprintFile(file)
    assert.equal(__test.sameFingerprint(first, again), true)
    await writeFile(file, 'beta', 'utf8')
    const changed = await __test.fingerprintFile(file)
    assert.equal(__test.sameFingerprint(first, changed), false)

    const other = path.join(directory, 'b.txt')
    await link(file, other)
    await assert.rejects(() => __test.fingerprintFile(file), error => error.reason === 'link')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('the default recycle bin follows the Windows installation drive and falls back to home elsewhere', () => {
  assert.equal(__test.defaultRecycleRoot({
    platform: 'win32',
    installDir: 'D:\\deepseek\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh',
    executable: 'C:\\Program Files\\DSH\\dsh.exe',
    home: 'C:\\Users\\example',
  }), 'D:\\deepseekharness recycle bin')
  assert.equal(__test.defaultRecycleRoot({
    platform: 'win32',
    installDir: '',
    executable: 'E:\\Harness\\dsh.exe',
    home: 'C:\\Users\\example',
  }), 'E:\\deepseekharness recycle bin')
  assert.equal(__test.defaultRecycleRoot({
    platform: 'linux',
    installDir: '/opt/dsh',
    executable: '/usr/bin/node',
    home: '/home/example',
  }), '/home/example/.dsh-session-file-recycle/recycle-bin')
})
