import { copyFile, mkdir, readFile, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { defineTool } from '@deepseek-ai/dsh-tools'

import { lookup, nullableString, waitForSkill } from '../core.js'
import {
  copyTree,
  extractZip,
  findExisting,
  freeName,
  hashOf,
  isValidSkillName,
  makeStage,
  pathKind,
  readSkillFileMeta,
  readSkillMeta,
  rewriteSkillName,
  scanCandidates,
  skillsRootOf,
  stageSingleFile,
  walk,
} from '../import.js'
import { movePath, nextTrashId, readIndex, trashRootOf, unitOf, withLock, writeIndex } from '../trash.js'

/** @param {{ ctx: any, db: any, config: any }} deps */
export function createSkillImport({ ctx, db, config }) {
  return defineTool({
    name: 'skill_import',
    description:
      '把一个技能包导入到 public（$DSH_HOME/skills）或 toolbox（<项目根>/.dsh/skills）。来源可以是本地目录、.zip、或单个 SKILL.md。包里只有一个技能时直接导入；有多个时先返回候选清单（不替你猜），再用 names 指定要导入哪几个。会校验 name 是否 kebab-case、description 非空、大小上限、是否含软链；每个技能整目录一起迁移，任一失败全部回滚。同名技能必须显式指定 onConflict。导入不生成昵称，需要时用 skill_i18n 手填。',
    parameters: {
      source: { type: 'string', required: true, description: '本地绝对路径：技能目录、.zip 包、或单个 .md 文件' },
      scope: { type: 'string', required: true, description: 'public（用户级，跨项目）或 toolbox（跟随当前项目）' },
      names: { type: 'string', description: '包里有多个技能时，用逗号分隔指定要导入的名字（frontmatter 的 name），如 "pdf,docx"。不传且只有一个候选时直接导入' },
      onConflict: { type: 'string', description: '同名时的处理：skip / overwrite / rename；不传则冲突直接报错。不设默认值' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          mode: { type: 'string', description: 'single / multiple / choose（choose 表示等你点名，尚未写入任何文件）' },
          imported: { type: 'boolean', description: '是否至少写入了一个技能（choose 时为 false）' },
          count: { type: 'number', description: '本次写入的技能数' },
          items: {
            type: 'array',
            description: '每个技能的导入结果',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', description: '最终技能名（rename 时是新名字）' },
                renamedFrom: nullableString('rename 时的原名'),
                scope: { type: 'string', description: 'public / toolbox' },
                path: nullableString('导入后的技能路径'),
                conflict: { type: 'string', description: 'none / skipped / overwritten / renamed' },
                files: { type: 'number', description: '文件数' },
                bytes: { type: 'number', description: '总字节数' },
                untrusted: { type: 'boolean', description: '是否含 scripts/（只标记，不执行）' },
                discovered: { type: 'boolean', description: '官方 provider 是否已发现它' },
              },
            },
          },
          candidates: {
            type: 'array',
            description: 'mode 为 choose 时列出包里的候选技能',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', description: 'frontmatter 的 name（为空表示没读到）' },
                description: { type: 'string', description: 'frontmatter 的 description' },
                dir: { type: 'string', description: '包内相对路径' },
                valid: { type: 'boolean', description: '名字是否合法（kebab-case 且非空）' },
                error: nullableString('读不出名字时的原因'),
              },
            },
          },
          nextStep: { type: 'string', description: '给下一步的建议' },
        },
      },
      render: (_args, value) => {
        if (value.mode === 'choose') {
          return [{
            type: 'text',
            text: [
              `包里有 ${value.candidates.length} 个技能，还没有写入任何文件：`,
              ...value.candidates.map((/** @type {any} */ item) => `- ${item.name || '（名字读不出）'}（${item.dir}）${item.valid ? '' : ' ✗ 不可直接导入：' + (item.error ?? '名字不合法')}${item.description === '' ? '' : `\n  ${item.description}`}`),
              value.nextStep,
            ].join('\n'),
          }]
        }
        const lines = [value.count === 1 ? `已处理 1 个技能：` : `已处理 ${value.count} 个技能：`]
        for (const item of value.items) {
          if (item.conflict === 'skipped') {
            lines.push(`- ${item.name}：已跳过（原名未改动，仍在 ${item.path}）`)
            continue
          }
          lines.push(`- ${item.name}${item.renamedFrom === null ? '' : `（原名 ${item.renamedFrom}，重名改成新名字）`}：${item.path}`)
          lines.push(`  ${item.files} 个文件 / ${item.bytes} 字节${item.untrusted ? '，含 scripts/（untrusted，不会执行）' : ''}`)
          lines.push(`  官方发现：${item.discovered ? '已生效' : '暂未看到（可能需要等一次目录扫描）'}${item.conflict === 'overwritten' ? '；旧目录已整棵移进禁用站（skill_trash_list 里能看到，确认新版本没问题后再 purge）' : ''}`)
        }
        lines.push(value.nextStep)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const where = await lookup(ctx, exec)
      const root = skillsRootOf(args.scope, where.cwd)
      const conflictMode = args.onConflict
      if (conflictMode !== undefined && !['skip', 'overwrite', 'rename'].includes(conflictMode)) {
        throw new Error(`onConflict 只能是 skip / overwrite / rename，收到 "${String(conflictMode)}"`)
      }
      const kind = await pathKind(args.source)
      const stage = await makeStage(root, hashOf(args.source, String(Date.now())))
      const incoming = join(stage, 'incoming')
      /** @type {string[]} */
      const moved = []
      /** @type {Array<{ backup: string, original: string, id: string }>} */
      const backups = []
      try {
        if (kind === 'dir') await copyTree(resolve(args.source), incoming)
        else if (kind === 'zip') {
          await extractZip(await readFile(resolve(args.source)), incoming, config.limits)
        } else await stageSingleFile(resolve(args.source), stage)

        /** @type {any[]} */
        const found = await scanCandidates(incoming)
        if (found.length === 0) {
          throw new Error(
            '没有找到技能：根目录、一层子目录、以及"根下只有一个目录"时的下一层，都没有 SKILL.md，也没有单个 .md',
          )
        }

        const wanted = [...new Set(
          String(args.names ?? '')
            .split(/[,;，；]/u)
            .map((item) => item.trim())
            .filter((item) => item !== ''),
        )]
        let selected = found
        if (wanted.length > 0) {
          const byName = new Map(found.filter((item) => item.name !== '').map((item) => [item.name, item]))
          const missing = wanted.filter((name) => !byName.has(name))
          if (missing.length > 0) {
            const available = found.map((item) => item.name || `${item.rel}（读不出名字）`).join('、')
            throw new Error(`包里没有这些技能：${missing.join('、')}。可选：${available}`)
          }
          selected = wanted.map((name) => byName.get(name))
        } else if (found.length > 1) {
          return {
            mode: 'choose',
            imported: false,
            count: 0,
            items: [],
            candidates: found.map((item) => ({
              name: item.name,
              description: item.description,
              dir: item.rel,
              valid: isValidSkillName(item.name) && item.error === undefined,
              error: item.error ?? null,
            })),
            nextStep: `用 names 指定要导入哪些（逗号分隔），例如 names: "${found
              .map((item) => item.name)
              .filter((name) => isValidSkillName(name))
              .slice(0, 3)
              .join(',')}"。不指定就一个都不写。`,
          }
        }

        // 统一成"目录形态"再校验：扁平 .md 先在 staging 里包成 <name>/SKILL.md，不碰正式根
        /** @type {any[]} */
        const prepared = []
        for (const item of selected) {
          let dir = item.dir
          if (dir === undefined) {
            const flat = await readSkillFileMeta(item.file, config.limits)
            dir = join(incoming, flat.name)
            await mkdir(dir, { recursive: true })
            await copyFile(item.file, join(dir, 'SKILL.md'))
          }
          const meta = await readSkillMeta(dir, config.limits)
          const tree = await walk(dir, config.limits)
          prepared.push({ dir, meta, tree })
        }

        // 冲突判定与落位必须在同一把锁里：两个会话同时导入同名包时，
        // "查重 → 改名 → rename" 中间不许插进另一个写入者。
        /** @type {any[]} */
        const done = []
        await withLock(db, async () => {
          for (const item of prepared) {
            const originalName = item.meta.name
            let finalName = originalName
            let conflict = 'none'
            let renamedFrom = null
            const existing = await findExisting(root, finalName)
            if (existing !== undefined) {
              if (conflictMode === undefined) {
                throw new Error(
                  `同名技能已存在：${existing}。请用 onConflict 显式选择 skip / overwrite / rename，不设默认值`,
                )
              }
              if (conflictMode === 'skip') {
                done.push({ skipped: true, name: finalName, path: existing, conflict: 'skipped', item, renamedFrom: null })
                continue
              }
              if (conflictMode === 'rename') {
                finalName = await freeName(root, finalName)
                await rewriteSkillName(item.dir, finalName)
                conflict = 'renamed'
                renamedFrom = originalName
              } else {
                conflict = 'overwritten'
                // 备份必须走 movePath：rename 在跨越卷（项目在 D 盘、DSH_HOME 在 C 盘）时
                // 直接抛 EXDEV，整个导入会失败并回滚。
                const index = await readIndex(db)
                const backupId = nextTrashId(db, finalName, index.map((entry) => entry.id))
                const backup = join(trashRootOf(db), backupId)
                await movePath(existing, backup)
                // 先登记再写索引：写索引失败时 catch 才知道要把旧目录搬回去，
                // 否则旧技能会卡在禁用站里、索引里却没有它。
                backups.push({ backup, original: existing, id: backupId })
                // 同时写进禁用站索引：否则它只是个"无索引目录"——列表里 origin 未知、
                // skill_enable 找不到它、purge all 又会把它当垃圾一起删掉。
                const { kind: backupKind } = unitOf(existing)
                index.push({
                  id: backupId,
                  name: finalName,
                  scope: args.scope,
                  kind: backupKind,
                  origin: existing,
                  at: new Date().toISOString(),
                  reason: 'import-overwrite',
                })
                await writeIndex(db, index)
              }
            }
            const target = join(root, finalName)
            await rename(item.dir, target)
            moved.push(target)
            done.push({ skipped: false, name: finalName, path: target, conflict, item, renamedFrom })
          }
        })

        const items = []
        for (const record of done) {
          if (record.skipped === false) {
            const discovered = await waitForSkill(ctx, where, record.name, 3_000)
            if (!discovered) {
              throw new Error(
                `文件已就位，但官方 provider 没有发现 "${record.name}"（可能 frontmatter 不合法）。已回滚，原始目录保持原样`,
              )
            }
          }
          items.push({
            name: record.name,
            renamedFrom: record.renamedFrom,
            scope: args.scope,
            path: record.path,
            conflict: record.conflict,
            files: record.item.tree.files,
            bytes: record.item.tree.bytes,
            untrusted: record.item.tree.hasScripts,
            discovered: record.skipped === false,
          })
        }

        const importedCount = items.filter((item) => item.conflict !== 'skipped').length
        return {
          mode: importedCount > 1 ? 'multiple' : 'single',
          imported: importedCount > 0,
          count: importedCount,
          items,
          candidates: [],
          nextStep:
            importedCount === 0
              ? '全部被跳过，原有技能未被改动。'
              : '已导入；需要昵称时手工写 sidecar（面板「命名」，或 skill_i18n 传 displayName）。',
        }
      } catch (error) {
        const rollback = async () => {
          for (const target of moved) await rm(target, { recursive: true, force: true }).catch(() => {})
          for (const entry of backups) await movePath(entry.backup, entry.original).catch(() => {})
          if (backups.length > 0) {
            // 备份搬回去了，索引条目也得跟着撤，否则会留下"索引在、实体没了"的坏条目。
            const ids = new Set(backups.map((entry) => entry.id))
            const index = await readIndex(db).catch(() => [])
            await writeIndex(db, index.filter((row) => !ids.has(row.id))).catch(() => {})
          }
          moved.length = 0
        }
        await withLock(db, rollback).catch(rollback)
        throw new Error(`导入失败，已回滚：${error instanceof Error ? error.message : String(error)}`)
      } finally {
        await rm(stage, { recursive: true, force: true }).catch(() => {})
      }
    },
    presentCall(args) {
      return { card: 'generic', title: '导入技能', kind: 'write', rawInput: args }
    },
    timeoutMs: 120_000,
  })
}
