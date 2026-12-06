// 测试辅助：在内存里拼一个最小 zip（支持 stored 与 deflate），不引入任何依赖。
import { symlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { deflateRawSync } from 'node:zlib'

/** 建目录链接时 Windows 上"没权限"的那几种错误码。 */
const WINDOWS_LINK_ERRORS = new Set(['EPERM', 'EACCES', 'UNKNOWN', 'ENOSYS'])

/**
 * 建一个目录链接，尽量成功：
 * - POSIX：普通符号链接；
 * - Windows：非管理员建不了真 symlink（EPERM），但 junction 不需要任何权限，
 *   而且 `lstat().isSymbolicLink()` 与 `dirent.isSymbolicLink()` 同样为 true，
 *   所以被测的"拒绝软链"逻辑不用为测试改一行。
 * 两样都失败才抛错，由调用方决定 skip 还是失败。
 */
export async function makeDirLink(target, link) {
  const abs = resolve(String(target))
  try {
    await symlink(abs, link, 'dir')
    return 'symlink'
  } catch (error) {
    if (process.platform !== 'win32' || !WINDOWS_LINK_ERRORS.has(error.code)) throw error
    await symlink(abs, link, 'junction')
    return 'junction'
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * entries: [{ name, data: string|Buffer, method?: 0|8, encrypted?: boolean, absolute?: boolean, declaredSize?: number }]
 * declaredSize 用于伪造中央目录里的"解压后大小"（测 zip 炸弹的兜底路径）。
 */
export function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0

  for (const entry of entries) {
    const name = Buffer.from(entry.absolute ? 'C:/abs.txt' : entry.name, 'utf8')
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
    const method = entry.method ?? 0
    const payload = method === 8 ? deflateRawSync(raw) : raw
    const crc = crc32(raw)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(entry.encrypted ? 1 : 0, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(0, 10)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, payload)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(entry.encrypted ? 1 : 0, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(0, 12)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(entry.declaredSize ?? raw.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)

    offset += local.length + name.length + payload.length
  }

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...locals, ...centrals, end])
}

export const SKILL_TEXT = [
  '---',
  'name: demo-skill',
  'description: 用于测试的技能。',
  '---',
  '',
  '# demo',
  '',
].join('\n')