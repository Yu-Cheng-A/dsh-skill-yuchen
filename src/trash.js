/**
 * 禁用站式禁用：把技能从被扫描的根目录移出去，技能就"消失"了；
 * 移回去就恢复。不删除、不改写技能内容，是这套方案最重要的性质。
 *
 * 硬规则（§6 阶段 4）：
 * - 只移动"可编辑根"下、且紧挨着根的那一层：`<root>/<name>/` 或 `<root>/<name>.md`；
 *   bundled / `$DSH_HOME` 下别的目录 / `.system` 一律拒绝；
 * - 禁用站条目是普通目录 + 一份 `index.json`，用户随时能自己搬回去；
 * - 移出后必须问注册表确认"真的消失了"，否则整棵树搬回来并报错——不能只信文件系统。
 */
import { existsSync, realpathSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rename, rm, cp, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'

const INDEX_FILE = 'index.json'

/**
 * 跨会话互斥锁：同一个 metaDir 下的索引写入必须串行，否则两个会话
 * 同时"读索引 → 改 → 写"会丢掉其中一条（磁盘还在，能对账兜住，但恢复时的
 * `origin` 会变成未知）。用 mkdir 的原子性，不引入锁文件依赖。
 *
 * 进程崩溃留下的锁靠 mtime 过期：超过 staleMs 视为死锁，直接接管。
 */
/** @param {any} db @param {any} fn @param {{ timeoutMs?: number, staleMs?: number }} [options] */
export async function withLock(db, fn, { timeoutMs = 10_000, staleMs = 10_000 } = {}) {
  const lock = join(db.dir, '.lock')
  // 首次使用时 metaDir 可能还不存在（sidecar 只在写昵称时创建），先补上。
  await mkdir(db.dir, { recursive: true })
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      await mkdir(lock, { recursive: false })
      break
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code !== 'EEXIST') throw error
      let age
      try {
        age = Date.now() - (await stat(lock)).mtimeMs
      } catch {
        continue
      }
      if (age > staleMs) {
        await rm(lock, { recursive: true, force: true }).catch(() => {})
        continue
      }
      if (Date.now() >= deadline) {
        throw new Error(`另一个会话正在改技能（锁 ${lock} 已被占用 ${Math.round(age / 1000)} 秒），稍后再试`)
      }
      await new Promise((next) => setTimeout(next, 50))
    }
  }
  try {
    return await fn()
  } finally {
    await rm(lock, { recursive: true, force: true }).catch(() => {})
  }
}

/** 禁用站根：`<metaDir>/trash`，与 sidecar 同层，不被技能发现扫描。 */
/** @param {any} db */
export function trashRootOf(db) {
  return join(db.dir, 'trash')
}

/**
 * 生成禁用站条目 id：`<毫秒>-<技能名>`。同一毫秒内重复禁用同名技能时，
 * 目录名会撞在一起（POSIX rename 到非空目录直接 ENOTEMPTY），所以顺延 `-2`、`-3`。
 * 调用方应在 `withLock` 内调用，并把索引里已有的 id 一起传进来。
 */
/** @param {any} db @param {string} name @param {Iterable<string>} [taken] @param {number} [now] */
export function nextTrashId(db, name, taken = [], now = Date.now()) {
  const root = trashRootOf(db)
  const used = new Set(taken)
  const base = `${now}-${name}`
  let id = base
  for (let n = 2; used.has(id) || existsSync(join(root, id)); n += 1) {
    id = `${base}-${n}`
  }
  return id
}

/** @param {any} env */
function dshRoot(env) {
  return env.DSH_HOME || join(homedir(), '.dsh')
}

/** @param {any} env */
function agentsRoot(env) {
  return env.DSH_AGENTS_HOME || join(homedir(), '.agents')
}

/**
 * 技能根 + 来源层。和官方文件 provider 的四根一一对应（见 editableRoots）。
 * `source` 用官方的名字（user-dsh / user-agents / project-dsh / project-agents），
 * 面板和检测都靠它分公共/工作区。
 */
/** @param {any} where */
export function skillRoots(where, env = process.env) {
  const roots = [
    { path: resolve(join(dshRoot(env), 'skills')), source: 'user-dsh' },
    { path: resolve(join(agentsRoot(env), 'skills')), source: 'user-agents' },
  ]
  if (where.cwd !== undefined) {
    const projectRoot = projectRootOf(where.cwd)
    roots.push({ path: resolve(join(projectRoot, '.dsh', 'skills')), source: 'project-dsh' })
    roots.push({ path: resolve(join(projectRoot, '.agents', 'skills')), source: 'project-agents' })
  }
  return roots
}

