/**
 * 昵称 sidecar：库级缓存，一个技能一个 JSON 文件。
 *
 * 为什么放在 $DSH_HOME 的兄弟目录而不是技能目录里：
 * filesystem provider 只扫 $DSH_HOME/skills，往技能包里塞 .json 会被当成
 * 未知文件或被别的工具带走；放在 $DSH_HOME/dsh-skill/ 则完全不被扫描。
 *
 * 0.14.24 起删掉了「自动生成昵称」；0.17.15 起只恢复「自动生成中文介绍」：
 * 名字（昵称）仍只由用户手填，模型只生成介绍，不生成名字。
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'

import { withLock } from './trash.js'

/** 手填昵称 / 中文介绍的长度上限。 */
export const NAME_MAX = 10
export const DESCRIPTION_MAX = 50

/** 技能来源层 → 用户视角的分类。 */
/** @param {string} source */
export function scopeOf(source) {
  if (source === 'user-dsh' || source === 'user-agents') return 'public'
  if (source === 'runtime') return 'session'
  return 'toolbox'
}

/** sidecar 根目录：$DSH_HOME/dsh-skill。DSH_HOME 本身不被技能发现扫描。 */
export function metaDirOf(env = process.env) {
  return join(env.DSH_HOME || join(homedir(), '.dsh'), 'dsh-skill')
}

/** id 里的 `:` 在 Windows 上是非法文件名，落盘时替换。 */
/** @param {string} id */
function fileNameOf(id) {
  return `${id.replace(/[:/\\]/g, '__')}.json`
}

/** 某条 sidecar 的绝对路径（工具回显用）。 */
/** @param {any} db @param {string} id */
export function filePathOf(db, id) {
  return join(db.dir, fileNameOf(id))
}

/**
 * 原文指纹：名字 + 描述 + whenToUse + 正文。
 * 缓存复用只看它——原文没变就不调模型；技能改了正文，指纹变，重生成。
 *
 * 正文优先从磁盘读（`skill.path`）：注册表给的 `content` 可能缺失或被截断，
 * 一旦用 `?? ''` 兜底，指纹就退化成 name + description，正文改了也不会重生成。
 * 读不到磁盘才退回 summary.content。
 */
/** @param {any} skill */
export async function fingerprintOf(skill) {
  let body
  if (typeof skill.path === 'string' && skill.path !== '') {
    try {
      body = await readFile(skill.path, 'utf8')
    } catch {
      body = undefined
    }
  }
  if (body === undefined) body = skill.content ?? ''
  return sourceKeyOf({ ...skill, content: body })
}

