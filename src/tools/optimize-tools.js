import { copyFile, lstat, mkdir, readFile, readdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'

import { defineTool } from '@deepseek-ai/dsh-tools'

import { isInsideDir, lookup, normalizePath, nullableNumber, nullableString, resolveSkill } from '../core.js'
import { HISTORY_VERSION, findHistory, listHistory, manifestPathOf, sha256, writeHistoryManifest } from '../history.js'
import { parseFrontmatter } from '../import.js'
import { diffLines, planOptimize } from '../optimize.js'
import { assertEditable, editableRoots, projectRootOfSkillTree, unitOf, withLock } from '../trash.js'

const DIFF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          type: { type: 'string', description: 'add / del' },
          oldLine: nullableNumber('优化前行号；新增行为 null'),
          newLine: nullableNumber('优化后行号；删除行为 null'),
          text: { type: 'string', description: '该行文本（过长会截断）' },
        },
      },
    },
    beforeLines: { type: 'number', description: '优化前行数' },
    afterLines: { type: 'number', description: '优化后行数' },
    removed: { type: 'number', description: '删除行数' },
    added: { type: 'number', description: '新增行数' },
    truncated: { type: 'boolean', description: '是否因展示上限省略了部分行' },
  },
}

// 单个优化与批量优化共用这一段：解析路径、预览、写盘、备份清单都在这里，
// 批量工具只负责逐个调用并把结果汇总，避免两套写盘逻辑走偏。
/** @param {any} db @param {string} skillPath @param {any} where @param {boolean} apply @param {{ diffLines?: number }} [options] */
async function optimizeSkillAt(db, skillPath, where, apply, options = {}) {
  let file = skillPath
  const info = await lstat(file)
  if (info.isDirectory()) file = join(file, 'SKILL.md')
  const fileInfo = await lstat(file)
  if (fileInfo.isSymbolicLink()) throw new Error(`"${file}" 是软链，自动优化拒绝改写`)
  if (!fileInfo.isFile()) throw new Error(`"${file}" 不是普通文件`)
  const text = await readFile(file, 'utf8')
  const form = basename(file).toLowerCase() === 'skill.md' ? 'dir' : 'flat'
  /** @type {any} */
  const parsed = parseFrontmatter(text)
  const name = typeof parsed.name === 'string' && parsed.name !== '' ? parsed.name : null
  const plan = planOptimize(text, {
    form,
    filePrefix: `details-${Date.now().toString(36)}`,
  })
  const savedBytes = Math.max(0, plan.beforeBytes - plan.afterBytes)
  const base = {
    path: file,
    name,
    changed: plan.changed,
    applied: false,
    beforeBytes: plan.beforeBytes,
    afterBytes: plan.afterBytes,
    savedBytes,
    targetBytes: plan.targetBytes,
    reason: plan.reason,
    bomRemoved: plan.bomRemoved,
    moved: plan.moved,
    kept: plan.kept,
    diff: diffLines(text, plan.nextText, { maxLines: options.diffLines ?? 300 }),
    backup: null,
    note: plan.changed ? '预览：尚未改文件；确认后传 apply: true。' : '未改任何文件。',
  }
  if (!plan.changed || apply !== true) return base

  // 只允许改可编辑根下的技能单元，bundled / custom 一律拒绝。
  const inferredCwd = where.cwd ?? projectRootOfSkillTree(file)
  const roots = editableRoots({ cwd: inferredCwd }, process.env)
  assertEditable(unitOf(file).unit, roots)

  // assertEditable 只比父目录字符串；如果技能目录本身是软链，真实文件可能已经
  // 跑到根外。写盘前再用 realpath 确认一次，避免顺着软链改到别处。
  const realSkill = await realpath(file)
  const realRoots = await Promise.all(
    roots.map(async (root) => {
      try {
        return await realpath(root)
      } catch {
        return resolve(root)
      }
    }),
  )
  if (!realRoots.some((root) => normalizePath(realSkill).startsWith(normalizePath(`${root}${sep}`)))) {
    throw new Error(`"${file}" 的真实路径不在可编辑根下，自动优化拒绝改写`)
  }

  const backupDir = join(db.dir, 'backups')
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
  const skillName = name ?? basename(file, '.md')
  const safeName = String(skillName).replace(/[^A-Za-z0-9._-]+/gu, '-')
  let backup = join(backupDir, `${stamp}-${safeName || 'skill'}.md`)
  // 批量优化可能在同一毫秒处理两个同名技能；备份或清单已存在时加序号，
  // 避免后一个覆盖前一个的备份与历史。没有碰撞时仍沿用原文件名。
  for (let seq = 2; ; seq += 1) {
    let exists = true
    try {
      await lstat(backup)
    } catch {
      exists = false
    }
    if (!exists) {
      try {
        await lstat(manifestPathOf(backup))
        exists = true
      } catch {
        // 清单也不存在，文件名可用。
      }
    }
    if (!exists) break
    backup = join(backupDir, `${stamp}-${safeName || 'skill'}-${seq}.md`)
  }
  const id = basename(backup, '.md')
  const createdAt = new Date().toISOString()
  /** @type {string[]} */
  const created = []
  const manifest = {
    version: HISTORY_VERSION,
    kind: 'optimize',
    id,
    name: skillName,
    path: file,
    backupFile: basename(backup),
    createdAt,
    status: 'applied',
    beforeBytes: plan.beforeBytes,
    afterBytes: plan.afterBytes,
    beforeHash: sha256(text),
    afterHash: sha256(plan.nextText),
    moved: plan.moved,
    kept: plan.kept,
    created: plan.files.map((entry) => ({
      path: entry.path,
      bytes: Buffer.byteLength(entry.text, 'utf8'),
      hash: sha256(entry.text),
    })),
  }

  try {
    await withLock(db, async () => {
      await mkdir(backupDir, { recursive: true })
      await copyFile(file, backup)
      await writeHistoryManifest(backup, manifest)
      for (const entry of plan.files) {
        const target = join(dirname(file), entry.path)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, entry.text, 'utf8')
        created.push(target)
      }
      await writeFile(file, plan.nextText, 'utf8')
    })
  } catch (error) {
    // 任何一步失败都恢复原文件，并清掉已经写出的 references 与这份备份清单。
    await writeFile(file, text, 'utf8').catch(() => {})
    for (const entry of created) await rm(entry, { force: true }).catch(() => {})
    await rm(backup, { force: true }).catch(() => {})
    await rm(manifestPathOf(backup), { force: true }).catch(() => {})
    throw new Error(`优化失败，已从备份恢复：${error instanceof Error ? error.message : String(error)}`)
  }

  return {
    ...base,
    applied: true,
    backup,
    note: '已写入；原文件已备份到优化历史，可随时还原。',
  }
}

