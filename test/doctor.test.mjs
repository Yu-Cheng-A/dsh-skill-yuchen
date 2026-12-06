import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { diagnoseRoots } from '../src/doctor.js'
import { makeDirLink } from '../support/helpers.mjs'

const LIMITS = { maxSkillBytes: 262144 }

async function fixtureRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-doctor-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const put = async (rel, text) => {
    const file = join(root, rel)
    await mkdir(join(file, '..'), { recursive: true }).catch(() => {})
    await writeFile(file, text, 'utf8')
  }

  await put('ok/SKILL.md', '---\nname: ok-skill\ndescription: 用于测试的诊断样本。\n---\n# ok\n')
  await put('no-front/SKILL.md', '# 没有 frontmatter\n')
  await put('legacy/SKILL.md', '---\nname: legacy\ndescription: 驼峰键\ndisableModelInvocation: true\n---\n')
  await put('bad-bool/SKILL.md', '---\nname: bad-bool\ndescription: 非法布尔\ndisable-model-invocation: maybe\n---\n')
  await put('cjk/SKILL.md', '---\nname: 中文技能\ndescription: 中文 name\n---\n')
  await put('nested/a/b/SKILL.md', '---\nname: deep-one\ndescription: 太深了\n---\n')
  await put('no-skill-md/notes.md', '# notes\n')
  await put('flat-ok.md', '---\nname: flat-ok\ndescription: 扁平文件样本。\n---\n# flat\n')
  await put('dup-a/SKILL.md', '---\nname: dup-skill\ndescription: 第一个\n---\n')
  await put('dup-b/SKILL.md', '---\nname: dup-skill\ndescription: 第二个\n---\n')
  await put('huge/SKILL.md', `---\nname: huge-skill\ndescription: 大正文\n---\n${'x'.repeat(9000)}`)
  return root
}

test('diagnoseRoots：一次报出各类问题，且每个 issue 都有 code/name/path', async (t) => {
  const root = await fixtureRoot(t)
  const { issues, duplicates, scanned } = await diagnoseRoots([root], LIMITS)
  const codes = new Set(issues.map((item) => item.code))

  assert.equal(scanned.length, 1)
  for (const expected of [
    'no-frontmatter',
    'legacy-key',
    'bad-boolean',
    'bad-name',
    'nested-too-deep',
    'no-skill-md',
    'body-too-large',
    'name-dir-mismatch',
  ]) {
    assert.equal(codes.has(expected), true, `缺少 ${expected}`)
  }

  for (const item of issues) {
    assert.equal(typeof item.code, 'string')
    assert.equal(typeof item.name, 'string')
    assert.equal(typeof item.path, 'string')
    assert.ok(item.path.startsWith(root))
  }

  assert.equal(duplicates.length, 1)
  assert.equal(duplicates[0].name, 'dup-skill')
  assert.equal(duplicates[0].paths.length, 2)
  assert.equal(duplicates[0].effective, null)
})

test('diagnoseRoots：正文结构检查重复标题、空章节与缺失引用', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-doctor-content-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const skill = join(root, 'content', 'SKILL.md')
  await mkdir(join(root, 'content', 'references'), { recursive: true })
  await writeFile(
    skill,
    [
      '---',
      'name: content-check',
      'description: 用于检查正文结构与引用。',
      '---',
      '# 标题',
      '',
      '## 安装',
      '',
      '## 安装',
      '',
      '## 空章节',
      '',
      '## 参考',
      '见 `references/missing.md` 和 [指南](references/guide.md)。',
      '',
    ].join('\n'),
    'utf8',
  )
  await writeFile(join(root, 'content', 'references', 'guide.md'), '# guide\n', 'utf8')

  const { issues } = await diagnoseRoots([root], LIMITS)
  const codes = issues.map((item) => item.code)
  assert.equal(codes.includes('duplicate-heading'), true)
  assert.equal(codes.includes('empty-section'), true)
  const missing = issues.find((item) => item.code === 'missing-reference')
  assert.ok(missing !== undefined)
  assert.match(missing.message, /references\/missing\.md/u)
  assert.equal(
    issues.some((item) => item.code === 'missing-reference' && /guide\.md/u.test(item.message)),
    false,
  )
})

test('diagnoseRoots：父标题下只有子标题时不算空章节', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-doctor-nested-section-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'nested', 'SKILL.md')
  await mkdir(join(root, 'nested'), { recursive: true })
  await writeFile(
    file,
    [
      '---',
      'name: nested',
      'description: 用于检查父子标题的空章节判断。',
      '---',
      '## 父章节',
      '### 子章节',
      '这里有内容。',
      '## 真空章节',
      '## 下一节',
      '这里也有内容。',
      '',
    ].join('\n'),
    'utf8',
  )

  const { issues } = await diagnoseRoots([root], LIMITS)
  const empty = issues.filter((item) => item.code === 'empty-section')
  assert.equal(empty.length, 1)
  assert.match(empty[0].message, /真空章节/u)
})

test('diagnoseRoots：根不存在时静默跳过，不报问题', async (t) => {
  const missing = join(await fixtureRoot(t), 'no-such-root')
  const result = await diagnoseRoots([missing], LIMITS)
  assert.deepEqual(result.issues, [])
  assert.deepEqual(result.scanned, [])
})

test('diagnoseRoots：超过单技能上限报 too-large', async (t) => {
  const root = await fixtureRoot(t)
  const { issues } = await diagnoseRoots([root], { maxSkillBytes: 100 })
  assert.equal(issues.some((item) => item.code === 'too-large'), true)
})

test('diagnoseRoots：scripts/ 目录记 warn', async (t) => {
  const root = await fixtureRoot(t)
  await mkdir(join(root, 'ok', 'scripts'), { recursive: true })
  await writeFile(join(root, 'ok', 'scripts', 'run.ps1'), 'Write-Output 1')
  const { issues } = await diagnoseRoots([root], LIMITS)
  const hit = issues.find((item) => item.code === 'scripts-untrusted')
  assert.ok(hit !== undefined)
  assert.equal(hit.severity, 'warn')
  assert.match(hit.message, /不影响加载；不用脚本可删 scripts\/ 清除/u)
})

test('diagnoseRoots：legacy-key 的文案与官方一致', async (t) => {
  const root = await fixtureRoot(t)
  await writeFile(
    join(root, 'legacy', 'SKILL.md'),
    '---\nname: legacy\ndescription: 驼峰键\ndisableModelInvocation: true\n---\n',
  )
  const { issues } = await diagnoseRoots([root], LIMITS)
  const hit = issues.find((item) => item.code === 'legacy-key')
  assert.match(hit.message, /frontmatter field "disableModelInvocation" is unsupported; use "disable-model-invocation"/u)
})

test('diagnoseRoots：根下第一层是软链时报 error symlink', async (t) => {
  const root = await fixtureRoot(t)
  try {
    await makeDirLink(join(root, 'ok'), join(root, 'linked-skill'))
  } catch (error) {
    t.skip(`当前环境建不了目录链接，跳过：${error.code ?? error.message}`)
    return
  }
  const { issues } = await diagnoseRoots([root], LIMITS)
  const hit = issues.find((item) => item.code === 'symlink' && item.name === 'linked-skill')
  assert.ok(hit !== undefined, '应当报 symlink，而不是把链接当成真目录继续读')
  assert.equal(hit.severity, 'error')
})