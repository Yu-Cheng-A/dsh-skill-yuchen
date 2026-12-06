/**
 * 面板用的 HTTP 路由。
 *
 * 为什么走 HTTP 而不是 Remote/Typert：DSH 的 remote 通道要经过 api-gateway 的
 * 生成产物，插件接不进去；已上架的 dshmarket 整个市场 UI 也是 `fetch('/dsh-market/...')`，
 * 说明"宿主注册路由 + 浏览器相对地址取数"是被支持的做法，且对插件零依赖。
 *
 * 所有写操作都转手给已注册的工具（`deps.runTool`），校验、回滚、锁、注册表确认
 * 一条都不重写——面板只是这些工具的另一张脸。
 *
 * 安全边界：同源才放行。面板永远从同一个页面发起请求，所以同源检查不会挡住正常用法，
 * 但能挡住别的站点用 <form>/fetch 打本地端口。
 */

import { readFileSync } from 'node:fs'

import { browseDirectory } from './browse.js'
import { projectRootOf, projectRootOfSkillTree } from './trash.js'

const PREFIX = '/dsh-skill-yuchen'
const MAX_BODY = 1_048_576

/** 当前加载的插件版本：直接读包根 package.json，避免发版时手改漏掉。 */
const PLUGIN_VERSION = (() => {
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    return String(JSON.parse(raw).version ?? 'unknown')
  } catch {
    return 'unknown'
  }
})()

/** 统一的 JSON 回应。 */
/** @param {any} response @param {number} status @param {any} body */
function sendJson(response, status, body) {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(text)
}

/**
 * 同源校验：有 Origin 就必须和 Host 一致。
 * 没有 Origin 的请求（同页面的 GET、curl）放行——它们拿不到浏览器里的登录态，
 * 能做的也只有读写本机的技能目录。
 */
/** @param {any} request */
function sameOrigin(request) {
  const origin = request.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === request.headers.host
  } catch {
    return false
  }
}

/** 只接受指定的方法，其余 405，避免被当成通用代理。 */
/** @param {any} request @param {any} response @param {string} method */
function allow(request, response, method) {
  if (!sameOrigin(request)) {
    sendJson(response, 403, { ok: false, error: 'cross-origin request refused' })
    return false
  }
  if (request.method !== method) {
    response.writeHead(405, { allow: method })
    response.end()
    return false
  }
  return true
}

/** @param {any} request */
async function readJson(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}

/** 从查询串取 cwd；空串当没给。 */
/** @param {any} request */
function cwdOf(request) {
  try {
    const url = new URL(request.url ?? '/', 'http://dsh.invalid')
    const cwd = url.searchParams.get('cwd')
    return cwd === null || cwd === '' ? undefined : cwd
  } catch {
    return undefined
  }
}

