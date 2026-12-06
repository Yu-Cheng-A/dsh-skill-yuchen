#!/usr/bin/env node
/**
 * 轻量自检：没有引入 eslint / tsc 的依赖，只做两件最实用的事——
 * 1) 每个 JS 文件能被 Node 解析（语法错误最容易在复制粘贴时混进来）；
 * 2) package.json 能被 JSON.parse（改清单时被 PowerShell 写成 ANSI 曾经把插件搞成 unaddressable）。
 *
 * 跑法：npm run check
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = join(import.meta.dirname, '..')
const files = []
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'lib' || name === '.git') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full)
    else if (/\.(?:js|mjs)$/u.test(name)) files.push(full)
  }
}
walk(root)

let failed = 0
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) {
    failed += 1
    console.error(`✖ ${relative(root, file)}`)
    console.error(result.stderr.trim())
  }
}

try {
  JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
} catch (error) {
  failed += 1
  console.error('✖ package.json 不是合法 JSON：')
  console.error(error.message)
}

/**
 * lib/ 是 build 产物：它在 .gitignore 里（不进仓库），却是 package.json 的 main 与
 * files 的必需品。改了 src 忘了 build，本地装上去的是旧代码；lib 干脆没生成时，
 * 装上去的包"不可寻址"。这里逐字节比一遍——测试跑的是 src/，看不见这个问题。
 */
function collect(dir, base = dir, out = new Map()) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) collect(full, base, out)
    else out.set(relative(base, full), full)
  }
  return out
}

const srcDir = join(root, 'src')
const libDir = join(root, 'lib')
if (!existsSync(libDir)) {
  failed += 1
  console.error('✖ lib/ 不存在——先跑 npm run build（package.json 的 main 指向 lib/index.js）')
} else {
  const src = collect(srcDir)
  const lib = collect(libDir)
  for (const [rel, file] of src) {
    const built = lib.get(rel)
    if (built === undefined) {
      failed += 1
      console.error(`✖ lib/${rel} 不存在——先跑 npm run build`)
      continue
    }
    if (!readFileSync(file).equals(readFileSync(built))) {
      failed += 1
      console.error(`✖ lib/${rel} 与 src/${rel} 不一致——先跑 npm run build`)
    }
  }
  for (const rel of lib.keys()) {
    if (!src.has(rel)) {
      failed += 1
      console.error(`✖ lib/${rel} 在 src/ 里已不存在——先跑 npm run build`)
    }
  }
}

if (failed === 0) console.log(`✓ ${files.length} 个 JS 文件语法正常，package.json 可解析，lib/ 与 src/ 一致`)
process.exit(failed === 0 ? 0 : 1)