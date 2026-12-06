import { join } from 'node:path'

import { defineTool } from '@deepseek-ai/dsh-tools'

import { exists, lookup, nullableString, resolveSkill, waitForSkill, waitForSkillGone } from '../core.js'
import { removeRun, removeSidecar, scopeOf } from '../i18n.js'
import {
  assertEditable,
  assertRestorable,
  editableRoots,
  listTrash,
  movePath,
  nextTrashId,
  purgeTrash,
  readIndex,
  trashRootOf,
  unitOf,
  withLock,
  writeIndex,
} from '../trash.js'

/** @param {{ ctx: any, db: any }} deps */
export function createSkillDisable({ ctx, db }) {
  return defineTool({
    name: 'skill_disable',
    description:
      '禁用技能：把技能目录（或扁平 .md）整棵移进禁用站，官方 watcher 会让它从技能目录里消失。只允许用户技能根与项目 .dsh/.agents 技能根下的技能；bundled、.system、customSkillDirs 下的技能直接拒绝。不删除任何文件，可随时用 skill_enable 恢复。',
    parameters: {
      name: { type: 'string', required: true, description: '技能名（frontmatter 里的 name）' },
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
          disabled: { type: 'boolean', description: '是否已禁用' },
          name: { type: 'string', description: '技能名' },
          scope: { type: 'string', description: 'public / toolbox' },
          kind: { type: 'string', description: 'dir / file' },
          origin: { type: 'string', description: '原路径（恢复时用）' },
          entryId: { type: 'string', description: '禁用站条目 id' },
          trashPath: { type: 'string', description: '禁用站里的位置' },
          note: { type: 'string', description: '说明' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: [
            `已禁用 ${value.name}（${value.scope}，${value.kind === 'dir' ? '目录包' : '扁平文件'}）`,
            `原路径：${value.origin}`,
            `禁用站：${value.trashPath}`,
            value.note,
          ].join('\n'),
        },
      ],
    },
    async execute(args, exec) {
      const where = await lookup(ctx, exec)
      const skill = await resolveSkill(ctx, where, args.name, args.path)
      if (skill === undefined) {
        throw new Error(`skill "${args.name}" is unknown or no longer available（不存在，或已经禁用）`)
      }
      if (skill.source === 'bundled') {
        throw new Error(`"${skill.name}" 来自 bundled 技能包，不允许禁用——请停用提供它的插件，而不是移动文件`)
      }
      if (typeof skill.path !== 'string') {
        throw new Error(`"${skill.name}" 没有磁盘路径（来源 ${skill.source}），不是文件系统技能，无法禁用`)
      }
      const { unit, kind } = unitOf(skill.path)
      assertEditable(unit, editableRoots(where))

      // 移动与索引写入在锁内完成：另一个会话同时禁用时不能交错。
      const placed = await withLock(db, async () => {
        const index = await readIndex(db)
        const entryId = nextTrashId(db, skill.name, index.map((entry) => entry.id))
        const trashPath = join(trashRootOf(db), entryId)
        await movePath(unit, trashPath)
        try {
          index.push({
            id: entryId,
            name: skill.name,
            scope: scopeOf(skill.source),
            kind,
            origin: unit,
            at: new Date().toISOString(),
          })
          await writeIndex(db, index)
        } catch (error) {
          // 索引写失败就把技能搬回原处，别留下“人已经禁用、索引里却没有”的孤儿条目。
          await movePath(trashPath, unit).catch(() => {})
          throw error
        }
        return { entryId, trashPath }
      })
      const { entryId, trashPath } = placed

      const gone = await waitForSkillGone(ctx, where, skill.name, 3_000, skill.path)
      if (!gone) {
        await withLock(db, async () => {
          await movePath(trashPath, unit)
          await writeIndex(db, (await readIndex(db)).filter((entry) => entry.id !== entryId))
        }).catch(() => {})
        throw new Error(
          '已移出技能根，但官方注册表 3 秒内仍能看到它（watcher 没有触发重扫）。已整棵搬回，未留下任何改动',
        )
      }
      return {
        disabled: true,
        name: skill.name,
        scope: scopeOf(skill.source),
        kind,
        origin: unit,
        entryId,
        trashPath,
        note: '技能已从注册表消失。要恢复就调 skill_enable({ name })，要彻底删除就调 skill_trash_purge({ name })。',
      }
    },
    presentCall(args) {
      return { card: 'generic', title: '禁用技能', kind: 'write', rawInput: args }
    },
    timeoutMs: 60_000,
  })
}

