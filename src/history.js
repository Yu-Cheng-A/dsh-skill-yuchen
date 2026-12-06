/**
 * 自动优化的备份历史。
 *
 * 0.15.x 只把原文件复制到 `backups/<时间戳>-<技能>.md`，没有清单：面板看不见，
 * 也没法按原始路径还原。0.16.0 起每次写盘都多写一份同名 `.json` 清单，记录
 * 原路径、优化前后字节 / 哈希、拆出的 references；旧 `.md` 没有清单，只作为
 * “只读历史”列出，不冒充可还原条目。
 *
 * 这个模块只做清单的读写与列表，不碰技能文件本身；还原的权限校验与写入
 * 留在 `index.js`，和 `skill_optimize` 共用同一套 editableRoots/realpath 规则。
 */
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

export const HISTORY_VERSION = 1

/** @param {string} text */
export function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

/** @param {string} backupPath */
export function manifestPathOf(backupPath) {
  return backupPath.toLowerCase().endsWith('.md')
    ? `${backupPath.slice(0, -3)}.json`
    : `${backupPath}.json`
}

/** @param {any} path */
function normalizePath(path) {
  const abs = resolve(String(path))
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

/**
 * 删除某个技能文件的全部新式优化历史（含 pre-restore 快照与各自的 .json 清单）。
 *
 * 只按 manifest.path 精确匹配：旧版 0.15.x 的 .md 没有清单，无法知道原路径，
 * 宁可留着让用户手工处理，也不按文件名猜、误删同名技能的历史。
 * 返回 { removed, failed }；failed 是没删掉的备份文件名（不是技能名）。
 */
/** @param {string} dbDir @param {string} skillFile */
export async function purgeHistoryForPath(dbDir, skillFile) {
  const dir = join(dbDir, 'backups')
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return { removed: 0, failed: [] }
  }

  const target = normalizePath(skillFile)
  const failed = []
  let removed = 0
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue
    const backup = join(dir, entry.name)
    const manifest = await readHistoryManifest(backup)
    if (manifest === null || typeof manifest.path !== 'string' || manifest.path === '') continue
    if (normalizePath(manifest.path) !== target) continue

    let ok = true
    for (const file of [backup, manifestPathOf(backup)]) {
      try {
        await rm(file, { force: true })
      } catch (error) {
        ok = false
        failed.push(`${basename(file)}：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (ok) removed += 1
  }
  return { removed, failed }
}

/**
 * 技能搬家后，把历史清单里的原路径改到新位置。
 *
 * 不改的话：优化 → 搬家 → 删除，清理会按新路径找不到旧备份；还原也会去写已经
 * 不存在的旧路径。只改 manifest.path，不动备份文件和 id。
 * 返回 { updated, failed }；单个清单写失败不阻断其他条目。
 */
/** @param {string} dbDir @param {string} fromSkillFile @param {string} toSkillFile */
export async function retargetHistoryForPath(dbDir, fromSkillFile, toSkillFile) {
  const dir = join(dbDir, 'backups')
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return { updated: 0, failed: [] }
  }

  const from = normalizePath(fromSkillFile)
  const to = resolve(String(toSkillFile))
  const failed = []
  let updated = 0
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue
    const backup = join(dir, entry.name)
    const manifest = await readHistoryManifest(backup)
    if (manifest === null || typeof manifest.path !== 'string' || manifest.path === '') continue
    if (normalizePath(manifest.path) !== from) continue
    try {
      await writeHistoryManifest(backup, { ...manifest, path: to })
      updated += 1
    } catch (error) {
      failed.push(`${basename(backup)}：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { updated, failed }
}

/** @param {string} fileName */
function backupIdOf(fileName) {
  return fileName.toLowerCase().endsWith('.md') ? fileName.slice(0, -3) : fileName
}

/** @param {string} fileName */
function manifestIdOf(fileName) {
  return fileName.toLowerCase().endsWith('.json') ? fileName.slice(0, -5) : fileName
}

/** @param {any} id */
function validId(id) {
  return typeof id === 'string' && id !== '' && id !== '.' && id !== '..' && basename(id) === id
}

/** 写清单；和备份文件同目录、同 id，扩展名不同。 */
/** @param {string} backupPath @param {any} manifest */
export async function writeHistoryManifest(backupPath, manifest) {
  const target = manifestPathOf(backupPath)
  await writeFile(target, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return target
}

/** 读清单；损坏或不是对象时返回 null，让调用方把它当旧备份处理。 */
/** @param {string} backupPath */
export async function readHistoryManifest(backupPath) {
  try {
    const parsed = JSON.parse(await readFile(manifestPathOf(backupPath), 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** @param {any} value */
function numberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** @param {string} file */
function legacyNameOf(file) {
  const stem = backupIdOf(file)
  return stem.replace(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-/u, '') || stem
}

/** @param {string} id @param {string} file @param {any} info @param {any} manifest */
function summarize(id, file, info, manifest) {
  const beforeBytes = numberOrNull(manifest?.beforeBytes)
  const afterBytes = numberOrNull(manifest?.afterBytes)
  return {
    id,
    name: typeof manifest?.name === 'string' && manifest.name !== '' ? manifest.name : legacyNameOf(file),
    path: typeof manifest?.path === 'string' && manifest.path !== '' ? manifest.path : null,
    at: typeof manifest?.createdAt === 'string' && manifest.createdAt !== ''
      ? manifest.createdAt
      : info.mtime.toISOString(),
    beforeBytes,
    afterBytes,
    savedBytes: beforeBytes !== null && afterBytes !== null ? Math.max(0, beforeBytes - afterBytes) : null,
    moved: Array.isArray(manifest?.moved) ? manifest.moved.length : 0,
    created: Array.isArray(manifest?.created) ? manifest.created.length : 0,
    status: typeof manifest?.status === 'string' && manifest.status !== '' ? manifest.status : 'applied',
    kind: typeof manifest?.kind === 'string' && manifest.kind !== '' ? manifest.kind : 'optimize',
    restorable: false,
    legacy: manifest === null,
  }
}

/**
 * 列备份，按时间倒序。新备份读 `.json`，没有同名清单的 `.md` 作为旧备份列出。
 * 不读取备份正文，列表开销与备份体积无关。
 */
/** @param {string} dbDir @param {{ limit?: number }} [options] */
export async function listHistory(dbDir, { limit = 50 } = {}) {
  const dir = join(dbDir, 'backups')
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return { total: 0, count: 0, truncated: false, entries: [] }
  }

  const manifests = new Map()
  const markdown = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (entry.name.toLowerCase().endsWith('.json')) {
      const id = manifestIdOf(entry.name)
      try {
        const parsed = JSON.parse(await readFile(join(dir, entry.name), 'utf8'))
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) manifests.set(id, parsed)
      } catch {
        // 坏清单不阻断列表；对应 .md 会按旧备份显示。
      }
    } else if (entry.name.toLowerCase().endsWith('.md')) {
      markdown.push(entry.name)
    }
  }

  const rows = []
  for (const fileName of markdown) {
    const id = backupIdOf(fileName)
    let info
    try {
      info = await stat(join(dir, fileName))
    } catch {
      continue
    }
    const manifest = manifests.get(id) ?? null
    const row = summarize(id, fileName, info, manifest)
    row.restorable = manifest !== null
      && manifest.version === HISTORY_VERSION
      && typeof manifest.path === 'string'
      && manifest.path !== ''
      && typeof manifest.backupFile === 'string'
      && manifest.backupFile === fileName
    rows.push(row)
  }

  rows.sort((left, right) => {
    const byTime = right.at.localeCompare(left.at)
    return byTime !== 0 ? byTime : right.id.localeCompare(left.id)
  })
  const total = rows.length
  const capped = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50
  return {
    total,
    count: Math.min(total, capped),
    truncated: total > capped,
    entries: rows.slice(0, capped),
  }
}

/** 按 id 取一条历史；返回的 manifest 仅供还原逻辑使用，不直接回给模型。 */
/** @param {string} dbDir @param {string} id */
export async function findHistory(dbDir, id) {
  if (!validId(id)) return null
  const dir = join(dbDir, 'backups')
  const backup = join(dir, `${id}.md`)
  let info
  try {
    // 用 lstat：备份本身是软链时不跟随，避免把链外文件当成可还原备份。
    info = await lstat(backup)
  } catch {
    return null
  }
  if (!info.isFile()) return null
  const manifest = await readHistoryManifest(backup)
  if (manifest === null) {
    return { id, backup, manifest: null, info, legacy: true }
  }
  return { id, backup, manifest, info, legacy: false }
}
