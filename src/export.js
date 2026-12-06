/**
 * 导出技能为 zip —— import.js 的逆操作。
 *
 * 为什么自己写 zip 写入：整个包没有依赖，读 zip 也是手写的（import.js）。
 * 这里只写"普通 zip"：stored / deflate、UTF-8 名字、单层 4 GB 以内，
 * 任何解压工具都能打开，也正好能被自己的 extractZip 读回来。
 *
 * 与导入端保持同一套硬规则：包里的软链一律拒绝（导入时也会拒），
 * 所以导出前先把整棵树扫一遍，别做出一个自己都导不回来的包。
 */
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { deflateRawSync } from 'node:zlib'

const MAX_FILES = 2000
const MAX_ZIP_BYTES = 0xffffffff

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

/** @param {Uint8Array} buffer */
function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * DOS 时间戳（zip 只有这个精度，秒数是 2 秒一档）。
 * @param {Date|string|number|undefined} input
 */
function dosStamp(input) {
  const date = input instanceof Date && !Number.isNaN(input.getTime()) ? input : new Date(2020, 0, 1)
  const year = Math.max(1980, date.getFullYear())
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  }
}

/**
 * 把 [{ name, data, mtime }] 拼成一个 zip。name 用 / 分隔、相对路径。
 * 能压小的才用 deflate，压不小的改用 stored（图片、已是压缩格式的文件）。
 */
/** @param {Array<{ name: string, data: Uint8Array, mtime: Date }>} entries */
export function buildZipArchive(entries) {
  const chunks = []
  const centrals = []
  let offset = 0

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const raw = entry.data
    const deflated = deflateRawSync(raw)
    const useDeflate = deflated.length < raw.length
    const payload = useDeflate ? deflated : raw
    const method = useDeflate ? 8 : 0
    const crc = crc32(raw)
    const stamp = dosStamp(entry.mtime)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 文件名
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(stamp.time, 10)
    local.writeUInt16LE(stamp.date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    chunks.push(local, name, payload)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(0x0314, 4) // made by UNIX, version 2.0
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(stamp.time, 12)
    central.writeUInt16LE(stamp.date, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)

    offset += local.length + name.length + payload.length
    if (offset > MAX_ZIP_BYTES) throw new Error('导出内容超过 4 GB，普通 zip 装不下（还不支持 zip64）')
  }

  const centralBuffer = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuffer.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...chunks, centralBuffer, end])
}

/**
 * 收集一个技能单元里的文件：目录包是整棵树，扁平技能就是那一个 .md
 * （导出时改名成 SKILL.md，这样再导入会得到同样形状的目录包）。
 *
 * 软链一律拒绝：导入端 `walk` / `copyTree` 都会拒绝它，导出端先挡住，
 * 免得用户拿到一个"自己都装不回去"的包。
 */
/** @param {string} unit @param {string} kind */
export async function collectSkillFiles(unit, kind) {
  const info = await lstat(unit)
  if (info.isSymbolicLink()) throw new Error(`技能路径是软链，拒绝导出：${unit}`)
  if (kind === 'file' || info.isFile()) {
    return [{ rel: 'SKILL.md', abs: unit, mtime: info.mtime, bytes: info.size }]
  }

  /** @type {Array<{ rel: string, abs: string, mtime: Date, bytes: number }>} */
  const files = []
  /** @param {string} dir */
  const walk = async (dir) => {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, item.name)
      const stats = await lstat(full)
      if (stats.isSymbolicLink()) throw new Error(`技能里含软链，拒绝导出（导入端也会拒绝）：${full}`)
      if (stats.isDirectory()) {
        await walk(full)
        continue
      }
      files.push({
        rel: relative(unit, full).split(sep).join('/'),
        abs: full,
        mtime: stats.mtime,
        bytes: stats.size,
      })
      if (files.length > MAX_FILES) throw new Error(`文件过多（> ${MAX_FILES}），拒绝导出`)
    }
  }
  await walk(unit)
  files.sort((left, right) => left.rel.localeCompare(right.rel))
  return files
}

/** 默认导出目录：项目内优先，没有项目根就落到 $DSH_HOME/exports。 */
/** @param {string|undefined|null} cwd */
export function defaultExportRoot(cwd, env = process.env) {
  if (cwd !== undefined && cwd !== null) return join(cwd, '.dsh', 'exports')
  return join(env.DSH_HOME || join(homedir(), '.dsh'), 'exports')
}

/** 把 dest 归一成"一个 .zip 文件路径"：以 .zip 结尾就当文件，已存在的目录就拼 <name>.zip。 */
/** @param {string|undefined} dest @param {string} name @param {string|undefined|null} cwd */
export async function resolveExportPath(dest, name, cwd) {
  if (typeof dest !== 'string' || dest.trim() === '') {
    return join(defaultExportRoot(cwd), `${name}.zip`)
  }
  // 相对 dest 按项目根解析；否则会落到 DSH 进程的启动目录，而不是用户当前项目。
  const abs = resolve(cwd ?? process.cwd(), dest)
  const info = await lstat(abs).catch(() => undefined)
  if (info !== undefined && info.isDirectory()) return join(abs, `${name}.zip`)
  if (!abs.toLowerCase().endsWith('.zip')) {
    throw new Error(`dest 必须是 .zip 文件路径，或一个已存在的目录：${abs}`)
  }
  return abs
}

/** 默认文件名（不含扩展名，由 resolveExportPath 统一补 .zip）：单个用技能名，多个带上数量与时间。 */
/** @param {string[]} names */
export function bundleFileName(names) {
  if (names.length === 1) return names[0]
  const now = new Date()
  const pad = (/** @type {number} */ value) => String(value).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
  return `skills-${names.length}-${stamp}`
}

/** 导出：整棵树读一遍、拼 zip、落盘。items 是 [{ name, unit, kind }]，一个或多个。 */
/** @param {{ items: Array<{ name: string, unit: string, kind: string }>, dest: string, maxBytes?: number }} opts */
export async function exportSkillsToZip({ items, dest, maxBytes }) {
  if (basename(dest).toLowerCase() === 'skill.md') throw new Error(`dest 不能以 SKILL.md 命名：${dest}`)

  const entries = []
  const summary = []
  let unpacked = 0

  for (const item of items) {
    const files = await collectSkillFiles(item.unit, item.kind)
    let perSkill = 0
    for (const file of files) {
      const data = await readFile(file.abs)
      perSkill += data.length
      unpacked += data.length
      if (maxBytes !== undefined && unpacked > maxBytes) {
        throw new Error(
          `内容超过导入上限 ${maxBytes} 字节（已累计 ${unpacked}，最后一个是 ${item.name}/${file.rel}），导出的包会装不回去`,
        )
      }
      entries.push({ name: `${item.name}/${file.rel}`, data, mtime: file.mtime })
    }
    summary.push({ name: item.name, files: files.length, unpackedBytes: perSkill })
  }

  const archive = buildZipArchive(entries)
  await mkdir(dirname(dest), { recursive: true })
  await writeFile(dest, archive)
  return { files: entries.length, bytes: archive.length, unpacked, items: summary }
}
