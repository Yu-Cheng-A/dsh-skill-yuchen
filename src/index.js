import { join } from 'node:path'

import { catalogGroups, catalogOf } from './catalog.js'
import { purgeHistoryForPath } from './history.js'
import { createLimiter, dbOf } from './i18n.js'
import { listTrash } from './trash.js'
import { registerSkillRoutes } from './webapi.js'
import { resolveConfig } from './core.js'
import { createSkillI18n, createSkillList } from './tools/basic.js'
import { createSkillImport } from './tools/import-tool.js'
import { createSkillExport, createSkillCopy, createSkillMove } from './tools/transfer.js'
import { createSkillDelete, createSkillDisable, createSkillEnable, createSkillTrashList, createSkillTrashPurge } from './tools/trash-tools.js'
import { createSkillDoctor } from './tools/doctor-tool.js'
import { createSkillOptimize, createSkillOptimizeBatch, createSkillOptimizeHistory, createSkillOptimizeRestore } from './tools/optimize-tools.js'

export const name = 'dsh-skill-yuchen'

// workingDirectory 用于把"项目根"解析成绝对路径；skills 是官方技能注册表；
// llm 只被 skill_i18n 的「自动生成介绍」使用——名字（昵称）仍只由用户手填，其余路径不调模型。
export const inject = ['skills', 'tools', 'workingDirectory', 'llm']


