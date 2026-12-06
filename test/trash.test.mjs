import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'

import {
  trashRootOf,
  nextTrashId,
  editableRoots,
  projectRootOf,
  projectRootOfSkillTree,
  unitOf,
  assertEditable,
  assertRestorable,
  movePath,
  readIndex,
  writeIndex,
  listTrash,
  purgeTrash,
} from '../src/trash.js'

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-trash-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

// 平台无关的"伪绝对根"：Windows 用盘符根，POSIX 用 /。路径逻辑测试不该依赖具体平台。
const ROOT = sep === '\\' ? 'C:\\' : '/'

test('trashRootOf：禁用站固定在 <metaDir>/trash', () => {
  assert.equal(trashRootOf({ dir: 'C:\\home\\dsh-skill' }), join('C:\\home\\dsh-skill', 'trash'))
})

test('nextTrashId：同毫秒同名顺延，避开已有目录与索引 id', async (t) => {
  const dir = await tempDir(t)
  const db = { dir }
  await mkdir(join(trashRootOf(db), '100-alpha'), { recursive: true })

  assert.equal(nextTrashId(db, 'beta', [], 100), '100-beta')
  assert.equal(nextTrashId(db, 'alpha', [], 100), '100-alpha-2')
  assert.equal(nextTrashId(db, 'alpha', ['100-alpha-2'], 100), '100-alpha-3')
})

test('editableRoots：用户两个根 + 项目两个根', () => {
  const h = join(ROOT, 'h')
  const a = join(ROOT, 'a')
  const proj = join(ROOT, 'proj')
  const roots = editableRoots({ cwd: proj }, { DSH_HOME: h, DSH_AGENTS_HOME: a })
  assert.equal(roots.includes(resolve(join(h, 'skills'))), true)
  assert.equal(roots.includes(resolve(join(a, 'skills'))), true)
  assert.equal(roots.includes(resolve(join(proj, '.dsh', 'skills'))), true)
  assert.equal(roots.includes(resolve(join(proj, '.agents', 'skills'))), true)

  const onlyUser = editableRoots({}, { DSH_HOME: h, DSH_AGENTS_HOME: a })
  assert.equal(onlyUser.includes(resolve(join(proj, '.dsh', 'skills'))), false)
})

test('projectRootOf：技能单元路径截到项目根；否则含 .git 的最近祖先；一路没有就退回 cwd', async (t) => {
  const repo = await tempDir(t)
  await mkdir(join(repo, '.git'), { recursive: true })
  const sub = join(repo, 'a', 'b')
  await mkdir(sub, { recursive: true })
  assert.equal(resolve(projectRootOf(sub)), resolve(repo))
  assert.equal(resolve(projectRootOf(repo)), resolve(repo))

  // worktree 的 .git 是普通文件
  const worktree = await tempDir(t)
  await writeFile(join(worktree, '.git'), 'gitdir: /x\n', 'utf8')
  assert.equal(resolve(projectRootOf(join(worktree, 'pkg'))), resolve(worktree))

  const plain = await tempDir(t)
  assert.equal(resolve(projectRootOf(plain)), resolve(plain))

  // 技能单元：没有 .git 也要截到项目根，不能退化成技能目录（否则禁用站按技能名分组）
  const project = await tempDir(t)
  const unitDir = join(project, '.dsh', 'skills', 'game-developer')
  await mkdir(unitDir, { recursive: true })
  assert.equal(resolve(projectRootOf(unitDir)), resolve(project))
  assert.equal(resolve(projectRootOf(join(project, '.dsh', 'skills', 'flat.md'))), resolve(project))
  assert.equal(resolve(projectRootOf(join(project, '.agents', 'skills', 'x'))), resolve(project))
  // 不在技能树里就别乱截
  assert.equal(projectRootOfSkillTree(join(project, 'src', 'index.js')), undefined)
  assert.equal(projectRootOfSkillTree(''), undefined)
})

test('editableRoots：cwd 在仓库子目录时，工作区根用 git 根', async (t) => {
  const repo = await tempDir(t)
  await mkdir(join(repo, '.git'), { recursive: true })
  const sub = join(repo, 'pkg')
  await mkdir(sub, { recursive: true })
  const roots = editableRoots({ cwd: sub }, { DSH_HOME: join(ROOT, 'h'), DSH_AGENTS_HOME: join(ROOT, 'a') })
  assert.equal(roots.includes(resolve(join(repo, '.dsh', 'skills'))), true)
  assert.equal(roots.includes(resolve(join(sub, '.dsh', 'skills'))), false)
})

test('unitOf：目录包的单元是目录，扁平技能是那个 .md', () => {
  const skills = join(ROOT, 'h', 'skills')
  assert.deepEqual(unitOf(join(skills, 'demo', 'SKILL.md')), { unit: join(skills, 'demo'), kind: 'dir' })
  assert.deepEqual(unitOf(join(skills, 'flat.md')), { unit: join(skills, 'flat.md'), kind: 'file' })
})