/** @param {{ ctx: any, db: any }} deps */
export function createSkillEnable({ ctx, db }) {
  return defineTool({
    name: 'skill_enable',
    description: '恢复一个被禁用的技能：把它从禁用站整棵搬回原路径，并确认官方注册表重新认出了它。目标位置被占用时拒绝，不做覆盖。',
    parameters: {
      name: { type: 'string', required: true, description: '技能名（禁用时 frontmatter 里的 name）' },
      id: { type: 'string', description: '禁用站条目 id（来自 skill_trash_list）；同名技能散在多个工作区时用它精确指定' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          enabled: { type: 'boolean', description: '是否已恢复' },
          name: { type: 'string', description: '技能名' },
          origin: { type: 'string', description: '恢复到的路径' },
          note: { type: 'string', description: '说明' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `已恢复 ${value.name} → ${value.origin}\n${value.note}` }],
    },
    async execute(args, exec) {
      const where = await lookup(ctx, exec)
      const entry = await withLock(db, async () => {
        const index = await readIndex(db)
        // 只按名字找的话，多个工作区里同名技能会总是挑"最近禁用"的那条，恢复错地方；
        // 面板点的是具体某一行，所以优先用条目 id 精确定位。
        const wantedId = typeof args.id === 'string' && args.id !== '' ? args.id : null
        const candidates = index
          .filter((row) => row.name === args.name)
          .filter((row) => wantedId === null || row.id === wantedId)
          .sort((left, right) => String(right.at).localeCompare(String(left.at)))
        if (candidates.length === 0) {
          if (wantedId !== null) {
            throw new Error(`禁用站里没有 id 为 "${wantedId}" 的 "${args.name}" 条目。用 skill_trash_list 看看有哪些条目`)
          }
          throw new Error(`禁用站里没有叫 "${args.name}" 的技能。用 skill_trash_list 看看有哪些条目`)
        }
        const chosen = candidates[0]
        // origin 是禁用当时的绝对路径，可能已经不在任何可编辑根下（项目被移动/删除、
        // 禁用站来自另一台机器）。movePath 会 mkdir -p，不拦住就会在错误位置造目录。
        assertRestorable(chosen.origin, editableRoots(where))
        if (await exists(chosen.origin)) {
          throw new Error(`目标位置已被占用：${chosen.origin}。请先处理同名技能，这里不做覆盖`)
        }
        const trashPath = join(trashRootOf(db), chosen.id)
        if (!(await exists(trashPath))) {
          throw new Error(`禁用站条目 "${chosen.id}" 的内容不见了（索引还在）。请手工核对，或调 skill_trash_list 看现状`)
        }
        await movePath(trashPath, chosen.origin)
        return chosen
      })
      const back = await waitForSkill(ctx, where, entry.name, 3_000)
      if (!back) {
        await withLock(db, async () => {
          await movePath(entry.origin, join(trashRootOf(db), entry.id))
        }).catch(() => {})
        throw new Error(
          '文件已搬回，但官方注册表没有认出它（可能 frontmatter 不合法）。已退回禁用站，目标目录恢复原状',
        )
      }
      let indexWarning = ''
      await withLock(db, async () => {
        const index = await readIndex(db)
        await writeIndex(
          db,
          index.filter((row) => row.id !== entry.id),
        ).catch((error) => {
          // 技能已经搬回并可见；索引只是禁用站账本，不能反过来报“恢复失败”。
          indexWarning = error instanceof Error ? error.message : String(error)
        })
      })
      return {
        enabled: true,
        name: entry.name,
        origin: entry.origin,
        note: [
          entry.scope === null ? '' : `来源分类为 ${entry.scope}。`,
          indexWarning === '' ? '' : `禁用站索引没清干净（${indexWarning}），可用 skill_trash_purge 按 id 收尾。`,
        ]
          .filter((line) => line !== '')
          .join(' '),
      }
    },
    presentCall(args) {
      return { card: 'generic', title: '恢复技能', kind: 'write', rawInput: args }
    },
    timeoutMs: 60_000,
  })
}