/** 同步指纹：catalog 已经读过全文时直接算，不再二次读盘。 */
/** @param {{ name?: string, description?: string, whenToUse?: string, content?: string }} skill */
export function sourceKeyOf(skill) {
  const text = [skill.name, skill.description, skill.whenToUse ?? '', skill.content ?? ''].join('\n')
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

/** 读一条 sidecar；坏文件视作不存在，不打断列表。 */
/** @param {string} dir @param {string} file */
async function readEntry(dir, file) {
  try {
    const entry = JSON.parse(await readFile(join(dir, file), 'utf8'))
    return typeof entry?.id === 'string' ? entry : undefined
  } catch {
    return undefined
  }
}

/** 读全部 sidecar，返回 Map<id, entry>；目录不存在返回空表。 */
/** @param {any} db */
export async function readSidecar(db) {
  const map = new Map()
  let files
  try {
    files = (await readdir(db.dir)).filter((f) => f.endsWith('.json'))
  } catch {
    return map
  }
  for (const file of files) {
    const entry = await readEntry(db.dir, file)
    if (entry !== undefined) map.set(entry.id, entry)
  }
  return map
}

/** 原子写：先写临时文件再改名，避免半截 JSON。 */
/** @param {any} db @param {any} entry */
export async function writeSidecar(db, entry) {
  await mkdir(db.dir, { recursive: true })
  const target = join(db.dir, fileNameOf(entry.id))
  const temp = `${target}.tmp`
  try {
    await writeFile(temp, `${JSON.stringify(entry, null, 2)}\n`, 'utf8')
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
  return target
}

/** @param {any} db @param {string} id */
export async function removeSidecar(db, id) {
  await rm(join(db.dir, fileNameOf(id)), { force: true })
}

/** 技能被永久删除时，清掉它的生成观测，避免同名重导入时继承旧失败。 */
/** @param {any} db @param {string} id */
export async function removeRun(db, id) {
  await withLock(db, async () => {
    const runs = await readRuns(db)
    if (runs.delete(id) === false) return
    await saveRuns(db, runs)
  })
}

/** 技能搬家时把观测记录换到新作用域键，避免旧键被同名新技能继承。 */
/** @param {any} db @param {string} fromId @param {string} toId */
export async function moveRun(db, fromId, toId) {
  if (fromId === toId) return
  await withLock(db, async () => {
    const runs = await readRuns(db)
    const entry = runs.get(fromId)
    if (entry === undefined) return
    runs.delete(fromId)
    runs.set(toId, entry)
    await saveRuns(db, runs)
  })
}

const RUNS_FILE = 'i18n-runs.json'
const MAX_RUNS = 200

/** 写回观测文件；调用方必须已经持有 meta 锁。 */
/** @param {any} db @param {Map<string, any>} runs */
async function saveRuns(db, runs) {
  await mkdir(db.dir, { recursive: true })
  const target = join(db.dir, RUNS_FILE)
  const temp = `${target}.tmp`
  try {
    await writeFile(temp, `${JSON.stringify({ version: 1, entries: Object.fromEntries(runs) }, null, 2)}\n`, 'utf8')
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

/**
 * 生成观测：每个技能最近一次生成尝试。
 * 单独放一个文件，不塞 sidecar：写介绍失败时 sidecar 可能根本不存在，
 * 失败记录不该把一条空昵称记录变成列表里的“有效条目”。
 */
/** @param {any} db */
export async function readRuns(db) {
  const map = new Map()
  let parsed
  try {
    parsed = JSON.parse(await readFile(join(db.dir, RUNS_FILE), 'utf8'))
  } catch {
    return map
  }
  const entries = parsed?.entries
  if (entries === null || typeof entries !== 'object' || Array.isArray(entries)) return map
  for (const [id, run] of Object.entries(entries)) {
    if (run !== null && typeof run === 'object') map.set(id, run)
  }
  return map
}

/** @param {any} db @param {string} id @param {any} run */
export async function writeRun(db, id, run) {
  if (typeof id !== 'string' || id === '') return
  const message = run?.error === undefined ? undefined : String(run.error).slice(0, 240)
  const entry = {
    at: typeof run?.at === 'string' ? run.at : new Date().toISOString(),
    ok: run?.ok === true,
    ...(typeof run?.sourceKey === 'string' ? { sourceKey: run.sourceKey } : {}),
    ...(typeof run?.provider === 'string' ? { provider: run.provider } : {}),
    ...(typeof run?.model === 'string' ? { model: run.model } : {}),
    ...(typeof run?.elapsedMs === 'number' ? { elapsedMs: Math.max(0, Math.round(run.elapsedMs)) } : {}),
    ...(typeof run?.descriptionBy === 'string' ? { descriptionBy: run.descriptionBy } : {}),
    ...(typeof run?.cached === 'boolean' ? { cached: run.cached } : {}),
    ...(message === undefined ? {} : { error: message }),
  }
  await withLock(db, async () => {
    const runs = await readRuns(db)
    runs.set(id, entry)
    const kept = [...runs.entries()]
      .sort((left, right) => String(right[1]?.at ?? '').localeCompare(String(left[1]?.at ?? '')))
      .slice(0, MAX_RUNS)
    await saveRuns(db, new Map(kept))
  })
}

/** 去掉首尾空白、引号、书名号与结尾句号。 */
/** @param {any} input @param {number} max */
function cleanText(input, max) {
  const text = String(input ?? '')
    .replace(/[\s\u3000]+/gu, ' ')
    .replace(/^[\s"'`「」『』《》]+|[\s"'`「」『』《》]+$/gu, '')
    .replace(/[。.]+$/u, '')
    .trim()
  const chars = Array.from(text)
  return chars.length > max ? chars.slice(0, max).join('') : text
}

/** 手工条目的长度校验：宁可报错也不静默截断用户写的字；空串表示「清掉这一项」。 */
/** @param {{ displayName?: string, displayDescription?: string }} patch */
export function validateManual({ displayName, displayDescription }) {
  const check = (/** @type {string} */ label, /** @type {string|undefined} */ value, /** @type {number} */ max) => {
    if (value === undefined || value === null) return
    const chars = Array.from(String(value).trim())
    if (chars.length > max) throw new Error(`${label} 超过上限：${chars.length} 个字，最多 ${max} 个`)
  }
  check('displayName', displayName, NAME_MAX)
  check('displayDescription', displayDescription, DESCRIPTION_MAX)
}

/**
 * 手工写昵称 / 中文介绍：面板与 skill_i18n 只走这一条路。
 * - 昵称可以空：空串等于「清掉昵称」，列表回落技能原本的英文名。
 * - 两个都空没有意义，直接报错，不写一条空记录。
 * 写入 `editedBy: "manual"`。
 */
/** @param {any} db @param {any} skill @param {any} patch */
export async function writeManualI18n(db, skill, patch) {
  validateManual(patch)
  const id = `${scopeOf(skill.source)}:${skill.name}`
  const entries = await readSidecar(db)
  const previous = entries.get(id)
  const nextName = patch.displayName === undefined || patch.displayName === null
    ? previous?.displayName
    : cleanText(patch.displayName, NAME_MAX) || undefined
  const nextDescription = patch.displayDescription === undefined || patch.displayDescription === null
    ? previous?.displayDescription
    : cleanText(patch.displayDescription, DESCRIPTION_MAX) || null
  if (nextName === undefined && (nextDescription === undefined || nextDescription === null)) {
    throw new Error('昵称和中文介绍至少要填一个；只想写介绍的话昵称可以留空')
  }

  for (const [otherId, entry] of entries) {
    if (nextName !== undefined && otherId !== id && entry.displayName === nextName) {
      throw new Error(`昵称 "${nextName}" 已被 ${otherId} 使用；换一个，或先改那一条`)
    }
  }

  const entry = {
    id,
    sourceKey: await fingerprintOf(skill),
    ...(nextName === undefined ? {} : { displayName: nextName }),
    displayDescription: nextDescription ?? null,
    i18nState: 'manual',
    editedBy: 'manual',
    descriptionBy: 'manual',
    model: previous?.model ?? null,
    source: { type: 'skill', name: skill.name, from: skill.source },
    updatedAt: new Date().toISOString(),
  }
  const file = await writeSidecar(db, entry)
  return { id, status: 'manual-written', entry, file }
}

/** 只生成中文介绍的提示词：名字由用户手填，模型只输出一句介绍。 */
const DESCRIPTION_SYSTEM_PROMPT = [
  '你是 DSH 技能目录的中文介绍助手。',
  `根据技能名与描述，用一句中文说清“做什么 + 什么时候用”，不超过 ${DESCRIPTION_MAX} 个字。`,
  '只输出这句话本身：不要引号、不要 JSON、不要 Markdown、不要解释、不要换行。',
  '专有名词保留原文（Lark、PPT、PDF、CLI、Git 等不翻译）。只根据给定信息概括，不臆造功能。',
].join('\n')

/** 解析模型输出：兼容旧版 JSON，也接受新版的纯文本一行。 */
/** @param {string} text */
function parseDescription(text) {
  const body = String(text ?? '').replace(/```(?:json)?/giu, '').trim()
  if (body.startsWith('{')) {
    const start = body.indexOf('{')
    const end = body.lastIndexOf('}')
    if (end > start) {
      try {
        const parsed = JSON.parse(body.slice(start, end + 1))
        if (typeof parsed?.displayDescription === 'string') return parsed
      } catch {
        // 不是合法 JSON 就按纯文本继续解析，避免旧格式失败时整单报错
      }
    }
  }
  const line = body
    .split(/\r?\n/u)
    .map((part) => part.trim())
    .find((part) => part !== '')
  if (line === undefined) throw new Error('模型没有输出文本')
  const plain = line
    .replace(/^(?:中文介绍|介绍|displayDescription)\s*[:：]\s*/iu, '')
    .replace(/^[\s"'`「」『』]+|[\s"'`「」『』]+$/gu, '')
    .trim()
  if (plain === '') throw new Error('模型没有输出文本')
  return { displayDescription: plain }
}

/** 并发上限：一次只允许 N 个生成任务打到模型。 */
/** @param {number} max */
export function createLimiter(max) {
  let active = 0
  const waiting = []
  return async (/** @type {() => Promise<any>} */ task) => {
    if (active < max) active += 1
    // 槽位从释放者手里直接转交（不先减再加）：中间那个空档里新来的任务会
    // 看到"有空位"直接进，实际并发就会短暂超上限。
    else await new Promise((resolve) => waiting.push(resolve))
    try {
      return await task()
    } finally {
      const next = waiting.shift()
      if (next === undefined) active -= 1
      else next()
    }
  }
}

const RETRY_DELAY_MS = 400

/**
 * 每次尝试都要一个新的超时信号。
 * 用外层那一个共享 signal 的话，第一次超时已经把 signal 置为 aborted，
 * 后续重试在 withRetry 的第一条检查处就抛"已取消"——重试等于没写。
 */
/** @param {any} signal @param {number|undefined} timeoutMs */
export function signalForAttempt(signal, timeoutMs) {
  const timeout = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs)
  const parts = [signal, timeout].filter((item) => item !== undefined)
  if (parts.length === 0) return undefined
  return parts.length === 1 ? parts[0] : AbortSignal.any(parts)
}

/**
 * 失败重试：模型调用是外部依赖，抖动不该直接甩给用户。
 * 只重试失败，不重试"已取消"——用户主动中断时再打一次是浪费额度。
 */
/** @param {() => Promise<any>} task @param {number} retries @param {any} signal */
async function withRetry(task, retries, signal) {
  let lastError
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (signal?.aborted === true) throw signal.reason ?? new Error('已取消')
    try {
      return await task()
    } catch (error) {
      lastError = error
      if (attempt === retries) break
      await new Promise((next) => setTimeout(next, RETRY_DELAY_MS * (attempt + 1)))
    }
  }
  throw lastError
}

/**
 * 宿主里配置的 provider 可能已经被卸载或改名（例如 beichen 直连改成
 * magpie 下的 beichenapi/*）。这里按已注册路由挑一个可用模型：配置能用就用配置；
 * 否则找同名模型挂在别的 provider 下；最后退到任意 flash 模型。
 * 目录接口不存在或读失败时按配置原样返回，交给 prepareCall 报真正的错。
 */
/** @param {any} ctx @param {any} config @param {any} [signal] */
async function routeOf(ctx, config, signal) {
  const configured = { provider: config.provider, model: config.model }
  if (typeof ctx.llm?.listProviders !== 'function' || typeof ctx.llm?.listModels !== 'function') {
    return configured
  }
  try {
    signal?.throwIfAborted?.()
    const providers = await ctx.llm.listProviders()
    if (!Array.isArray(providers) || providers.length === 0) return configured
    const modelsOf = async (provider) => {
      try {
        const models = await ctx.llm.listModels(provider)
        return Array.isArray(models) ? models : []
      } catch {
        return []
      }
    }
    // 1. 配置原样可用：一个字都不改。
    const sameProvider = providers.find((provider) => provider?.id === config.provider)
    if (sameProvider !== undefined) {
      const models = await modelsOf(sameProvider.id)
      if (models.some((model) => model?.id === config.model)) return configured
    }
    // 2. 同名模型挂在别的 provider 下：优先 beichenapi/*，它通常比 auto/* 少一层路由。
    const candidates = []
    for (const provider of providers) {
      for (const model of await modelsOf(provider.id)) {
        if (typeof model?.id !== 'string') continue
        if (model.id === config.model || model.id.endsWith(`/${config.model}`)) {
          candidates.push({
            provider: provider.id,
            model: model.id,
            rank: model.id.startsWith('beichenapi/') ? 0 : 1,
          })
        }
      }
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => a.rank - b.rank)
      return { provider: candidates[0].provider, model: candidates[0].model }
    }
    // 3. 实在找不到同名模型，就挑第一个 flash。
    for (const provider of providers) {
      const flash = (await modelsOf(provider.id)).find(
        (model) => typeof model?.id === 'string' && /flash/iu.test(model.id),
      )
      if (flash !== undefined) return { provider: provider.id, model: flash.id }
    }
  } catch (error) {
    // 取消不是“目录读不到”，必须原样抛出去，别拿配置再试一次。
    if (signal?.aborted === true) throw error
    // 目录读不到就按配置原样走，错误留给 prepareCall。
  }
  return configured
}

/**
 * 只生成中文介绍，不生成名字。
 * @param {any} ctx 调用方 ctx（必须注入 llm）。
 * @param {{ name: string, description: string, whenToUse?: string|null, content?: string }} skill 技能摘要。
 * @param {any} config 已校验的 i18n 配置（config.i18n）。
 * @param {any} signal 取消信号。
 */
export async function generateDescription(ctx, { name, description, whenToUse, content }, config, signal) {
  const startedAt = Date.now()
  const selection = await routeOf(ctx, config, signal)
  const route = { provider: selection.provider, model: selection.model, maxTokens: config.maxOutputTokens }
  // 所有采样参数都必须在 prepareCall 的 configure 里定好：宿主在 dispatch 前会逐字段
  // 比对准备好的配置（provider/model/reasoningEffort/temperature/maxTokens/stop），
  // 到 stream() 里再改 temperature 会直接报
  // "prepared LLM call config changed before adapter dispatch"。
  // 介绍只有一句话：能选推理档位时取最低档，别让模型长时间思考；
  // 输出上限保留 1024：推理模型的 reasoning token 也算在里面，压到 128 会把预算
  // 全花在思考上、正文为空，宿主再重试就会表现为“Request timed out.”。
  const call = await ctx.llm.prepareCall(route, signal, (controls, model) => {
    const effort = model?.reasoning?.efforts?.[0]
    const next = {
      ...controls,
      temperature: 0,
      maxTokens: Math.min(controls.maxTokens ?? config.maxOutputTokens ?? 1024, 1024),
    }
    if (effort !== undefined) next.reasoningEffort = effort.id
    return next
  })
  // 只喂够用的摘要：介绍只有一句，正文越长预填越慢，也更容易诱发模型展开思考。
  const brief = String(description ?? '').replace(/\s+/gu, ' ').trim().slice(0, 400)
  const when = String(whenToUse ?? '').replace(/\s+/gu, ' ').trim().slice(0, 200)
  const body = String(content ?? '').trim().slice(0, 800)
  const text = [
    `技能名: ${name}`,
    `描述: ${brief}`,
    ...(when === '' ? [] : [`何时用: ${when}`]),
    ...(body === '' ? [] : [`正文片段:\n${body}`]),
  ].join('\n')
  const messages = [
    createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }),
  ]
  const assembler = new BlockAssembler()
  for await (const chunk of call.stream({
    ...call.config,
    messages,
    system: DESCRIPTION_SYSTEM_PROMPT,
    // 只带请求内容：采样参数已经固定在 call.config 里，这里不能再改。
    signal,
  })) {
    assembler.push(chunk)
  }
  const finish = assembler.finish
  if (finish.kind === 'error' || finish.kind === 'aborted') {
    throw new Error(finish.failure?.message ?? '模型调用被中断')
  }
  if (finish.kind === 'max-tokens') throw new Error('模型输出触到 maxOutputTokens')
  const raw = assembler
    .blocks()
    .filter((/** @type {any} */ block) => block.type === 'text')
    .map((/** @type {any} */ block) => block.text)
    .join('\n')
  if (raw.trim() === '') throw new Error('模型没有输出文本')
  const parsed = parseDescription(raw)
  return {
    displayDescription: cleanText(parsed.displayDescription, DESCRIPTION_MAX),
    model: { provider: call.config.provider, model: call.config.model },
    elapsedMs: Date.now() - startedAt,
  }
}

/**
 * 原文描述已经是一句不超长的中文时，直接拿它当介绍，省掉一次模型调用。
 * 只认「中文占比过半 + 不超过 50 字」的描述，避免把夹着英文术语的长句硬塞进介绍。
 */
/** @param {string|undefined|null} description */
function chineseDescriptionOf(description) {
  const raw = String(description ?? '').trim()
  if (raw === '') return undefined
  const chars = Array.from(raw.replace(/\s+/gu, ''))
  if (chars.length < 6 || chars.length > DESCRIPTION_MAX) return undefined
  const han = chars.filter((ch) => /\p{Script=Han}/u.test(ch)).length
  if (han / chars.length < 0.5) return undefined
  return cleanText(raw, DESCRIPTION_MAX)
}

/**
 * 手填名字 + 自动生成介绍，写进 sidecar（锁内调用）。
 * - 名字必须来自 patch.displayName 或已有 sidecar；模型不生成名字。
 * - 已有手填介绍时默认保留，除非显式 overwrite。
 */
/** @param {any} db @param {any} skill @param {any} patch @param {any} generated @param {{ overwrite?: boolean }} [options] */
export async function writeAutoDescription(db, skill, patch, generated, options = {}) {
  const id = `${scopeOf(skill.source)}:${skill.name}`
  const entries = await readSidecar(db)
  const previous = entries.get(id)
  const hasName = typeof patch.displayName === 'string' && patch.displayName.trim() !== ''
  const nextName = hasName ? cleanText(patch.displayName, NAME_MAX) : previous?.displayName
  if (previous?.descriptionBy === 'manual' && previous?.displayDescription != null && options.overwrite !== true) {
    return { id, status: 'description-kept', entry: previous, file: filePathOf(db, id) }
  }
  for (const [otherId, entry] of entries) {
    if (nextName !== undefined && otherId !== id && entry.displayName === nextName) {
      throw new Error(`昵称 "${nextName}" 已被 ${otherId} 使用；换一个，或先改那一条`)
    }
  }
  const entry = {
    id,
    sourceKey: await fingerprintOf(skill),
    displayName: nextName,
    displayDescription: generated.displayDescription,
    i18nState: 'manual',
    editedBy: 'manual',
    descriptionBy: generated.descriptionBy ?? 'model',
    model: generated.model,
    source: { type: 'skill', name: skill.name, from: skill.source },
    updatedAt: new Date().toISOString(),
  }
  const file = await writeSidecar(db, entry)
  return { id, status: 'description-generated', entry, file }
}

/**
 * 组合入口：手填名字 + 自动生成介绍。
 * 生成在锁外（带重试 / 超时 / 并发闸），写盘在锁内；覆盖保护在锁内重读。
 * @param {any} ctx @param {any} db @param {any} skill @param {any} patch
 * @param {any} config @param {{ signal?: any, timeoutMs?: number, limit?: any, overwrite?: boolean }} [options]
 */
export async function ensureDescription(ctx, db, skill, patch, config, options = {}) {
  const startedAt = Date.now()
  const id = `${scopeOf(skill.source)}:${skill.name}`
  try {
    const result = await ensureDescriptionInner(ctx, db, skill, patch, config, options)
    if (result.run !== undefined) {
      await writeRun(db, id, {
        at: new Date().toISOString(),
        ok: true,
        elapsedMs: Date.now() - startedAt,
        ...result.run,
      }).catch(() => {})
    }
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const aborted = options.signal?.aborted === true || /abort/iu.test(message)
    // 关面板/超时是用户主动中断，不当成“生成失败”，否则下次一进来满屏红字。
    if (!aborted && config?.error === undefined) {
      const sourceKey = await fingerprintOf(skill).catch(() => undefined)
      await writeRun(db, id, {
        at: new Date().toISOString(),
        ok: false,
        elapsedMs: Date.now() - startedAt,
        sourceKey,
        error: message,
      }).catch(() => {})
    }
    throw error
  }
}

/** 生成主体：失败记录由外层统一写，避免每个 throw 都复制一遍。 */
async function ensureDescriptionInner(ctx, db, skill, patch, config, options = {}) {
  if (config.error !== undefined) throw new Error(config.error)
  const id = `${scopeOf(skill.source)}:${skill.name}`
  const entries = await readSidecar(db)
  const previous = entries.get(id)
  const fingerprint = await fingerprintOf(skill)
  // 已有手填介绍：永远优先，不覆盖也不调模型。
  if (previous?.descriptionBy === 'manual' && previous?.displayDescription != null && options.overwrite !== true) {
    return { id, status: 'description-kept', entry: previous, file: filePathOf(db, id) }
  }
  // 上次也是模型生成、原文指纹没变：直接复用，重复导入/重复点生成都是秒回。
  if (previous?.displayDescription != null && previous?.sourceKey === fingerprint && options.overwrite !== true) {
    return { id, status: 'description-kept', entry: previous, file: filePathOf(db, id) }
  }
  if (options.overwrite !== true) {
    // 原文描述本来就是一句短中文：直接拿来当介绍，不调模型。
    const fromSource = chineseDescriptionOf(skill.description)
    if (fromSource !== undefined) {
      const result = await withLock(db, () =>
        writeAutoDescription(db, skill, patch, { displayDescription: fromSource, model: null, descriptionBy: 'source' }, options),
      )
      return { ...result, run: { sourceKey: fingerprint, descriptionBy: 'source' } }
    }
    // 同一个技能在别的 scope 已经生成过、原文指纹一致：直接复用，复制/搬家/重复导入都秒回。
    const reusable = [...entries.values()].find(
      (entry) => entry.id !== id && entry.sourceKey === fingerprint && entry.displayDescription != null,
    )
    if (reusable !== undefined) {
      const result = await withLock(db, () =>
        writeAutoDescription(db, skill, patch, {
          displayDescription: reusable.displayDescription,
          model: reusable.model ?? null,
          descriptionBy: reusable.descriptionBy ?? 'model',
        }, options),
      )
      return {
        ...result,
        run: {
          sourceKey: fingerprint,
          descriptionBy: reusable.descriptionBy ?? 'model',
          provider: reusable.model?.provider,
          model: reusable.model?.model,
          cached: true,
        },
      }
    }
  }
  if (ctx.llm === undefined) throw new Error('宿主未注入 llm，无法自动生成中文介绍')
  const limit = options.limit ?? createLimiter(config.maxConcurrent)
  const generated = await limit(() =>
    withRetry(
      () => generateDescription(ctx, skill, config, signalForAttempt(options.signal, options.timeoutMs)),
      config.retries ?? 1,
      options.signal,
    ),
  )
  const result = await withLock(db, () => writeAutoDescription(db, skill, patch, generated, options))
  return {
    ...result,
    run: {
      sourceKey: fingerprint,
      descriptionBy: 'model',
      provider: generated.model?.provider,
      model: generated.model?.model,
      elapsedMs: generated.elapsedMs,
    },
  }
}

export function dbOf(env = process.env) {
  return { dir: metaDirOf(env) }
}