/** 当前上下文允许移动的根（与官方三个可写 root 对齐）。 */
/**
 * 路径落在某个技能树里（`<项目>/.dsh/skills/<名字>` 或 `.agents/skills/<名字>`）时，
 * 直接截出 `<项目>`。这类目录通常没有 `.git`，只靠往上找 `.git` 会一路退回到技能目录本身，
 * 于是"项目根"变成技能目录、禁用站按项目分组也就变成了按技能名分组。
 */
/** @param {string} path */
export function projectRootOfSkillTree(path) {
  const abs = resolve(path)
  const parts = abs.split(sep)
  for (let i = parts.length - 3; i >= 0; i -= 1) {
    const layer = parts[i]
    const kind = parts[i + 1]
    if ((layer === '.dsh' || layer === '.agents') && kind === 'skills' && parts.length - (i + 2) >= 1) {
      if (i === 1 && /^[A-Za-z]:$/u.test(parts[0])) return `${parts[0]}${sep}`
      return parts.slice(0, i).join(sep) || sep
    }
  }
  return undefined
}

/**
 * DSH 的项目根：先看路径是不是技能树里的单元（见 projectRootOfSkillTree），
 * 否则从 cwd 往上找最近的含 `.git` 的目录（`.git` 也可能是 worktree 的
 * 普通文件，所以只看"存在"）；一路到盘符根都没有就退回 cwd 本身。
 *
 * 为什么必须和官方一致：文件 provider 扫的是 `<projectRoot>/.dsh/skills`，
 * 不是 `<cwd>/.dsh/skills`。在仓库子目录里开会话时，cwd ≠ projectRoot，
 * 直接按 cwd 拼路径会把技能写到一个永远不会被扫描的位置。
 */
