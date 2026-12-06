/**
 * 一键导入：本地目录 / zip / 单个 SKILL.md。
 *
 * 硬规则（§6 阶段 3）：
 * - 先落到目标根**同卷**的临时区，整颗目录 rename 进正式位置，不做"挑几个文件搬"；
 * - 任何一步失败都回滚：删临时区、还原被覆盖目录、不写 sidecar、不留索引；
 * - 软链一律拒绝（不看它指向哪，只认"包里有软链"这一事实）；
 * - 包里的 scripts/ 只标记 untrusted，不执行。
 */
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'

import { projectRootOf } from './trash.js'

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const EOCD_SIG = 0x06054b50
const CD_SIG = 0x02014b50
const LOCAL_SIG = 0x04034b50
const FLAG_ENCRYPTED = 0x0001
const FLAG_UTF8 = 0x0800
const MAX_FILES = 2000

/** 合法的技能名（与官方同一条规则：kebab-case）。 */
/** @param {any} name */
export function isValidSkillName(name) {
  return typeof name === 'string' && NAME_RE.test(name)
}

/** 目标根：public 落在 $DSH_HOME/skills，toolbox 落在 <项目根>/.dsh/skills。 */
/** @param {string} scope @param {string|undefined|null} cwd */
export function skillsRootOf(scope, cwd, env = process.env) {
  if (scope === 'public') return join(env.DSH_HOME || join(homedir(), '.dsh'), 'skills')
  if (scope === 'toolbox') {
    if (cwd === undefined || cwd === null) throw new Error('toolbox 作用域需要项目根目录，但当前会话没有解析出 cwd')
    // 必须和官方 provider 用同一个项目根（含 .git 的最近祖先），不能直接拼 cwd
    return join(projectRootOf(cwd), '.dsh', 'skills')
  }
  throw new Error(`未知作用域 "${String(scope)}"，只支持 public / toolbox`)
}

/** @param {any} value */
function unquote(value) {
  const text = String(value ?? '').trim()
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' || first === "'") && first === last) {
      const inner = text.slice(1, -1)
      return first === '"' ? inner.replace(/\\"/gu, '"').replace(/\\n/gu, '\n') : inner.replace(/''/gu, "'")
    }
  }
  return text
}

/**
 * 按 YAML 规则剥掉行内注释：`#` 只有在行首、或前面是空白、且不在引号里时才开始注释。
 *
 * 不剥的话 `name: pdf # 我的技能` 会被读成 "pdf # 我的技能" → 判成非 kebab-case，
 * 一个完全合法的技能被拒绝导入（doctor 也会跟着报假 error）。而 `C#`、`issue#3`
 * 这类 `#` 前面不是空白，不会被误伤；引号里的 `#` 原样保留。
 */
/** @param {string} value */
function stripComment(value) {
  let quote = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (quote !== '') {
      if (ch === '\\' && quote === '"' && i + 1 < value.length) {
        i += 1
        continue
      }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#' && (i === 0 || /\s/u.test(value[i - 1]))) return value.slice(0, i).trimEnd()
  }
  return value
}

/**
 * 极简 YAML 前置块解析：只认顶层 key: value、引号、行内注释、以及 | 与 > 两种块标量。
 * 复杂结构交给官方 provider（它用完整 YAML 解析）；这里的目标是"能判 name/description"。
 */
/** @param {string} text @returns {Record<string, string>} */
export function parseFrontmatter(text) {
  // 很多工具（尤其 Windows PowerShell 5.1 的 -Encoding UTF8）会写 BOM，先剥掉再认 ---
  const normalized = String(text ?? '').replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n')
  if (!normalized.startsWith('---\n')) return {}
  const end = normalized.indexOf('\n---', 3)
  if (end === -1) return {}
  const lines = normalized.slice(4, end).split('\n')
  /** @type {Record<string, string>} */
  const out = {}
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/u.exec(lines[i])
    if (match === null) continue
    const [, key, raw] = match
    // 先剥注释再判断块标量：`description: | # 说明` 也成立。
    const value = stripComment(raw.trim())
    if (value === '|' || value === '>' || value === '|-' || value === '>-' || value === '|+' || value === '>+') {
      const chunk = []
      while (i + 1 < lines.length && (/^[ \t]+/u.test(lines[i + 1]) || lines[i + 1] === '')) {
        chunk.push(lines[i + 1].replace(/^[ \t]{2}/u, ''))
        i += 1
      }
      // 块标量内部是字面量，不参与注释剥离。
      out[key] = chunk.join(value.startsWith('>') ? ' ' : '\n').trim()
      continue
    }
    out[key] = unquote(value)
  }
  return out
}

