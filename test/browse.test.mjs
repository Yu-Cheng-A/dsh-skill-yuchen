/**
 * 文件浏览器后端（src/browse.js）：只列目录、不读内容、过滤隐藏项与软链。
 * 全部在临时目录里跑，不碰用户真实文件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { browseDirectory, shortcutsOf } from '../src/browse.js'

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-browse-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await writeFile(join(home, 'a.zip'), 'x', 'utf8')
  await writeFile(join(home, 'b.md'), '---\nname: b\n---\n', 'utf8')
  await writeFile(join(home, 'note.txt'), 'x', 'utf8')
  await writeFile(join(home, '.secret.md'), 'x', 'utf8')
  await mkdir(join(home, 'sub'))
  await mkdir(join(home, '.hidden'))
  return home
}

test('browseDirectory：目录排前面、隐藏项过滤，只有目录/zip/md 可选', async (t) => {
  const home = await fixture(t)
  const out = await browseDirectory(home, { home })
  assert.equal(out.ok, true)
  assert.equal(out.path, home)
  assert.equal(out.parent, dirname(home))
  assert.equal(out.selected, null)
  assert.deepEqual(out.entries.map((entry) => entry.name).sort(), ['a.zip', 'b.md', 'note.txt', 'sub'])
  assert.equal(out.entries[0].name, 'sub', '目录排在文件前面')
  assert.deepEqual(out.entries.map((entry) => entry.selectable), [true, true, true, false])
  assert.equal(out.entries[0].kind, 'dir')
  // 每个条目都带绝对路径，选中后可以直接回填给 skill_import
  assert.equal(out.entries.every((entry) => entry.path.startsWith(home)), true)
  assert.ok(Array.isArray(out.shortcuts))
})

test('browseDirectory：传文件路径时回退到父目录并标 selected', async (t) => {
  const home = await fixture(t)
  const file = join(home, 'a.zip')
  const out = await browseDirectory(file, { home })
  assert.equal(out.path, home)
  assert.equal(out.selected, file)
  assert.ok(out.entries.some((entry) => entry.path === file && entry.selectable === true))
})

test('browseDirectory：空路径从 home 开始；路径不存在时报错', async (t) => {
  const home = await fixture(t)
  const out = await browseDirectory('', { home })
  assert.equal(out.path, home)
  await assert.rejects(browseDirectory(join(home, 'missing'), { home }), /打不开这个路径/u)
})

test('browseDirectory：传目录以外的普通文件不会当成目录读', async (t) => {
  const home = await fixture(t)
  const out = await browseDirectory(join(home, 'note.txt'), { home })
  assert.equal(out.path, home, '普通文件同样回退到父目录')
})

test('shortcutsOf：主目录一定在，Downloads/Desktop 只在存在时出现', async (t) => {
  const home = await fixture(t)
  await mkdir(join(home, 'Downloads'))
  const out = shortcutsOf({ home })
  assert.equal(out[0].label, '主目录')
  assert.equal(out[0].path, home)
  assert.ok(out.some((item) => item.label === '下载' && item.path === join(home, 'Downloads')))
  assert.equal(out.some((item) => item.label === '桌面'), false)
})