/** @param {string} cwd */
export function projectRootOf(cwd) {
  if (typeof cwd !== 'string' || cwd === '') return cwd
  const start = resolve(cwd)
  const treeRoot = projectRootOfSkillTree(start)
  if (treeRoot !== undefined) return treeRoot
  let current = start
  for (;;) {
    if (existsSync(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return start
    current = parent
  }
}

/** @param {any} where */
export function editableRoots(where, env = process.env) {
  return skillRoots(where, env).map((root) => root.path)
}

/** @param {string} left @param {string} right */
function samePath(left, right) {
  const a = resolve(left)
  const b = resolve(right)
  if (a === b) return true
  // Linux 是大小写敏感的：字符串不同就是不同路径，不用再问磁盘。
  if (process.platform !== 'win32' && process.platform !== 'darwin') return false

  // Windows 与 macOS 的默认文件系统都不区分大小写，但 macOS 可以格式化成区分大小写的卷。
  // 与其按平台猜，不如问文件系统：realpath 会返回磁盘上的真实大小写。
  // - 路径都存在：比 realpath 的结果（大小写敏感卷上自然就判为不同）。
  // - 有一边不存在（比如禁用站里的 origin 指向已删除的项目）：退回按平台规则比字符串。
  const realLeft = realpathOr(a)
  const realRight = realpathOr(b)
  if (realLeft !== undefined && realRight !== undefined) return realLeft === realRight
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** @param {string} path */
function realpathOr(path) {
  try {
    return realpathSync.native(path)
  } catch {
    return undefined
  }
}

/**
 * `SkillSummary.path` → 磁盘上的"技能单元"。
 * 目录包的 path 是 `<dir>/SKILL.md`；扁平技能是 `<root>/<name>.md`。
 */
/** @param {string} skillPath */
export function unitOf(skillPath) {
  const abs = resolve(skillPath)
  return basename(abs).toLowerCase() === 'skill.md'
    ? { unit: dirname(abs), kind: 'dir' }
    : { unit: abs, kind: 'file' }
}

/** 拒绝移动任何不该动的目录：bundled、`.system`、以及根下面的第二层。 */
/** @param {string} unit @param {string[]} roots */
export function assertEditable(unit, roots) {
  const parent = resolve(dirname(unit))
  if (parent.includes(`${sep}.system${sep}`) || basename(parent).toLowerCase() === '.system') {
    throw new Error(`"${unit}" 位于 .system 下，属于系统保留目录，不允许移动`)
  }
  if (!roots.some((/** @type {string} */ root) => samePath(root, parent))) {
    throw new Error(
      `"${unit}" 不在可编辑的根下（只允许用户技能根与项目 .dsh/.agents 技能根），` +
        `可能来自 bundled 或 customSkillDirs——这类技能只能由提供它的包管理，不能在这里禁用`,
    )
  }
}

/**
 * 恢复前的护栏：`origin` 是禁用当时的绝对路径，可能已经失效——
 * 项目被移动/删除、禁用站来自另一台机器、或 $DSH_HOME 换过。而 movePath 会
 * `mkdir -p` 一路建目录，等于在一个不该存在的位置凭空造出一棵技能树。
 * 所以恢复前必须确认它的父目录仍是当前的可编辑根之一。
 */
/** @param {string} origin @param {string[]} roots */
export function assertRestorable(origin, roots) {
  const parent = resolve(dirname(origin))
  if (roots.some((/** @type {string} */ root) => samePath(root, parent))) return
  throw new Error(
    `禁用站记录的原始位置已在当前可编辑根之外：${origin}。` +
      `为避免在错误位置创建目录，这里拒绝恢复。请确认项目是否被移动/删除，` +
      `或手工把禁用站条目搬到 ${roots.join(' / ')} 下的目标目录。`,
  )
}

/** 同卷 rename；跨卷时退化成"整树复制 + 删除源"。 */
/** @param {string} src @param {string} dst */
export async function movePath(src, dst) {
  await mkdir(dirname(dst), { recursive: true })
  try {
    await rename(src, dst)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code !== 'EXDEV') throw error
    await cp(src, dst, { recursive: true })
    await rm(src, { recursive: true, force: true })
  }
}

/**
 * 整棵复制（目录包或扁平 .md），保留源。目标已存在时直接失败，不覆盖。
 * `errorOnExist` 只有 `force: false` 时才生效，两个一起给才是"绝不覆盖"；
 * 父目录用 mkdir -p，空工作区也能建立第一个技能根。
 */
/** @param {string} src @param {string} dst */
export async function copyPath(src, dst) {
  await mkdir(dirname(dst), { recursive: true })
  await cp(src, dst, { recursive: true, force: false, errorOnExist: true })
}


/** @param {any} db */
export async function readIndex(db) {
  try {
    const raw = JSON.parse(await readFile(join(trashRootOf(db), INDEX_FILE), 'utf8'))
    if (!Array.isArray(raw)) return []
    return raw.filter((entry) => entry !== null && typeof entry === 'object' && typeof entry.id === 'string')
  } catch {
    return []
  }
}

/** 原子写索引：先写 .tmp 再 rename，避免半个 JSON。 */
/** @param {any} db @param {any[]} entries */
export async function writeIndex(db, entries) {
  const dir = trashRootOf(db)
  await mkdir(dir, { recursive: true })
  const target = join(dir, INDEX_FILE)
  const temp = `${target}.tmp`
  try {
    await writeFile(temp, `${JSON.stringify(entries, null, 2)}\n`, 'utf8')
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
  return target
}

/** @param {string} unit */
function sizeOfUnit(unit) {
  return stat(unit).then(
    (info) => info.size,
    () => 0,
  )
}

/** @param {string} dir */
async function dirBytes(dir) {
  let total = 0
  const items = await readdir(dir, { withFileTypes: true })
  for (const item of items) {
    const full = join(dir, item.name)
    if (item.isDirectory()) total += await dirBytes(full)
    else {
      const info = await lstat(full)
      if (!info.isSymbolicLink()) total += info.size
    }
  }
  return total
}

/**
 * 禁用站视图：索引 + 磁盘实体对账。
 * 手工放进来的目录（没有索引条目）也会列出来，origin 标"未知"。
 */
/** @param {any} db */
export async function listTrash(db) {
  const root = trashRootOf(db)
  const index = await readIndex(db)
  const known = new Map(index.map((entry) => [entry.id, entry]))
  /** @type {string[]} */
  let onDisk = []
  try {
    const items = await readdir(root, { withFileTypes: true })
    onDisk = items.filter((item) => item.isDirectory()).map((item) => item.name)
  } catch {
    onDisk = []
  }

  const rows = []
  for (const id of onDisk) {
    const entry = known.get(id)
    const payload = join(root, id)
    const kind = entry?.kind ?? 'dir'
    let bytes
    try {
      const info = await lstat(payload)
      bytes = info.isDirectory() ? await dirBytes(payload) : await sizeOfUnit(payload)
    } catch {
      bytes = 0
    }
    rows.push({
      id,
      name: entry?.name ?? '（无索引）',
      scope: entry?.scope ?? null,
      kind,
      origin: entry?.origin ?? null,
      at: entry?.at ?? null,
      bytes,
    })
  }
  for (const entry of index) {
    if (!onDisk.includes(entry.id)) {
      rows.push({ id: entry.id, name: entry.name, scope: entry.scope, kind: entry.kind, origin: entry.origin, at: entry.at, bytes: 0 })
    }
  }
  rows.sort((left, right) => String(right.at ?? '').localeCompare(String(left.at ?? '')))
  return rows
}

/** 彻底删除一条禁用站记录（不可恢复）。 */
/** @param {any} db @param {string} id */
export async function purgeTrash(db, id) {
  const root = trashRootOf(db)
  const target = join(root, id)
  if (!resolve(target).startsWith(`${resolve(root)}${sep}`)) {
    throw new Error(`拒绝删除禁用站之外的路径：${id}`)
  }
  await rm(target, { recursive: true, force: true })
  const index = await readIndex(db)
  await writeIndex(
    db,
    index.filter((entry) => entry.id !== id),
  )
}