/** 读 zip 的中央目录，返回条目表。不支持 zip64 / 加密 / 非 deflate。 */
/** @param {Buffer} buffer */
function listZipEntries(buffer) {
  const limit = Math.max(0, buffer.length - 65557)
  let eocd = -1
  for (let offset = buffer.length - 22; offset >= limit; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIG) {
      eocd = offset
      break
    }
  }
  if (eocd === -1) throw new Error('不是合法的 zip（找不到中央目录结尾）')
  const count = buffer.readUInt16LE(eocd + 10)
  const cdOffset = buffer.readUInt32LE(eocd + 16)
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('暂不支持 zip64 包，请重新打包为普通 zip')
  const entries = []
  let cursor = cdOffset
  for (let i = 0; i < count; i += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CD_SIG) {
      throw new Error('zip 中央目录损坏')
    }
    const flags = buffer.readUInt16LE(cursor + 8)
    const method = buffer.readUInt16LE(cursor + 10)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const uncompressedSize = buffer.readUInt32LE(cursor + 24)
    const nameLen = buffer.readUInt16LE(cursor + 28)
    const extraLen = buffer.readUInt16LE(cursor + 30)
    const commentLen = buffer.readUInt16LE(cursor + 32)
    const externalAttrs = buffer.readUInt32LE(cursor + 38)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const rawName = buffer.slice(cursor + 46, cursor + 46 + nameLen)
    const name = rawName.toString((flags & FLAG_UTF8) !== 0 ? 'utf8' : 'utf8').replace(/\\/gu, '/')
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new Error(`zip64 条目暂不支持：${name}`)
    }
    if ((flags & FLAG_ENCRYPTED) !== 0) throw new Error(`加密条目暂不支持：${name}`)
    const mode = (externalAttrs >>> 16) & 0xffff
    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localOffset,
      isDir: name.endsWith('/') || (mode & 0xf000) === 0x4000,
      isSymlink: (mode & 0xf000) === 0xa000,
    })
    cursor += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

