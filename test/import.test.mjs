/**
 * 导入模块的单元测试：只测 src/import.js 里的纯函数/文件操作，
 * 不启动插件、不碰官方注册表（那部分在 tools.test.mjs 里用假 ctx 覆盖）。
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  copyTree,
  extractZip,
  findExisting,
  freeName,
  isValidSkillName,
  makeStage,
  parseFrontmatter,
  pathKind,
  readSkillMeta,
  rewriteSkillName,
  scanCandidates,
  skillsRootOf,
  stageSingleFile,
  walk,
} from '../src/import.js'
import { buildZip, makeDirLink, SKILL_TEXT } from '../support/helpers.mjs'

const LIMITS = { maxSkillBytes: 262_144, maxBundleBytes: 10_485_760 }

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-import-'))
  t.after(() => rm(dir, { recursive: true, force: true }).catch(() => {}))
  return dir
}

async function putSkill(dir, name, description = '描述') {
  await mkdir(dir, { recursive: true })
  const file = join(dir, 'SKILL.md')
  await writeFile(file, `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`, 'utf8')
  return file
}

// ---------------------------------------------------------------------------
// 名字与根
// ---------------------------------------------------------------------------

test('isValidSkillName：只接受小写 kebab-case', () => {
  for (const name of ['a', 'abc', 'a-b', 'a1-b2', 'x-9']) assert.equal(isValidSkillName(name), true, name)
  for (const name of ['', 'A', 'a_b', '中文', '-a', 'a-', 'a--b', 'a b']) {
    assert.equal(isValidSkillName(name), false, name)
  }
})

test('skillsRootOf：public 走 DSH_HOME，toolbox 走 cwd', async (t) => {
  const cwd = await tempDir(t)
  const home = join(cwd, 'home')
  assert.equal(skillsRootOf('public', undefined, { DSH_HOME: home }), join(home, 'skills'))
  assert.equal(skillsRootOf('public', undefined, {}), join(homedir(), '.dsh', 'skills'))
  assert.equal(skillsRootOf('toolbox', cwd, {}), join(cwd, '.dsh', 'skills'))
  assert.throws(() => skillsRootOf('toolbox', undefined, {}), /cwd/u)
  assert.throws(() => skillsRootOf('nope', cwd, {}), /作用域/u)
})

test('skillsRootOf：cwd 在 git 仓库子目录时落在仓库根（和官方 provider 一致）', async (t) => {
  const repo = await tempDir(t)
  await mkdir(join(repo, '.git'), { recursive: true })
  const sub = join(repo, 'packages', 'app')
  await mkdir(sub, { recursive: true })
  // 官方扫的是 <projectRoot>/.dsh/skills；按 cwd 拼会写到一个永远扫不到的位置
  assert.equal(skillsRootOf('toolbox', sub, {}), join(repo, '.dsh', 'skills'))

  // worktree / submodule 的 .git 是普通文件，也算
  const worktree = await tempDir(t)
  await writeFile(join(worktree, '.git'), 'gitdir: /somewhere\n', 'utf8')
  assert.equal(skillsRootOf('toolbox', join(worktree, 'src'), {}), join(worktree, '.dsh', 'skills'))
})

// ---------------------------------------------------------------------------
// frontmatter
// ---------------------------------------------------------------------------

test('parseFrontmatter：基础字段、引号、CRLF、BOM 都能吃', () => {
  assert.deepEqual(parseFrontmatter('---\nname: a\ndescription: b\n---\nbody'), {
    name: 'a',
    description: 'b',
  })
  assert.equal(parseFrontmatter('---\r\nname: a\r\n---\r\n').name, 'a')
  assert.equal(parseFrontmatter('\uFEFF---\nname: a\n---\n').name, 'a')
  assert.equal(parseFrontmatter('---\nname: "a b"\n---\n').name, 'a b')
})

test('parseFrontmatter：块标量与多行值', () => {
  const front = parseFrontmatter('---\nname: a\ndescription: |\n  第一行\n  第二行\n---\n')
  assert.match(front.description, /第一行\n第二行/u)
})

test('parseFrontmatter：行内注释按 YAML 规则剥掉，C# 与 issue#3 不被误伤', () => {
  const front = parseFrontmatter(
    ['---', 'name: pdf-tool # 这是注释', 'description: 处理 C# 与 issue#3 这类内容', '---', ''].join('\n'),
  )
  assert.equal(front.name, 'pdf-tool')
  assert.equal(front.description, '处理 C# 与 issue#3 这类内容')
})

test('parseFrontmatter：块标量指示符后的注释也剥；引号里的 # 保留', () => {
  const block = parseFrontmatter(['---', 'description: | # 说明', '  第一行', '  第二行', '---'].join('\n'))
  assert.equal(block.description, '第一行\n第二行')
  assert.equal(parseFrontmatter('---\nname: "a # b"\n---\n').name, 'a # b')
})

test('readSkillMeta：name 带行内注释的 SKILL.md 能正常导入', async (t) => {
  const dir = join(await tempDir(t), 'alpha')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), '---\nname: alpha # 注释\ndescription: 描述\n---\n# alpha\n', 'utf8')
  const meta = await readSkillMeta(dir, LIMITS)
  assert.equal(meta.name, 'alpha')
})

test('parseFrontmatter：没有 frontmatter / 未闭合返回空对象', () => {
  assert.deepEqual(parseFrontmatter('# 只有正文'), {})
  assert.deepEqual(parseFrontmatter('---\nname: a\n'), {})
})

// ---------------------------------------------------------------------------
// 读元数据 / 改名
// ---------------------------------------------------------------------------

test('readSkillMeta：读出 name/description/bytes', async (t) => {
  const dir = join(await tempDir(t), 'alpha')
  await putSkill(dir, 'alpha', '第一个技能')
  const meta = await readSkillMeta(dir, LIMITS)
  assert.equal(meta.name, 'alpha')
  assert.equal(meta.description, '第一个技能')
  assert.equal(meta.bytes, (await readFile(join(dir, 'SKILL.md'))).length)
  assert.equal(meta.frontmatter.name, 'alpha')
})

test('readSkillMeta：缺 name / 非法 name / 缺 description / 过大都拒绝', async (t) => {
  const root = await tempDir(t)
  const missing = join(root, 'missing')
  await mkdir(missing, { recursive: true })
  await writeFile(join(missing, 'SKILL.md'), '---\ndescription: 没有名字\n---\n', 'utf8')
  await assert.rejects(readSkillMeta(missing, LIMITS), /缺少 name/u)

  const bad = join(root, 'bad')
  await putSkill(bad, '中文技能')
  await assert.rejects(readSkillMeta(bad, LIMITS), /kebab-case/u)

  const noDesc = join(root, 'nodesc')
  await mkdir(noDesc, { recursive: true })
  await writeFile(join(noDesc, 'SKILL.md'), '---\nname: nodesc\n---\n', 'utf8')
  await assert.rejects(readSkillMeta(noDesc, LIMITS), /缺少 description/u)

  const big = join(root, 'big')
  await putSkill(big, 'big')
  await assert.rejects(readSkillMeta(big, { ...LIMITS, maxSkillBytes: 10 }), /过大/u)
})

test('rewriteSkillName：改写 name 行并保留 BOM', async (t) => {
  const dir = join(await tempDir(t), 'alpha')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), '\uFEFF---\r\nname: alpha\r\ndescription: 描述\r\n---\r\n# alpha\r\n', 'utf8')
  await rewriteSkillName(dir, 'alpha-2')
  const text = await readFile(join(dir, 'SKILL.md'), 'utf8')
  assert.ok(text.startsWith('\uFEFF---'))
  assert.match(text, /^name: alpha-2$/mu)
})

test('rewriteSkillName：定位不到 frontmatter / name 行时拒绝', async (t) => {
  const dir = join(await tempDir(t), 'broken')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), '# 没有 frontmatter\n', 'utf8')
  await assert.rejects(rewriteSkillName(dir, 'x'), /无法定位/u)
  await writeFile(join(dir, 'SKILL.md'), '---\ndescription: 没有 name\n---\n', 'utf8')
  await assert.rejects(rewriteSkillName(dir, 'x'), /没有 name 行/u)
})

// ---------------------------------------------------------------------------
// 候选扫描
// ---------------------------------------------------------------------------

test('scanCandidates：一层子目录优先，根上的 SKILL.md 也算候选', async (t) => {
  const stage = await tempDir(t)
  await putSkill(join(stage, 'gamma'), 'gamma', '第一个候选')
  await putSkill(join(stage, 'delta'), 'delta', '第二个候选')
  const found = await scanCandidates(stage)
  assert.deepEqual(found.map((c) => c.name).sort(), ['delta', 'gamma'])
  assert.deepEqual(found.map((c) => c.rel).sort(), ['delta', 'gamma'])
  assert.equal(found.every((c) => c.dir !== undefined && c.error === undefined), true)
})

test('scanCandidates：根上的 SKILL.md 用 rel="." 表示', async (t) => {
  const stage = await tempDir(t)
  await putSkill(stage, 'solo')
  const found = await scanCandidates(stage)
  assert.equal(found.length, 1)
  assert.equal(found[0].name, 'solo')
  assert.equal(found[0].rel, '.')
  assert.equal(found[0].dir, stage)
})

test('scanCandidates：没有目录包时才把根上的 *.md 当扁平候选', async (t) => {
  const stage = await tempDir(t)
  await writeFile(join(stage, 'aa.md'), SKILL_TEXT.replace('demo-skill', 'aa'), 'utf8')
  await writeFile(join(stage, 'bb.md'), SKILL_TEXT.replace('demo-skill', 'bb'), 'utf8')
  const found = await scanCandidates(stage)
  assert.deepEqual(found.map((c) => c.name).sort(), ['aa', 'bb'])
  assert.equal(found.every((c) => c.dir === undefined), true)
})

test('scanCandidates：目录包存在时忽略根上的 *.md', async (t) => {
  const stage = await tempDir(t)
  await putSkill(join(stage, 'gamma'), 'gamma')
  await writeFile(join(stage, 'stray.md'), SKILL_TEXT, 'utf8')
  const found = await scanCandidates(stage)
  assert.deepEqual(found.map((c) => c.name), ['gamma'])
})

test('scanCandidates：单层包装（GitHub zip）自动下沉一层，rel 带前缀', async (t) => {
  const stage = await tempDir(t)
  await putSkill(join(stage, 'repo-main', 'skill-x'), 'skill-x')
  await writeFile(join(stage, 'repo-main', 'README.md'), '# 不是技能\n', 'utf8')
  const found = await scanCandidates(stage)
  assert.equal(found.length, 1)
  assert.equal(found[0].name, 'skill-x')
  assert.equal(found[0].rel, 'repo-main/skill-x')
  assert.equal(found[0].dir, join(stage, 'repo-main', 'skill-x'))
})

test('scanCandidates：只下沉一层，两层包装仍然找不到（不替用户乱猜）', async (t) => {
  const stage = await tempDir(t)
  await putSkill(join(stage, 'a', 'b', 'skill-y'), 'skill-y')
  const found = await scanCandidates(stage)
  assert.deepEqual(found, [])
})

// ---------------------------------------------------------------------------
// 冲突与命名
// ---------------------------------------------------------------------------

test('findExisting：目录包与扁平 .md 都算同名', async (t) => {
  const root = await tempDir(t)
  await putSkill(join(root, 'alpha'), 'alpha')
  await writeFile(join(root, 'beta.md'), SKILL_TEXT.replace('demo-skill', 'beta'), 'utf8')
  assert.equal(await findExisting(root, 'alpha'), join(root, 'alpha'))
  assert.equal(await findExisting(root, 'beta'), join(root, 'beta.md'))
  assert.equal(await findExisting(root, 'gamma'), undefined)
})

test('freeName：原名空闲返回原名，占用则顺延到第一个空位', async (t) => {
  const root = await tempDir(t)
  assert.equal(await freeName(root, 'alpha'), 'alpha')
  await putSkill(join(root, 'alpha'), 'alpha')
  assert.equal(await freeName(root, 'alpha'), 'alpha-2')
  await putSkill(join(root, 'alpha-2'), 'alpha-2')
  assert.equal(await freeName(root, 'alpha'), 'alpha-3')
})

// ---------------------------------------------------------------------------
// 来源类型
// ---------------------------------------------------------------------------

test('pathKind：目录 / zip / 单个 md / 其它', async (t) => {
  const root = await tempDir(t)
  const dir = join(root, 'pkg')
  await mkdir(dir)
  assert.equal(await pathKind(dir), 'dir')
  await writeFile(join(root, 'a.zip'), buildZip([{ name: 'a.txt', data: 'x' }]))
  assert.equal(await pathKind(join(root, 'a.zip')), 'zip')
  await writeFile(join(root, 'a.md'), SKILL_TEXT, 'utf8')
  assert.equal(await pathKind(join(root, 'a.md')), 'file')
  await writeFile(join(root, 'a.txt'), 'x', 'utf8')
  await assert.rejects(pathKind(join(root, 'a.txt')), /必须是 \.zip 或 \.md/u)
  await assert.rejects(pathKind(join(root, 'nope')), /找不到来源/u)
})

test('pathKind：来源本身是软链时拒绝（不跟随）', async (t) => {
  const root = await tempDir(t)
  const target = join(root, 'real-pkg')
  await mkdir(target)
  const link = join(root, 'linked-pkg')
  try {
    await makeDirLink(target, link)
  } catch (error) {
    t.skip(`当前环境建不了目录链接，跳过：${error.code ?? error.message}`)
    return
  }
  await assert.rejects(pathKind(link), /软链/u)
})

// ---------------------------------------------------------------------------
// 遍历与解压
// ---------------------------------------------------------------------------

test('walk：统计文件数/字节数，识别 scripts 目录', async (t) => {
  const root = await tempDir(t)
  await mkdir(join(root, 'references'), { recursive: true })
  await mkdir(join(root, 'scripts'), { recursive: true })
  await writeFile(join(root, 'SKILL.md'), 'x'.repeat(10))
  await writeFile(join(root, 'references', 'notes.md'), 'y'.repeat(20))
  await writeFile(join(root, 'scripts', 'run.ps1'), 'z'.repeat(5))
  const acc = await walk(root, LIMITS)
  assert.equal(acc.files, 3)
  assert.equal(acc.bytes, 35)
  assert.equal(acc.hasScripts, true)
})

test('walk：文件数超上限时拒绝；软链拒绝', async (t) => {
  const root = await tempDir(t)
  await writeFile(join(root, 'a.txt'), 'a')
  await writeFile(join(root, 'b.txt'), 'b')
  await assert.rejects(walk(root, { ...LIMITS, maxFiles: 1 }), /文件过多/u)

  // Windows 上走 junction（不需要管理员），POSIX 上是普通 symlink
  const target = join(root, 'real-dir')
  await mkdir(target)
  await writeFile(join(target, 'x.txt'), 'x')
  try {
    await makeDirLink(target, join(root, 'linked'))
  } catch (error) {
    t.skip(`当前环境建不了目录链接，跳过：${error.code ?? error.message}`)
    return
  }
  await assert.rejects(walk(root, LIMITS), /软链/u)
})

test('extractZip：stored 与 deflate 都能还原', async (t) => {
  const dir = await tempDir(t)
  const zip = buildZip([
    { name: 'alpha/SKILL.md', data: SKILL_TEXT, method: 0 },
    { name: 'alpha/references/notes.md', data: '这是随机内容 '.repeat(20), method: 8 },
  ])
  const total = await extractZip(zip, dir, LIMITS)
  assert.ok(total > 0)
  assert.equal(await readFile(join(dir, 'alpha', 'SKILL.md'), 'utf8'), SKILL_TEXT)
  assert.match(await readFile(join(dir, 'alpha', 'references', 'notes.md'), 'utf8'), /这是随机内容/u)
})

test('extractZip：绝对路径 / 路径穿越 / 加密条目都拒绝', async (t) => {
  const dir = await tempDir(t)
  await assert.rejects(
    extractZip(buildZip([{ name: 'x', data: 'x', absolute: true }]), dir, LIMITS),
    /绝对路径/u,
  )
  await assert.rejects(
    extractZip(buildZip([{ name: '../escape.txt', data: 'x' }]), dir, LIMITS),
    /非法路径/u,
  )
  await assert.rejects(
    extractZip(buildZip([{ name: 'a.txt', data: 'x', encrypted: true }]), dir, LIMITS),
    /加密/u,
  )
})

test('extractZip：按声明的解压大小预检，zip 炸弹不进入内存', async (t) => {
  const dir = await tempDir(t)
  const limits = { maxSkillBytes: 262_144, maxBundleBytes: 4_096 }
  // 200 KB 的 'A' 高度可压：压缩后只有几百字节，声明的大小会先把它挡住。
  // 断言必须是"解压前"那条文案——只匹配 /整包上限/ 的话，旧代码（解压后才发现）也会通过。
  await assert.rejects(
    extractZip(buildZip([{ name: 'bomb.txt', data: Buffer.alloc(200_000, 0x41), method: 8 }]), dir, limits),
    /条目解压后过大（声明 200000 字节/u,
  )
  assert.deepEqual(await readdir(dir), [])
})

test('extractZip：声明值撒谎时 maxOutputLength 兜底', async (t) => {
  const dir = await tempDir(t)
  const limits = { maxSkillBytes: 262_144, maxBundleBytes: 4_096 }
  const zip = buildZip([
    { name: 'bomb.txt', data: Buffer.alloc(200_000, 0x41), method: 8, declaredSize: 10 },
  ])
  await assert.rejects(extractZip(zip, dir, limits), /条目解压后超过整包上限/u)
  assert.deepEqual(await readdir(dir), [])
})

// ---------------------------------------------------------------------------
// 临时区与复制
// ---------------------------------------------------------------------------

test('makeStage：建同卷临时区，并清掉上一次的同名残留', async (t) => {
  const root = await tempDir(t)
  const first = await makeStage(root, 'abc')
  await writeFile(join(first, 'incoming', 'stale.txt'), 'x')
  const second = await makeStage(root, 'abc')
  assert.equal(second, first)
  assert.deepEqual(await readdir(join(second, 'incoming')), [])
})

test('stageSingleFile：单个 .md 包装成 <name>/SKILL.md', async (t) => {
  const root = await tempDir(t)
  const stage = await makeStage(root, 'one')
  const source = join(root, 'solo.md')
  await writeFile(source, SKILL_TEXT.replace('demo-skill', 'solo'), 'utf8')
  const dir = await stageSingleFile(source, stage)
  assert.equal(dir, join(stage, 'incoming', 'solo'))
  assert.match(await readFile(join(dir, 'SKILL.md'), 'utf8'), /^name: solo$/mu)

  await writeFile(join(root, 'bad.md'), '---\nname: 中文\ndescription: x\n---\n', 'utf8')
  await assert.rejects(stageSingleFile(join(root, 'bad.md'), stage), /kebab-case/u)
})

test('copyTree：递归复制并保留子目录', async (t) => {
  const root = await tempDir(t)
  const from = join(root, 'from')
  const to = join(root, 'to')
  await mkdir(join(from, 'references'), { recursive: true })
  await writeFile(join(from, 'SKILL.md'), 'a')
  await writeFile(join(from, 'references', 'notes.md'), 'b')
  await copyTree(from, to)
  assert.equal(await readFile(join(to, 'SKILL.md'), 'utf8'), 'a')
  assert.equal(await readFile(join(to, 'references', 'notes.md'), 'utf8'), 'b')
})

test('copyTree：源目录里夹着软链时整棵树拒绝', async (t) => {
  const base = await tempDir(t)
  const from = join(base, 'from')
  const to = join(base, 'to')
  const outside = join(base, 'outside')
  await mkdir(from, { recursive: true })
  await mkdir(to, { recursive: true })
  await mkdir(outside, { recursive: true })
  await writeFile(join(from, 'SKILL.md'), 'a')
  try {
    // 指向 from 外面：链接指回自己父目录会在清理时形成环，测试不该埋这种雷
    await makeDirLink(outside, join(from, 'linked'))
  } catch (error) {
    t.skip(`当前环境建不了目录链接，跳过：${error.code ?? error.message}`)
    return
  }
  await assert.rejects(copyTree(from, to), /软链/u)
})