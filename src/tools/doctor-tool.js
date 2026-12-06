import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'

import { defineTool } from '@deepseek-ai/dsh-tools'

import { exists, lookup, normalizePath, nullableString } from '../core.js'
import { diagnoseMeta, diagnoseRoots } from '../doctor.js'
import { editableRoots, projectRootOf } from '../trash.js'

/** @param {{ ctx: any, db: any, config: any }} deps */
export function createSkillDoctor({ ctx, db, config }) {
  return defineTool({
    name: 'skill_doctor',
    description:
      '检测技能目录：自己重扫磁盘，报告官方"警告后静默跳过"的那些问题（缺 SKILL.md、frontmatter 非法、驼峰键、name 非 kebab-case、description 为空/太短/没有触发场景、正文过大、嵌套太深、软链、同名遮蔽），并对照注册表报告"磁盘上有但官方没认出"与"注册表有但文件没了"。注册表对照需要会话上下文：面板的 HTTP 调用没有 agent，只查磁盘、不比对注册表。只读，不修文件。',
    parameters: {
      roots: {
        type: 'string',
        description: '可选：要扫的根目录绝对路径，多个用分号分隔；不传则用四个默认可编辑根（用户与项目的 .dsh/.agents 技能根）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          errors: { type: 'number', description: 'error 条数' },
          warnings: { type: 'number', description: 'warn 条数' },
          infos: { type: 'number', description: 'info 条数' },
          registryChecked: { type: 'boolean', description: '是否对照了官方注册表；无会话上下文（面板 HTTP）或指定自定义根时为 false' },
          scanned: { type: 'array', items: { type: 'string' }, description: '实际扫过的根' },
          issues: {
            type: 'array',
            description: '问题清单',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                severity: { type: 'string', description: 'error / warn / info' },
                code: { type: 'string', description: '问题代码，如 legacy-key' },
                name: { type: 'string', description: '技能名' },
                path: { type: 'string', description: '具体文件或目录' },
                message: { type: 'string', description: '人话原因' },
              },
            },
          },
          duplicates: {
            type: 'array',
            description: '同名技能',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string' },
                paths: { type: 'array', items: { type: 'string' } },
                effective: nullableString('注册表实际暴露的那一条；没有则为 null'),
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const note = value.registryChecked === false ? '本次未对照官方注册表（自定义根，或没有会话上下文）。' : ''
        if (value.issues.length === 0) {
          return [{ type: 'text', text: `检测通过：${value.scanned.length} 个根、没有问题。${note === '' ? '' : `\n${note}`}` }]
        }
        const lines = []
        for (const severity of ['error', 'warn', 'info']) {
          const group = value.issues.filter((/** @type {any} */ row) => row.severity === severity)
          if (group.length === 0) continue
          lines.push(`${severity.toUpperCase()}（${group.length}）`)
          for (const row of group) {
            lines.push(`- [${row.code}] ${row.name} — ${row.message}`)
            lines.push(`  路径：${row.path}`)
          }
        }
        for (const dup of value.duplicates) {
          lines.push(`同名：${dup.name}`)
          for (const path of dup.paths) lines.push(`  - ${path}`)
          lines.push(`  生效：${dup.effective ?? (value.registryChecked === false ? '（未对照注册表）' : '（注册表里没有，可能全被丢弃）')}`)
        }
        const head = `检测：${value.errors} 个 error、${value.warnings} 个 warn、${value.infos} 个 info；扫了 ${value.scanned.length} 个根。`
        return [{ type: 'text', text: `${head}${note === '' ? '' : `\n${note}`}\n\n${lines.join('\n')}` }]
      },
    },
    async execute(args, exec) {
      const where = await lookup(ctx, exec)
      const customRoots =
        typeof args.roots === 'string'
          ? args.roots
              .split(';')
              .map((/** @type {string} */ root) => root.trim())
              .filter((/** @type {string} */ root) => root !== '')
          : []
      const custom = customRoots.length > 0
      const roots = custom ? customRoots.map((/** @type {string} */ root) => resolve(root)) : editableRoots(where)
      const { issues, duplicates, scanned, candidates } = await diagnoseRoots(roots, config.limits)

      // 对照注册表只在扫默认根、且有会话上下文时做：
      // 面板的 HTTP 调用没有 agent scope，`ctx.skills.list()` 只会读全局层，
      // 用户根/项目根的技能一条都看不到；硬比会把每条磁盘技能都误报成 not-discovered。
      const registryChecked = !custom && where.scope !== undefined
      if (registryChecked && scanned.length > 0) {
        const registry = await ctx.skills.list(where)
        const byPath = new Map()
        for (const skill of registry) {
          if (typeof skill.path === 'string') byPath.set(normalizePath(skill.path), skill)
        }
        /** @param {string} path */
        const inRoots = (path) => scanned.some((root) => normalizePath(path).startsWith(normalizePath(`${root}${sep}`)))

        for (const skill of registry) {
          if (typeof skill.path !== 'string' || !inRoots(skill.path)) continue
          if (!(await exists(skill.path))) {
            issues.push({
              severity: 'error',
              code: 'missing-on-disk',
              name: skill.name,
              path: skill.path,
              message: '注册表里还有它，但文件已经不在了（可能是手工删了文件、还没等 watcher 重扫）',
            })
          }
        }

        const effectiveByName = new Map()
        for (const skill of registry) {
          if (typeof skill.path !== 'string' || !inRoots(skill.path)) continue
          if (!effectiveByName.has(skill.name)) effectiveByName.set(skill.name, skill.path)
        }

        for (const dup of duplicates) {
          dup.effective = effectiveByName.get(dup.name) ?? null
        }

        const warned = new Set()
        for (const candidate of candidates) {
          if (byPath.has(normalizePath(candidate.path))) continue
          const effective = effectiveByName.get(candidate.name)
          if (effective !== undefined) {
            // 同名被另一条遮蔽：不是"没认出"，而是"认出了别的"
            issues.push({
              severity: 'warn',
              code: 'shadowed',
              name: candidate.name,
              path: candidate.path,
              message: `同名技能被遮蔽；官方实际暴露的是 ${effective}`,
            })
            continue
          }
          if (warned.has(candidate.name)) continue
          warned.add(candidate.name)
          issues.push({
            severity: 'error',
            code: 'not-discovered',
            name: candidate.name,
            path: candidate.path,
            message: '磁盘上有，但注册表没认出；常见原因是 frontmatter 有非法键、name 非 kebab-case、description 缺失',
          })
        }
      }

      // 插件自己的元数据（sidecar / 禁用站索引 / 残留锁）：只有扫默认根时才有意义
      if (!custom) {
        const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
        const agentsHome = process.env.DSH_AGENTS_HOME || join(homedir(), '.agents')
        const metaRoots = [
          { scope: 'public', paths: [join(dshHome, 'skills'), join(agentsHome, 'skills')] },
        ]
        if (where.cwd !== undefined) {
          // where.cwd 可能是仓库子目录；元数据核对要和官方 provider 一样按项目根拼。
          const projectRoot = projectRootOf(where.cwd)
          metaRoots.push({
            scope: 'toolbox',
            paths: [join(projectRoot, '.dsh', 'skills'), join(projectRoot, '.agents', 'skills')],
          })
        }
        const meta = await diagnoseMeta({ db, roots: metaRoots, lock: { staleMs: 60_000 } })
        issues.push(...meta.issues)
      }

      /** @type {Record<string, number>} */
      const order = { error: 0, warn: 1, info: 2 }
      issues.sort((/** @type {any} */ left, /** @type {any} */ right) => order[left.severity] - order[right.severity])
      return {
        errors: issues.filter((row) => row.severity === 'error').length,
        warnings: issues.filter((row) => row.severity === 'warn').length,
        infos: issues.filter((row) => row.severity === 'info').length,
        registryChecked,
        scanned,
        issues,
        duplicates,
      }
    },
    presentCall(args) {
      return { card: 'generic', title: '检测技能', kind: 'read', rawInput: args }
    },
    isConcurrencySafe: true,
    timeoutMs: 30_000,
  })
}
