/**
 * doctor：唯一允许自己扫目录的地方（§1.1 的例外）。
 *
 * 原因：官方 provider 在发现阶段就把坏文件丢掉了（`if (parsed === undefined) continue`），
 * 只留下一条 logger.warn；`ctx.skills.list()` 只返回"活下来"的技能。所以"坏在哪"
 * 这件事，只能自己重新读一遍磁盘才知道。
 *
 * 这里只读、只诊断：不修文件、不改目录、不调用任何写接口。
 */
import { lstat, readdir, readFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { parseFrontmatter } from './import.js'
import { readIndex } from './trash.js'

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const BODY_WARN_BYTES = 8192
const DESCRIPTION_MIN = 10
const MAX_SCAN_DEPTH = 4
/** 只检查这些目录下的相对引用，避免把正文里的命令、变量名当成文件路径。 */
const REFERENCE_DIRS = new Set(['scripts', 'references', 'assets', 'templates', 'examples', 'resources'])
const REFERENCE_EXTS = new Set(['.md', '.py', '.js', '.mjs', '.cjs', '.ts', '.json', '.sh', '.ps1', '.bat', '.txt', '.yaml', '.yml', '.png', '.jpg', '.jpeg', '.svg', '.gif', '.csv', '.toml'])
const MAX_REFERENCE_CHECKS = 50

/** 官方会显式拒绝的驼峰调用键（§13.2）。 */
const LEGACY_KEYS = {
  disableModelInvocation: 'disable-model-invocation',
  modelInvocable: 'model-invocable',
  userInvocable: 'user-invocable',
}

const BOOLEAN_VALUES = new Set(['true', 'false', 'yes', 'no', 'on', 'off', '1', '0'])

/** 「什么时候用」的粗判词；命中任意一个就不提醒。 */
const TRIGGER_WORDS = [
  'when',
  'use when',
  'use this',
  'whenever',
  'for tasks',
  '用于',
  '用来',
  '当',
  '在…时',
  '在...时',
  '需要',
  '适用',
]

/** @param {string} severity @param {string} code @param {string|undefined} name @param {string} path @param {string} message */
function issue(severity, code, name, path, message) {
  return { severity, code, name, path, message }
}

/** 读文件，带大小上限；读不到就返回原因，不算异常。 */
/** @param {string} file @param {any} limits */
async function readText(file, limits) {
  try {
    const info = await lstat(file)
    if (info.isSymbolicLink()) return { error: { code: 'symlink', message: `${file} 是软链，官方会跳过或跟随，行为不确定` } }
    if (!info.isFile()) return { error: { code: 'not-file', message: `${file} 不是普通文件` } }
    if (info.size > limits.maxSkillBytes) {
      return {
        error: { code: 'too-large', message: `${file} 有 ${info.size} 字节，超过单技能上限 ${limits.maxSkillBytes}` },
      }
    }
    return { text: await readFile(file, 'utf8'), size: info.size }
  } catch (error) {
    const detail = error instanceof Error
      ? ('code' in error && typeof error.code === 'string' ? error.code : error.message)
      : String(error)
    return { error: { code: 'unreadable', message: `${file} 读不出来：${detail}` } }
  }
}

/** 检查一个 SKILL.md（或扁平 .md），返回问题列表与解析出的 name。 */
/** @param {string} text @param {string} file @param {string} form @param {any[]} issues */
function inspectSkillText(text, file, form, issues) {
  const name = form === 'dir' ? basename(dirname(file)) : basename(file, '.md')
  const hasBom = text.startsWith('\uFEFF')
  const body = hasBom ? text.slice(1) : text
  const normalized = body.replace(/\r\n?/gu, '\n')

  if (hasBom) {
    issues.push(issue('info', 'bom', name, file, '文件带 UTF-8 BOM；官方与自研解析器都能容忍，但建议去掉'))
  }
  if (!normalized.startsWith('---\n') && normalized !== '---') {
    issues.push(
      issue(
        'error',
        'no-frontmatter',
        name,
        file,
        '没有以 --- 开头的 frontmatter 块，官方读不到 name/description，会整条丢弃',
      ),
    )
    return { name: undefined, description: undefined, bytes: body.length, bodyText: '' }
  }
  const end = normalized.indexOf('\n---', 3)
  if (end === -1) {
    issues.push(issue('error', 'frontmatter-unclosed', name, file, 'frontmatter 没有闭合的 --- 行'))
    return { name: undefined, description: undefined, bytes: body.length, bodyText: '' }
  }

  const block = normalized.slice(4, end)
  /** @type {any} */
  const fields = parseFrontmatter(normalized)
  const bodyText = normalized.slice(end + 4)

  for (const [legacy, canonical] of Object.entries(LEGACY_KEYS)) {
    if (new RegExp(`^${legacy}:`, 'mu').test(block)) {
      issues.push(
        issue(
          'error',
          'legacy-key',
          name,
          file,
          `frontmatter field "${legacy}" is unsupported; use "${canonical}"（官方原话，驼峰键会让整条技能被丢弃）`,
        ),
      )
    }
  }

  const booleanKeys = ['disable-model-invocation', 'model-invocable', 'user-invocable']
  for (const key of booleanKeys) {
    if (fields[key] === undefined || fields[key] === '') continue
    if (!BOOLEAN_VALUES.has(String(fields[key]).toLowerCase())) {
      issues.push(
        issue('error', 'bad-boolean', name, file, `frontmatter field "${key}" must be a boolean（实际是 "${fields[key]}"）`),
      )
    }
  }

  const parsedName = fields.name === undefined ? undefined : String(fields.name).trim()
  if (parsedName === undefined || parsedName === '') {
    issues.push(issue('error', 'missing-name', name, file, 'frontmatter 里没有 name；官方按 name 识别技能，没有就认不出'))
  } else if (!NAME_RE.test(parsedName)) {
    issues.push(
      issue(
        'error',
        'bad-name',
        name,
        file,
        `name "${parsedName}" 不是 kebab-case（只允许小写字母、数字与单个连字符）。不帮你改，请改源文件`,
      ),
    )
  } else if (form === 'dir' && parsedName !== basename(dirname(file))) {
    issues.push(
      issue(
        'warn',
        'name-dir-mismatch',
        parsedName,
        file,
        `目录名 "${basename(dirname(file))}" 与 frontmatter name "${parsedName}" 不一致；官方按 name 识别，不影响加载，但容易混淆`,
      ),
    )
  }

  const description = fields.description === undefined ? undefined : String(fields.description).trim()
  if (description === undefined || description === '') {
    issues.push(issue('warn', 'empty-description', parsedName ?? name, file, 'description 为空；模型看不到"什么时候该用"，等于白放一个技能'))
  } else {
    if (Array.from(description).length < DESCRIPTION_MIN) {
      issues.push(
        issue('warn', 'short-description', parsedName ?? name, file, `description 只有 ${Array.from(description).length} 个字符，太短，模型无法判断适用场景`),
      )
    }
    const lower = description.toLowerCase()
    if (!TRIGGER_WORDS.some((word) => lower.includes(word))) {
      issues.push(
        issue('warn', 'no-trigger', parsedName ?? name, file, 'description 里没有明显的"什么时候用"表述（如 when / 用于 / 当…时）'),
      )
    }
  }

  if (Buffer.byteLength(bodyText, 'utf8') > BODY_WARN_BYTES) {
    issues.push(
      issue('warn', 'body-too-large', parsedName ?? name, file, `正文 ${Buffer.byteLength(bodyText, 'utf8')} 字节，超过建议的 ${BODY_WARN_BYTES}；技能正文越长越费上下文`),
    )
  }

  return { name: parsedName, description, bytes: body.length, bodyText }
}

/** 正文结构：重复标题、空章节。只做提示，不拦加载。 */
/** @param {string} bodyText @param {string} name @param {string} file @param {any[]} issues */
function inspectBodyStructure(bodyText, name, file, issues) {
  const lines = String(bodyText ?? '').split(/\r?\n/u)
  const headings = []
  let fence = null
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)
    if (fence === null && fenceMatch !== null) {
      fence = { char: fenceMatch[1][0], length: fenceMatch[1].length }
      continue
    }
    if (
      fence !== null &&
      fenceMatch !== null &&
      fenceMatch[1][0] === fence.char &&
      fenceMatch[1].length >= fence.length
    ) {
      fence = null
      continue
    }
    if (fence !== null) continue
    const match = /^(#{2,4})[ \t]+(.+?)[ \t]*#*[ \t]*$/u.exec(line)
    if (match === null) continue
    headings.push({
      level: match[1].length,
      text: match[2].trim(),
      line: index,
    })
  }

  const seen = new Map()
  for (const heading of headings) {
    const key = heading.text.toLowerCase().replace(/\s+/gu, ' ')
    const first = seen.get(key)
    if (first === undefined) {
      seen.set(key, heading)
      continue
    }
    issues.push(
      issue(
        'warn',
        'duplicate-heading',
        name,
        file,
        `标题「${heading.text}」重复（第 ${heading.line + 1} 行；首次在第 ${first.line + 1} 行）；同名章节会让模型不知道以哪段为准`,
      ),
    )
  }

  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index]
    const next = headings[index + 1]
    const end = next === undefined ? lines.length : next.line
    let hasContent = false
    for (let line = heading.line + 1; line < end; line += 1) {
      if (lines[line].trim() === '') continue
      hasContent = true
      break
    }
    // 只有子标题、没有正文的父章节不算空：内容在下一层小节里。
    const hasSubsection = next !== undefined && next.level > heading.level
    if (!hasContent && !hasSubsection) {
      issues.push(
        issue('info', 'empty-section', name, file, `标题「${heading.text}」（第 ${heading.line + 1} 行）下面没有内容；确认不是漏写`),
      )
    }
  }
}