test('assertEditable：根下第一层通过，更深一层 / 根外 / .system 都拒绝', () => {
  const root = join(ROOT, 'h', 'skills')
  assert.doesNotThrow(() => assertEditable(join(root, 'demo'), [root]))
  assert.throws(() => assertEditable(join(root, 'vendor', 'demo'), [root]), /不在可编辑的根下/u)
  assert.throws(() => assertEditable(join(ROOT, 'h', '.system', 'demo'), [root]), /\.system/u)
  assert.throws(() => assertEditable(join(ROOT, 'elsewhere', 'demo'), [root]), /只能由提供它的包管理/u)
})

test('assertRestorable：父目录在可编辑根下才允许恢复，陈旧路径拒绝', async (t) => {
  const base = await tempDir(t)
  const root = join(base, 'skills')
  await mkdir(root, { recursive: true })
  await mkdir(join(root, 'demo'))

  assert.doesNotThrow(() => assertRestorable(join(root, 'demo'), [root]))
  assert.throws(
    () => assertRestorable(join(base, 'old-project', '.dsh', 'skills', 'demo'), [root]),
    /可编辑根之外/u,
  )
})

test('samePath：大小写变体按文件系统的真实行为判定，不按平台猜', async (t) => {
  const base = await tempDir(t)
  const root = join(base, 'Skills')
  await mkdir(root, { recursive: true })
  await mkdir(join(root, 'demo'))

  // 直接问文件系统：同一路径换个大小写还访问得到吗？
  // 这样 Windows / macOS（默认不敏感）与 Linux / 区分大小写的 APFS 卷各自断言自己的真实行为。
  let insensitive = true
  try {
    await stat(join(base, 'skills'))
  } catch {
    insensitive = false
  }

  const flipped = join(base, 'skills', 'demo')
  if (insensitive) {
    assert.doesNotThrow(() => assertRestorable(flipped, [root]))
  } else {
    assert.throws(() => assertRestorable(flipped, [root]), /可编辑根之外/u)
  }
})

test('writeIndex / readIndex：往返一致，坏 JSON 当空', async (t) => {
  const dir = await tempDir(t)
  const db = { dir }
  const entries = [{ id: '1-a', name: 'a', scope: 'public', kind: 'dir', origin: 'C:\\h\\skills\\a', at: 'T' }]
  await writeIndex(db, entries)
  assert.deepEqual(await readIndex(db), entries)

  await writeFile(join(trashRootOf(db), 'index.json'), '{ 坏 json')
  assert.deepEqual(await readIndex(db), [])
})

test('listTrash：按磁盘对账，索引缺失的条目 origin 为空', async (t) => {
  const dir = await tempDir(t)
  const db = { dir }
  const unit = join(trashRootOf(db), '10-demo')
  await mkdir(unit, { recursive: true })
  await writeFile(join(unit, 'SKILL.md'), '---\nname: demo\ndescription: d\n---\n')
  await writeIndex(db, [{ id: '10-demo', name: 'demo', scope: 'public', kind: 'dir', origin: 'C:\\h\\skills\\demo', at: 'T' }])
  await mkdir(join(trashRootOf(db), '99-manual'), { recursive: true })

  const rows = await listTrash(db)
  assert.equal(rows.length, 2)
  const demo = rows.find((entry) => entry.name === 'demo')
  assert.equal(demo.origin, 'C:\\h\\skills\\demo')
  assert.ok(demo.bytes > 0)
  const manual = rows.find((entry) => entry.id === '99-manual')
  assert.equal(manual.name, '（无索引）')
  assert.equal(manual.origin, null)
})

test('purgeTrash：删掉实体并从索引移除', async (t) => {
  const dir = await tempDir(t)
  const db = { dir }
  const unit = join(trashRootOf(db), '20-gone')
  await mkdir(unit, { recursive: true })
  await writeIndex(db, [{ id: '20-gone', name: 'gone', scope: 'public', kind: 'dir', origin: 'C:\\h\\skills\\gone', at: 'T' }])

  await purgeTrash(db, '20-gone')
  await assert.rejects(stat(unit), /ENOENT/u)
  assert.deepEqual(await readIndex(db), [])
})

test('purgeTrash：拒绝删禁用站之外的路径', async (t) => {
  const dir = await tempDir(t)
  await assert.rejects(purgeTrash({ dir }, join('..', '..', 'windows')), /拒绝删除禁用站之外的路径/u)
})

test('movePath：同卷 rename 后源不存在', async (t) => {
  const dir = await tempDir(t)
  const from = join(dir, 'from')
  await mkdir(from)
  await writeFile(join(from, 'SKILL.md'), 'x')
  const to = join(dir, 'to')
  await movePath(from, to)
  await assert.rejects(stat(from), /ENOENT/u)
  assert.ok((await stat(to)).isDirectory())
})