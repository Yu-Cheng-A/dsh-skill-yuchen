import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'

import { registerSkillRoutes } from '../src/webapi.js'

// 平台无关的"伪绝对根"：Windows 用盘符根，POSIX 用 /。路径逻辑测试不该依赖具体平台。
const ROOT = sep === '\\' ? 'C:\\' : '/'

/** 最小 res 桩：只记下状态码、头部与 body。 */
function makeRes() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.status = status
      this.headers = headers ?? {}
      return this
    },
    end(chunk) {
      if (chunk !== undefined) this.body += String(chunk)
    },
    json() {
      return JSON.parse(this.body)
    },
  }
}

/** 最小 req 桩：readJson 是 `for await (const chunk of request)`。 */
function makeReq({ method = 'GET', url = '/', headers = {}, body } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  return {
    method,
    url,
    headers,
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

function mount(deps = {}) {
  const calls = []
  const routes = []
  const disposed = []
  const ctx = {
    webServer: {
      register(route) {
        routes.push(route)
        return () => disposed.push(route.path)
      },
    },
  }
  const runTool = async (name, args, options) => {
    calls.push({ name, args, options })
    if (typeof deps[name] === 'function') return deps[name](args, options)
    if (name === 'skill_list') {
      return { total: 2, truncated: false, cwd: options?.cwd ?? null, skills: [{ name: 'pdf' }, { name: 'docx' }] }
    }
    return { ok: true }
  }
  const catalog = async (cwd) => {
    calls.push({ name: 'catalog', args: {}, options: { cwd } })
    if (typeof deps.catalog === 'function') return deps.catalog(cwd)
    return [
      { name: 'pdf', source: 'user-dsh' },
      { name: 'docx', source: 'user-agents' },
    ]
  }
  const dispose = registerSkillRoutes(ctx, {
    runTool,
    catalog,
    trashCount: async () => 3,
    clientStatus: () => ({ available: true, published: true, path: 'x' }),
    ...(deps.extra ?? {}),
  })
  const byPath = (path) => routes.find((route) => route.path.endsWith(path))
  return { calls, routes, disposed, dispose, byPath }
}

test('registerSkillRoutes：挂 19 个 exact 路由，全部在 /dsh-skill-yuchen 下', () => {
  const { routes } = mount()
  assert.deepEqual(routes.map((route) => route.path).sort(), [
    '/dsh-skill-yuchen/browse',
    '/dsh-skill-yuchen/copy',
    '/dsh-skill-yuchen/delete',
    '/dsh-skill-yuchen/disable',
    '/dsh-skill-yuchen/doctor',
    '/dsh-skill-yuchen/enable',
    '/dsh-skill-yuchen/export',
    '/dsh-skill-yuchen/i18n',
    '/dsh-skill-yuchen/import',
    '/dsh-skill-yuchen/move',
    '/dsh-skill-yuchen/optimize',
    '/dsh-skill-yuchen/optimize-batch',
    '/dsh-skill-yuchen/optimize-history',
    '/dsh-skill-yuchen/optimize-restore',
    '/dsh-skill-yuchen/ping',
    '/dsh-skill-yuchen/state',
    '/dsh-skill-yuchen/trash',
    '/dsh-skill-yuchen/trash-purge',
    '/dsh-skill-yuchen/workspaces',
  ])
  assert.equal(routes.every((route) => route.kind === 'exact'), true)
})

test('GET /ping：返回当前 package.json 版本号，方便确认宿主加载的是哪一版', async () => {
  const { byPath } = mount()
  const res = makeRes()
  await byPath('/ping').handler(makeReq({ url: '/dsh-skill-yuchen/ping' }), res)
  const expected = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  assert.equal(res.status, 200)
  assert.equal(res.json().version, expected)
})

test('GET /workspaces：透出宿主工作区；没有注册表时回空数组', async () => {
  const withList = mount({
    extra: {
      listWorkspaces: async () => [{ id: 'w1', title: '技能库项目', path: 'G:\\p' }],
    },
  })
  const res = makeRes()
  await withList.byPath('/workspaces').handler(makeReq(), res)
  assert.equal(res.status, 200)
  assert.deepEqual(res.json().items, [{ id: 'w1', title: '技能库项目', path: 'G:\\p' }])

  const none = mount()
  const res2 = makeRes()
  await none.byPath('/workspaces').handler(makeReq(), res2)
  assert.deepEqual(res2.json().items, [])
})

test('POST /i18n：手填路径透传昵称与介绍；两个都空才 400', async () => {
  const { byPath, calls } = mount({
    skill_i18n: (args) => ({
      name: args.name,
      displayName: args.displayName ?? null,
      displayDescription: args.displayDescription ?? null,
      status: 'manual-kept',
    }),
  })

  const manual = makeRes()
  await byPath('/i18n').handler(
    makeReq({
      method: 'POST',
      url: '/dsh-skill-yuchen/i18n?cwd=G%3A%5Cproj',
      body: {
        name: 'pdf',
        path: 'G:\\proj\\.dsh\\skills\\pdf\\SKILL.md',
        displayName: 'PDF 工具',
        displayDescription: '读、拆、合 PDF',
      },
    }),
    manual,
  )
  assert.equal(manual.status, 200)
  assert.deepEqual(calls[0].args, {
    name: 'pdf',
    path: 'G:\\proj\\.dsh\\skills\\pdf\\SKILL.md',
    displayName: 'PDF 工具',
    displayDescription: '读、拆、合 PDF',
  })
  assert.equal(calls[0].options.cwd, 'G:\\proj')
  assert.equal(manual.json().displayName, 'PDF 工具')
  assert.equal(manual.json().status, 'manual-kept')

  // 昵称留空、只写介绍：允许，且空串照原样透传（服务端用它清掉昵称）
  const noName = makeRes()
  await byPath('/i18n').handler(
    makeReq({ method: 'POST', body: { name: 'pdf', displayName: '', displayDescription: '读、拆、合 PDF' } }),
    noName,
  )
  assert.equal(noName.status, 200)
  assert.deepEqual(calls[1].args, { name: 'pdf', displayName: '', displayDescription: '读、拆、合 PDF' })

  // 两个都空：没有内容可写，400 且不调工具
  const blank = makeRes()
  await byPath('/i18n').handler(makeReq({ method: 'POST', body: { name: 'pdf', displayName: '   ' } }), blank)
  assert.equal(blank.status, 400)
  assert.match(blank.json().error, /至少要填一个/u)
  assert.equal(calls.length, 2, '不该为空内容调用工具')

  const bad = makeRes()
  await byPath('/i18n').handler(makeReq({ method: 'POST', body: {} }), bad)
  assert.equal(bad.status, 400)
  assert.match(bad.json().error, /缺少 name/u)
})

test('POST /i18n autoDescription：昵称留空也能只生成介绍', async () => {
  const { byPath, calls } = mount({
    skill_i18n: (args) => ({
      name: args.name,
      displayName: args.displayName ?? null,
      displayDescription: '模型生成的中文介绍',
      descriptionBy: 'model',
      status: 'description-generated',
    }),
  })

  const res = makeRes()
  await byPath('/i18n').handler(makeReq({ method: 'POST', body: { name: 'pdf', autoDescription: true } }), res)
  assert.equal(res.status, 200)
  assert.deepEqual(calls[0].args, { name: 'pdf', autoDescription: true })
  // 生成请求要带可中断信号：客户端关弹层时服务端不能继续占并发闸
  assert.equal(calls[0].options.signal instanceof AbortSignal, true)
  assert.equal(res.json().displayName, null)
  assert.equal(res.json().descriptionBy, 'model')
  assert.equal(res.json().status, 'description-generated')

  // 昵称只填空格：autoDescription 下同样不强制要昵称
  const res2 = makeRes()
  await byPath('/i18n').handler(makeReq({ method: 'POST', body: { name: 'pdf', displayName: '  ', autoDescription: true, overwrite: true } }), res2)
  assert.equal(res2.status, 200)
  assert.deepEqual(calls[1].args, { name: 'pdf', autoDescription: true, overwrite: true })
})

test('POST /i18n：客户端断开时，传给工具的 signal 会 abort（不再占生成并发闸）', async () => {
  let seen
  const { byPath } = mount({
    skill_i18n: (_args, options) => new Promise((_resolve, reject) => {
      seen = options.signal
      options.signal.addEventListener('abort', () => reject(new Error('客户端已断开')), { once: true })
    }),
  })
  const req = Object.assign(new EventEmitter(), makeReq({ method: 'POST', body: { name: 'pdf', autoDescription: true } }))
  const res = Object.assign(new EventEmitter(), makeRes(), { writableEnded: false })
  const pending = byPath('/i18n').handler(req, res)
  // 让 readJson 与工具先跑起来，再模拟面板关掉弹层
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(seen instanceof AbortSignal, true)
  assert.equal(seen.aborted, false)
  req.emit('aborted')
  await pending
  assert.equal(seen.aborted, true)
})

test('POST /move：把 name/scope/path/cwd 透传给 skill_move；scope 非法或缺 name 都 400', async () => {
  const { byPath, calls } = mount({
    skill_move: (args) => ({
      moved: true,
      name: args.name,
      fromScope: 'public',
      toScope: args.scope,
      toPath: 'G:\\p\\.dsh\\skills\\pdf',
      sidecar: 'moved',
    }),
  })

  const ok = makeRes()
  await byPath('/move').handler(
    makeReq({
      method: 'POST',
      url: '/dsh-skill-yuchen/move?cwd=G%3A%5Cp',
      body: { name: 'pdf', scope: 'toolbox', path: 'G:\\p\\.dsh\\skills\\pdf\\SKILL.md' },
    }),
    ok,
  )
  assert.equal(ok.status, 200)
  assert.equal(calls[0].name, 'skill_move')
  assert.deepEqual(calls[0].args, {
    name: 'pdf',
    scope: 'toolbox',
    path: 'G:\\p\\.dsh\\skills\\pdf\\SKILL.md',
  })
  assert.equal(calls[0].options.cwd, 'G:\\p')
  assert.equal(ok.json().toScope, 'toolbox')
  assert.equal(ok.json().sidecar, 'moved')

  const badScope = makeRes()
  await byPath('/move').handler(makeReq({ method: 'POST', body: { name: 'pdf', scope: 'session' } }), badScope)
  assert.equal(badScope.status, 400)
  assert.match(badScope.json().error, /scope/u)

  const badName = makeRes()
  await byPath('/move').handler(makeReq({ method: 'POST', body: { scope: 'public' } }), badName)
  assert.equal(badName.status, 400)
  assert.match(badName.json().error, /缺少 name/u)
  assert.equal(calls.length, 1, '非法请求不该调用工具')
})

test('POST /copy：把 targets 列表透传给 skill_copy；空列表或缺 name 都 400', async () => {
  const { byPath, calls } = mount({
    skill_copy: (args) => ({
      copied: args.targets.length,
      name: args.name,
      items: args.targets.map((target) => ({
        target,
        scope: target === 'public' ? 'public' : 'toolbox',
        path: 'G:\\p\\.dsh\\skills\\pdf',
        ok: true,
        error: '',
      })),
      sidecar: 'copied',
    }),
  })

  const ok = makeRes()
  await byPath('/copy').handler(
    makeReq({
      method: 'POST',
      url: '/dsh-skill-yuchen/copy',
      body: { name: 'pdf', path: 'G:\\p\\.dsh\\skills\\pdf\\SKILL.md', targets: ['public', 'G:\\p'] },
    }),
    ok,
  )
  assert.equal(ok.status, 200)
  assert.equal(calls[0].name, 'skill_copy')
  assert.deepEqual(calls[0].args, {
    name: 'pdf',
    path: 'G:\\p\\.dsh\\skills\\pdf\\SKILL.md',
    targets: ['public', 'G:\\p'],
  })
  assert.equal(ok.json().copied, 2)
  assert.equal(ok.json().items.length, 2)
  assert.equal(ok.json().sidecar, 'copied')

  const empty = makeRes()
  await byPath('/copy').handler(makeReq({ method: 'POST', body: { name: 'pdf', targets: [] } }), empty)
  assert.equal(empty.status, 400)
  assert.match(empty.json().error, /targets/u)

  const badName = makeRes()
  await byPath('/copy').handler(makeReq({ method: 'POST', body: { targets: ['public'] } }), badName)
  assert.equal(badName.status, 400)
  assert.match(badName.json().error, /缺少 name/u)
  assert.equal(calls.length, 1, '非法请求不该调用工具')
})

test('GET /doctor：公共 + 每个工作区各扫一遍，合并后去重', async () => {
  const calls = []
  const projectRoot = (cwd) => `${cwd}\\.dsh\\skills`
  const { byPath } = mount({
    extra: {
      listWorkspaces: async () => [
        { id: 'w1', title: 'P1', path: 'G:\\p1' },
        { id: 'w2', title: 'P2', path: 'G:\\p2' },
        { id: 'w1b', title: '重复', path: 'G:\\p1' },
      ],
    },
    skill_doctor: (_args, options) => {
      const cwd = options?.cwd
      calls.push(cwd ?? null)
      return {
        errors: 1,
        warnings: 0,
        infos: 1,
        scanned: ['C:\\home\\skills', ...(cwd === undefined ? [] : [projectRoot(cwd)])],
        issues: [
          // 每个项目都会重复扫到公共根：这条必须只出现一次
          { severity: 'error', code: 'stale-lock', name: 'lock', path: 'C:\\home\\dsh-skill\\.lock', message: '残留锁' },
          {
            severity: 'info',
            code: 'orphan-sidecar',
            name: cwd === undefined ? 'public-ghost' : `ghost-${cwd.slice(-2)}`,
            path: cwd === undefined ? 'C:\\home\\meta.json' : `${cwd}\\meta.json`,
            message: '孤儿昵称',
          },
        ],
        duplicates: [
          {
            name: 'alpha',
            paths: [cwd === undefined ? 'C:\\home\\skills\\alpha' : `${cwd}\\.dsh\\skills\\alpha`],
            effective: null,
          },
        ],
      }
    },
  })

  const res = makeRes()
  await byPath('/doctor').handler(makeReq(), res)
  assert.equal(res.status, 200)
  // 公共一次 + 两个去重后的工作区
  assert.deepEqual(calls, [null, 'G:\\p1', 'G:\\p2'])
  const body = res.json()
  assert.equal(body.errors, 1, '同一条公共问题只该算一次')
  assert.equal(body.infos, 3, '每个项目各一条项目内问题')
  assert.equal(body.issues.length, 4)
  assert.equal(body.registryChecked, false, '面板路由没有会话上下文，不能声称对照过注册表')
  assert.deepEqual(body.scanned, ['C:\\home\\skills', 'G:\\p1\\.dsh\\skills', 'G:\\p2\\.dsh\\skills'])
  assert.equal(body.duplicates.length, 1, '同名条目要合并成一条')
  assert.equal(body.duplicates[0].paths.length, 3)
})

test('POST /optimize：透传 path/apply，并从项目技能路径反推 cwd', async () => {
  const seen = []
  const { byPath } = mount({
    skill_optimize: (args, options) => {
      seen.push({ args, options })
      return { path: args.path, changed: true, applied: args.apply === true }
    },
  })
  const path = join(ROOT, 'p', '.dsh', 'skills', 'big', 'SKILL.md')

  const preview = makeRes()
  await byPath('/optimize').handler(makeReq({ method: 'POST', body: { path } }), preview)
  assert.equal(preview.status, 200)
  assert.equal(preview.json().ok, true)
  assert.equal(preview.json().applied, false)
  assert.deepEqual(seen[0].args, { path, apply: false })
  assert.equal(seen[0].options.cwd, join(ROOT, 'p'))

  const applied = makeRes()
  await byPath('/optimize').handler(makeReq({ method: 'POST', body: { path, apply: true } }), applied)
  assert.equal(applied.status, 200)
  assert.equal(applied.json().applied, true)
  assert.equal(seen[1].args.apply, true)

  const missing = makeRes()
  await byPath('/optimize').handler(makeReq({ method: 'POST', body: {} }), missing)
  assert.equal(missing.status, 400)
  assert.match(missing.json().error, /缺少 path/u)
})

test('POST /optimize-batch：paths 模式不锁 cwd；names 模式用请求 cwd；两种输入都不给时报 400', async () => {
  const seen = []
  const { byPath } = mount({
    skill_optimize_batch: (args, options) => {
      seen.push({ args, options })
      return { count: 2, changed: 1, applied: args.apply === true, failed: 0, items: [] }
    },
  })

  const paths = ['G:\\p1\\.dsh\\skills\\a\\SKILL.md', 'G:\\p2\\.dsh\\skills\\b\\SKILL.md']
  const preview = makeRes()
  await byPath('/optimize-batch').handler(
    makeReq({ method: 'POST', url: '/dsh-skill-yuchen/optimize-batch?cwd=G%3A%5Cignored', body: { paths } }),
    preview,
  )
  assert.equal(preview.status, 200)
  assert.equal(preview.json().ok, true)
  assert.deepEqual(seen[0].args, { paths, names: '', apply: false })
  assert.equal(seen[0].options.cwd, undefined, 'paths 模式要给每个技能反推项目根，不能被请求 cwd 锁死')

  const applied = makeRes()
  await byPath('/optimize-batch').handler(makeReq({ method: 'POST', body: { paths, apply: true } }), applied)
  assert.equal(applied.status, 200)
  assert.equal(seen[1].args.apply, true)

  const byNames = makeRes()
  await byPath('/optimize-batch').handler(
    makeReq({ method: 'POST', url: '/dsh-skill-yuchen/optimize-batch?cwd=G%3A%5Cp1', body: { names: 'a,b' } }),
    byNames,
  )
  assert.equal(byNames.status, 200)
  assert.deepEqual(seen[2].args, { paths: [], names: 'a,b', apply: false })
  assert.equal(seen[2].options.cwd, 'G:\\p1')

  const missing = makeRes()
  await byPath('/optimize-batch').handler(makeReq({ method: 'POST', body: {} }), missing)
  assert.equal(missing.status, 400)
  assert.match(missing.json().error, /paths|names/u)
  assert.equal(seen.length, 3, '缺参不该调用工具')
})

test('GET /optimize-history：透传工具的历史列表', async () => {
  const { byPath, calls } = mount({
    skill_optimize_history: () => ({
      total: 1,
      count: 1,
      truncated: false,
      entries: [{ id: '1-big', name: 'big', restorable: true, legacy: false }],
    }),
  })
  const res = makeRes()
  await byPath('/optimize-history').handler(makeReq(), res)
  assert.equal(res.status, 200)
  assert.equal(res.json().ok, true)
  assert.equal(res.json().entries[0].id, '1-big')
  assert.equal(calls[0].name, 'skill_optimize_history')
})

test('POST /optimize-restore：缺 id 报 400；正常时透传 apply/force', async () => {
  const seen = []
  const { byPath } = mount({
    skill_optimize_restore: (args) => {
      seen.push(args)
      return { id: args.id, restored: args.apply === true, name: 'big' }
    },
  })
  const bad = makeRes()
  await byPath('/optimize-restore').handler(makeReq({ method: 'POST', body: {} }), bad)
  assert.equal(bad.status, 400)
  assert.match(bad.json().error, /缺少 id/u)

  const preview = makeRes()
  await byPath('/optimize-restore').handler(makeReq({ method: 'POST', body: { id: '1-big' } }), preview)
  assert.equal(preview.status, 200)
  assert.deepEqual(seen[0], { id: '1-big', apply: false, force: false })

  const applied = makeRes()
  await byPath('/optimize-restore').handler(
    makeReq({ method: 'POST', body: { id: '1-big', apply: true, force: true } }),
    applied,
  )
  assert.equal(applied.json().restored, true)
  assert.deepEqual(seen[1], { id: '1-big', apply: true, force: true })
})

test('GET /trash：只透出面板要用的字段；没有索引的条目 origin 为 null', async () => {
  const { byPath, calls } = mount({
    skill_trash_list: () => ({
      count: 2,
      entries: [
        { id: '1-a', name: 'alpha', scope: 'public', kind: 'dir', origin: 'C:\\s\\alpha', at: 'T', bytes: 12 },
        { id: '2-b', name: 'beta', scope: null, kind: 'dir', origin: null, at: null, bytes: 3 },
      ],
    }),
  })
  const res = makeRes()
  await byPath('/trash').handler(makeReq(), res)
  assert.equal(res.status, 200)
  assert.equal(calls[0].name, 'skill_trash_list')
  const body = res.json()
  assert.equal(body.count, 2)
  assert.deepEqual(body.items[0], { id: '1-a', name: 'alpha', scope: 'public', origin: 'C:\\s\\alpha', at: 'T', bytes: 12, cwd: '' })
  assert.equal(body.items[1].origin, null)
})

test('POST /enable：回到 origin；条目 id 一并透传；缺 name 报 400', async () => {
  const { byPath, calls } = mount({ skill_enable: (args) => ({ name: args.name, origin: 'C:\\s\\alpha' }) })
  const ok = makeRes()
  await byPath('/enable').handler(makeReq({ method: 'POST', body: { name: 'alpha', id: '123-alpha' } }), ok)
  assert.equal(ok.status, 200)
  assert.equal(ok.json().origin, 'C:\\s\\alpha')
  assert.deepEqual(calls[0].args, { name: 'alpha', id: '123-alpha' })

  const plain = makeRes()
  await byPath('/enable').handler(makeReq({ method: 'POST', body: { name: 'alpha' } }), plain)
  assert.deepEqual(calls[1].args, { name: 'alpha' })

  const bad = makeRes()
  await byPath('/enable').handler(makeReq({ method: 'POST', body: {} }), bad)
  assert.equal(bad.status, 400)
})

test('GET /state：按工作区分组返回公共 + 各工作区，并带上禁用站条数', async () => {
  const { byPath } = mount({
    extra: {
      catalogGroups: async () => [
        { key: 'public', skills: [{ name: 'pdf', source: 'user-dsh' }] },
        { key: 'ws:G:\\p', title: 'P', path: 'G:\\p', skills: [{ name: 'docx', source: 'project-dsh' }] },
      ],
    },
  })
  const res = makeRes()
  await byPath('/state').handler(makeReq(), res)
  assert.equal(res.status, 200)
  const body = res.json()
  assert.equal(body.total, 2)
  assert.equal(body.trash, 3)
  assert.equal(body.groups.length, 2)
  assert.equal(body.groups[0].key, 'public')
  assert.equal(body.groups[1].title, 'P')
})

test('GET /state：没有 catalogGroups 时退回单 cwd catalog（兼容）', async () => {
  const { byPath, calls } = mount()
  const res = makeRes()
  await byPath('/state').handler(makeReq({ url: '/dsh-skill-yuchen/state?cwd=G%3A%5Cproj' }), res)
  assert.equal(res.status, 200)
  assert.equal(calls[0].name, 'catalog')
  assert.equal(calls[0].options.cwd, 'G:\\proj')
  assert.equal(res.json().groups[0].key, 'public')
  assert.equal(res.json().total, 2)
})

test('POST /export：默认不覆盖；overwrite 原样传给工具', async () => {
  const { byPath, calls } = mount({
    skill_export: (args) => ({ path: `out/${args.name}.zip`, files: 2, bytes: 100 }),
  })
  const plain = makeRes()
  await byPath('/export').handler(makeReq({ method: 'POST', body: { name: 'pdf' } }), plain)
  assert.equal(plain.status, 200)
  assert.deepEqual(calls[0].args, { name: 'pdf', overwrite: false })
  assert.equal(plain.json().path, 'out/pdf.zip')

  const forced = makeRes()
  await byPath('/export').handler(makeReq({ method: 'POST', body: { name: 'pdf', overwrite: true } }), forced)
  assert.deepEqual(calls[1].args, { name: 'pdf', overwrite: true })
})

test('POST /import：scope 缺省是 public，onConflict 只在给了才透传', async () => {
  const { byPath, calls } = mount({
    skill_import: () => ({ mode: 'single', count: 1, items: [{ name: 'pdf' }] }),
  })
  const res = makeRes()
  await byPath('/import').handler(makeReq({ method: 'POST', body: { source: 'D:\\x.zip' } }), res)
  assert.equal(res.status, 200)
  assert.deepEqual(calls[0].args, { source: 'D:\\x.zip', scope: 'public' })

  const res2 = makeRes()
  await byPath('/import').handler(
    makeReq({ method: 'POST', body: { source: 'D:\\x.zip', scope: 'toolbox', onConflict: 'rename' } }),
    res2,
  )
  assert.deepEqual(calls[1].args, { source: 'D:\\x.zip', scope: 'toolbox', onConflict: 'rename' })
  assert.equal(res2.json().mode, 'single')
})

test('POST /disable：缺 name 报 400；正常时把 path 透给工具、回 name 与禁用站 id', async () => {
  const { byPath, calls } = mount({ skill_disable: (args) => ({ name: args.name, entryId: '1-x' }) })
  const bad = makeRes()
  await byPath('/disable').handler(makeReq({ method: 'POST', body: {} }), bad)
  assert.equal(bad.status, 400)
  assert.match(bad.json().error, /缺少 name/u)

  const ok = makeRes()
  await byPath('/disable').handler(
    makeReq({
      method: 'POST',
      url: '/dsh-skill-yuchen/disable?cwd=G%3A%5Cproj',
      body: { name: 'pdf', path: 'G:\\proj\\.dsh\\skills\\pdf\\SKILL.md' },
    }),
    ok,
  )
  assert.equal(ok.status, 200)
  assert.equal(ok.json().name, 'pdf')
  assert.equal(ok.json().trashId, '1-x')
  assert.deepEqual(calls[0].args, { name: 'pdf', path: 'G:\\proj\\.dsh\\skills\\pdf\\SKILL.md' })
  assert.equal(calls[0].options.cwd, 'G:\\proj')
})

test('POST /delete：缺 name 报 400；正常时回 name/origin 并把 cwd 透给工具', async () => {
  const { byPath, calls } = mount({
    skill_delete: (args) => ({ name: args.name, origin: 'C:\\skills\\pdf' }),
  })
  const bad = makeRes()
  await byPath('/delete').handler(makeReq({ method: 'POST', body: {} }), bad)
  assert.equal(bad.status, 400)
  assert.match(bad.json().error, /缺少 name/u)

  const ok = makeRes()
  await byPath('/delete').handler(
      makeReq({
        method: 'POST',
        url: '/dsh-skill-yuchen/delete?cwd=G%3A%5Cproj',
        body: { name: 'pdf', path: 'G:\\proj\\.dsh\\skills\\pdf\\SKILL.md' },
      }),
      ok,
    )
  assert.equal(ok.status, 200)
  assert.equal(ok.json().name, 'pdf')
  assert.equal(ok.json().origin, 'C:\\skills\\pdf')
  assert.equal(calls[0].name, 'skill_delete')
  assert.deepEqual(calls[0].args, { name: 'pdf', path: 'G:\\proj\\.dsh\\skills\\pdf\\SKILL.md' })
  assert.equal(calls[0].options.cwd, 'G:\\proj')
})

test('POST /trash-purge：缺 entries 报 400；正常按 ids 透传给工具', async () => {
  const { byPath, calls } = mount({
    skill_trash_purge: (args) => ({ purged: 2, names: args.ids, note: 'x' }),
  })
  const bad = makeRes()
  await byPath('/trash-purge').handler(makeReq({ method: 'POST', body: {} }), bad)
  assert.equal(bad.status, 400)
  assert.match(bad.json().error, /缺少 entries/u)

  const ok = makeRes()
  await byPath('/trash-purge').handler(makeReq({ method: 'POST', body: { entries: ['a', 'b', 7, ''] } }), ok)
  assert.equal(ok.status, 200)
  assert.equal(ok.json().purged, 2)
  assert.deepEqual(ok.json().ids, ['a', 'b'])
  assert.equal(calls[0].name, 'skill_trash_purge')
  assert.deepEqual(calls[0].args, { ids: ['a', 'b'] })
})

test('方法不符 405；跨源 403；工具抛错回 400 且文案原样', async () => {
  const { byPath } = mount({
    skill_export: () => {
      throw new Error('目标已存在：out/pdf.zip')
    },
  })
  const post = makeRes()
  await byPath('/state').handler(makeReq({ method: 'POST' }), post)
  assert.equal(post.status, 405)
  assert.equal(post.headers.allow, 'GET')

  const cross = makeRes()
  await byPath('/state').handler(makeReq({ headers: { origin: 'https://evil.example', host: '127.0.0.1:1' } }), cross)
  assert.equal(cross.status, 403)

  const failed = makeRes()
  await byPath('/export').handler(makeReq({ method: 'POST', body: { name: 'pdf' } }), failed)
  assert.equal(failed.status, 400)
  assert.match(failed.json().error, /目标已存在/u)
})

test('GET /browse：只读列目录，非法路径 400，跨源/方法不符照旧拦', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-browse-api-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await writeFile(join(home, 'a.zip'), 'x', 'utf8')
  await writeFile(join(home, 'note.txt'), 'x', 'utf8')
  await mkdir(join(home, 'sub'))
  const { byPath } = mount()

  const ok = makeRes()
  await byPath('/browse').handler(makeReq({ url: `/dsh-skill-yuchen/browse?path=${encodeURIComponent(home)}` }), ok)
  assert.equal(ok.status, 200)
  const body = ok.json()
  assert.equal(body.ok, true)
  assert.equal(body.path, home)
  assert.equal(body.parent, dirname(home))
  assert.deepEqual(
    body.entries.map((entry) => [entry.name, entry.selectable]).sort(),
    [
      ['a.zip', true],
      ['note.txt', false],
      ['sub', true],
    ],
  )
  assert.ok(Array.isArray(body.shortcuts))
  // 只回名字/类型/路径，不回文件内容
  assert.equal(body.entries.every((entry) => entry.content === undefined), true)

  const bad = makeRes()
  await byPath('/browse').handler(makeReq({ url: `/dsh-skill-yuchen/browse?path=${encodeURIComponent(join(home, 'nope'))}` }), bad)
  assert.equal(bad.status, 400)
  assert.match(bad.json().error, /打不开这个路径/u)

  const cross = makeRes()
  await byPath('/browse').handler(makeReq({ url: '/dsh-skill-yuchen/browse', headers: { origin: 'https://evil.example', host: '127.0.0.1:1' } }), cross)
  assert.equal(cross.status, 403)

  const method = makeRes()
  await byPath('/browse').handler(makeReq({ method: 'POST', url: '/dsh-skill-yuchen/browse' }), method)
  assert.equal(method.status, 405)
  assert.equal(method.headers.allow, 'GET')
})

test('注销器会调到底层 dispose，且可重复调用', () => {
  const { disposed, dispose } = mount()
  dispose()
  assert.equal(disposed.length, 19)
  dispose()
  assert.equal(disposed.length, 19)
})
