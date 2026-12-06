import { lstat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

import { catalogOf } from './catalog.js'

/** Windows 上大小写不敏感，路径比对前统一小写并解析成绝对路径。 */
/** @param {any} path */
export function normalizePath(path) {
  const abs = resolve(String(path))
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

/** target 是否严格位于 dir 里面（不把 dir 自己算进去）。 */
/** @param {string} dir @param {string} target */
export function isInsideDir(dir, target) {
  const parent = normalizePath(dir)
  return normalizePath(target).startsWith(`${parent}${sep}`)
}

/**
 * 读取并校验插件配置。
 * - limits 管体量上限；
 * - i18n 只用于「自动生成中文介绍」：名字（昵称）仍必须用户手填，模型不生成名字。
 */
/** @param {any} input */
export function resolveConfig(input) {
  const i18n = input?.i18n ?? {}
  const enabled = i18n.enabled !== false
  const text = (/** @type {any} */ value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined)
  const positive = (/** @type {number} */ value, /** @type {number} */ fallback, /** @type {number} */ max) =>
    Number.isInteger(value) && value > 0 ? Math.min(value, max) : fallback
  // retries 允许 0（"不重试"是合法诉求），不能复用 positive——那会把 0 当成非法值回落到 1。
  const nonNegative = (/** @type {number} */ value, /** @type {number} */ fallback, /** @type {number} */ max) =>
    Number.isInteger(value) && value >= 0 ? Math.min(value, max) : fallback
  const provider = text(i18n.provider)
  const model = text(i18n.model)
  let error
  if (!enabled) error = '中文介绍生成已在配置里关闭（i18n.enabled = false），请手填介绍。'
  else if (provider === undefined || model === undefined) {
    error = 'i18n.provider 与 i18n.model 必须成对配置，例如 provider = "magpie"、model = "beichenapi/deepseek-v4.1-flash"。'
  }
  return {
    i18n: {
      enabled,
      provider,
      model,
      error,
      timeoutMs: positive(i18n.timeoutMs, 60_000, 600_000),
      maxOutputTokens: positive(i18n.maxOutputTokens, 512, 4_096),
      maxConcurrent: positive(i18n.maxConcurrent, 2, 4),
      retries: nonNegative(i18n.retries, 1, 3),
    },
    limits: {
      maxSkillBytes: positive(input?.limits?.maxSkillBytes, 262_144, 4_194_304),
      maxBundleBytes: positive(input?.limits?.maxBundleBytes, 10_485_760, 104_857_600),
    },
  }
}

/** 官方技能查找 + 项目根解析，两处工具共用的取数逻辑。 */
/** @param {any} ctx @param {any} exec */
export async function lookup(ctx, exec) {
  // 面板路由没有 agent，只能显式带 cwd（见 webapi.js）；工具调用照旧从 agent 解析。
  const cwd =
    exec.cwd !== undefined
      ? exec.cwd
      : exec.agent === undefined
        ? undefined
        : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
  return { cwd, scope: exec.agent, signal: exec.signal }
}

/**
 * 取一个技能。
 *
 * 有 scope（模型在对话里调工具）就走官方注册表；没有 scope（面板的 HTTP 调用）
 * 走磁盘目录——注册表的读取选项写着 "omitted reads the global layer alone"，
 * 没 scope 时用户根与项目根的技能一条都读不到。
 *
 * 面板传来 `path` 时一律按路径精确匹配：同名技能可以同时存在于公共与多个工作区，
 * 只按名字找只能命中排序靠前的一份，未必是用户点中的那一份。
 */
/** @param {any} ctx @param {any} where @param {string} name @param {string} [preferredPath] */
export async function resolveSkill(ctx, where, name, preferredPath) {
  const wanted =
    typeof preferredPath === 'string' && preferredPath !== '' ? normalizePath(preferredPath) : undefined
  if (where.scope !== undefined && wanted === undefined) {
    return ctx.skills.get(name, { cwd: where.cwd, signal: where.signal, scope: where.scope })
  }
  const rows = await catalogOf(where)
  if (wanted === undefined) return rows.find((row) => row.name === name)
  // 导入工具返回的是技能目录，面板目录里的技能 path 是目录下的 SKILL.md；
  // 两种都收，否则“导入后自动补介绍”会拿着目录来查文件，永远报找不到。
  const candidates = new Set([wanted, normalizePath(join(String(preferredPath), 'SKILL.md'))])
  const hit = rows.find((row) => typeof row.path === 'string' && candidates.has(normalizePath(row.path)))
  if (hit === undefined) {
    throw new Error(`找不到 ${preferredPath} 这个技能文件：可能已被移动或删除，刷新面板再试`)
  }
  if (hit.name !== name) {
    throw new Error(`路径与名字对不上：${preferredPath} 里的技能名是 ${hit.name}，不是 ${name}`)
  }
  return hit
}

/** 取当前上下文的技能快照。这是本插件唯一的数据来源，不自己扫目录。 */
/** @param {any} ctx @param {any} exec */
export async function listSkills(ctx, exec) {
  const where = await lookup(ctx, exec)
  const skills = await ctx.skills.list({ cwd: where.cwd, signal: where.signal, scope: where.scope })
  return { cwd: where.cwd ?? null, skills }
}

/** 导入后轮询官方注册表，确认 provider 真的认了这个技能（最多 timeoutMs）。 */
/** @param {any} ctx @param {any} where @param {string} name @param {number} timeoutMs @param {string} [expectedPath] */
export async function waitForSkill(ctx, where, name, timeoutMs, expectedPath) {
  const wanted =
    typeof expectedPath === 'string' && expectedPath !== '' ? normalizePath(expectedPath) : undefined
  const matches = (/** @type {any} */ skill) =>
    skill !== undefined
    && skill.name === name
    && (wanted === undefined || (typeof skill.path === 'string' && normalizePath(skill.path) === wanted))
  // 没有 scope 时注册表只读全局层，等多久都等不到；这种情况下按磁盘判断
  if (where.scope === undefined) {
    return (await catalogOf(where)).some(matches)
  }
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const found = await ctx.skills.get(name, { cwd: where.cwd, signal: where.signal, scope: where.scope })
    if (matches(found)) return true
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

/**
 * 禁用后轮询官方注册表，确认它真的从目录里消失了（最多 timeoutMs）。
 *
 * 给了 gonePath 就按路径比对：同名技能可以同时存在于公共与多个工作区，
 * 只看名字会永远看到"另一份还在"，从而误判 watcher 没重扫、把刚禁用的技能又搬回去。
 */
/** @param {any} ctx @param {any} where @param {string} name @param {number} timeoutMs @param {string} [gonePath] */
export async function waitForSkillGone(ctx, where, name, timeoutMs, gonePath) {
  const wanted =
    typeof gonePath === 'string' && gonePath !== '' ? normalizePath(gonePath) : undefined
  const matches = (/** @type {any} */ skill) =>
    skill !== undefined
    && skill.name === name
    && (wanted === undefined || (typeof skill.path === 'string' && normalizePath(skill.path) === wanted))
  // 与 waitForSkill 对称：没有 scope 时注册表只读全局层，本来就看不到用户/项目技能，
  // 轮询它只会立刻"假通过"。按磁盘判断才真的能确认文件已经移出技能根。
  if (where.scope === undefined) {
    return !(await catalogOf(where)).some(matches)
  }
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const skills = await ctx.skills.list({ cwd: where.cwd, signal: where.signal, scope: where.scope })
    if (!Array.isArray(skills) || !skills.some(matches)) return true
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

/** @param {string} path */
export async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

/** @param {string} description */
export const nullableString = (description) => ({
  oneOf: [{ type: 'string' }, { type: 'null' }],
  description,
})

/** @param {string} description */
export const nullableNumber = (description) => ({
  oneOf: [{ type: 'number' }, { type: 'null' }],
  description,
})

/**
 * 列表默认上限。技能攒到几十个时一次全量回显会把上下文吃满，
 * 而"让模型记得传 limit"是不可靠的——默认就该是安全的那个值。
 */
export const DEFAULT_LIST_LIMIT = 50

/** 工具回显用的状态文案。 */
export const STATUS_TEXT = {
  'manual-written': '已写入手工条目（未调用模型）',
  'description-generated': '已生成中文介绍（昵称仍为手填）',
  'description-kept': '已保留手填的中文介绍（未重新生成）',
}
