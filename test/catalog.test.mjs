/**
 * 磁盘 catalog 的单元测试。
 *
 * 重点回归：readSidecar 返回的是 Map<id, entry>，早先 catalogOf 按数组遍历，
 * 昵称 / 中文介绍 / i18nState 在面板里全丢。这里同时覆盖真实 sidecar 文件
 * （走 readSidecar 的 Map 路径）和 options.sidecar 传数组的兼容路径。
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const STUBS = {
  '@deepseek-ai/dsh-tools': join(here, '..', 'support', 'stubs', 'dsh-tools.mjs'),
  '@deepseek-ai/dsh-skill': join(here, '..', 'support', 'stubs', 'dsh-skill.mjs'),
  // catalog → i18n → dsh-llm；CI 不装 node_modules，必须给桩。
  '@deepseek-ai/dsh-llm': join(here, '..', 'support', 'stubs', 'dsh-llm.mjs'),
}
registerHooks({
  resolve(specifier, context, next) {
    const stub = STUBS[specifier]
    if (stub !== undefined) return { url: pathToFileURL(stub).href, shortCircuit: true }
    return next(specifier, context)
  },
})

const { catalogGroups, catalogOf, parseFrontmatter } = await import('../src/catalog.js')

async function fixture(t) {
  const sandbox = await mkdtemp(join(tmpdir(), 'dsh-catalog-'))
  t.after(() => rm(sandbox, { recursive: true, force: true }).catch(() => {}))
  const home = join(sandbox, 'home')
  const agents = join(sandbox, 'agents')
  const project = join(sandbox, 'project')
  const roots = [
    join(home, 'skills'),
    join(agents, 'skills'),
    join(project, '.dsh', 'skills'),
    join(project, '.agents', 'skills'),
  ]
  for (const root of roots) await mkdir(root, { recursive: true })
  await mkdir(join(project, '.git'), { recursive: true })
  await mkdir(join(home, 'dsh-skill'), { recursive: true })

  const skill = (root, dir, name, extra = '') =>
    writeFile(join(root, dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} 的描述\n${extra}---\n# ${name}\n`, 'utf8')
  await mkdir(join(roots[0], 'alpha'), { recursive: true })
  await skill(roots[0], 'alpha', 'alpha')
  await mkdir(join(roots[1], 'beta'), { recursive: true })
  await skill(roots[1], 'beta', 'beta')
  await mkdir(join(roots[2], 'gamma'), { recursive: true })
  await skill(roots[2], 'gamma', 'gamma')
  await mkdir(join(roots[3], 'delta'), { recursive: true })
  await skill(roots[3], 'delta', 'delta')
  // 扁平 .md 也算一个技能
  await writeFile(join(roots[0], 'flat.md'), '---\nname: flat\ndescription: 扁平技能\n---\n# flat\n', 'utf8')
  // 没有 frontmatter 的目录：应跳过
  await mkdir(join(roots[0], 'broken'), { recursive: true })
  await writeFile(join(roots[0], 'broken', 'SKILL.md'), '# 没有头部\n', 'utf8')
  // 点目录：应跳过
  await mkdir(join(roots[0], '.system', 'hidden'), { recursive: true })
  await writeFile(join(roots[0], '.system', 'hidden', 'SKILL.md'), '---\nname: hidden\ndescription: 不该出现\n---\n', 'utf8')

  return { sandbox, home, agents, project, env: { DSH_HOME: home, DSH_AGENTS_HOME: agents } }
}

test('parseFrontmatter：读单行字段、去引号、跳过注释与空值', () => {
  const { fields, body } = parseFrontmatter(
    '---\nname: "pdf"\ndescription: \'做 PDF\'\n# 这是注释\nwhen-to-use: 用户要导出时\ndisable-model-invocation: true\nempty:\n---\n正文\n',
  )
  assert.deepEqual(fields, {
    name: 'pdf',
    description: '做 PDF',
    'when-to-use': '用户要导出时',
    'disable-model-invocation': 'true',
  })
  assert.match(body, /正文/u)
  assert.deepEqual(parseFrontmatter('# 没有头部').fields, {})
})

test('parseFrontmatter：`>` 折行块标量合成一段，`|` 保留换行（回归）', () => {
  const folded = parseFrontmatter(
    '---\nname: game-ui-ux\ndescription: >\n  第一行说明，\n  接着第二行。\n\n  另起一段。\nwhen-to-use: 做 HUD 时\n---\n正文\n',
  )
  assert.equal(folded.fields.description, '第一行说明， 接着第二行。\n另起一段。')
  assert.equal(folded.fields['when-to-use'], '做 HUD 时')

  const literal = parseFrontmatter('---\nname: x\ndescription: |-\n  a\n  b\n---\n')
  assert.equal(literal.fields.description, 'a\nb')

  // 块标量后面没有别的键时也要正常收尾
  const tail = parseFrontmatter('---\nname: y\ndescription: >\n  只有一个块\n---\n')
  assert.equal(tail.fields.description, '只有一个块')
})

test('catalogOf：扫四根，跳过点目录与无 frontmatter 的项', async (t) => {
  const { project, env } = await fixture(t)
  const rows = await catalogOf({ cwd: project }, { env })
  assert.deepEqual(rows.map((row) => row.name), ['alpha', 'beta', 'delta', 'flat', 'gamma'])
  assert.equal(rows.find((row) => row.name === 'alpha').source, 'user-dsh')
  assert.equal(rows.find((row) => row.name === 'alpha').scope, 'public')
  assert.equal(rows.find((row) => row.name === 'gamma').source, 'project-dsh')
  assert.equal(rows.find((row) => row.name === 'gamma').scope, 'toolbox')
  assert.equal(typeof rows.find((row) => row.name === 'flat').path, 'string')
  assert.equal(rows.every((row) => row.displayName === null), true)
})

test('catalogOf：没有 cwd 只扫用户根，不混入项目技能', async (t) => {
  const { env } = await fixture(t)
  const rows = await catalogOf({}, { env })
  assert.deepEqual(rows.map((row) => row.name), ['alpha', 'beta', 'flat'])
})

test('catalogOf：readSidecar 的 Map 会合并昵称（回归）', async (t) => {
  const { home, project, env } = await fixture(t)
  // 手写 sidecar 文件，走 catalogOf 内部的 readSidecar(dbOf(env)) 真实路径
  await writeFile(
    join(home, 'dsh-skill', 'public__alpha.json'),
    JSON.stringify({
      id: 'public:alpha',
      displayName: '阿尔法',
      displayDescription: '中文介绍',
      i18nState: 'manual',
      sourceKey: 'deadbeef',
    }),
    'utf8',
  )
  const rows = await catalogOf({ cwd: project }, { env })
  const alpha = rows.find((row) => row.name === 'alpha')
  assert.equal(alpha.displayName, '阿尔法')
  assert.equal(alpha.displayDescription, '中文介绍')
  assert.equal(alpha.i18nState, 'manual')
  assert.equal(rows.find((row) => row.name === 'beta').displayName, null)
})

test('catalogOf：options.sidecar 传数组也兼容', async (t) => {
  const { project, env } = await fixture(t)
  const rows = await catalogOf({ cwd: project }, {
    env,
    sidecar: [{ id: 'toolbox:gamma', displayName: '伽马', i18nState: 'auto' }],
  })
  const gamma = rows.find((row) => row.name === 'gamma')
  assert.equal(gamma.displayName, '伽马')
  assert.equal(gamma.i18nState, 'auto')
})

test('catalogOf：中文介绍状态区分手填、最新、过期与上次失败', async (t) => {
  const { project, env } = await fixture(t)
  const base = await catalogOf({ cwd: project }, { env })
  const gammaKey = base.find((row) => row.name === 'gamma').sourceKey
  const rows = await catalogOf({ cwd: project }, {
    env,
    sidecar: [
      { id: 'public:alpha', displayDescription: '手填介绍', i18nState: 'manual', sourceKey: 'deadbeef' },
      { id: 'public:beta', displayDescription: '旧介绍', descriptionBy: 'model', sourceKey: 'deadbeef' },
      { id: 'toolbox:gamma', displayDescription: '最新介绍', descriptionBy: 'model', sourceKey: gammaKey, i18nState: 'manual' },
    ],
    runs: new Map([['toolbox:delta', { ok: false, at: '2026-12-06T00:00:00.000Z', error: '模型超时' }]]),
  })
  const statusOf = (name) => rows.find((row) => row.name === name).descriptionStatus
  assert.equal(statusOf('alpha'), 'manual')
  assert.equal(statusOf('beta'), 'stale')
  assert.equal(statusOf('gamma'), 'fresh')
  assert.equal(statusOf('delta'), 'failed')
  assert.equal(statusOf('flat'), 'missing')
  assert.equal(rows.find((row) => row.name === 'delta').lastAttempt.error, '模型超时')
})

test('catalogOf：同 scope 同名按 rank 去重，user-dsh 优先于 user-agents', async (t) => {
  const { project, env } = await fixture(t)
  // beta 已在 user-agents 根；在 user-dsh 根再放一个同名技能（两者 scope 都是 public）
  await mkdir(join(env.DSH_HOME, 'skills', 'beta'), { recursive: true })
  await writeFile(
    join(env.DSH_HOME, 'skills', 'beta', 'SKILL.md'),
    '---\nname: beta\ndescription: 用户 DSH 根里的同名技能\n---\n',
    'utf8',
  )
  const rows = await catalogOf({ cwd: project }, { env })
  const betas = rows.filter((row) => row.name === 'beta')
  assert.equal(betas.length, 1, 'public:beta 重复应被去掉')
  assert.equal(betas[0].source, 'user-dsh')
})

test('catalogGroups：公共一组，每个工作区各一组；同名技能在公共/工作区互不压掉', async (t) => {
  const { sandbox, project, env } = await fixture(t)
  // 第二个工作区：只放一个项目技能
  const project2 = join(sandbox, 'project2')
  await mkdir(join(project2, '.dsh', 'skills', 'epsilon'), { recursive: true })
  await writeFile(
    join(project2, '.dsh', 'skills', 'epsilon', 'SKILL.md'),
    '---\nname: epsilon\ndescription: 第二个工作区\n---\n',
    'utf8',
  )
  // 公共层放一个和项目层同名的技能：两条应各自保留
  await mkdir(join(env.DSH_HOME, 'skills', 'gamma'), { recursive: true })
  await writeFile(
    join(env.DSH_HOME, 'skills', 'gamma', 'SKILL.md'),
    '---\nname: gamma\ndescription: 公共层的同名技能\n---\n',
    'utf8',
  )

  const groups = await catalogGroups(
    [
      { path: project, title: 'P1' },
      { path: project2, title: 'P2' },
      // 空工作区不产生分组
      { path: join(sandbox, 'empty'), title: 'Empty' },
    ],
    { env },
  )

  assert.equal(groups[0].key, 'public')
  assert.deepEqual(groups[0].skills.map((row) => row.name).sort(), ['alpha', 'beta', 'flat', 'gamma'])

  assert.equal(groups[1].key, `ws:${project}`)
  assert.equal(groups[1].title, 'P1')
  assert.deepEqual(groups[1].skills.map((row) => row.name).sort(), ['delta', 'gamma'])
  assert.ok(groups[1].skills.every((row) => row.scope === 'toolbox'))

  assert.equal(groups[2].key, `ws:${project2}`)
  assert.deepEqual(groups[2].skills.map((row) => row.name), ['epsilon'])
})