/** @param {{ db: any }} deps */
export function createSkillTrashList({ db }) {
  return defineTool({
    name: 'skill_trash_list',
    description: '列出禁用站里的条目（被禁用的技能），包含原路径、禁用时间与大小。也会列出索引缺失的手工目录。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          count: { type: 'number', description: '条目数' },
          trashDir: { type: 'string', description: '禁用站目录' },
          entries: {
            type: 'array',
            description: '条目',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                scope: nullableString('public / toolbox；手工目录为 null'),
                kind: { type: 'string' },
                origin: nullableString('原路径'),
                at: nullableString('禁用时间'),
                bytes: { type: 'number' },
              },
            },
          },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            value.count === 0
              ? `禁用站是空的（${value.trashDir}）`
              : `禁用站 ${value.count} 条（${value.trashDir}）：\n` +
                value.entries
                  .map(
                    (/** @type {any} */ entry) =>
                      `- ${entry.name}（${entry.scope ?? '无索引'}） ${entry.bytes} B ${
                        entry.at === null ? '' : `· ${entry.at}`
                      }\n  原路径：${entry.origin ?? '未知'}`,
                  )
                  .join('\n'),
        },
      ],
    },
    async execute() {
      const rows = await listTrash(db)
      return { count: rows.length, trashDir: trashRootOf(db), entries: rows }
    },
    presentCall(args) {
      return { card: 'generic', title: '禁用站列表', kind: 'read', rawInput: args }
    },
    isConcurrencySafe: true,
    timeoutMs: 30_000,
  })
}

/** @param {{ db: any, purgeHistoryForUnit: any }} deps */
export function createSkillTrashPurge({ db, purgeHistoryForUnit }) {
  return defineTool({
    name: 'skill_trash_purge',
    description: '彻底删除禁用站里的技能（不可恢复）。可以按条目 id 精确删（ids）、按名字（同名多条全删）、按天数（olderThanDays）、或清空全部（all: true）。一次只能选一种方式。',
    parameters: {
      ids: { type: 'array', items: { type: 'string' }, description: '禁用站条目 id 列表（来自 skill_trash_list 的 id），只删这些条目' },
      name: { type: 'string', description: '技能名；会删掉禁用站里所有同名条目' },
      olderThanDays: { type: 'number', description: '只删进入禁用站超过这么多天的条目（按索引里的时间）' },
      all: { type: 'boolean', description: '清空整个禁用站（包括没有索引的残留目录）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          purged: { type: 'number', description: '删掉的条目数' },
          names: { type: 'array', items: { type: 'string' }, description: '被删的条目 id' },
          backupsRemoved: { type: 'number', description: '一并清理的优化备份条数' },
          note: { type: 'string', description: '说明' },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            value.purged === 0
              ? `没有匹配的条目，什么都没删。`
              : `已彻底删除 ${value.purged} 条：${value.names.join('、')}\n${value.note}`,
        },
      ],
    },
    async execute(args) {
      const ids =
        args.ids === undefined
          ? undefined
          : Array.isArray(args.ids)
            ? args.ids.filter((/** @type {any} */ item) => typeof item === 'string' && item !== '')
            : undefined
      if (ids !== undefined && ids.length === 0) {
        throw new Error('ids 至少要有一个非空条目 id')
      }
      const modes = [ids !== undefined && ids.length > 0, args.name !== undefined, args.all === true, args.olderThanDays !== undefined].filter(
        Boolean,
      )
      if (modes.length !== 1) {
        throw new Error('ids / name / olderThanDays / all 必须且只能给一个')
      }
      if (args.olderThanDays !== undefined && (!Number.isFinite(args.olderThanDays) || args.olderThanDays < 0)) {
        throw new Error('olderThanDays 必须是非负数')
      }
      const rows = await withLock(db, async () => {
        const all = await listTrash(db)
        let found
        if (args.all === true) found = all
        else if (args.olderThanDays !== undefined) {
          const cutoff = Date.now() - args.olderThanDays * 86_400_000
          found = all.filter((row) => row.at !== null && Date.parse(row.at) <= cutoff)
        } else if (ids !== undefined) {
          found = all.filter((row) => ids.includes(row.id))
        } else {
          found = all.filter((row) => row.name === args.name)
        }
        if (found.length === 0) {
          throw new Error(args.name === undefined ? '没有符合条件的条目，未删除任何东西' : `禁用站里没有叫 "${args.name}" 的技能，未删除任何东西`)
        }
        for (const row of found) await purgeTrash(db, row.id)
        return found
      })
      let backupsRemoved = 0
      const cleanupFailed = []
      for (const row of rows) {
        if (typeof row.origin !== 'string' || row.origin === '') continue
        // 覆盖式导入留下的旧版本：原路径通常已被新技能占用，备份归属说不清，不碰。
        if (await exists(row.origin)) continue
        try {
          const cleanup = await purgeHistoryForUnit(row.origin, row.kind)
          backupsRemoved += cleanup.removed
          cleanupFailed.push(...cleanup.failed)
        } catch (error) {
          cleanupFailed.push(error instanceof Error ? error.message : String(error))
        }
      }
      const backupNote = cleanupFailed.length > 0
        ? `优化备份有 ${cleanupFailed.length} 个文件没清掉（${cleanupFailed.join('；')}），需要手动处理。`
        : backupsRemoved > 0
          ? `同时清理了 ${backupsRemoved} 条优化备份。`
          : '没有可自动清理的优化备份。'
      return {
        purged: rows.length,
        names: rows.map((/** @type {any} */ row) => row.id),
        backupsRemoved,
        note: `这是不可恢复的删除；被删的技能源文件已不存在。${backupNote}`,
      }
    },
    presentCall(args) {
      return { card: 'generic', title: '清空禁用站条目', kind: 'write', rawInput: args }
    },
    timeoutMs: 30_000,
  })
}