/** 把 zip 解到目录；路径穿越、软链、加密、未知压缩算法都在这里挡住。 */
/** @param {Buffer} buffer @param {string} destDir @param {any} limits */
export async function extractZip(buffer, destDir, limits) {
  const entries = listZipEntries(buffer)
  if (entries.length > MAX_FILES) throw new Error(`压缩包条目过多（${entries.length} > ${MAX_FILES}）`)
  let total = 0
  for (const entry of entries) {
    const safe = entry.name.replace(/^\/+/u, '')
    if (safe === '' ) continue
    if (safe.split('/').some((/** @type {string} */ part) => part === '..' || part === '')) {
      throw new Error(`压缩包里有非法路径：${entry.name}`)
    }
    if (/^[A-Za-z]:/u.test(safe)) throw new Error(`压缩包里有绝对路径：${entry.name}`)
    if (entry.isSymlink) throw new Error(`压缩包里有软链，拒绝导入：${entry.name}`)
    const target = join(destDir, ...safe.split('/'))
    if (entry.isDir) {
      await mkdir(target, { recursive: true })
      continue
    }
    if (entry.method !== 0 && entry.method !== 8) {
      throw new Error(`不支持的压缩算法（method=${entry.method}）：${entry.name}`)
    }
    // zip 炸弹在第一层就挡掉：uncompressedSize 是中央目录里的声明值，解压前就能比。
    // 先 inflate 再判大小的话，一个 10 MB 的 deflate 炸弹可以先把内存吃掉几个 GB。
    if (entry.uncompressedSize > limits.maxBundleBytes) {
      throw new Error(
        `条目解压后过大（声明 ${entry.uncompressedSize} 字节，超过整包上限 ${limits.maxBundleBytes}）：${entry.name}`,
      )
    }
    if (total + entry.uncompressedSize > limits.maxBundleBytes) {
      throw new Error(`解压后超过整包上限 ${limits.maxBundleBytes} 字节`)
    }
    if (entry.localOffset + 30 > buffer.length || buffer.readUInt32LE(entry.localOffset) !== LOCAL_SIG) {
      throw new Error(`压缩包条目头损坏：${entry.name}`)
    }
    const nameLen = buffer.readUInt16LE(entry.localOffset + 26)
    const extraLen = buffer.readUInt16LE(entry.localOffset + 28)
    const start = entry.localOffset + 30 + nameLen + extraLen
    const raw = buffer.slice(start, start + entry.compressedSize)
    let data = raw
    if (entry.method === 8) {
      try {
        // 声明值可以撒谎：maxOutputLength 兜住"实际解出来比声明的大"。
        data = inflateRawSync(raw, { maxOutputLength: limits.maxBundleBytes })
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE') {
          throw new Error(`条目解压后超过整包上限 ${limits.maxBundleBytes} 字节：${entry.name}`)
        }
        const detail = error instanceof Error
          ? ('code' in error && typeof error.code === 'string' ? error.code : error.message)
          : String(error)
        throw new Error(`解压失败（${detail}）：${entry.name}`)
      }
    }
    total += data.length
    if (total > limits.maxBundleBytes) throw new Error(`解压后超过整包上限 ${limits.maxBundleBytes} 字节`)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, data)
  }
  return total
}

/** 递归收集文件（拒绝软链、限制文件数、累计字节数）。 */
/** @param {string} dir @param {any} limits */
export async function walk(dir, limits, acc = { files: 0, bytes: 0, hasScripts: false }) {
  const maxFiles = limits.maxFiles ?? MAX_FILES
  const items = await readdir(dir, { withFileTypes: true })
  for (const item of items) {
    const full = join(dir, item.name)
    const info = await lstat(full)
    if (info.isSymbolicLink()) throw new Error(`包含软链，拒绝导入：${full}`)
    if (info.isDirectory()) {
      if (item.name === 'scripts') acc.hasScripts = true
      await walk(full, limits, acc)
      continue
    }
    acc.files += 1
    acc.bytes += info.size
    if (acc.files > maxFiles) throw new Error(`文件过多（> ${maxFiles}）`)
    if (acc.bytes > limits.maxBundleBytes) throw new Error(`整包超过上限 ${limits.maxBundleBytes} 字节`)
  }
  return acc
}

/**
 * 在解出的目录里列出所有可导入的技能：一层子目录的 SKILL.md 优先；
 * 只有当「根上没有 SKILL.md、也没有任何子目录有」时，才把根目录的 *.md 当作扁平技能。
 * 不在这里替用户挑——多个候选交给工具层让用户点名。
 *
 * 唯一的例外是"单层包装"：GitHub 下的 zip 长成 `<repo>-main/<skill>/SKILL.md`，
 * 比官方扫描深度多一层。这时若根下恰好只有一个目录，就下沉一层再看（只沉一层）。
 */