/** @param {{ ctx: any, db: any }} deps */
export function createSkillOptimize({ ctx, db }) {
  return defineTool({
    name: 'skill_optimize',
    description:
      '自动优化技能文件：去掉 UTF-8 BOM；正文超过建议大小时，把不承担主流程的 H2 章节原样拆到 references/，SKILL.md 保留标题、主流程和“按需读取”索引。默认只预览不写盘；传 apply: true 才写，写前备份原文件。不会改 frontmatter、不会删内容；核心章节（快速开始/流程/用法等）不搬。扁平 .md 技能只能去 BOM。',
    parameters: {
      path: { type: 'string', description: '可选：SKILL.md 或扁平 .md 的绝对路径；面板用这个精确指定' },
      name: { type: 'string', description: '可选：技能名；没有 path 时按名字在当前上下文查找' },
      apply: { type: 'boolean', description: 'false（默认）只预览；true 才写盘' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', description: '实际处理的技能文件绝对路径' },
          name: nullableString('技能名；frontmatter 没有 name 时为 null'),
          changed: { type: 'boolean', description: '是否有可应用的改动' },
          applied: { type: 'boolean', description: '是否已经写盘' },
          beforeBytes: { type: 'number', description: '优化前正文字节数' },
          afterBytes: { type: 'number', description: '优化后正文字节数' },
          savedBytes: { type: 'number', description: '节省的字节数' },
          targetBytes: { type: 'number', description: '本次使用的正文建议上限' },
          reason: { type: 'string', description: '计划说明或不能自动优化的原因' },
          bomRemoved: { type: 'boolean', description: '是否去掉了 UTF-8 BOM' },
          moved: {
            type: 'array',
            description: '拆到 references 的章节',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                heading: { type: 'string', description: '原章节标题' },
                file: { type: 'string', description: 'references 下的文件名' },
                bytes: { type: 'number', description: '该章节字节数' },
              },
            },
          },
          kept: { type: 'array', items: { type: 'string' }, description: '仍留在 SKILL.md 的章节标题' },
          diff: DIFF_SCHEMA,
          backup: nullableString('写盘前的备份路径；未写盘为 null'),
          note: { type: 'string', description: '给用户看的下一步提示' },
        },
      },
      render: (_args, value) => {
        const head = `${value.name ?? '未命名技能'}：${value.beforeBytes} → ${value.afterBytes} 字节（省 ${value.savedBytes}）`
        const lines = [head, value.reason]
        for (const item of value.moved) {
          lines.push(`- references/${item.file} — 「${item.heading}」(${item.bytes} 字节)`)
        }
        if (value.bomRemoved) lines.push('- 已去掉 UTF-8 BOM')
        if (value.backup !== null) lines.push(`备份：${value.backup}`)
        lines.push(value.note)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const where = await lookup(ctx, exec)
      let skillPath = typeof args.path === 'string' && args.path.trim() !== '' ? resolve(args.path.trim()) : undefined

      if (skillPath === undefined) {
        const name = typeof args.name === 'string' ? args.name.trim() : ''
        if (name === '') throw new Error('需要 path 或 name')
        const skill = await resolveSkill(ctx, where, name)
        if (skill === undefined || typeof skill.path !== 'string') {
          throw new Error(`找不到技能 "${name}" 的文件路径`)
        }
        skillPath = resolve(skill.path)
      }

      return optimizeSkillAt(db, skillPath, where, args.apply === true)
    },
    presentCall(args) {
      return { card: 'generic', title: args.apply === true ? '应用自动优化' : '预览自动优化', kind: args.apply === true ? 'write' : 'read', rawInput: args }
    },
    timeoutMs: 60_000,
  })
}

