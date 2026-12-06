/**
 * 独立 HTTP 闭环验证（不依赖 DSH 桌面、也不依赖用户点面板）。
 *
 * 把插件真实的 apply() 挂到一个最小 ctx 上，复用它内部真实的 runTool / catalog，
 * 再把真实的 registerSkillRoutes 路由挂到本地 http server，用 fetch 走一遍：
 *
 *   导入(公共) → 列表 → 导出 → 中文名 → 禁用 → 禁用站 → 恢复 → 列表
 *   → 导入(工作区) → 公共/工作区隔离校验
 *
 * 关键：模拟 HTTP 调用时 exec.agent 为空，正好是之前技能发现失败的场景
 * （ctx.skills.list 没有 scope 只读全局层）。现在面板与工具都改按磁盘 catalog 判断。
 *
 * 所有文件操作都隔离在临时 HOME / 项目根里，绝不碰用户真实的技能目录。
 * 跑法：node scripts/verify-loop.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

// 两个包由 DSH 宿主解析，独立进程里换成测试替身（与 test/tools.test.mjs 同一套）。
const STUBS = {
  '@deepseek-ai/dsh-tools': join(root, 'support', 'stubs', 'dsh-tools.mjs'),
  '@deepseek-ai/dsh-skill': join(root, 'support', 'stubs', 'dsh-skill.mjs'),
  '@deepseek-ai/dsh-llm': join(root, 'support', 'stubs', 'dsh-llm.mjs'),
}
registerHooks({
  resolve(specifier, context, next) {
    const stub = STUBS[specifier]
    if (stub !== undefined) return { url: pathToFileURL(stub).href, shortCircuit: true }
    return next(specifier, context)
  },
})

// ---- 隔离沙箱（必须在 import index.js 之前设好环境变量：apply 会立刻读 dbOf()）----
const sandbox = await mkdtemp(join(tmpdir(), 'dsh-loop-'))
const home = join(sandbox, 'home')
const agents = join(sandbox, 'agents')
const project = join(sandbox, 'project')
const project2 = join(sandbox, 'project-two')
const source = join(sandbox, 'source')
await mkdir(join(home, 'skills'), { recursive: true })
await mkdir(join(agents, 'skills'), { recursive: true })
await mkdir(join(project, '.git'), { recursive: true })
await mkdir(join(project, '.dsh', 'skills'), { recursive: true })
await mkdir(project2, { recursive: true })
await mkdir(join(source, 'hello-skill'), { recursive: true })
await mkdir(join(source, 'ws-skill'), { recursive: true })
await writeFile(
  join(source, 'hello-skill', 'SKILL.md'),
  '---\nname: hello-skill\ndescription: 把一段长文字压成三条要点，用来验证技能库导入闭环。\n---\n# 压缩要点\n提炼成三条。\n',
  'utf8',
)
await writeFile(
  join(source, 'ws-skill', 'SKILL.md'),
  '---\nname: ws-skill\ndescription: 只装进当前工作区的技能，用来验证公共/工作区隔离。\n---\n# 工作区技能\n只在这个项目可见。\n',
  'utf8',
)
// 多技能包：一个目录里放两个技能，导入时必须先返回候选、带 names 才写入
await mkdir(join(source, 'multi-pack', 'alpha'), { recursive: true })
await mkdir(join(source, 'multi-pack', 'beta'), { recursive: true })
await writeFile(
  join(source, 'multi-pack', 'alpha', 'SKILL.md'),
  '---\nname: alpha\ndescription: 多技能包里的第一个。\n---\n# alpha\n',
  'utf8',
)
await writeFile(
  join(source, 'multi-pack', 'beta', 'SKILL.md'),
  '---\nname: beta\ndescription: 多技能包里的第二个。\n---\n# beta\n',
  'utf8',
)
process.env.DSH_HOME = home
process.env.DSH_AGENTS_HOME = agents

// ---- 真实 apply + 真实路由 ----
const { apply } = await import('../src/index.js')
// 假注册表也按磁盘扫：聊天里调工具时会对照注册表；返回空数组会把每条技能都误报成 not-discovered。
const { catalogOf } = await import('../src/catalog.js')
const routes = []
const registered = []
const scoped = {
  webServer: {
    register(route) {
      routes.push(route)
      return () => {}
    },
  },
  effect(fn) {
    fn()
    return () => {}
  },
}
const ctx = {
  skills: {
    async list(where) {
      return (await catalogOf(where)).map((row) => ({
        name: row.name,
        description: row.description,
        path: row.path,
        source: row.source,
        invocation: { model: 'auto' },
      }))
    },
    async get() { return undefined },
  },
  tools: {
    register(tool) {
      registered.push(tool)
      return () => {}
    },
  },
  workingDirectory: { async ensure() { return project } },
  logger: { warn() {} },
  inject(names, cb) {
    // clientModules 不注入（面板路由里有兜底）；webServer 与 workspaceRegistry 必须注入，
    // 后者让 /state 能按工作区分组扫到项目技能。
    if (names.includes('webServer')) cb(scoped)
    if (names.includes('workspaceRegistry')) cb({ workspaceRegistry: { list: () => [{ id: 'w1', title: 'P', path: project }, { id: 'w2', title: 'P2', path: project2 }] } })
  },
}
apply(ctx, {})
assert.equal(registered.length, 16, '应有 16 个工具')
assert.equal(routes.length, 19, '应有 19 条 HTTP 路由')

const server = createServer(async (request, response) => {
  const path = new URL(request.url ?? '/', 'http://dsh.invalid').pathname
  const route = routes.find((item) => item.path === path)
  if (route === undefined) {
    response.writeHead(404, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: `no route: ${path}` }))
    return
  }
  try {
    await route.handler(request, response)
  } catch (error) {
    if (!response.headersSent) {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: String(error) }))
    }
  }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const P = '/dsh-skill-yuchen'

async function call(path, { method = 'GET', body, cwd } = {}) {
  const url = new URL(base + path)
  if (cwd !== undefined) url.searchParams.set('cwd', cwd)
  const response = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

function step(label, extra = '') {
  console.log(`  ✓ ${label}${extra === '' ? '' : ` — ${extra}`}`)
}

const flatSkills = (body) => (body.groups ?? []).flatMap((group) => group.skills ?? [])
const namesOf = (body) => flatSkills(body).map((skill) => skill.name).sort()

try {
  // 0) 初始状态：隔离沙箱里还没有任何技能
  let res = await call(`${P}/ping`)
  assert.equal(res.body.skills, 0)
  res = await call(`${P}/state`, { cwd: project })
  assert.equal(res.body.total, 0)
  step('初始状态为空', 'ping=0 / state=0')

  // 1) 导入到公共区（HTTP 无 agent scope，正是之前失败的场景）
  res = await call(`${P}/import`, {
    method: 'POST',
    cwd: project,
    body: { source: join(source, 'hello-skill'), scope: 'public' },
  })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.count, 1, JSON.stringify(res.body))
  assert.equal(res.body.items[0].discovered, true, '磁盘 catalog 应确认技能已生效')
  step('导入（公共）', `${res.body.items[0].name} / discovered=${res.body.items[0].discovered}`)

  // 2) 列表能看到它，且带磁盘路径（旧代码只返回 bundled、path 为 null）
  res = await call(`${P}/state`)
  assert.equal(res.body.total, 1)
  assert.deepEqual(namesOf(res.body), ['hello-skill'])
  const listed = flatSkills(res.body)[0]
  assert.equal(listed.source, 'user-dsh')
  assert.equal(listed.scope, 'public')
  assert.equal(typeof listed.path, 'string')
  step('列表（/state）看到磁盘技能', listed.path)

  // 3) 导出
  res = await call(`${P}/export`, { method: 'POST', cwd: project, body: { name: 'hello-skill' } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.match(res.body.path, /\.zip$/u)
  assert.ok(res.body.files > 0)
  step('导出', `${res.body.path} / ${res.body.files} 文件 / ${res.body.bytes} 字节`)

  // 4) 中文名（手工写 sidecar，不调模型）
  res = await call(`${P}/i18n`, {
    method: 'POST',
    body: { name: 'hello-skill', displayName: '要点提炼' },
  })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.displayName, '要点提炼')
  step('中文名', `${res.body.displayName} / ${res.body.status}`)
  res = await call(`${P}/state`)
  assert.equal(flatSkills(res.body)[0].displayName, '要点提炼')
  step('中文名回填到列表')

  // 5) 禁用 → 从列表消失、进禁用站
  res = await call(`${P}/disable`, { method: 'POST', cwd: project, body: { name: 'hello-skill' } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(typeof res.body.trashId, 'string')
  step('禁用', `trashId=${res.body.trashId}`)
  res = await call(`${P}/state`, { cwd: project })
  assert.equal(res.body.total, 0, '禁用后 catalog 不应再看到它')
  res = await call(`${P}/trash`)
  assert.equal(res.body.count, 1, JSON.stringify(res.body))
  assert.equal(res.body.items[0].name, 'hello-skill')
  step('禁用后列表为空、禁用站 1 条')

  // 6) 恢复 → 重新出现，中文名仍在
  res = await call(`${P}/enable`, { method: 'POST', cwd: project, body: { name: 'hello-skill' } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(typeof res.body.origin, 'string')
  step('恢复', res.body.origin)
  res = await call(`${P}/state`)
  assert.equal(res.body.total, 1)
  assert.equal(flatSkills(res.body)[0].displayName, '要点提炼')
  step('恢复后中文名仍在')

  // 7) 工作区导入：装到 <项目根>/.dsh/skills，作为「项目工作区」一组出现，公共组不含它
  res = await call(`${P}/import`, {
    method: 'POST',
    cwd: project,
    body: { source: join(source, 'ws-skill'), scope: 'toolbox' },
  })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.count, 1)
  step('导入（工作区）', res.body.items[0].path)
  res = await call(`${P}/state`)
  assert.equal(res.body.total, 2, JSON.stringify(res.body))
  const publicGroup = res.body.groups.find((group) => group.key === 'public')
  const wsGroup = res.body.groups.find((group) => group.key === `ws:${project}`)
  assert.ok(publicGroup, '应保留公共组')
  assert.ok(wsGroup, '应有项目工作区组')
  assert.deepEqual(namesOf({ groups: [publicGroup] }), ['hello-skill'], '公共组不含工作区技能')
  const ws = wsGroup.skills.find((skill) => skill.name === 'ws-skill')
  assert.equal(ws.scope, 'toolbox')
  assert.equal(ws.source, 'project-dsh')
  step('公共组 1 + 工作区组 1，各自隔离')

  // 7.5) 移动：公共 → 工作区（带目标 cwd），中文名跟着走；再搬回公共
  res = await call(`${P}/move`, { method: 'POST', cwd: project, body: { name: 'hello-skill', scope: 'toolbox' } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.toScope, 'toolbox', JSON.stringify(res.body))
  res = await call(`${P}/state`)
  assert.deepEqual(namesOf(res.body), ['hello-skill', 'ws-skill'], '两个技能都应还在，只是换了组')
  const moved = flatSkills(res.body).find((skill) => skill.name === 'hello-skill')
  assert.equal(moved.scope, 'toolbox', '搬完后应归到工作区')
  assert.equal(moved.displayName, '要点提炼', '中文名应跟着迁移')
  step('移动（公共 → 工作区）', moved.scope)

  res = await call(`${P}/move`, { method: 'POST', cwd: project, body: { name: 'hello-skill', scope: 'public' } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.toScope, 'public', JSON.stringify(res.body))
  res = await call(`${P}/state`)
  const publicGroup2 = res.body.groups.find((group) => group.key === 'public')
  assert.deepEqual(namesOf({ groups: [publicGroup2] }), ['hello-skill'], '搬回后公共组应有它')
  step('移动回公共')

  // 7.6) 复制：公共技能同时放进第二个工作区，公共那份保留
  res = await call(`${P}/copy`, { method: 'POST', cwd: project, body: { name: 'hello-skill', targets: [project2] } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.copied, 1, JSON.stringify(res.body))
  assert.match(await readFile(join(project2, '.dsh', 'skills', 'hello-skill', 'SKILL.md'), 'utf8'), /提炼成三条/u)
  res = await call(`${P}/state`)
  const wsCopyGroup = res.body.groups.find((group) => group.key === `ws:${project2}`)
  assert.ok(wsCopyGroup, '第二个工作区应有分组')
  assert.deepEqual(namesOf({ groups: [wsCopyGroup] }), ['hello-skill'])
  const publicCopyGroup = res.body.groups.find((group) => group.key === 'public')
  assert.deepEqual(namesOf({ groups: [publicCopyGroup] }), ['hello-skill'], '公共那份还在')
  step('复制（公共 → 第二个工作区）', `共 ${res.body.total} 份记录`)

  // 7.7) 复制工作区技能：源在项目 P，目标 P2（同一作用域跨项目 -> 复制而不是移动）
  res = await call(`${P}/copy`, { method: 'POST', cwd: project, body: { name: 'ws-skill', targets: [project2] } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.copied, 1, JSON.stringify(res.body))
  assert.match(await readFile(join(project2, '.dsh', 'skills', 'ws-skill', 'SKILL.md'), 'utf8'), /只在这个项目可见/u)
  res = await call(`${P}/state`)
  const wsCopyGroup2 = res.body.groups.find((group) => group.key === `ws:${project2}`)
  assert.deepEqual(namesOf({ groups: [wsCopyGroup2] }).sort(), ['hello-skill', 'ws-skill'])
  const sourceGroup = res.body.groups.find((group) => group.key === `ws:${project}`)
  assert.deepEqual(namesOf({ groups: [sourceGroup] }), ['ws-skill'], '源工作区那份还在')
  step('复制（工作区 → 另一个工作区）', `共 ${res.body.total} 份记录`)
  // 清掉副本，后面的计数仍按"公共 1 + 工作区 1"走
  await rm(join(project2, '.dsh'), { recursive: true, force: true })

  // 8) 永久删除：走新增的 /delete → skill_delete，工作区技能要带 cwd
  res = await call(`${P}/delete`, { method: 'POST', cwd: project, body: { name: 'ws-skill' } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.name, 'ws-skill')
  step('永久删除', `${res.body.name} / ${res.body.origin}`)
  res = await call(`${P}/state`)
  assert.equal(res.body.total, 1, '删除后只剩公共技能')
  assert.deepEqual(namesOf(res.body), ['hello-skill'])
  res = await call(`${P}/trash`)
  assert.equal(res.body.count, 0, 'skill_delete 按 id 精确清掉，禁用站不该留条目')
  step('删除后列表与禁用站都干净')

  // 9) 多技能包：先返回候选（一个都不写），带 names 才真正落盘
  res = await call(`${P}/import`, {
    method: 'POST',
    body: { source: join(source, 'multi-pack'), scope: 'public' },
  })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.mode, 'choose', JSON.stringify(res.body))
  assert.equal(res.body.count, 0, '候选阶段不该写入任何文件')
  assert.deepEqual(res.body.candidates.map((item) => item.name).sort(), ['alpha', 'beta'])
  step('多技能包返回候选', res.body.candidates.map((item) => item.name).join('、'))

  res = await call(`${P}/state`)
  assert.deepEqual(namesOf(res.body), ['hello-skill'], '候选阶段列表不该变')
  step('候选阶段列表不变')

  res = await call(`${P}/import`, {
    method: 'POST',
    body: { source: join(source, 'multi-pack'), scope: 'public', names: 'alpha' },
  })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.count, 1, JSON.stringify(res.body))
  res = await call(`${P}/state`)
  assert.deepEqual(namesOf(res.body), ['alpha', 'hello-skill'], '只该装入勾中的 alpha')
  step('按 names 只装勾中的那个', 'alpha')

  // 10) 禁用站批量：禁两条 → 按 ids 清一条 → 剩的那条还能恢复
  for (const name of ['hello-skill', 'alpha']) {
    res = await call(`${P}/disable`, { method: 'POST', cwd: project, body: { name } })
    assert.equal(res.status, 200, JSON.stringify(res.body))
  }
  res = await call(`${P}/trash`)
  assert.equal(res.body.count, 2, JSON.stringify(res.body))
  const trashIds = res.body.items.map((item) => item.id)
  res = await call(`${P}/trash-purge`, { method: 'POST', body: { entries: [trashIds[0]] } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.purged, 1, '按 ids 只该清掉一条')
  res = await call(`${P}/trash`)
  assert.equal(res.body.count, 1, '清掉一条后禁用站剩一条')
  step('禁用站批量：禁 2 条、按 ids 清 1 条', `剩 ${res.body.items[0].name}`)
  const left = res.body.items[0]
  res = await call(`${P}/enable`, { method: 'POST', cwd: project, body: { name: left.name } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  step('剩的那条恢复回来', left.name)

  // 11) 自动优化：预览不改，apply 后正文降到 8192 以内并拆出 references
  const bigDir = join(home, 'skills', 'big-skill')
  await mkdir(bigDir, { recursive: true })
  const bigText = `---\nname: big-skill\ndescription: 用来验证自动优化闭环的超长技能。\n---\n\n# Big\n\n简介。\n\n## 快速开始\n\n${'开始步骤\n'.repeat(80)}\n\n## 示例\n\n${'示例内容\n'.repeat(2000)}\n\n## API 参考\n\n${'接口说明\n'.repeat(2000)}\n`
  await writeFile(join(bigDir, 'SKILL.md'), bigText, 'utf8')
  res = await call(`${P}/optimize`, { method: 'POST', body: { path: join(bigDir, 'SKILL.md') } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.changed, true, JSON.stringify(res.body))
  assert.equal(res.body.applied, false, '预览不能写盘')
  const previewBefore = res.body.beforeBytes
  const previewAfter = res.body.afterBytes
  res = await call(`${P}/optimize`, {
    method: 'POST',
    body: { path: join(bigDir, 'SKILL.md'), apply: true },
  })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.applied, true, JSON.stringify(res.body))
  assert.ok(res.body.afterBytes <= 8192, `优化后仍超限：${res.body.afterBytes}`)
  assert.ok(res.body.moved.length > 0)
  step('自动优化', `预览 ${previewBefore} → ${previewAfter} 字节；写入 ${res.body.afterBytes} 字节 / ${res.body.moved.length} 段`)

  // 11.1) 优化历史与还原：先列历史，预览还原，再真正写回原文件
  res = await call(`${P}/optimize-history`)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.ok(res.body.total >= 1, JSON.stringify(res.body))
  const historyEntry = res.body.entries[0]
  assert.equal(historyEntry.name, 'big-skill', JSON.stringify(historyEntry))
  assert.equal(historyEntry.restorable, true, JSON.stringify(historyEntry))
  assert.equal(historyEntry.legacy, false, JSON.stringify(historyEntry))
  res = await call(`${P}/optimize-restore`, { method: 'POST', body: { id: historyEntry.id } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.restored, false, '预览不能写盘')
  assert.ok(res.body.removed.length > 0, JSON.stringify(res.body))
  res = await call(`${P}/optimize-restore`, {
    method: 'POST',
    body: { id: historyEntry.id, apply: true },
  })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.restored, true, JSON.stringify(res.body))
  assert.equal(res.body.backupRemoved, true, JSON.stringify(res.body))
  assert.equal(res.body.preRestoreRemoved, true, JSON.stringify(res.body))
  const removedRefs = res.body.removed.length
  assert.ok(res.body.preRestoreBackup, JSON.stringify(res.body))
  assert.equal(await readFile(join(bigDir, 'SKILL.md'), 'utf8'), bigText, '还原必须逐字回到原文件')
  const usedBackup = join(home, 'dsh-skill', 'backups', `${historyEntry.id}.md`)
  await assert.rejects(access(usedBackup), '还原成功后原优化备份必须删除')
  await assert.rejects(access(usedBackup.replace(/\.md$/u, '.json')), '原优化备份的清单也必须删除')
  await assert.rejects(access(res.body.preRestoreBackup), '还原成功后还原前快照也必须删除')
  await assert.rejects(access(res.body.preRestoreBackup.replace(/\.md$/u, '.json')), '还原前快照的清单也必须删除')
  res = await call(`${P}/optimize-history`)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.entries.some((entry) => entry.id === historyEntry.id), false, '原优化条目不能留在历史里')
  assert.equal(
    res.body.entries.some((entry) => entry.kind === 'pre-restore' && entry.name === 'big-skill'),
    false,
    '还原前快照不能留在历史里',
  )
  step('优化历史与还原', `还原 ${historyEntry.name}；${removedRefs} 个 references 已删，原备份与快照已清`)
  await rm(bigDir, { recursive: true, force: true })

  // 11.2) 批量优化：预览不写，apply 逐个写盘并各留一条历史
  const batchOne = join(home, 'skills', 'batch-one')
  const batchTwo = join(home, 'skills', 'batch-two')
  await mkdir(batchOne, { recursive: true })
  await mkdir(batchTwo, { recursive: true })
  const batchText = (name) =>
    `---\nname: ${name}\ndescription: 用来验证批量优化的超长技能。\n---\n\n# ${name}\n\n简介。\n\n## 快速开始\n\n${'开始步骤\n'.repeat(80)}\n\n## 示例\n\n${'示例内容\n'.repeat(2000)}\n\n## API 参考\n\n${'接口说明\n'.repeat(2000)}\n`
  await writeFile(join(batchOne, 'SKILL.md'), batchText('batch-one'), 'utf8')
  await writeFile(join(batchTwo, 'SKILL.md'), batchText('batch-two'), 'utf8')
  const batchPaths = [join(batchOne, 'SKILL.md'), join(batchTwo, 'SKILL.md')]
  res = await call(`${P}/optimize-batch`, { method: 'POST', body: { paths: batchPaths } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.count, 2, JSON.stringify(res.body))
  assert.equal(res.body.changed, 2, JSON.stringify(res.body))
  assert.equal(res.body.applied, 0, '批量预览不能写盘')
  res = await call(`${P}/optimize-batch`, { method: 'POST', body: { paths: batchPaths, apply: true } })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.applied, 2, JSON.stringify(res.body))
  assert.equal(res.body.failed, 0, JSON.stringify(res.body))
  assert.ok(res.body.items.every((item) => item.afterBytes <= 8192), JSON.stringify(res.body))
  res = await call(`${P}/optimize-history`)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  const batchEntries = res.body.entries.filter(
    (entry) => entry.kind === 'optimize' && entry.name.startsWith('batch-'),
  )
  assert.equal(batchEntries.length, 2, JSON.stringify(res.body))
  step('批量优化', '2 个技能逐个写盘，历史里各留一条')

  // 11.3) 批量还原：按历史 id 逐条预览、逐条写盘，各留一条 pre-restore 快照
  for (const entry of batchEntries) {
    const preview = await call(`${P}/optimize-restore`, { method: 'POST', body: { id: entry.id } })
    assert.equal(preview.status, 200, JSON.stringify(preview.body))
    assert.equal(preview.body.restored, false, '预览不能写盘')
    const applied = await call(`${P}/optimize-restore`, {
      method: 'POST',
      body: { id: entry.id, apply: true, force: preview.body.changedSinceOptimize === true },
    })
    assert.equal(applied.status, 200, JSON.stringify(applied.body))
    assert.equal(applied.body.restored, true, JSON.stringify(applied.body))
    assert.equal(applied.body.backupRemoved, true, JSON.stringify(applied.body))
    assert.equal(applied.body.preRestoreRemoved, true, JSON.stringify(applied.body))
    assert.equal(typeof applied.body.preRestoreBackup, 'string', JSON.stringify(applied.body))
    await assert.rejects(access(applied.body.preRestoreBackup), '批量还原后快照也必须删除')
  }
  res = await call(`${P}/optimize-history`)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(
    res.body.entries.filter((entry) => entry.kind === 'optimize' && entry.name.startsWith('batch-')).length,
    0,
    '批量还原后原优化条目都要清掉',
  )
  assert.equal(
    res.body.entries.filter((entry) => entry.kind === 'pre-restore' && entry.name.startsWith('batch-')).length,
    0,
    '批量还原后快照条目也要清掉',
  )
  step('批量还原', '2 条历史逐条还原，原备份与快照都清')

  await rm(batchOne, { recursive: true, force: true })
  await rm(batchTwo, { recursive: true, force: true })

  // 12) 检测：公共 + 每个工作区各扫一遍，合并后应该干净（沙箱里全是本脚本建的技能）
  res = await call(`${P}/doctor`)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(typeof res.body.errors, 'number')
  assert.ok(res.body.scanned.length >= 2, '公共根与项目根都该扫到')
  assert.equal(res.body.errors, 0, JSON.stringify(res.body.issues))
  assert.equal(res.body.registryChecked, false, '面板没有会话上下文，不能声称对照过注册表')
  step('检测', `${res.body.errors} error / ${res.body.warnings} warn / ${res.body.scanned.length} 根 · 仅磁盘`)

  console.log('\n闭环验证通过：导入 → 列表 → 导出 → 中文名 → 禁用 → 禁用站 → 恢复 → 工作区隔离 → 公共/工作区互搬 → 复制到多个工作区 → 永久删除 → 多技能勾选 → 禁用站批量清 → 自动优化 → 优化历史/还原 → 批量优化 → 批量还原 → 检测，全部走真实 HTTP + 真实工具代码。')
} finally {
  await new Promise((resolve) => server.close(resolve))
  await rm(sandbox, { recursive: true, force: true }).catch(() => {})
}
