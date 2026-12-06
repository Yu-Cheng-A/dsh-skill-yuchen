import { basename, dirname, join, resolve } from 'node:path'
import { stat } from 'node:fs/promises'

import { defineTool } from '@deepseek-ai/dsh-tools'

import { exists, lookup, resolveSkill, waitForSkill } from '../core.js'
import { bundleFileName, exportSkillsToZip, resolveExportPath } from '../export.js'
import { findExisting, skillsRootOf } from '../import.js'
import { moveRun, readSidecar, removeSidecar, scopeOf, writeSidecar } from '../i18n.js'
import { retargetHistoryForPath } from '../history.js'
import { assertEditable, copyPath, editableRoots, movePath, projectRootOf, unitOf, withLock } from '../trash.js'

/** @param {{ ctx: any, config: any }} deps */
export function createSkillExport({ ctx, config }) {
  return defineTool({
    name: 'skill_export',
    description:
      '把一个或几个技能打包成 zip，方便备份或发给别人（skill_import 的逆操作）。单个用 name，多个用 names: "a,b"（二选一，必须给一个）。默认写到 <项目根>/.dsh/exports/：单个是 <name>.zip，多个是 skills-<数量>-<时间>.zip；也可以指定 dest（.zip 路径，或一个已存在的目录）。包内结构是 <name>/SKILL.md + 其余文件，对方 skill_import 就能装回去。只读技能、不删除任何文件；技能里含软链时拒绝导出（导入端也会拒绝，免得做出一个自己都装不回去的包）。目标已存在时必须显式传 overwrite: true。',
    parameters: {
      name: { type: 'string', description: '技能名（frontmatter 里的 name）；与 names 必须且只能给一个' },
      names: { type: 'string', description: '批量导出：逗号分隔的技能名，如 "pdf,docx"；与 name 必须且只能给一个' },
      dest: {
        type: 'string',
        description: '可选：输出 .zip 的路径，或一个已存在的目录（自动拼默认文件名）；不传则写 <项目根>/.dsh/exports/',
      },
      overwrite: { type: 'boolean', description: '目标 zip 已存在时是否覆盖；默认 false，直接报错' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          exported: { type: 'boolean', description: '是否已写出 zip' },
          count: { type: 'number', description: '导出的技能数' },
          path: { type: 'string', description: 'zip 的绝对路径' },
          files: { type: 'number', description: '打包的源文件总数' },
          bytes: { type: 'number', description: 'zip 文件大小' },
          unpackedBytes: { type: 'number', description: '解压后总字节数' },
          items: {
            type: 'array',
            description: '每个技能打包了什么',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', description: '技能名' },
                files: { type: 'number', description: '文件数' },
                unpackedBytes: { type: 'number', description: '解压后字节数' },
              },
            },
          },
          note: { type: 'string', description: '说明与重新导入的方式' },
        },
      },
      render: (_args, value) => {
        const lines = [
          value.count === 1
            ? `已导出 ${value.items[0].name} → ${value.path}`
            : `已导出 ${value.count} 个技能 → ${value.path}`,
          `共 ${value.files} 个文件，zip ${value.bytes} 字节（解压后 ${value.unpackedBytes} 字节）`,
        ]
        if (value.count > 1) {
          for (const item of value.items) lines.push(`- ${item.name}：${item.files} 个文件`)
        }
        lines.push(value.note)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const where = await lookup(ctx, exec)
      const single = typeof args.name === 'string' && args.name.trim() !== '' ? args.name.trim() : undefined
      const multi = String(args.names ?? '')
        .split(/[,;，；]/u)
        .map((item) => item.trim())
        .filter((item) => item !== '')
      if ((single === undefined) === (multi.length === 0)) {
        throw new Error('name 与 names 必须且只能给一个：单个导出用 name，批量导出用 names: "a,b"')
      }
      // 同一批里重复点名只导一次
      const wanted = single === undefined ? [...new Set(multi)] : [single]

      const skills = []
      const missing = []
      for (const item of wanted) {
        const skill = await resolveSkill(ctx, where, item)
        if (skill === undefined) {
          missing.push(item)
          continue
        }
        if (typeof skill.path !== 'string') {
          throw new Error(`"${skill.name}" 没有磁盘路径（来源 ${skill.source}），不是文件系统技能，无法导出`)
        }
        skills.push(skill)
      }
      if (missing.length > 0) {
        throw new Error(`找不到这些技能：${missing.join('、')}。用 skill_list 看当前可见的名字（批量导出一个都不能少）`)
      }

      const exportCwd = where.cwd === undefined ? undefined : projectRootOf(where.cwd)
      const dest = await resolveExportPath(
        args.dest,
        bundleFileName(skills.map((skill) => skill.name)),
        exportCwd,
      )
      if (args.overwrite !== true && (await exists(dest))) {
        throw new Error(`目标已存在：${dest}。要覆盖就传 overwrite: true，或者换一个 dest`)
      }
      const result = await exportSkillsToZip({
        items: skills.map((skill) => {
          const { unit, kind } = unitOf(skill.path)
          return { name: skill.name, unit, kind }
        }),
        dest,
        maxBytes: config.limits.maxBundleBytes,
      })
      return {
        exported: true,
        count: result.items.length,
        path: dest,
        files: result.files,
        bytes: result.bytes,
        unpackedBytes: result.unpacked,
        items: result.items,
        note:
          result.items.length === 1
            ? `重新导入：skill_import({ source: "${dest}", scope: "public" })。包里是 ${result.items[0].name}/ 目录。`
            : `重新导入：skill_import({ source: "${dest}", scope: "public" }) 会先返回 ${result.items.length} 个候选，再用 names 点名导入。`,
      }
    },
    presentCall(args) {
      return { card: 'generic', title: args.names === undefined ? '导出技能' : '批量导出技能', kind: 'write', rawInput: args }
    },
    timeoutMs: 60_000,
  })
}

