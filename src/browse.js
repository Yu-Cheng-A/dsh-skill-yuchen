/**
 * 面板「浏览文件」用的目录读取。
 *
 * 为什么不直接用 <input type="file">：Electron 的渲染进程拿到的是 File 对象，
 * 绝对路径要靠 File.path / webUtils.getPathForFile，不同版本行为不一致且未必暴露；
 * 而 skill_import 收的是磁盘路径，而且还要能选「目录」（导入支持整棵目录）。
 * 所以在宿主侧只读 fs，把目录列表通过 HTTP 给面板，由用户逐级点选。
 *
 * 安全边界：只列名字与类型，绝不读文件内容；跳过隐藏项和软链（与 import.js 一致）；
 * 路径由面板显式给出，和 /state、/export 一样受同源校验保护。
 */
import { existsSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

/** 能作为导入来源的文件后缀：目录、zip、单个 .md。 */
const IMPORTABLE = /\.(?:zip|md)$/iu

/**
 * 快捷位置，省得从主目录一层层点。
 * @param {{ home?: string }} [options]
 * @returns {Array<{ label: string, path: string }>}
 */
export function shortcutsOf(options = {}) {
  const home = options.home ?? homedir()
  const out = [{ label: '主目录', path: home }]
  for (const [label, folder] of [
    ['下载', 'Downloads'],
    ['桌面', 'Desktop'],
    ['文档', 'Documents'],
  ]) {
    const path = join(home, folder)
    if (existsSync(path)) out.push({ label, path })
  }
  if (process.platform === 'win32') {
    // 盘符根：从 C 开始，A:/B: 是软驱，通常不存在
    for (let code = 67; code <= 90; code += 1) {
      const letter = String.fromCharCode(code)
      const root = `${letter}:\\`
      try {
        if (existsSync(root)) out.push({ label: `${letter}:`, path: root })
      } catch {
        // 某些盘符 probing 会抛（无权限、光驱空），跳过即可
      }
    }
  } else {
    out.push({ label: '根目录', path: '/' })
  }
  return out
}

/**
 * 列出一个目录，返回可渲染的条目。
 * 传进来的是文件时，回退到它所在目录并把它标成 selected——这样从已填的路径
 * 再点「浏览」能直接定位、高亮，而不是报「不是目录」。
 *
 * @param {string} inputPath 绝对路径；空串/缺省从主目录开始
 * @param {{ home?: string }} [options]
 * @returns {Promise<{ ok: true, path: string, parent: string|null, selected: string|null, entries: Array<{ name: string, path: string, kind: string, selectable: boolean }>, shortcuts: Array<{ label: string, path: string }> }>}
 */
export async function browseDirectory(inputPath, options = {}) {
  const home = options.home ?? homedir()
  const raw = typeof inputPath === 'string' && inputPath.trim() !== '' ? inputPath.trim() : home
  let dir = resolve(raw)
  let selected = /** @type {string|null} */ (null)

  let info
  try {
    info = await lstat(dir)
  } catch {
    throw new Error(`打不开这个路径：${dir}`)
  }
  if (info.isFile()) {
    selected = dir
    dir = dirname(dir)
    try {
      info = await lstat(dir)
    } catch {
      throw new Error(`打不开这个路径：${dir}`)
    }
  }
  if (info.isSymbolicLink()) throw new Error(`不跟随软链：${dir}`)
  if (!info.isDirectory()) throw new Error(`不是目录：${dir}`)

  let names
  try {
    names = await readdir(dir)
  } catch {
    throw new Error(`读不到目录内容：${dir}`)
  }

  /** @type {Array<{ name: string, path: string, kind: string, selectable: boolean }>} */
  const entries = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    const path = join(dir, name)
    try {
      const item = await lstat(path)
      if (item.isSymbolicLink()) continue
      const kind = item.isDirectory() ? 'dir' : 'file'
      entries.push({ name, path, kind, selectable: kind === 'dir' || IMPORTABLE.test(name) })
    } catch {
      // 单个条目读不到（权限、正在被占用）就跳过，不让整页失败
    }
  }
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
    return a.name.localeCompare(b.name)
  })

  const parent = dirname(dir)
  return {
    ok: true,
    path: dir,
    parent: parent === dir ? null : parent,
    selected,
    entries,
    shortcuts: shortcutsOf({ home }),
  }
}