/** @param {string} stageDir @returns {Promise<any[]>} */
export async function scanCandidates(stageDir, depth = 0) {
  const hasSkill = async (/** @type {string} */ dir) => {
    try {
      return (await stat(join(dir, 'SKILL.md'))).isFile()
    } catch {
      return false
    }
  }
  const readMeta = async (/** @type {string} */ file) => {
    try {
      const front = parseFrontmatter(await readFile(file, 'utf8'))
      const name = typeof front.name === 'string' ? front.name.trim() : ''
      const description = typeof front.description === 'string' ? front.description.trim() : ''
      return { name, description, error: undefined }
    } catch (error) {
      return { name: '', description: '', error: error instanceof Error ? error.message : String(error) }
    }
  }

  const items = await readdir(stageDir, { withFileTypes: true })
  const dirs = []
  if (await hasSkill(stageDir)) dirs.push({ dir: stageDir, file: join(stageDir, 'SKILL.md'), rel: '.' })
  for (const item of items) {
    if (!item.isDirectory()) continue
    const sub = join(stageDir, item.name)
    if (await hasSkill(sub)) dirs.push({ dir: sub, file: join(sub, 'SKILL.md'), rel: item.name })
  }

  const found = []
  if (dirs.length > 0) {
    for (const item of dirs) found.push({ ...item, ...(await readMeta(item.file)) })
    return found
  }

  // 单层包装下沉：只在"根下恰好一个目录"时做，避免替用户乱猜；
  // rel 要带上前缀，否则 choose 模式给用户看的路径会丢掉外层目录名。
  const children = items.filter(
    (item) => item.isDirectory() && !item.name.startsWith('.') && item.name !== '__MACOSX',
  )
  if (depth < 1 && children.length === 1) {
    const wrapper = children[0].name
    /** @type {any[]} */
    const nested = await scanCandidates(join(stageDir, wrapper), depth + 1)
    if (nested.length > 0) {
      return nested.map((item) => ({
        ...item,
        rel: item.rel === '.' ? wrapper : `${wrapper}/${item.rel}`,
      }))
    }
  }

  for (const item of items) {
    if (!item.isFile()) continue
    if (!item.name.toLowerCase().endsWith('.md')) continue
    const file = join(stageDir, item.name)
    found.push({ dir: undefined, file, rel: item.name, ...(await readMeta(file)) })
  }
  return found
}

/** 读并校验 SKILL.md 的前置块；返回 name/description 与原始大小。 */
/** @param {string} skillDir @param {any} limits */
export async function readSkillMeta(skillDir, limits) {
  return readSkillFileMeta(join(skillDir, 'SKILL.md'), limits)
}

/** 同 readSkillMeta，但直接指向文件（扁平技能候选没有目录）。 */
/** @param {string} file @param {any} limits */
export async function readSkillFileMeta(file, limits) {
  const info = await stat(file)
  if (info.size > limits.maxSkillBytes) throw new Error(`SKILL.md 过大（${info.size} > ${limits.maxSkillBytes} 字节）`)
  const text = await readFile(file, 'utf8')
  const front = parseFrontmatter(text)
  const name = typeof front.name === 'string' ? front.name.trim() : ''
  const description = typeof front.description === 'string' ? front.description.trim() : ''
  if (name === '') throw new Error('SKILL.md 缺少 name')
  if (!NAME_RE.test(name)) {
    throw new Error(`name "${name}" 不是 kebab-case（只允许小写字母、数字与单个连字符）。不帮你改，请改源文件`)
  }
  if (description === '') throw new Error('SKILL.md 缺少 description')
  return { name, description, bytes: info.size, frontmatter: front }
}

/** 改 frontmatter 里的 name（重命名迁移用）。官方以 frontmatter name 为准，目录名改了不跟着改就会「认不出」。 */
/** @param {string} skillDir @param {string} newName */
export async function rewriteSkillName(skillDir, newName) {
  const file = join(skillDir, 'SKILL.md')
  const raw = await readFile(file, 'utf8')
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : ''
  const text = bom === '' ? raw : raw.slice(1)
  const normalized = text.replace(/\r\n?/gu, '\n')
  if (!normalized.startsWith('---\n')) throw new Error('SKILL.md 的 frontmatter 无法定位，不能重命名')
  const end = normalized.indexOf('\n---', 4)
  if (end < 0) throw new Error('SKILL.md 的 frontmatter 没有结束标记，不能重命名')
  const lines = normalized.slice(0, end + 1).split('\n')
  let replaced = false
  for (let index = 0; index < lines.length; index += 1) {
    if (/^name\s*:/u.test(lines[index])) {
      lines[index] = `name: ${newName}`
      replaced = true
      break
    }
  }
  if (!replaced) throw new Error('SKILL.md 的 frontmatter 里没有 name 行，不能重命名')
  const next = bom + lines.join('\n') + normalized.slice(end + 1)
  await writeFile(file, next, 'utf8')
}

