// 构建：把 src/ 原样拷到 lib/。纯 JS，不需要 tsc。
// 以后引入 TS 或打包器时，只换这个脚本，package.json 的 main 不必动。
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const srcDir = join(root, 'src')
const libDir = join(root, 'lib')

rmSync(libDir, { recursive: true, force: true })
mkdirSync(libDir, { recursive: true })
cpSync(srcDir, libDir, { recursive: true })
console.log(`built ${libDir}`)