/** 正文里引用的本地文件是否存在。只认明确的相对路径，避免把命令当路径。 */
/** @param {string} bodyText @param {string} skillDir @param {string} name @param {string} file @param {any[]} issues */
async function inspectReferences(bodyText, skillDir, name, file, issues) {
  const text = String(bodyText ?? '')
  const refs = []
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu)) {
    refs.push({ value: match[1], fromLink: true })
  }
  for (const match of text.matchAll(/`([^`\n]+)`/gu)) {
    refs.push({ value: match[1], fromLink: false })
  }

  const seen = new Set()
  for (const ref of refs) {
    if (seen.size >= MAX_REFERENCE_CHECKS) break
    let value = ref.value.trim().replace(/^<|>$/gu, '')
    const hash = value.indexOf('#')
    if (hash >= 0) value = value.slice(0, hash)
    if (value === '' || value.startsWith('/') || value.startsWith('~')) continue
    if (/^[a-z][a-z0-9+.-]*:/iu.test(value)) continue
    if (value.includes('..') || /[*?[\]{}<>|]/u.test(value)) continue
    const normalized = value.replace(/\\/gu, '/')
    const ext = extname(normalized).toLowerCase()
    if (!REFERENCE_EXTS.has(ext)) continue
    const first = normalized.split('/')[0]
    if (ref.fromLink !== true && !REFERENCE_DIRS.has(first) && !normalized.startsWith('./')) continue
    const key = normalized.replace(/^\.\//u, '')
    if (seen.has(key)) continue
    seen.add(key)
    try {
      await lstat(join(skillDir, key))
    } catch {
      issues.push(
        issue(
          'warn',
          'missing-reference',
          name,
          file,
          `正文引用的 \`${normalized}\` 不存在（相对技能目录）；模型按图索骥时会读空`,
        ),
      )
    }
  }
}

