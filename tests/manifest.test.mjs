import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { __test } from '../index.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))

test('the public package identity is isolated from existing session-delete plugins', () => {
  assert.equal(pkg.name, 'dsh-session-file-recycle')
  assert.equal(pkg.version, '0.8.5')
  assert.equal(pkg.private, undefined)
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.author, 'AmyIrene')
  assert.equal(pkg.repository.url, 'git+https://github.com/AmyIrene/dsh-session-file-recycle.git')
  assert.equal(pkg.engines.dsh, '^0.4.0-rc.1')
  assert.equal(pkg.publishConfig.access, 'public')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(__test.ROUTE, '/api/session-file-recycle')
  assert.notEqual(__test.ROUTE, '/api/session-delete')
  assert.equal(__test.DOMAIN, 'session_delete')
})

test('the npm tarball keeps runtime and public documents while excluding tests and private audits', async () => {
  for (const file of [
    'index.js', 'history.js', 'client.js', 'cordis.patch.yml', 'locale/*.json',
    'docs', 'icon.svg', 'README.md', 'README.zh.md', 'LICENSE',
    'THIRD_PARTY_NOTICES.md', 'CHANGELOG.md',
  ]) {
    assert.ok(pkg.files.includes(file), `missing package file entry: ${file}`)
  }
  for (const file of ['tests', 'tests/']) {
    assert.equal(pkg.files.includes(file), false)
  }
  const patch = await readFile(path.join(root, pkg.dsh.bundle.patch), 'utf8')
  assert.match(patch, /id:\s*session-file-recycle\b/)
  assert.match(patch, /name:\s*dsh-session-file-recycle\b/)
  assert.doesNotMatch(patch, /\bid:\s*session-delete\b/)
  const client = await readFile(path.join(root, 'client.js'), 'utf8')
  assert.match(client, /id:\s*'dsh-session-file-recycle'/)
  assert.match(client, /\/api\/session-file-recycle\//)
  assert.doesNotMatch(client, /\/api\/session-delete\//)
})

test('recycle-bin settings uses the DSH directory picker instead of a browser-only file input', async () => {
  const client = await readFile(path.join(root, 'client.js'), 'utf8')
  assert.match(client, /useDirectoryPickerAvailable/)
  assert.match(client, /factoryOf\('directory\.browser'\)/)
  assert.match(client, /renderFactorySlot\('directory\.browser'/)
  assert.match(client, /'page\.settingsChooseFolder': 'Choose folder…'/)
  assert.match(client, /'page\.settingsChooseFolder': '选择文件夹…'/)
  assert.doesNotMatch(client, /webkitdirectory/)
})

test('the deletion summary breaks down the selected file categories and directory contents', async () => {
  const client = await readFile(path.join(root, 'client.js'), 'utf8')
  for (const field of ['intermediateFiles', 'deliveredFiles', 'deliveredDirs', 'dependencyDirs', 'manualFiles']) {
    assert.match(client, new RegExp(`counts\\.${field}\\b`))
  }
  assert.match(client, /selectedDeliveredDirFiles/)
  assert.match(client, /selectedDependencyDirFiles/)
  assert.match(client, /'dialog\.summaryCategoriesLabel': 'Selected categories'/)
  assert.match(client, /'dialog\.summaryCategoriesLabel': '已选类别'/)
  assert.match(client, /'dialog\.summaryDirectoryCount': '/)
})
