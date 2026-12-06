/**
 * 磁盘目录：面板读技能用的扫描器。
 *
 * 为什么不用 `ctx.skills.list`：注册表的读取选项里写着
 * *"Viewing scope (the calling agent); omitted reads the global layer alone"*。
 * 面板走 HTTP，没有 agent，所以 scope 为空——只能看到全局层（bundled），
 * 用户根与项目根的技能全在各自的 scope 层里，永远读不到。导入后的"有没有被发现"
 * 校验用同一个接口，也必然失败并回滚。
 *
 * 所以面板自己扫磁盘：四个根、只认紧挨根的那一层、跳过 `.system`，
 * 解析 frontmatter 拿 name / description / when-to-use。
 * "注册表认不认出" 是 `skill_doctor` 的事，不在这里判。
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { dbOf, readRuns, readSidecar, scopeOf, sourceKeyOf } from './i18n.js'
import { skillRoots } from './trash.js'

const FRONTMATTER = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/
const BLOCK_SCALAR = /^[|>][+-]?$/u

/**
 * 读 `>` / `|` 块标量：从 start 行开始，收集所有空行与缩进行，遇到顶格的下一行（通常是下一个 key）收工。
 * `>` 折叠成段落（段内换行变空格、空行分段），`|` 保留换行。
 */
/** @param {string[]} lines @param {number} start @param {string} style */
function readBlockScalar(lines, start, style) {
  const raw = []
  let index = start
  for (; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim() === '') {
      raw.push('')
      continue
    }
    if (!/^[ \t]/u.test(line)) break
    raw.push(line)
  }
  while (raw.length > 0 && raw[raw.length - 1].trim() === '') raw.pop()
  const indents = raw.filter((row) => row.trim() !== '').map((row) => (row.match(/^[ \t]*/u) ?? [''])[0].length)
  const cut = indents.length === 0 ? 0 : Math.min(...indents)
  const body = raw.map((row) => row.slice(Math.min(cut, row.length)))
  if (style === '|') return { value: body.join('\n'), next: index }
  const paragraphs = []
  let current = []
  for (const row of body) {
    if (row.trim() === '') {
      if (current.length > 0) paragraphs.push(current.join(' '))
      current = []
      continue
    }
    current.push(row.trim())
  }
  if (current.length > 0) paragraphs.push(current.join(' '))
  return { value: paragraphs.join('\n'), next: index }
}

/**
 * 极简 frontmatter 解析：`key: value` 单行，外加 YAML 的 `>` / `|` 块标量。
 * 块标量在真实 SKILL.md 里很常见（`description: >` 折行写一大段触发场景），
 * 只认单行的话整段描述会被读成 ">"——面板里只剩一个大于号，按描述搜也搜不到。
 */
/** @param {string} text */
export function parseFrontmatter(text) {
  const match = FRONTMATTER.exec(text)
  if (match === null) return { fields: {}, body: text }
  /** @type {Record<string, string>} */
  const fields = {}
  const lines = match[1].split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const at = line.indexOf(':')
    if (at <= 0) continue
    const key = line.slice(0, at).trim()
    if (key === '' || key.startsWith('#')) continue
    let value = line.slice(at + 1).trim()
    if (BLOCK_SCALAR.test(value)) {
      const block = readBlockScalar(lines, i + 1, value.slice(0, 1))
      value = block.value
      i = block.next - 1
    } else if (
      (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
      (value.startsWith("'") && value.endsWith("'") && value.length > 1)
    ) {
      value = value.slice(1, -1)
    }
    if (value === '') continue
    fields[key] = value
  }
  return { fields, body: text.slice(match[0].length) }
}

/** 读一份技能文件，拿不到 name/description 就当无效条目跳过。 */
/** @param {string} path @param {string} source */
async function readSkillFile(path, source) {
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return undefined
  }
  const { fields } = parseFrontmatter(text)
  const name = fields.name
  const description = fields.description
  if (typeof name !== 'string' || name === '' || typeof description !== 'string' || description === '') {
    return undefined
  }
  const raw = fields['disable-model-invocation'] ?? fields.disableModelInvocation
  const whenToUse = fields['when-to-use'] ?? fields.whenToUse ?? null
  return {
    name,
    description,
    whenToUse,
    source,
    scope: scopeOf(source),
    path,
    modelInvocable: raw !== 'true',
    sourceKey: sourceKeyOf({ name, description, whenToUse, content: text }),
    displayName: null,
    displayDescription: null,
    descriptionStatus: 'missing',
    lastAttempt: null,
    i18nState: 'none',
  }
}

/**
 * 中文介绍状态：manual（手填）/ fresh（与当前原文一致）/ stale（原文改过）/
 * failed（上次生成失败）/ missing（从没生成过）。
 * sidecar 里旧版本没有 sourceKey 时按 stale 处理，提示重新生成一次。
 */
/** @param {any} row @param {any} entry @param {any} run */
function descriptionStatusOf(row, entry, run) {
  const description = entry?.displayDescription
  if (typeof description === 'string' && description.trim() !== '') {
    // writeAutoDescription 也会把 i18nState 写成 manual；先看 descriptionBy，
    // 否则所有模型生成/原文复用的介绍都会被误判成手填，永远不会过期。
    if (entry.descriptionBy === 'manual') return 'manual'
    if (entry.descriptionBy === 'model' || entry.descriptionBy === 'source') {
      return entry.sourceKey === row.sourceKey ? 'fresh' : 'stale'
    }
    if (entry.i18nState === 'manual') return 'manual'
    return entry.sourceKey === row.sourceKey ? 'fresh' : 'stale'
  }
  if (run?.ok === false && (run.sourceKey === undefined || run.sourceKey === row.sourceKey)) return 'failed'
  return 'missing'
}