/** 递归找 SKILL.md，用来报"嵌套太深，官方只认一层"。 */
/** @param {string} dir @param {number} depth @param {string[]} found */
async function findNestedSkillMd(dir, depth, found) {
  if (depth > MAX_SCAN_DEPTH) return
  let items
  try {
    items = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const item of items) {
    if (!item.isDirectory() || item.name.startsWith('.')) continue
    const full = join(dir, item.name)
    if (await existsFile(join(full, 'SKILL.md'))) found.push(join(full, 'SKILL.md'))
    await findNestedSkillMd(full, depth + 1, found)
  }
}

/** @param {string} path */
async function existsFile(path) {
  try {
    return (await lstat(path)).isFile()
  } catch {
    return false
  }
}

/**
 * 扫一组根，返回问题清单与"技能索引"（name → 候选列表，用于同名裁决）。
 * limits 只用到 maxSkillBytes。
 */
/** @param {string[]} roots @param {any} limits */
export async function diagnoseRoots(roots, limits) {
  const issues = []
  /** @type {Map<string, any[]>} */
  const candidates = new Map()
  const scanned = []

  for (const root of roots) {
    const abs = resolve(root)
    let entries
    try {
      entries = await readdir(abs, { withFileTypes: true })
    } catch {
      // 根不存在是正常状态（比如没人建过 .agents 目录），不报问题
      continue
    }
    scanned.push(abs)

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const full = join(abs, entry.name)

      if (entry.isSymbolicLink()) {
        issues.push(issue('error', 'symlink', entry.name, full, '根下第一层是软链；官方行为不确定（跳过或跟随），请改成真实目录/文件'))
        continue
      }

      if (entry.isFile()) {
        if (!entry.name.toLowerCase().endsWith('.md') || entry.name.toLowerCase() === 'skill.md') continue
        const read = await readText(full, limits)
        if (read.error !== undefined) {
          issues.push(issue('error', read.error.code, entry.name, full, read.error.message))
          continue
        }
        const info = inspectSkillText(read.text, full, 'flat', issues)
        inspectBodyStructure(info.bodyText, info.name ?? entry.name, full, issues)
        await inspectReferences(info.bodyText, dirname(full), info.name ?? entry.name, full, issues)
        if (info.name !== undefined) {
          const list = candidates.get(info.name) ?? []
          list.push({ name: info.name, path: full, form: 'flat' })
          candidates.set(info.name, list)
        }
        continue
      }

      if (!entry.isDirectory()) continue
      const skillFile = join(full, 'SKILL.md')
      if (await existsFile(skillFile)) {
        const read = await readText(skillFile, limits)
        if (read.error !== undefined) {
          issues.push(issue('error', read.error.code, entry.name, skillFile, read.error.message))
          continue
        }
        const info = inspectSkillText(read.text, skillFile, 'dir', issues)
        inspectBodyStructure(info.bodyText, info.name ?? entry.name, skillFile, issues)
        await inspectReferences(info.bodyText, full, info.name ?? entry.name, skillFile, issues)
        const scriptsDir = join(full, 'scripts')
        try {
          if ((await lstat(scriptsDir)).isDirectory()) {
            issues.push(
              issue('warn', 'scripts-untrusted', info.name ?? entry.name, full, '含 scripts/ 目录；技能正文可能引导执行脚本，导入时会被标成 untrusted（不影响加载；不用脚本可删 scripts/ 清除）'),
            )
          }
        } catch {
          /* 没有 scripts/ 就跳过 */
        }
        if (info.name !== undefined) {
          const list = candidates.get(info.name) ?? []
          list.push({ name: info.name, path: skillFile, form: 'dir' })
          candidates.set(info.name, list)
        }
        continue
      }

      // 没有第一层 SKILL.md：看看是不是嵌套太深（官方只认一层）
      /** @type {string[]} */
      const nested = []
      await findNestedSkillMd(full, 0, nested)
      if (nested.length > 0) {
        for (const file of nested) {
          issues.push(
            issue('error', 'nested-too-deep', entry.name, file, '官方只扫一层（<root>/<name>/SKILL.md）；这个文件在更深的层级，不会被发现'),
          )
        }
      } else {
        const md = await firstMarkdown(full)
        if (md !== undefined) {
          issues.push(issue('info', 'no-skill-md', entry.name, full, `目录里没有 SKILL.md（只有 ${basename(md)} 等文件），官方会把它当成普通目录跳过`))
        }
      }
    }
  }

  const duplicates = []
  const flatCandidates = []
  for (const [name, list] of candidates) {
    if (list.length > 1) duplicates.push({ name, paths: list.map((item) => item.path), effective: null })
    for (const item of list) flatCandidates.push(item)
  }
  return { issues, duplicates, scanned, candidates: flatCandidates }
}