/** @param {{ ctx: any, db: any, historyPathOf: (origin: string, kind: string) => string }} deps */
export function createSkillMove({ ctx, db, historyPathOf }) {
  return defineTool({
    name: 'skill_move',
    description:
      '把一个技能在 public（$DSH_HOME/skills，所有会话可见）与 toolbox（<项目根>/.dsh/skills，只有该项目的会话可见）之间搬。只移动、不复制、不删除；目标已有同名技能时拒绝；昵称（sidecar）会跟着换作用域键。注意是全局改动：搬进 toolbox 之后，其它项目的会话就看不到它了。',
    parameters: {
      name: { type: 'string', required: true, description: '技能名（frontmatter 里的 name）' },
      scope: { type: 'string', required: true, description: '目标作用域：public（所有会话）或 toolbox（跟随当前项目）' },
      path: {
        type: 'string',
        description: '可选：技能文件绝对路径。同名技能同时存在于公共与多个工作区时用它精确指定（面板会带）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          moved: { type: 'boolean', description: '是否已搬过去' },
          name: { type: 'string', description: '技能名' },
          fromScope: { type: 'string', description: '原作用域：public / toolbox' },
          toScope: { type: 'string', description: '新作用域：public / toolbox' },
          fromPath: { type: 'string', description: '原路径' },
          toPath: { type: 'string', description: '新路径' },
          sidecar: { type: 'string', description: 'moved / none：昵称是否跟着迁移' },
          note: { type: 'string', description: '这次改动影响谁' },
        },
      },
      render: (_args, value) => {
        /** @param {string} scope */
        const label = (scope) => (scope === 'public' ? '公共' : '工作区')
        return [
          {
            type: 'text',
            text: [
              `已把 ${value.name} 从${label(value.fromScope)}搬到${label(value.toScope)}：`,
              `  ${value.fromPath}`,
              `→ ${value.toPath}`,
              value.sidecar === 'moved' ? '昵称已跟着迁移。' : '它还没有昵称。',
              value.note,
            ].join('\n'),
          },
        ]
      },
    },
    async execute(args, exec) {
      const where = await lookup(ctx, exec)
      const target = args.scope
      if (target !== 'public' && target !== 'toolbox') {
        throw new Error(`scope 只能是 public 或 toolbox，收到 "${String(target)}"`)
      }
      const skill = await resolveSkill(ctx, where, args.name, args.path)
      if (skill === undefined) {
        throw new Error(`skill "${args.name}" is unknown or no longer available`)
      }
      if (typeof skill.path !== 'string') {
        throw new Error(`"${skill.name}" 没有磁盘路径（来源 ${skill.source}），不是文件系统技能，无法搬迁`)
      }
      const { unit, kind } = unitOf(skill.path)
      assertEditable(unit, editableRoots(where))

      const fromScope = scopeOf(skill.source)
      if (fromScope === 'session') {
        throw new Error(`"${skill.name}" 是对话内注册的临时技能，没有可搬迁的目录`)
      }
      if (fromScope === target) {
        throw new Error(`"${skill.name}" 已经在${target === 'public' ? '公共' : '工作区'}里了，不用再搬`)
      }

      const targetRoot = skillsRootOf(target, where.cwd)
      const targetPath = join(targetRoot, kind === 'file' ? basename(unit) : skill.name)
      // 用 findExisting 而不是 exists：目录包与扁平 .md 都算同名，否则会搬出两个 alpha
      const existing = await findExisting(targetRoot, skill.name)
      if (existing !== undefined) {
        throw new Error(`目标位置已有同名技能：${existing}。先把它禁用或搬走，这里不覆盖`)
      }

      await withLock(db, () => movePath(unit, targetPath))
      const seen = await waitForSkill(ctx, where, skill.name, 3_000)
      if (!seen) {
        await withLock(db, () => movePath(targetPath, unit)).catch(() => {})
        throw new Error('目录已搬过去，但官方注册表没有在新位置认出它（可能 projectRoot 与官方不一致）。已搬回原处，未留下改动')
      }

      // 优化历史里的 manifest.path 也要跟着搬，否则之后按新路径删除清不到旧备份，
      // 从历史还原也会去写已经不存在的旧路径。
      /** @type {{ updated: number, failed: string[] }} */
      let historyRetarget = { updated: 0, failed: [] }
      try {
        historyRetarget = await retargetHistoryForPath(
          db.dir,
          historyPathOf(unit, kind),
          historyPathOf(targetPath, kind),
        )
      } catch (error) {
        historyRetarget = {
          updated: 0,
          failed: [error instanceof Error ? error.message : String(error)],
        }
      }
      const historyNote = historyRetarget.failed.length > 0
        ? `优化历史有 ${historyRetarget.failed.length} 个清单没改到新路径（${historyRetarget.failed.join('；')}），需要手动处理。`
        : historyRetarget.updated > 0
          ? '优化历史里的原路径也已改到新位置。'
          : ''

      // sidecar 的键里带作用域（public:foo / toolbox:foo）：不换键的话，搬完昵称就像丢了
      let sidecar = 'none'
      const fromId = `${fromScope}:${skill.name}`
      const toId = `${target}:${skill.name}`
      await withLock(db, async () => {
        const entries = await readSidecar(db)
        const entry = entries.get(fromId)
        if (entry === undefined) return
        await writeSidecar(db, {
          ...entry,
          id: toId,
          source: { type: 'skill', name: skill.name, from: target === 'public' ? 'user-dsh' : 'project-dsh' },
          updatedAt: new Date().toISOString(),
        })
        await removeSidecar(db, fromId)
        sidecar = 'moved'
      }).catch(() => {})

      // 观测文件也按作用域键走；否则旧键可能被之后导入的同名技能继承。
      await moveRun(db, fromId, toId).catch(() => {})

      return {
        moved: true,
        name: skill.name,
        fromScope,
        toScope: target,
        fromPath: unit,
        toPath: targetPath,
        sidecar,
        note:
          target === 'toolbox'
            ? `现在只有项目根 ${projectRootOf(where.cwd)} 下的会话能看见它。${historyNote}`
            : `现在所有会话都能看见它。${historyNote}`,
      }
    },
    presentCall(args) {
      return { card: 'generic', title: '迁移技能作用域', kind: 'write', rawInput: args }
    },
    timeoutMs: 60_000,
  })
}

