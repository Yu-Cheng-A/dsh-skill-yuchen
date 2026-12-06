import assert from 'node:assert/strict'
import test from 'node:test'

import { BODY_WARN_BYTES, diffLines, planOptimize, splitDocument, splitSections } from '../src/optimize.js'

function bytes(text) {
  return Buffer.byteLength(text, 'utf8')
}

function longSkill({ extra = '' } = {}) {
  return `---\nname: big-skill\ndescription: 一个正文很长的测试技能，用来验证自动拆分。\n---\n\n# Big Skill\n\n这是简介，应该留在 SKILL.md。\n\n## 快速开始\n\n${'开始步骤\n'.repeat(80)}\n\n## 示例\n\nEXAMPLE_MARKER\n${'示例内容\n'.repeat(2000)}\n\n## API 参考\n\nAPI_MARKER\n${'接口说明\n'.repeat(2000)}\n${extra}`
}

test('diffLines：没有变化返回空，改一行只报删/加', () => {
  assert.deepEqual(diffLines('a\nb\n', 'a\nb\n').lines, [])
  const diff = diffLines('a\nb\nc\n', 'a\nB\nc\n')
  assert.equal(diff.removed, 1)
  assert.equal(diff.added, 1)
  assert.deepEqual(
    diff.lines.map((line) => [line.type, line.oldLine, line.newLine, line.text]),
    [
      ['del', 2, null, 'b'],
      ['add', null, 2, 'B'],
    ],
  )
})

test('diffLines：超出上限时两侧都保留并标记 truncated', () => {
  const before = Array.from({ length: 20 }, (_, index) => `old-${index}`).join('\n')
  const after = Array.from({ length: 20 }, (_, index) => `new-${index}`).join('\n')
  const diff = diffLines(before, after, { maxLines: 8 })
  assert.equal(diff.truncated, true)
  assert.equal(diff.lines.length, 8)
  assert.equal(diff.lines.filter((line) => line.type === 'del').length, 4)
  assert.equal(diff.lines.filter((line) => line.type === 'add').length, 4)
})

test('splitDocument：拆出 frontmatter、正文与 BOM 标记', () => {
  const doc = splitDocument('\uFEFF---\nname: a\ndescription: 描述够长\n---\n\n# A\n')
  assert.equal(doc.bom, true)
  assert.equal(doc.frontmatter, '---\nname: a\ndescription: 描述够长\n---')
  assert.match(doc.body, /# A/u)
})

test('splitSections：代码围栏里的 ## 不算章节', () => {
  const { sections } = splitSections('\n# A\n\n```md\n## 不是章节\n```\n\n## 真章节\n内容\n')
  assert.deepEqual(sections.map((section) => section.heading), ['真章节'])
})

test('planOptimize：短正文不动', () => {
  const plan = planOptimize('---\nname: a\ndescription: 描述够长\n---\n\n# A\n\n短内容\n')
  assert.equal(plan.changed, false)
  assert.equal(plan.moved.length, 0)
  assert.match(plan.reason, /未超过/u)
})

test('planOptimize：只去 BOM，不改正文', () => {
  const text = '\uFEFF---\nname: a\ndescription: 描述够长\n---\n\n# A\n\n短内容\n'
  const plan = planOptimize(text)
  assert.equal(plan.changed, true)
  assert.equal(plan.bomRemoved, true)
  assert.equal(plan.nextText.startsWith('\uFEFF'), false)
  assert.equal(plan.beforeBytes, plan.afterBytes)
})

test('planOptimize：超长正文拆到 references，主流程留下', () => {
  const text = longSkill()
  assert.ok(bytes(splitDocument(text).body) > BODY_WARN_BYTES)
  const plan = planOptimize(text)

  assert.equal(plan.changed, true)
  assert.ok(plan.afterBytes <= BODY_WARN_BYTES)
  assert.ok(plan.moved.length > 0)
  assert.ok(plan.kept.includes('快速开始'))
  assert.match(plan.nextText, /## 详细参考（按需读取）/u)
  assert.doesNotMatch(plan.nextText, /EXAMPLE_MARKER/u)
  assert.match(plan.nextText, /快速开始/u)

  const example = plan.files.find((file) => file.text.includes('EXAMPLE_MARKER'))
  const api = plan.files.find((file) => file.text.includes('API_MARKER'))
  assert.ok(example !== undefined)
  assert.ok(api !== undefined)
  assert.ok(plan.nextText.includes(`references/${example.path.replace('references/', '')}`))
  assert.ok(example.text.includes('## 示例'))
})

test('planOptimize：扁平 .md 不能拆 references', () => {
  const plan = planOptimize(longSkill(), { form: 'flat' })
  assert.equal(plan.changed, false)
  assert.match(plan.reason, /扁平 \.md/u)
})

test('planOptimize：超长部分都在核心章节时明确拒绝', () => {
  const text = `---\nname: core-only\ndescription: 核心章节很长，自动拆分不安全。\n---\n\n# Core\n\n## 快速开始\n${'核心步骤\n'.repeat(2000)}\n`
  const plan = planOptimize(text)
  assert.equal(plan.changed, false)
  assert.match(plan.reason, /核心章节/u)
})