/** @param {string} dir */
async function firstMarkdown(dir) {
  try {
    const items = await readdir(dir, { withFileTypes: true })
    const hit = items.find((item) => item.isFile() && item.name.toLowerCase().endsWith('.md'))
    return hit === undefined ? undefined : join(dir, hit.name)
  } catch {
    return undefined
  }
}

/** 技能是否还在某个根下（目录包或扁平 .md 都算）。 */
/** @param {string} root @param {string} name */
async function existsSkill(root, name) {
  for (const candidate of [join(root, name), join(root, `${name}.md`)]) {
    try {
      const info = await lstat(candidate)
      if (info.isDirectory() || info.isFile()) return true
    } catch {
      continue
    }
  }
  return false
}

/** sidecar id 是 `<scope>:<name>`；name 里允许出现冒号，只切第一个。 */
/** @param {string} id */
function splitId(id) {
  const at = id.indexOf(':')
  return at < 0 ? ['', id] : [id.slice(0, at), id.slice(at + 1)]
}

/**
 * 插件自己的元数据检测：sidecar 孤儿 / 禁用站索引与磁盘不一致 / 残留的锁。
 * 这些永远不会出现在 `ctx.skills.list()` 里，因为它们是插件自己的数据，不是技能。
 */
/** @param {{ db: any, roots: any, lock: any }} deps */
export async function diagnoseMeta({ db, roots, lock }) {
  const issues = []
  const metaDir = db.dir
  const trashDir = join(metaDir, 'trash')
  const rootsOf = (/** @type {string} */ scope) => roots.find((/** @type {any} */ entry) => entry.scope === scope)?.paths ?? []

  // 1) sidecar：坏 JSON / 缺 id / 孤儿
  const index = await readIndex(db)
  const trashIds = new Set(index.map((entry) => entry.id))
  let sidecarCount = 0
  try {
    for (const item of await readdir(metaDir, { withFileTypes: true })) {
      if (!item.isFile() || !item.name.toLowerCase().endsWith('.json')) continue
      // 生成观测文件不是 sidecar，没有 id 也不属于任何技能。
      if (item.name === 'i18n-runs.json') continue
      const file = join(metaDir, item.name)
      let entry
      try {
        entry = JSON.parse(await readFile(file, 'utf8'))
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        issues.push(issue('warn', 'sidecar-corrupt', item.name, file, `sidecar 不是合法 JSON：${detail}，列表会忽略它`))
        continue
      }
      const id = typeof entry?.id === 'string' ? entry.id : ''
      if (id === '') {
        issues.push(issue('warn', 'sidecar-invalid', item.name, file, 'sidecar 缺少 id，无法判断它属于哪个技能'))
        continue
      }
      sidecarCount += 1
      const [scope, name] = splitId(id)
      const scopeRoots = rootsOf(scope)
      if (scopeRoots.length === 0) continue
      let alive = false
      for (const root of scopeRoots) {
        if (await existsSkill(root, name)) {
          alive = true
          break
        }
      }
      if (!alive) {
        issues.push(
          issue(
            'warn',
            'orphan-sidecar',
            name,
            file,
            `技能 "${name}" 已经不在 ${scopeRoots.join(' 或 ')}，这条昵称成了孤儿；删掉这条 sidecar 即可`,
          ),
        )
      }
    }
  } catch {
    // metaDir 不存在说明插件还没写过任何元数据，正常
  }

  // 2) 禁用站：索引指向的实体是否还在；磁盘上的目录是否有索引
  for (const entry of index) {
    if (await existsSkill(trashDir, entry.id) === false) {
      const missing = join(trashDir, entry.id)
      issues.push(issue('warn', 'trash-index-broken', entry.name, missing, `索引里有这条，但 ${missing} 已经不存在；可以用 skill_trash_list 看一眼再手工清索引`))
    }
  }
  try {
    for (const item of await readdir(trashDir, { withFileTypes: true })) {
      if (item.name === 'index.json') continue
      if (trashIds.has(item.name)) continue
      const full = join(trashDir, item.name)
      issues.push(issue('info', 'trash-orphan', item.name, full, '禁用站里有这个目录，但索引里没有它；多半是旧版本留下的，彻底删除时按名字也能清掉'))
    }
  } catch {
    // 禁用站不存在，正常
  }

  // 3) 残留的锁：超过 60 秒未释放的 .lock（死进程留下的）
  if (lock && lock.staleMs !== undefined) {
    try {
      const info = await lstat(join(metaDir, '.lock'))
      if (info.isDirectory()) {
        const age = Date.now() - info.mtimeMs
        if (age > lock.staleMs) {
          issues.push(issue('warn', 'stale-lock', '.lock', join(metaDir, '.lock'), `锁已经 ${Math.round(age / 1000)} 秒没释放；下次写入会自动接管，也可以直接删这个目录`))
        }
      }
    } catch {
      // 没有锁
    }
  }

  return { issues, sidecarCount, trashCount: index.length }
}