/** @param {{ ctx: any, db: any }} deps */
export function createSkillOptimizeBatch({ ctx, db }) {
  return defineTool({
    name: 'skill_optimize_batch',
    description:
      '批量优化多个技能：逐个生成计划，默认只预览；传 apply: true 才逐个写盘。每个技能仍单独备份、单独可还原，一个失败不影响其他技能。paths 与 names 必须且只能给一个。',
    parameters: {
      paths: {
        type: 'array',
        items: { type: 'string' },
        description: '技能文件绝对路径列表（可选；面板按检测结果传 paths）',
      },
      names: {
        type: 'string',
        description: '技能名列表，逗号或分号分隔（可选；对话里按名字批量优化）',
      },
      apply: { type: 'boolean', description: 'false（默认）只预览；true 才逐个写盘' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          count: { type: 'number', description: '本次处理的技能数' },
          changed: { type: 'number', description: '有可应用改动的技能数' },
          applied: { type: 'number', description: '实际写盘的技能数' },
          failed: { type: 'number', description: '失败或找不到的技能数' },
          apply: { type: 'boolean', description: '本次是否请求写盘' },
          beforeBytes: { type: 'number', description: '成功预览/写入的正文字节总和' },
          afterBytes: { type: 'number', description: '优化后的正文字节总和' },
          savedBytes: { type: 'number', description: '节省的字节总和' },
          items: {
            type: 'array',
            description: '逐技能结果',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: nullableString('技能文件路径；按名字找不到时为 null'),
                name: nullableString('技能名；读不到 frontmatter 时为 null'),
                ok: { type: 'boolean', description: '这个技能是否处理成功' },
                changed: { type: 'boolean', description: '是否有可应用改动' },
                applied: { type: 'boolean', description: '是否已写盘' },
                beforeBytes: nullableNumber('优化前正文字节数；失败为 null'),
                afterBytes: nullableNumber('优化后正文字节数；失败为 null'),
                savedBytes: nullableNumber('节省的字节数；失败为 null'),
                moved: { type: 'number', description: '拆到 references 的章节数' },
                bomRemoved: { type: 'boolean', description: '是否去掉了 UTF-8 BOM' },
                diff: DIFF_SCHEMA,
                backup: nullableString('写盘后的备份路径；未写盘或失败为 null'),
                error: nullableString('失败原因；成功为 null'),
              },
            },
          },
          note: { type: 'string', description: '给用户看的下一步提示' },
        },
      },
      render: (_args, value) => {
        const head = `${value.apply ? '批量优化' : '批量预览'}：${value.count} 个技能，${value.beforeBytes} → ${value.afterBytes} 字节（省 ${value.savedBytes}）`
        const lines = [head]
        for (const item of value.items) {
          const state = item.ok ? (item.applied ? '已优化' : item.changed ? '可优化' : '无需优化') : '失败'
          lines.push(
            `- ${item.name ?? item.path ?? '未知技能'}：${state}${
              item.ok && item.changed ? `，${item.beforeBytes} → ${item.afterBytes} 字节` : ''
            }${item.ok && item.moved > 0 ? `，拆 ${item.moved} 段` : ''}`,
          )
          if (item.error !== null) lines.push(`  ${item.error}`)
        }
        lines.push(value.note)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const where = await lookup(ctx, exec)
      const rawPaths = Array.isArray(args.paths)
        ? args.paths.filter((/** @type {any} */ item) => typeof item === 'string' && item.trim() !== '')
        : []
      const names = String(args.names ?? '')
        .split(/[,;，；]/u)
        .map((item) => item.trim())
        .filter((item) => item !== '')
      if ((rawPaths.length === 0) === (names.length === 0)) {
        throw new Error('paths 与 names 必须且只能给一个：面板按路径批量，对话里按名字批量')
      }
      if (rawPaths.length + names.length > 50) throw new Error('一次最多批量优化 50 个技能')

      /** @type {any[]} */
      const entries = []
      const seen = new Set()
      /** @param {any} entry */
      const addEntry = (entry) => {
        const key = entry.path === null ? `name:${entry.name}` : normalizePath(entry.path)
        if (seen.has(key)) return
        seen.add(key)
        entries.push(entry)
      }
      /** @param {string} rawPath */
      const normalizeTarget = async (rawPath) => {
        let target = resolve(rawPath)
        try {
          if ((await lstat(target)).isDirectory()) target = join(target, 'SKILL.md')
        } catch {
          // 路径不存在就保持原样，交给 optimizeSkillAt 给出准确错误。
        }
        return target
      }

      for (const rawPath of rawPaths) {
        addEntry({ path: await normalizeTarget(rawPath), name: null })
      }
      for (const name of names) {
        try {
          const skill = await resolveSkill(ctx, where, name)
          if (skill === undefined || typeof skill.path !== 'string') {
            addEntry({ path: null, name, error: `找不到技能 "${name}" 的文件路径` })
            continue
          }
          addEntry({ path: await normalizeTarget(skill.path), name: typeof skill.name === 'string' ? skill.name : name })
        } catch (error) {
          addEntry({
            path: null,
            name,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }

      const apply = args.apply === true
      const rows = []
      for (const entry of entries) {
        if (entry.error !== undefined) {
          rows.push({
            path: entry.path,
            name: entry.name,
            ok: false,
            changed: false,
            applied: false,
            beforeBytes: null,
            afterBytes: null,
            savedBytes: null,
            moved: 0,
            bomRemoved: false,
            backup: null,
            error: entry.error,
          })
          continue
        }
        try {
          const result = await optimizeSkillAt(db, entry.path, where, apply, { diffLines: 60 })
          rows.push({
            path: result.path,
            name: result.name ?? entry.name,
            ok: true,
            changed: result.changed,
            applied: result.applied,
            beforeBytes: result.beforeBytes,
            afterBytes: result.afterBytes,
            savedBytes: result.savedBytes,
            moved: result.moved.length,
            bomRemoved: result.bomRemoved,
            diff: result.diff,
            backup: result.backup,
            error: null,
          })
        } catch (error) {
          rows.push({
            path: entry.path,
            name: entry.name,
            ok: false,
            changed: false,
            applied: false,
            beforeBytes: null,
            afterBytes: null,
            savedBytes: null,
            moved: 0,
            bomRemoved: false,
            backup: null,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }

      const okRows = rows.filter((row) => row.ok)
      const failed = rows.length - okRows.length
      const changed = okRows.filter((row) => row.changed).length
      const applied = okRows.filter((row) => row.applied).length
      const sum = (/** @type {string} */ key) => okRows.reduce((total, /** @type {any} */ row) => total + (row[key] ?? 0), 0)
      return {
        count: rows.length,
        changed,
        applied,
        failed,
        apply,
        beforeBytes: sum('beforeBytes'),
        afterBytes: sum('afterBytes'),
        savedBytes: sum('savedBytes'),
        items: rows,
        note: apply
          ? failed === 0
            ? applied === 0
              ? '没有可优化的技能，未写任何文件。'
              : '已逐个写入；每个技能都单独备份，可在优化历史里分别还原。'
            : `已逐个写入；${failed} 个失败，成功的已单独备份，可在优化历史里分别还原。`
          : changed === 0
            ? '没有可优化的技能，未改任何文件。'
            : '预览：尚未改文件；确认后传 apply: true。',
      }
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: args.apply === true ? '批量应用自动优化' : '预览批量自动优化',
        kind: args.apply === true ? 'write' : 'read',
        rawInput: args,
      }
    },
    timeoutMs: 120_000,
  })
}

/** @param {{ db: any }} deps */
export function createSkillOptimizeHistory({ db }) {
  return defineTool({
    name: 'skill_optimize_history',
    description:
      '列出自动优化的备份历史：时间、技能名、原始路径、优化前后正文字节数、拆出的 references 数，以及是否可还原。只读，不改任何文件。旧版 0.15.x 的备份没有清单，会标成 legacy，只能手工处理。',
    parameters: {
      limit: { type: 'number', description: '可选：最多返回多少条（1–200，默认 50）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          total: { type: 'number', description: '备份总数' },
          count: { type: 'number', description: '本次返回的条数' },
          truncated: { type: 'boolean', description: '是否因 limit 截断' },
          entries: {
            type: 'array',
            description: '按时间倒序的备份条目',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', description: '还原时用的条目 id' },
                name: { type: 'string', description: '技能名' },
                path: nullableString('优化时的 SKILL.md / 扁平 .md 绝对路径；旧备份为 null'),
                at: { type: 'string', description: '备份时间（ISO）' },
                beforeBytes: nullableNumber('优化前正文字节数；旧备份为 null'),
                afterBytes: nullableNumber('优化后正文字节数；旧备份为 null'),
                savedBytes: nullableNumber('节省的字节数；旧备份为 null'),
                moved: { type: 'number', description: '拆到 references 的章节数' },
                created: { type: 'number', description: '写出的 references 文件数' },
                status: { type: 'string', description: 'applied / restored / legacy' },
                kind: { type: 'string', description: 'optimize / pre-restore' },
                restorable: { type: 'boolean', description: '是否可自动还原' },
                legacy: { type: 'boolean', description: '是否是 0.15.x 的无清单旧备份' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const head = `优化历史：共 ${value.total} 条备份${value.truncated ? `，显示 ${value.count} 条` : ''}`
        if (value.entries.length === 0) return [{ type: 'text', text: `${head}\n还没有自动优化记录。` }]
        const lines = [head]
        for (const entry of value.entries) {
          const size = entry.beforeBytes === null || entry.afterBytes === null
            ? ''
            : ` · ${entry.beforeBytes} → ${entry.afterBytes} 字节`
          const state = entry.legacy
            ? ' · 旧备份，无原始路径，不能自动还原'
            : entry.status === 'restored'
              ? ' · 已还原'
              : ''
          lines.push(`- ${entry.name}${size}${state}`)
          lines.push(`  ${entry.at} · ${entry.path ?? '原始路径未记录'}`)
          lines.push(`  id：${entry.id}`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args) {
      return listHistory(db.dir, { limit: args.limit })
    },
    presentCall() {
      return { card: 'generic', title: '查看优化历史', kind: 'read', rawInput: {} }
    },
    isConcurrencySafe: true,
    timeoutMs: 30_000,
  })
}

/** @param {{ ctx: any, db: any }} deps */
export function createSkillOptimizeRestore({ ctx, db }) {
  return defineTool({
    name: 'skill_optimize_restore',
    description:
      '把某次自动优化还原回备份里的原文件。默认只预览：会显示原路径、当前文件是否在优化后又被改过、会恢复哪些内容、会删掉哪些 references。传 apply: true 才写盘；写前先把当前版本另存为一条 pre-restore 快照作为写盘失败时的回滚点，成功后把原优化备份和这条快照一起删掉。旧版无清单备份不能自动还原。',
    parameters: {
      id: { type: 'string', description: 'skill_optimize_history 返回的条目 id' },
      apply: { type: 'boolean', description: 'false（默认）只预览；true 才写盘' },
      force: { type: 'boolean', description: '优化后文件又被改过时，必须显式传 true 才允许覆盖' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: '还原的条目 id' },
          name: { type: 'string', description: '技能名' },
          path: { type: 'string', description: '要还原到的技能文件绝对路径' },
          backup: { type: 'string', description: '备份文件绝对路径' },
          at: nullableString('备份时间（ISO）'),
          beforeBytes: nullableNumber('优化前正文字节数'),
          afterBytes: nullableNumber('优化后正文字节数'),
          currentBytes: { type: 'number', description: '当前文件字节数' },
          changedSinceOptimize: { type: 'boolean', description: '优化后文件是否又被改过' },
          removed: { type: 'array', items: { type: 'string' }, description: '会删除（或已删除）的 references 相对路径' },
          kept: { type: 'array', items: { type: 'string' }, description: '内容被改过、因此保留不删的 references' },
          restored: { type: 'boolean', description: '是否已经写盘还原' },
          backupRemoved: { type: 'boolean', description: '原优化备份是否已删除' },
          preRestoreBackup: nullableString('还原前另存的快照路径；未写盘为 null'),
          preRestoreRemoved: { type: 'boolean', description: '还原前快照是否已随还原清理' },
          note: { type: 'string', description: '给用户看的下一步提示' },
        },
      },
      render: (_args, value) => {
        const lines = [
          `${value.name}：${value.beforeBytes ?? '?'} → ${value.afterBytes ?? '?'} 字节（当前 ${value.currentBytes} 字节）`,
          `原路径：${value.path}`,
          `备份：${value.backup}${value.backupRemoved ? '（已删除）' : ''}`,
        ]
        if (value.changedSinceOptimize) lines.push('注意：优化后 SKILL.md 又被修改过；还原会覆盖这些修改。')
        if (value.removed.length > 0) lines.push(`references：${value.restored ? '已删除' : '将删除'} ${value.removed.join('、')}`)
        if (value.kept.length > 0) lines.push(`保留（内容已改过）：${value.kept.join('、')}`)
        if (value.preRestoreBackup !== null) {
          lines.push(`还原前快照：${value.preRestoreBackup}${value.preRestoreRemoved ? '（已删除）' : ''}`)
        }
        lines.push(value.note)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const where = await lookup(ctx, exec)
      const id = typeof args.id === 'string' ? args.id.trim() : ''
      if (id === '') throw new Error('需要 id')
      const entry = await findHistory(db.dir, id)
      if (entry === null) throw new Error(`找不到优化记录：${id}`)
      if (entry.legacy) throw new Error('这条是旧版备份，没有原始路径清单，不能自动还原；请手工处理备份文件')
      const manifest = entry.manifest
      if (manifest.version !== HISTORY_VERSION) throw new Error(`不支持的备份版本：${String(manifest.version)}`)
      if (typeof manifest.path !== 'string' || manifest.path === '') throw new Error('备份清单缺少原始路径，不能自动还原')
      if (typeof manifest.backupFile !== 'string' || manifest.backupFile !== basename(entry.backup)) {
        throw new Error(`备份清单与备份文件不匹配，拒绝还原：${entry.backup}`)
      }
      const skillPath = resolve(manifest.path)
      const info = await lstat(skillPath).catch(() => undefined)
      if (info === undefined || info.isSymbolicLink() || !info.isFile()) {
        throw new Error(`原技能文件不存在或不是普通文件：${skillPath}`)
      }

      const currentText = await readFile(skillPath, 'utf8')
      const currentBytes = Buffer.byteLength(currentText, 'utf8')
      const currentHash = sha256(currentText)
      const changedSinceOptimize = typeof manifest.afterHash === 'string'
        ? currentHash !== manifest.afterHash
        : currentBytes !== manifest.afterBytes
      const backupText = await readFile(entry.backup, 'utf8')
      if (typeof manifest.beforeHash === 'string' && sha256(backupText) !== manifest.beforeHash) {
        throw new Error(`备份内容与清单不一致，拒绝还原：${entry.backup}`)
      }

      const baseDir = dirname(skillPath)
      const realBaseDir = await realpath(baseDir)
      const created = Array.isArray(manifest.created) ? manifest.created : []
      /** @type {string[]} */
      const removable = []
      const kept = []
      for (const item of created) {
        if (item === null || typeof item !== 'object' || typeof item.path !== 'string') continue
        const target = resolve(baseDir, item.path)
        if (!isInsideDir(baseDir, target)) throw new Error(`备份清单里的路径越界：${item.path}`)
        let realTarget
        try {
          realTarget = await realpath(target)
        } catch {
          continue
        }
        // references 可能被换成指向根外的软链；只删真实路径仍在技能目录里的文件。
        if (!isInsideDir(realBaseDir, realTarget)) {
          kept.push(item.path)
          continue
        }
        let text
        try {
          text = await readFile(target, 'utf8')
        } catch {
          continue
        }
        if (typeof item.hash === 'string' && sha256(text) === item.hash) removable.push(item.path)
        else kept.push(item.path)
      }

      const base = {
        id,
        name: typeof manifest.name === 'string' && manifest.name !== '' ? manifest.name : basename(skillPath, '.md'),
        path: skillPath,
        backup: entry.backup,
        at: typeof manifest.createdAt === 'string' ? manifest.createdAt : null,
        beforeBytes: typeof manifest.beforeBytes === 'number' ? manifest.beforeBytes : null,
        afterBytes: typeof manifest.afterBytes === 'number' ? manifest.afterBytes : null,
        currentBytes,
        changedSinceOptimize,
        removed: removable,
        kept,
        restored: false,
        backupRemoved: false,
        preRestoreBackup: null,
        preRestoreRemoved: false,
        note: changedSinceOptimize
          ? '预览：尚未写盘；优化后文件又被改过，确认覆盖需传 apply: true 且 force: true。'
          : '预览：尚未写盘；确认后传 apply: true。',
      }
      if (args.apply !== true) return base
      if (changedSinceOptimize && args.force !== true) {
        throw new Error('优化后 SKILL.md 又被修改过，还原会覆盖这些修改；确认要覆盖请传 force: true')
      }

      const inferredCwd = where.cwd ?? projectRootOfSkillTree(skillPath)
      const roots = editableRoots({ cwd: inferredCwd }, process.env)
      assertEditable(unitOf(skillPath).unit, roots)
      const realSkill = await realpath(skillPath)
      const realRoots = await Promise.all(
        roots.map(async (root) => {
          try {
            return await realpath(root)
          } catch {
            return resolve(root)
          }
        }),
      )
      if (!realRoots.some((root) => normalizePath(realSkill).startsWith(`${normalizePath(root)}${sep}`))) {
        throw new Error(`"${skillPath}" 的真实路径不在可编辑根下，还原拒绝改写`)
      }

      const backupDir = join(db.dir, 'backups')
      const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
      const safeName = String(base.name).replace(/[^A-Za-z0-9._-]+/gu, '-')
      let preRestoreBackup = join(backupDir, `${stamp}-${safeName || 'skill'}-prerestore.md`)
      // 批量还原可能在同一毫秒还原两个同名技能；快照或清单已存在时加序号，
      // 避免后一个覆盖前一个的「还原前快照」与历史。没有碰撞时仍沿用原文件名。
      for (let seq = 2; ; seq += 1) {
        let exists = true
        try {
          await lstat(preRestoreBackup)
        } catch {
          exists = false
        }
        if (!exists) {
          try {
            await lstat(manifestPathOf(preRestoreBackup))
            exists = true
          } catch {
            // 清单也不存在，文件名可用。
          }
        }
        if (!exists) break
        preRestoreBackup = join(
          backupDir,
          `${stamp}-${safeName || 'skill'}-prerestore-${seq}.md`,
        )
      }
      const preRestoreId = basename(preRestoreBackup, '.md')
      const preRestoreManifest = {
        version: HISTORY_VERSION,
        kind: 'pre-restore',
        id: preRestoreId,
        name: base.name,
        path: skillPath,
        backupFile: basename(preRestoreBackup),
        createdAt: new Date().toISOString(),
        status: 'applied',
        beforeBytes: currentBytes,
        afterBytes: currentBytes,
        beforeHash: currentHash,
        afterHash: currentHash,
        moved: [],
        kept: [],
        created: [],
      }

      /** @type {string[]} */
      const removed = []
      let backupRemoved = false
      let backupWarning = ''
      let preRestoreRemoved = false
      let preRestoreWarning = ''
      /** @param {string} file */
      const removeHistoryFiles = async (file) => {
        let removedFile = false
        let warning = ''
        try {
          await rm(file, { force: true })
          removedFile = true
          try {
            await rm(manifestPathOf(file), { force: true })
          } catch (error) {
            warning = error instanceof Error ? error.message : String(error)
          }
        } catch (error) {
          warning = error instanceof Error ? error.message : String(error)
        }
        return { removed: removedFile, warning }
      }
      await withLock(db, async () => {
        await mkdir(backupDir, { recursive: true })
        await copyFile(skillPath, preRestoreBackup)
        await writeHistoryManifest(preRestoreBackup, preRestoreManifest)
        try {
          await writeFile(skillPath, backupText, 'utf8')
        } catch (error) {
          await copyFile(preRestoreBackup, skillPath).catch(() => {})
          throw error
        }
        for (const relative of removable) {
          const target = resolve(baseDir, relative)
          try {
            await rm(target, { force: true })
            removed.push(relative)
          } catch {
            kept.push(relative)
          }
        }
        // references 空了就顺手收掉；里面还有别的文件时保持原样。
        try {
          const refsDir = join(baseDir, 'references')
          if ((await readdir(refsDir)).length === 0) await rmdir(refsDir)
        } catch {
          // 目录不存在或非空都不影响还原
        }
        // 这次还原用掉的优化备份与还原前快照都已过期，成功后一起清掉。
        // 先删原备份；它没删掉时保留快照，至少还能再次找回还原前的版本。
        const originalCleanup = await removeHistoryFiles(entry.backup)
        backupRemoved = originalCleanup.removed
        backupWarning = originalCleanup.warning
        if (backupRemoved) {
          const snapshotCleanup = await removeHistoryFiles(preRestoreBackup)
          preRestoreRemoved = snapshotCleanup.removed
          preRestoreWarning = snapshotCleanup.warning
        }
      })

      const cleanupNote = backupRemoved
        ? backupWarning === ''
          ? '原优化备份已删除；'
          : `原优化备份已删除，但清单没清掉（${backupWarning}）；`
        : `原优化备份没删掉（${backupWarning || '未知错误'}），需要手动处理；`
      const snapshotNote = backupRemoved
        ? preRestoreRemoved
          ? preRestoreWarning === ''
            ? '还原前快照也已删除；'
            : `还原前快照已删除，但清单没清掉（${preRestoreWarning}）；`
          : `还原前快照没清掉（${preRestoreWarning || '未知错误'}），可在优化历史里找到；`
        : '为保留恢复余地，还原前快照暂不删除；'
      return {
        ...base,
        removed,
        kept: [...new Set(kept)],
        restored: true,
        backupRemoved,
        preRestoreBackup,
        preRestoreRemoved,
        note: `${cleanupNote}${snapshotNote}已还原到优化前的文件。`,
      }
    },
    presentCall(args) {
      return { card: 'generic', title: args.apply === true ? '还原自动优化' : '预览还原', kind: args.apply === true ? 'write' : 'read', rawInput: args }
    },
    timeoutMs: 60_000,
  })
}