/** 把工具抛出来的错误包成 400，文案原样给前端。 */
/** @param {any} response @param {any} error */
function fail(response, error) {
  sendJson(response, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
}

/**
 * 合并多次检测的结果。
 * 为什么要多次：`skill_doctor` 一次只认一个 cwd，只能覆盖「公共 + 那一个项目」；
 * 面板要的是「公共 + 全部工作区」，所以按项目逐个扫再并起来。
 * 去重按 severity+code+path+message：公共根会被每个项目各扫一遍，不去重会重复列。
 */
/** @param {any[]} results */
function mergeDoctor(results) {
  const issues = []
  const issueKeys = new Set()
  const scanned = []
  const scannedKeys = new Set()
  const duplicates = new Map()

  for (const value of results) {
    for (const path of value?.scanned ?? []) {
      if (scannedKeys.has(path)) continue
      scannedKeys.add(path)
      scanned.push(path)
    }
    for (const issue of value?.issues ?? []) {
      const key = [issue.severity, issue.code, issue.path, issue.message].join('\u0000')
      if (issueKeys.has(key)) continue
      issueKeys.add(key)
      issues.push(issue)
    }
    for (const dup of value?.duplicates ?? []) {
      const current = duplicates.get(dup.name)
      if (current === undefined) {
        duplicates.set(dup.name, {
          name: dup.name,
          paths: [...(dup.paths ?? [])],
          effective: dup.effective ?? null,
        })
        continue
      }
      for (const path of dup.paths ?? []) {
        if (!current.paths.includes(path)) current.paths.push(path)
      }
      current.effective = current.effective ?? dup.effective ?? null
    }
  }

  /** @type {Record<string, number>} */
  const order = { error: 0, warn: 1, info: 2 }
  issues.sort((left, right) => (order[left.severity] ?? 9) - (order[right.severity] ?? 9))
  return {
    errors: issues.filter((row) => row.severity === 'error').length,
    warnings: issues.filter((row) => row.severity === 'warn').length,
    infos: issues.filter((row) => row.severity === 'info').length,
    // 面板路由没有会话上下文：只要有一次没对照注册表，整份报告就不能声称对照过。
    registryChecked: results.length > 0 && results.every((value) => value?.registryChecked === true),
    scanned,
    issues,
    duplicates: [...duplicates.values()],
  }
}

/**
 * 注册面板路由，返回注销器。
 * @param {any} ctx 已经带 webServer 的（作用域）上下文
 * @param {{
 *   runTool: (name: string, args: object, options?: { cwd?: string, signal?: AbortSignal }) => Promise<any>,
 *   catalog: (cwd?: string) => Promise<Array<object>>,
 *   catalogGroups?: () => Promise<Array<{ key: string, title?: string, path?: string, skills: Array<object> }>>,
 *   trashCount?: () => Promise<number>,
 *   listWorkspaces?: () => Promise<Array<{ id: string, title: string, path: string }>>,
 *   clientStatus?: () => object,
 * }} deps
 */
export function registerSkillRoutes(ctx, deps) {
  /** @type {any[]} */
  const disposers = []
  const signalOf = () => AbortSignal.timeout(60_000)
  /**
   * 生成中文介绍这类长请求：除了服务端 60 秒超时，还要盯客户端断开。
   * 面板关掉弹层会 abort fetch；如果不把这条信号接进工具，模型调用会继续
   * 占着 maxConcurrent=1 的闸，下一单只能排在后面，界面就一直「生成中…」。
   */
  const signalOfRequest = (request, response) => {
    const client = new AbortController()
    const abort = () => client.abort(new Error('客户端已断开'))
    request.once?.('aborted', abort)
    response.once?.('close', () => {
      if (response.writableEnded !== true) abort()
    })
    return AbortSignal.any([AbortSignal.timeout(60_000), client.signal])
  }

  const routes = [
    {
      kind: 'exact',
      path: `${PREFIX}/ping`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'GET')) return
        try {
          const listed = await deps.catalog(undefined)
          let client = null
          if (typeof deps.clientStatus === 'function') {
            try {
              client = deps.clientStatus()
            } catch (error) {
              client = { error: error instanceof Error ? error.message : String(error) }
            }
          }
          sendJson(response, 200, {
            ok: true,
            name: 'dsh-skill-yuchen',
            version: PLUGIN_VERSION,
            platform: process.platform,
            node: process.version,
            skills: listed.length,
            client,
          })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/state`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'GET')) return
        try {
          // 面板看的是磁盘（catalog），不是注册表：注册表在没有 agent scope 时
          // 只返回全局层，用户/项目技能一条都读不到。
          // 按工作区分组返回：公共一组，每个工作区各一组，前端直接平铺分组渲染。
          let groups
          if (typeof deps.catalogGroups === 'function') {
            groups = await deps.catalogGroups()
          } else {
            const cwd = cwdOf(request)
            const skills = await deps.catalog(cwd)
            /** @type {Array<{ key: string, title?: string, path?: string, skills: Array<object> }>} */
            const fallback = [
              {
                key: 'public',
                skills: skills.filter((/** @type {any} */ row) => row.source === 'user-dsh' || row.source === 'user-agents'),
              },
            ]
            const project = skills.filter((/** @type {any} */ row) => row.source === 'project-dsh' || row.source === 'project-agents')
            if (project.length > 0) {
              fallback.push({ key: `ws:${cwd ?? ''}`, title: cwd ?? '', path: cwd ?? '', skills: project })
            }
            groups = fallback
          }
          const total = groups.reduce((sum, group) => sum + (group.skills?.length ?? 0), 0)
          sendJson(response, 200, {
            ok: true,
            total,
            truncated: false,
            groups,
            trash: typeof deps.trashCount === 'function' ? await deps.trashCount() : null,
          })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/export`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'POST')) return
        try {
          const body = await readJson(request)
          const name = typeof body.name === 'string' ? body.name.trim() : ''
          if (name === '') throw new Error('缺少 name')
          const value = await deps.runTool(
            'skill_export',
            { name, overwrite: body.overwrite === true },
            { cwd: cwdOf(request), signal: signalOf() },
          )
          sendJson(response, 200, { ok: true, path: value.path, files: value.files, bytes: value.bytes })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/import`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'POST')) return
        try {
          const body = await readJson(request)
          const source = typeof body.source === 'string' ? body.source.trim() : ''
          if (source === '') throw new Error('缺少 source')
          /** @type {any} */
          const args = { source, scope: body.scope === 'toolbox' ? 'toolbox' : 'public' }
          if (typeof body.onConflict === 'string' && body.onConflict !== '') args.onConflict = body.onConflict
          if (typeof body.names === 'string' && body.names !== '') args.names = body.names
          const value = await deps.runTool('skill_import', args, { cwd: cwdOf(request), signal: signalOf() })
          sendJson(response, 200, {
            ok: true,
            mode: value.mode,
            count: value.count ?? 0,
            items: value.items ?? [],
            candidates: value.candidates ?? [],
            nextStep: value.nextStep ?? '',
          })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/workspaces`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'GET')) return
        try {
          const items = typeof deps.listWorkspaces === 'function' ? await deps.listWorkspaces() : []
          sendJson(response, 200, { ok: true, items })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/browse`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'GET')) return
        try {
          const url = new URL(request.url ?? '/', 'http://dsh.invalid')
          const path = url.searchParams.get('path') ?? ''
          // 只读列目录，不返回任何文件内容；路径必须由面板显式给出
          sendJson(response, 200, await browseDirectory(path))
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/i18n`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'POST')) return
        try {
          const body = await readJson(request)
          const name = typeof body.name === 'string' ? body.name.trim() : ''
          if (name === '') throw new Error('缺少 name')
          // 昵称可留空（列表回落英文名）；中文介绍可手填，也可 autoDescription 让模型生成（不生成名字）。
          const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : ''
          const desc = typeof body.displayDescription === 'string' ? body.displayDescription.trim() : ''
          const auto = body.autoDescription === true
          if (!auto && displayName === '' && desc === '') {
            throw new Error('昵称和中文介绍至少要填一个；只想写介绍的话昵称可以留空')
          }
          /** @type {any} */
          const args = { name }
          // 面板会带技能文件绝对路径：同名技能散在公共与多个工作区时，按路径才改得到点中的那份。
          if (typeof body.path === 'string' && body.path.trim() !== '') args.path = body.path.trim()
          if (auto) {
            args.autoDescription = true
            if (body.overwrite === true) args.overwrite = true
            if (displayName !== '') args.displayName = displayName
          } else {
            // 空串是有意义的：表示清掉这一项，所以照原样透传。
            args.displayName = displayName
            args.displayDescription = desc
          }
          // 带 cwd：工作区技能的 sidecar 键与磁盘路径都要靠项目根才算得出来；
          // 面板没有 agent scope，少了它 catalogOf 只扫公共根，会报"找不到技能"。
          const value = await deps.runTool('skill_i18n', args, { cwd: cwdOf(request), signal: signalOfRequest(request, response) })
          sendJson(response, 200, {
            ok: true,
            name: value.name,
            displayName: value.displayName ?? null,
            displayDescription: value.displayDescription ?? null,
            descriptionBy: value.descriptionBy ?? null,
            status: value.status ?? null,
          })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/move`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'POST')) return
        try {
          const body = await readJson(request)
          const name = typeof body.name === 'string' ? body.name.trim() : ''
          if (name === '') throw new Error('缺少 name')
          const scope = body.scope === 'public' || body.scope === 'toolbox' ? body.scope : ''
          if (scope === '') throw new Error('缺少 scope（public / toolbox）')
          // cwd 决定「工作区」是哪个：搬进工作区时是目标项目根，搬回公共时是源项目根。
          // 少了它，editableRoots 里没有项目根，工具会当成只读来源拒掉。
          // path 用来在同名技能里精确指定被点中的那份（公共与工作区可能各有一份同名）。
          const path = typeof body.path === 'string' && body.path.trim() !== '' ? body.path.trim() : undefined
          const value = await deps.runTool(
            'skill_move',
            path === undefined ? { name, scope } : { name, scope, path },
            { cwd: cwdOf(request), signal: signalOf() },
          )
          sendJson(response, 200, {
            ok: true,
            name: value.name ?? name,
            fromScope: value.fromScope ?? null,
            toScope: value.toScope ?? null,
            toPath: value.toPath ?? null,
            sidecar: value.sidecar ?? 'none',
          })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/copy`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'POST')) return
        try {
          const body = await readJson(request)
          const name = typeof body.name === 'string' ? body.name.trim() : ''
          if (name === '') throw new Error('缺少 name')
          // 面板多选目标：每项是 "public" 或项目根绝对路径。
          const targets = Array.isArray(body.targets)
            ? body.targets.filter((/** @type {any} */ item) => typeof item === 'string' && item.trim() !== '')
            : []
          if (targets.length === 0) throw new Error('缺少 targets（public 或项目根路径）')
          // path 用来在同名技能里精确指定源技能（公共与工作区可能各有一份同名）。
          const path = typeof body.path === 'string' && body.path.trim() !== '' ? body.path.trim() : undefined
          const value = await deps.runTool(
            'skill_copy',
            path === undefined ? { name, targets } : { name, targets, path },
            { cwd: cwdOf(request), signal: signalOf() },
          )
          sendJson(response, 200, {
            ok: true,
            name: value.name ?? name,
            copied: value.copied ?? 0,
            items: value.items ?? [],
            sidecar: value.sidecar ?? 'none',
          })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/doctor`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'GET')) return
        try {
          // 面板一次要看到全部工作区：先扫一遍「只公共」，再按每个工作区各扫一遍
          // （工具靠 exec.cwd 决定第二个项目根）。公共部分会被重复扫，合并时去重。
          const workspaces = typeof deps.listWorkspaces === 'function' ? await deps.listWorkspaces().catch(() => []) : []
          const cwds = []
          const seen = new Set()
          for (const entry of workspaces) {
            const path = typeof entry?.path === 'string' ? entry.path : ''
            if (path === '') continue
            const key = process.platform === 'win32' ? path.toLowerCase() : path
            if (seen.has(key)) continue
            seen.add(key)
            cwds.push(path)
          }
          const signal = AbortSignal.timeout(180_000)
          const results = [await deps.runTool('skill_doctor', {}, { signal })]
          for (const cwd of cwds) {
            results.push(await deps.runTool('skill_doctor', {}, { cwd, signal }))
          }
          sendJson(response, 200, { ok: true, workspaces: cwds.length, ...mergeDoctor(results) })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/optimize`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'POST')) return
        try {
          const body = await readJson(request)
          const path = typeof body.path === 'string' ? body.path.trim() : ''
          if (path === '') throw new Error('缺少 path')
          // 面板按 issue.path 精确改文件；项目技能从路径反推项目根，
          // 否则 editableRoots 里没有该项目，会被 assertEditable 拒掉。
          const cwd = cwdOf(request) ?? projectRootOfSkillTree(path)
          const value = await deps.runTool(
            'skill_optimize',
            { path, apply: body.apply === true },
            { cwd, signal: signalOf() },
          )
          sendJson(response, 200, { ok: true, ...value })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/optimize-batch`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'POST')) return
        try {
          const body = await readJson(request)
          const paths = Array.isArray(body.paths)
            ? body.paths.filter((/** @type {any} */ item) => typeof item === 'string' && item.trim() !== '')
            : []
          const names = typeof body.names === 'string' ? body.names.trim() : ''
          if (paths.length === 0 && names === '') throw new Error('需要 paths 或 names')
          // 面板传 paths 时不锁 cwd，让每个技能按自己的路径反推项目根；
          // 只有按名字批量时才需要当前会话 cwd。
          const cwd = names === '' ? undefined : cwdOf(request)
          const value = await deps.runTool(
            'skill_optimize_batch',
            { paths, names, apply: body.apply === true },
            { cwd, signal: signalOf() },
          )
          sendJson(response, 200, { ok: true, ...value })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/optimize-history`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'GET')) return
        try {
          const value = await deps.runTool('skill_optimize_history', {}, { signal: signalOf() })
          sendJson(response, 200, { ok: true, ...value })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/optimize-restore`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'POST')) return
        try {
          const body = await readJson(request)
          const id = typeof body.id === 'string' ? body.id.trim() : ''
          if (id === '') throw new Error('缺少 id')
          // 备份清单里有原路径；面板没有 agent scope，工具会按 path 反推项目根。
          const value = await deps.runTool(
            'skill_optimize_restore',
            { id, apply: body.apply === true, force: body.force === true },
            { signal: signalOf() },
          )
          sendJson(response, 200, { ok: true, ...value })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/trash`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'GET')) return
        try {
          const value = await deps.runTool('skill_trash_list', {}, { signal: signalOf() })
          // 工具返回的是 entries（不是 items）——早先读错字段名，禁用站列表恒为空。
          const entries = value.entries ?? value.items ?? []
          sendJson(response, 200, {
            ok: true,
            count: value.count ?? entries.length,
            items: entries.map((/** @type {any} */ entry) => {
              const origin = entry.origin ?? null
              const scope = entry.scope ?? null
              // 工作区技能恢复要带项目根 cwd（否则 editableRoots 里没有项目根会被拒）。
              // 公共技能不带 cwd 就能恢复。origin 是禁用当时的技能单元路径。
              const cwd = scope === 'toolbox' && typeof origin === 'string' && origin !== ''
                ? projectRootOf(origin)
                : ''
              return {
                id: entry.id,
                name: entry.name,
                scope,
                origin,
                at: entry.at ?? null,
                bytes: entry.bytes ?? 0,
                cwd,
              }
            }),
          })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/enable`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'POST')) return
        try {
          const body = await readJson(request)
          const name = typeof body.name === 'string' ? body.name.trim() : ''
          if (name === '') throw new Error('缺少 name')
          /** @type {any} */
          const args = { name }
          // 禁用站里同名技能可能散在多个工作区：面板会把点中那行的条目 id 一起带来，精确恢复
          if (typeof body.id === 'string' && body.id.trim() !== '') args.id = body.id.trim()
          const value = await deps.runTool('skill_enable', args, { cwd: cwdOf(request), signal: signalOf() })
          sendJson(response, 200, { ok: true, name: value.name ?? name, origin: value.origin ?? null })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/trash-purge`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'POST')) return
        try {
          const body = await readJson(request)
          const entries = Array.isArray(body.entries)
            ? body.entries.filter((/** @type {any} */ item) => typeof item === 'string' && item !== '')
            : []
          if (entries.length === 0) throw new Error('缺少 entries')
          const value = await deps.runTool('skill_trash_purge', { ids: entries }, { signal: signalOf() })
          sendJson(response, 200, { ok: true, purged: value.purged ?? 0, ids: value.names ?? [] })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/disable`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'POST')) return
        try {
          const body = await readJson(request)
          const name = typeof body.name === 'string' ? body.name.trim() : ''
          if (name === '') throw new Error('缺少 name')
          // 技能文件绝对路径：同名技能散在公共与多个工作区时，按路径才定位到点中的那份。
          const path = typeof body.path === 'string' && body.path.trim() !== '' ? body.path.trim() : undefined
          const value = await deps.runTool(
            'skill_disable',
            path === undefined ? { name } : { name, path },
            { cwd: cwdOf(request), signal: signalOf() },
          )
          // 工具返回的是 entryId（禁用站索引里的 id），不是 trashId——早先读错字段名，
          // 这个字段永远是 null，前端虽然只提示名字，但 API 不该丢信息。
          sendJson(response, 200, { ok: true, name: value.name ?? name, trashId: value.entryId ?? null })
        } catch (error) {
          fail(response, error)
        }
      },
    },
    {
      kind: 'exact',
      path: `${PREFIX}/delete`,
      handler: async (/** @type {any} */ request, /** @type {any} */ response) => {
        if (!allow(request, response, 'POST')) return
        try {
          const body = await readJson(request)
          const name = typeof body.name === 'string' ? body.name.trim() : ''
          if (name === '') throw new Error('缺少 name')
          // 工作区技能必须带上 cwd，否则 editableRoots 里没有项目根，会被当成只读来源拒掉；
          // path 用来在同名技能里精确指定被点中的那份。
          const path = typeof body.path === 'string' && body.path.trim() !== '' ? body.path.trim() : undefined
          const value = await deps.runTool(
            'skill_delete',
            path === undefined ? { name } : { name, path },
            { cwd: cwdOf(request), signal: signalOf() },
          )
          sendJson(response, 200, { ok: true, name: value.name ?? name, origin: value.origin ?? null })
        } catch (error) {
          fail(response, error)
        }
      },
    },
  ]

  for (const route of routes) {
    const dispose = ctx.webServer.register(route)
    if (typeof dispose === 'function') disposers.push(dispose)
  }

  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // 注销失败不该影响插件卸载
      }
    }
  }
}

export const ROUTE_PREFIX = PREFIX