/**
 * 归一化 sidecar：readSidecar 返回 Map<id, entry>；测试里也可能直接塞一个数组，两种都认。
 * 早先按数组 for-of 遍历 Map，拿到的是 [key, value] 二元组，entry.id 恒为
 * undefined，昵称/中文介绍/i18nState 就全丢了——这里统一归一化。
 */
/** @param {{ env?: NodeJS.ProcessEnv, sidecar?: Map<string, object> | Array<any>, runs?: Map<string, any> }} options */
async function sidecarIndex(options) {
  const env = options.env ?? process.env
  const raw = options.sidecar ?? (await readSidecar(dbOf(env)).catch(() => new Map()))
  const byId = raw instanceof Map
    ? new Map(raw)
    : new Map(
        (Array.isArray(raw) ? raw : [])
          .filter((entry) => entry !== null && typeof entry === 'object' && typeof entry.id === 'string')
          .map((entry) => [entry.id, entry]),
      )
  const runs = options.runs ?? (await readRuns(dbOf(env)).catch(() => new Map()))
  return { env, byId, runs }
}

/**
 * 扫一组根，返回排序去重后的行。`rank` 给同一层里的来源排先后：
 * 前面的压过后面的（dsh 压 agents，项目压用户）。
 */
/** @param {Array<{ path: string, source: string }>} roots @param {Map<string, any>} byId @param {Record<string, number>} rank @param {Map<string, any>} runs */
async function scanRoots(roots, byId, rank, runs) {
  const rows = []
  for (const root of roots) {
    let dirents
    try {
      dirents = await readdir(root.path, { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of dirents) {
      // `.system` 是保留目录，点开头的一律不碰
      if (dirent.name.startsWith('.')) continue
      const full = join(root.path, dirent.name)
      if (!dirent.isDirectory() && !dirent.name.toLowerCase().endsWith('.md')) continue
      const file = dirent.isDirectory() ? join(full, 'SKILL.md') : full
      const row = await readSkillFile(file, root.source)
      if (row === undefined) continue
      const id = `${row.scope}:${row.name}`
      const entry = byId.get(id)
      const run = runs.get(id) ?? null
      if (entry !== undefined) {
        row.displayName = entry.displayName ?? null
        row.displayDescription = entry.displayDescription ?? null
        row.i18nState = entry.i18nState ?? 'auto'
      }
      row.descriptionStatus = descriptionStatusOf(row, entry, run)
      row.lastAttempt = run
      rows.push(row)
    }
  }

  rows.sort((a, b) => a.name.localeCompare(b.name) || (rank[a.source] ?? 9) - (rank[b.source] ?? 9))
  const seen = new Set()
  return rows.filter((row) => {
    const key = `${row.scope}:${row.name}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * 扫四个根，返回面板要的行。
 * @param {{ cwd?: string }} where 项目根由 cwd 决定；没有 cwd 就只扫用户根
 * @param {{ env?: NodeJS.ProcessEnv, sidecar?: Map<string, object> | Array<object> }} [options]
 */
export async function catalogOf(where, options = {}) {
  const { env, byId, runs } = await sidecarIndex(options)
  const rank = { 'project-dsh': 0, 'project-agents': 1, 'user-dsh': 2, 'user-agents': 3 }
  return scanRoots(skillRoots(where, env), byId, rank, runs)
}

/**
 * 按工作区分组扫技能：公共（用户根）单独一组，每个工作区各一组。
 * 面板不再靠顶部的「工作区下拉」切换着看，而是把各工作区的技能直接分组列出。
 * 每个工作区只扫它自己的项目根（`.dsh/skills` + `.agents/skills`），互不干扰；
 * 同名技能在「公共」与「某工作区」之间是两条独立记录，不会被彼此压掉。
 * @param {Array<{ path: string, title?: string }>} workspaces
 * @param {{ env?: NodeJS.ProcessEnv, sidecar?: Map<string, object> | Array<object> }} [options]
 */
export async function catalogGroups(workspaces, options = {}) {
  const { env, byId, runs } = await sidecarIndex(options)
  const publicRank = { 'user-dsh': 0, 'user-agents': 1 }
  const projectRank = { 'project-dsh': 0, 'project-agents': 1 }

  const publicRoots = skillRoots({}, env).filter(
    (root) => root.source === 'user-dsh' || root.source === 'user-agents',
  )
  /** @type {Array<{ key: string, title?: string, path?: string, skills: any[] }>} */
  const groups = [{ key: 'public', skills: await scanRoots(publicRoots, byId, publicRank, runs) }]

  for (const workspace of Array.isArray(workspaces) ? workspaces : []) {
    const path = workspace?.path
    if (typeof path !== 'string' || path === '') continue
    const projectRoots = skillRoots({ cwd: path }, env).filter(
      (root) => root.source === 'project-dsh' || root.source === 'project-agents',
    )
    const skills = await scanRoots(projectRoots, byId, projectRank, runs)
    // 空工作区不占一行分组：列表是技能列表，不是工作区列表；工作区在「导入→装到哪里」里还能选。
    if (skills.length === 0) continue
    groups.push({ key: `ws:${path}`, title: workspace.title ?? path, path, skills })
  }

  return groups
}