/** @param {{ ctx: any, db: any, purgeHistoryForUnit: any }} deps */
export function createSkillDelete({ ctx, db, purgeHistoryForUnit }) {
  const disable = createSkillDisable({ ctx, db })
  return defineTool({
    name: 'skill_delete',
    description:
      '永久删除一个技能（不可恢复）：先移进禁用站确认官方已不再加载，再彻底清掉该条目、昵称记录和该技能的优化备份。只允许用户/项目技能根下的技能；bundled 等只读来源一律拒绝。和「禁用」不同，删除后无法恢复，也不会留在禁用站里。',
    parameters: {
      name: { type: 'string', required: true, description: '技能名（frontmatter 里的 name）' },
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
          deleted: { type: 'boolean', description: '是否已彻底删除' },
          name: { type: 'string' },
          origin: { type: 'string', description: '删除前的路径' },
          backupsRemoved: { type: 'number', description: '一并清理的优化备份条数' },
          note: { type: 'string' },
        },
      },
      render: (_args, value) => [
        { type: 'text', text: `已永久删除 ${value.name}（${value.origin}）。${value.note}` },
      ],
    },
    async execute(args, exec) {
      const disabled = await disable.execute(args, exec)
      await withLock(db, async () => {
        await purgeTrash(db, disabled.entryId)
      })
      await removeSidecar(db, `${disabled.scope}:${disabled.name}`).catch(() => {})
      await removeRun(db, `${disabled.scope}:${disabled.name}`).catch(() => {})
      /** @type {{ removed: number, failed: string[] }} */
      let cleanup = { removed: 0, failed: [] }
      try {
        cleanup = await purgeHistoryForUnit(disabled.origin, disabled.kind)
      } catch (error) {
        cleanup = {
          removed: 0,
          failed: [error instanceof Error ? error.message : String(error)],
        }
      }
      const backupNote = cleanup.failed.length > 0
        ? `优化备份有 ${cleanup.failed.length} 个文件没清掉（${cleanup.failed.join('；')}），需要手动处理。`
        : cleanup.removed > 0
          ? `该技能的 ${cleanup.removed} 条优化备份也已一并清理。`
          : '没有可自动清理的优化备份（旧版无清单备份会保留）。'
      return {
        deleted: true,
        name: disabled.name,
        origin: disabled.origin,
        backupsRemoved: cleanup.removed,
        note: `技能文件与昵称记录已彻底移除，禁用站里也不会留下条目。${backupNote}`,
      }
    },
    presentCall(args) {
      return { card: 'generic', title: '永久删除技能', kind: 'write', rawInput: args }
    },
    timeoutMs: 60_000,
  })
}