/** @param {any} ctx @param {any} inputConfig */
export function apply(ctx, inputConfig) {
  const config = resolveConfig(inputConfig)
  const db = dbOf()

  // 优化历史按具体技能文件路径认：目录技能是 <dir>/SKILL.md，扁平技能就是那个 .md。
  // 删除/清空禁用站时用它清掉该技能留下的备份，不能按技能名猜（公共与工作区可能同名）。
  /** @param {string} origin @param {string} kind */
  const historyPathOf = (origin, kind) => (kind === 'dir' ? join(origin, 'SKILL.md') : origin)
  /** @param {string} origin @param {string} kind */
  const purgeHistoryForUnit = (origin, kind) => purgeHistoryForPath(db.dir, historyPathOf(origin, kind))

  // 工具定义统一放到 src/tools/ 下的工厂模块里，这里只做装配。
  const skillList = createSkillList({ ctx, db })
  const skillI18n = createSkillI18n({ ctx, db, config, limit: createLimiter(config.i18n.maxConcurrent) })

  const skillImport = createSkillImport({ ctx, db, config })

  const skillExport = createSkillExport({ ctx, config })
  const skillMove = createSkillMove({ ctx, db, historyPathOf })
  // 复制：让同一个技能同时出现在公共和多个工作区（移动会把它从原处拿走）。
  const skillCopy = createSkillCopy({ ctx, db })

  // 回收站式禁用 / 恢复 / 列表 / 清空 / 永久删除：见 src/tools/trash-tools.js。
  const skillDisable = createSkillDisable({ ctx, db })
  const skillEnable = createSkillEnable({ ctx, db })
  const skillTrashList = createSkillTrashList({ db })
  const skillTrashPurge = createSkillTrashPurge({ db, purgeHistoryForUnit })
  const skillDelete = createSkillDelete({ ctx, db, purgeHistoryForUnit })

  const skillDoctor = createSkillDoctor({ ctx, db, config })

  // 自动优化 / 批量优化 / 优化历史 / 还原：见 src/tools/optimize-tools.js。
  const skillOptimize = createSkillOptimize({ ctx, db })
  const skillOptimizeBatch = createSkillOptimizeBatch({ ctx, db })
  const skillOptimizeHistory = createSkillOptimizeHistory({ db })
  const skillOptimizeRestore = createSkillOptimizeRestore({ ctx, db })

  ctx.tools.register(skillList)
  ctx.tools.register(skillI18n)
  ctx.tools.register(skillImport)
  ctx.tools.register(skillExport)
  ctx.tools.register(skillMove)
  ctx.tools.register(skillCopy)
  ctx.tools.register(skillDisable)
  ctx.tools.register(skillEnable)
  ctx.tools.register(skillTrashList)
  ctx.tools.register(skillTrashPurge)
  ctx.tools.register(skillDelete)
  ctx.tools.register(skillDoctor)
  ctx.tools.register(skillOptimize)
  ctx.tools.register(skillOptimizeBatch)
  ctx.tools.register(skillOptimizeHistory)
  ctx.tools.register(skillOptimizeRestore)

  // 面板路由要按名字调工具：把已经建好的这些收成一张表。
  // 面板只做"另一个入口"，校验/回滚/锁全在工具里，不在这里重写一遍。
  const toolByName = new Map(
    [skillList, skillI18n, skillImport, skillExport, skillMove, skillCopy, skillDisable, skillEnable, skillTrashList, skillTrashPurge, skillDelete, skillDoctor, skillOptimize, skillOptimizeBatch, skillOptimizeHistory, skillOptimizeRestore].map(
      (tool) => [tool.name, tool],
    ),
  )
  /** @param {string} name @param {any} args @param {{ cwd?: string, signal?: any }} [options] */
  const runTool = async (name, args, options = {}) => {
    const tool = toolByName.get(name)
    if (tool === undefined) throw new Error(`没有这个工具：${name}`)
    return tool.execute(args, { agent: undefined, cwd: options.cwd, signal: options.signal })
  }

  // 面板路由是可选能力：宿主没有 webServer（例如纯 CLI profile）就静默跳过，工具照常可用。
  // clientModules 同理——cordis 对没 inject 的服务是**抛错**而不是返回 undefined，
  // 所以只能用 ctx.inject 拿，拿到之后在请求时读。
  /** @type {any} */
  let clientModules
  /** @type {any} */
  let workspaceRegistry
  try {
    ctx.inject(['clientModules'], (/** @type {any} */ scoped) => {
      clientModules = scoped.clientModules
    })
  } catch {
    clientModules = undefined
  }
  try {
    ctx.inject(['workspaceRegistry'], (/** @type {any} */ scoped) => {
      workspaceRegistry = scoped.workspaceRegistry
    })
  } catch {
    workspaceRegistry = undefined
  }

  try {
    ctx.inject(['webServer'], (/** @type {any} */ scoped) => {
      const listWorkspaceEntries = async () => {
        if (workspaceRegistry === undefined || typeof workspaceRegistry.list !== 'function') return []
        return workspaceRegistry.list().map((/** @type {any} */ workspace) => ({
          id: workspace.id,
          title: workspace.title,
          path: workspace.path,
        }))
      }
      scoped.effect(
        () =>
          registerSkillRoutes(scoped, {
            runTool,
            catalog: (cwd) => catalogOf({ cwd }),
            // 面板现在按工作区分组展示技能：公共一组，每个工作区各一组。
            catalogGroups: async () => {
              const workspaces = await listWorkspaceEntries()
              return catalogGroups(workspaces)
            },
            trashCount: async () => (await listTrash(db)).length,
            // DSH 自己的工作区（左侧那些），面板的「装到哪个工作区」就是从这里选。
            // list() 是同步投影，不读持久化，代价可以忽略。
            listWorkspaces: listWorkspaceEntries,
            // 面板能不能出现，取决于宿主有没有把 lib/client.js 发布进启动图。
            // 这一步用 clientPath() 直接问，省得再靠"界面上看不见"猜。
            clientStatus: () => {
              if (clientModules === undefined) {
                return { available: false, reason: 'clientModules 未注入（可能没有 Web 端）' }
              }
              const path = clientModules.clientPath('dsh-skill-yuchen')
              return { available: true, published: path !== undefined, path: path ?? null }
            },
          }),
        'skill-library panel routes',
      )
    })
  } catch (error) {
    ctx.logger?.warn?.(`[dsh-skill-yuchen] 面板路由未挂载：${error instanceof Error ? error.message : String(error)}`)
  }
}