/**
 * 复制：同一个技能可以同时放在公共和多个工作区，各留一份、互不影响。
 * 移动会改变"哪些会话能看到它"，复制不会——这就是"一个技能在多个项目里都能用"的做法。
 * 目标已有同名技能时只跳过那一项，不覆盖。
 * @param {{ ctx: any, db: any }} deps
 */
export function createSkillCopy({ ctx, db }) {
  return defineTool({
    name: 'skill_copy',
    description:
      '把一个技能复制到多个位置：public（$DSH_HOME/skills，所有会话可见）和/或若干工作区（<项目根>/.dsh/skills，只有该项目的会话可见）。每处各留一份、互不影响，原位置保留；适合让同一个技能在多个项目里都能用。目标已有同名技能时那一项跳过并报错，不覆盖。targets 每项是 "public" 或项目根的绝对路径，一次最多 20 个。',
    parameters: {
      name: { type: 'string', required: true, description: '技能名（frontmatter 里的 name）' },
      targets: {
        type: 'array',
        required: true,
        items: { type: 'string', description: 'public，或目标项目根的绝对路径' },
        description: '复制到哪些位置，至少 1 个、最多 20 个',
      },
      path: {
        type: 'string',
        description: '可选：源技能文件绝对路径。同名技能同时存在于公共与多个工作区时用它精确指定（面板会带）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          copied: { type: 'number', description: '成功复制的份数' },
          name: { type: 'string', description: '技能名' },
          items: {
            type: 'array',
            description: '每个目标的结果',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                target: { type: 'string', description: 'public 或项目根' },
                scope: { type: 'string', description: 'public / toolbox' },
                path: { type: 'string', description: '复制到的新路径（失败为空串）' },
                ok: { type: 'boolean', description: '这一项是否成功' },
                error: { type: 'string', description: '失败原因（成功为空串）' },
              },
            },
          },
          sidecar: { type: 'string', description: 'copied / none：昵称是否复制到新作用域' },
          note: { type: 'string', description: '这次复制影响谁' },
        },
      },
      render: (_args, value) => {
        const lines = [`已复制 ${value.name}，成功 ${value.copied} 处：`]
        for (const item of value.items) {
          const where = item.target === 'public' ? '公共' : item.target
          lines.push(item.ok ? `- ✓ ${where} → ${item.path}` : `- ✗ ${where}：${item.error}`)
        }
        if (value.sidecar === 'copied') lines.push('昵称与中文介绍也复制到了新作用域。')
        lines.push(value.note)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const where = await lookup(ctx, exec)
      const raw = Array.isArray(args.targets)
        ? args.targets.filter((/** @type {any} */ item) => typeof item === 'string' && item.trim() !== '')
        : []
      const wanted = [...new Set(raw.map((/** @type {string} */ item) => item.trim()))]
      if (wanted.length === 0) throw new Error('targets 至少要给一个：public 或项目根的绝对路径')
      if (wanted.length > 20) throw new Error('一次最多复制到 20 个位置')

      const skill = await resolveSkill(ctx, where, args.name, args.path)
      if (skill === undefined) {
        throw new Error(`skill "${args.name}" is unknown or no longer available`)
      }
      if (typeof skill.path !== 'string') {
        throw new Error(`"${skill.name}" 没有磁盘路径（来源 ${skill.source}），不是文件系统技能，无法复制`)
      }
      const { unit, kind } = unitOf(skill.path)
      assertEditable(unit, editableRoots(where))
      const fromScope = scopeOf(skill.source)
      if (fromScope === 'session') {
        throw new Error(`"${skill.name}" 是对话内注册的临时技能，没有可复制的目录`)
      }
      const fromRoot = resolve(dirname(unit))

      /** @type {Array<{ target: string, scope: string, path: string, ok: boolean, error: string }>} */
      const items = []
      for (const target of wanted) {
        const isPublic = target === 'public'
        const scope = isPublic ? 'public' : 'toolbox'
        try {
          if (isPublic) {
            if (fromScope === 'public') throw new Error('它已经在公共里了')
          } else {
            const info = await stat(target).catch(() => undefined)
            if (info === undefined || !info.isDirectory()) throw new Error(`项目目录不存在：${target}`)
          }
          const root = skillsRootOf(scope, isPublic ? where.cwd : target)
          if (resolve(root) === fromRoot) throw new Error('它已经在这个位置了')
          // 目录包与扁平 .md 都算同名冲突，否则会复制出两个 alpha
          const existing = await findExisting(root, skill.name)
          if (existing !== undefined) throw new Error(`目标已有同名技能：${existing}`)
          const dest = join(root, kind === 'file' ? basename(unit) : skill.name)
          await withLock(db, () => copyPath(unit, dest))
          if ((await findExisting(root, skill.name)) === undefined) {
            throw new Error('复制完成但目标位置没找到文件')
          }
          items.push({ target: isPublic ? 'public' : target, scope, path: dest, ok: true, error: '' })
        } catch (error) {
          items.push({
            target,
            scope,
            path: '',
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }

      const copied = items.filter((item) => item.ok)
      if (copied.length === 0) {
        throw new Error(
          `一个都没复制成功：${items.map((item) => `${item.target}（${item.error}）`).join('；')}`,
        )
      }

      // sidecar 的键是「作用域:名字」，同作用域的多个工作区共用一份；
      // 跨作用域复制时补一份，昵称才不会在新位置丢失。
      let sidecar = 'none'
      const scopes = [...new Set(copied.map((item) => item.scope))].filter((scope) => scope !== fromScope)
      if (scopes.length > 0) {
        await withLock(db, async () => {
          const entries = await readSidecar(db)
          const entry = entries.get(`${fromScope}:${skill.name}`)
          if (entry === undefined) return
          for (const scope of scopes) {
            const id = `${scope}:${skill.name}`
            if (entries.get(id) !== undefined) continue
            await writeSidecar(db, {
              ...entry,
              id,
              source: { type: 'skill', name: skill.name, from: scope === 'public' ? 'user-dsh' : 'project-dsh' },
              updatedAt: new Date().toISOString(),
            })
          }
          sidecar = 'copied'
        }).catch(() => {})
      }

      const workspaces = copied.filter((item) => item.scope === 'toolbox').length
      const publicCopy = copied.some((item) => item.scope === 'public')
      const parts = []
      if (workspaces > 0) parts.push(`${workspaces} 个工作区`)
      if (publicCopy) parts.push('公共')
      return {
        copied: copied.length,
        name: skill.name,
        items,
        sidecar,
        note: `现在这些位置的会话都能看见它：${parts.join('、')}；原来的那份没有动。`,
      }
    },
    presentCall(args) {
      return { card: 'generic', title: '复制技能到多个位置', kind: 'write', rawInput: args }
    },
    timeoutMs: 60_000,
  })
}