/** 同 scope 下的同名冲突：目录包与扁平 .md 都算。 */
/** @param {string} root @param {string} name */
export async function findExisting(root, name) {
  for (const candidate of [join(root, name), join(root, `${name}.md`)]) {
    try {
      const info = await lstat(candidate)
      if (info.isDirectory() || info.isFile()) return candidate
    } catch {
      continue
    }
  }
  return undefined
}

/** name-2、name-3… 找一个没被占用的名字；原名本身空闲时直接返回原名。 */
/** @param {string} root @param {string} name */
export async function freeName(root, name) {
  if ((await findExisting(root, name)) === undefined) return name
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${name}-${n}`
    if ((await findExisting(root, candidate)) === undefined) return candidate
  }
  throw new Error(`同名技能太多，${name} 已经排到 ${name}-99`)
}

/** @param {...string} parts */
export function hashOf(...parts) {
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 12)
}

/**
 * 准备临时区：目标根同卷，确保最后的 rename 是原子的。
 * 目录名以 . 开头，官方发现只认 <name>/SKILL.md，不会把它当技能。
 */
/** @param {string} root @param {string} key */
export async function makeStage(root, key) {
  await mkdir(root, { recursive: true })
  const stage = join(root, `.import-${key}`)
  await rm(stage, { recursive: true, force: true })
  await mkdir(join(stage, 'incoming'), { recursive: true })
  return stage
}

/** @param {string} from @param {string} to */
export async function copyTree(from, to) {
  // 先建目标目录：不能依赖 readdir 先遇到子目录（recursive mkdir 才会顺带建 to）。
  // Linux/macOS 的 readdir 顺序与 NTFS 不同，先返回文件时 copyFile 会直接 ENOENT。
  await mkdir(to, { recursive: true })
  for (const item of await readdir(from, { withFileTypes: true })) {
    const source = join(from, item.name)
    const target = join(to, item.name)
    const info = await lstat(source)
    if (info.isSymbolicLink()) throw new Error(`源目录包含软链，拒绝导入：${source}`)
    if (info.isDirectory()) {
      await mkdir(target, { recursive: true })
      await copyTree(source, target)
      continue
    }
    await copyFile(source, target)
  }
}

/** 单文件来源：包装成 <name>/SKILL.md，避免扁平技能的 dir 语义歧义。 */
/** @param {string} sourcePath @param {string} stage */
export async function stageSingleFile(sourcePath, stage) {
  const text = await readFile(sourcePath, 'utf8')
  const front = parseFrontmatter(text)
  const name = typeof front.name === 'string' ? front.name.trim() : ''
  if (name === '') throw new Error('SKILL.md 缺少 name')
  if (!NAME_RE.test(name)) {
    throw new Error(`name "${name}" 不是 kebab-case（只允许小写字母、数字与单个连字符）。不帮你改，请改源文件`)
  }
  const dir = join(stage, 'incoming', name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), text, 'utf8')
  return dir
}

/** @param {string} sourcePath */
export async function pathKind(sourcePath) {
  const full = resolve(sourcePath)
  let info
  try {
    info = await lstat(full)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new Error(`找不到来源：${full}`)
    throw error
  }
  if (info.isSymbolicLink()) throw new Error(`来源本身是软链，拒绝导入：${sourcePath}`)
  if (info.isDirectory()) return 'dir'
  if (info.isFile()) {
    const lower = sourcePath.toLowerCase()
    if (lower.endsWith('.zip')) return 'zip'
    if (lower.endsWith('.md')) return 'file'
    throw new Error('来源文件必须是 .zip 或 .md（单个技能文件）')
  }
  throw new Error(`来源不是普通文件或目录：${sourcePath}`)
}