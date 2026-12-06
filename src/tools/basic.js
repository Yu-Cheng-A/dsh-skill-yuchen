import { defineTool } from '@deepseek-ai/dsh-tools'
import { isModelInvocable } from '@deepseek-ai/dsh-skill'

import { DEFAULT_LIST_LIMIT, STATUS_TEXT, listSkills, lookup, nullableString, resolveSkill } from '../core.js'
import { DESCRIPTION_MAX, NAME_MAX, ensureDescription, readSidecar, scopeOf, writeManualI18n } from '../i18n.js'
import { withLock } from '../trash.js'

/** @param {{ ctx: any, db: any }} deps */
export function createSkillList({ ctx, db }) {
  return defineTool({
    name: 'skill_list',
    description:
      '列出当前会话可见的 DSH 技能：名字、描述、来源层、是否允许模型主动调用、技能文件路径。数据来自官方技能注册表，只读，不产生模型调用。技能多时用 query 过滤、limit 截断。',
    parameters: {
      query: { type: 'string', description: '可选：按名字/英文描述/昵称/中文介绍做不区分大小写的子串过滤' },
      limit: { type: 'number', description: `可选：最多返回多少条（1–500）；不传按默认 ${DEFAULT_LIST_LIMIT} 条，传更大值看全部` },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          count: { type: 'number', description: '本次返回的技能数量（截断后）' },
          total: { type: 'number', description: '过滤后的技能总数（截断前）' },
          truncated: { type: 'boolean', description: '是否因 limit 截断' },
          cwd: nullableString('解析到的项目根目录，没有则为 null'),
          skills: {
            type: 'array',
            description: '技能列表',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', description: '技能名' },
                description: { type: 'string', description: '一句话描述' },
                whenToUse: nullableString('何时使用'),
                source: { type: 'string', description: '来源层，如 user-dsh / project-dsh / custom / runtime' },
                provider: { type: 'string', description: '提供方' },
                modelInvocable: { type: 'boolean', description: '模型能否主动调用' },
                path: nullableString('技能文件绝对路径'),
                displayName: nullableString('昵称，来自 sidecar；缺失为 null'),
                displayDescription: nullableString('中文介绍，来自 sidecar；缺失为 null'),
                i18nState: { type: 'string', description: 'none / pending / auto / manual' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const lines = value.skills.length === 0
          ? ['（当前上下文没有可见技能）']
          : value.skills.map((/** @type {any} */ s) => {
              const label = s.displayName ?? s.name
              const flag = s.modelInvocable ? '' : '  [模型不可主动调用]'
              const desc = s.displayDescription ?? s.description
              return `- ${label}（${s.source}）${flag}\n  ${desc}`
            })
        const head = value.truncated
          ? `技能 ${value.count} 个（过滤后共 ${value.total} 个，已截断；用 limit 调大或 query 收窄；项目根：${value.cwd ?? '未解析'}）`
          : `技能 ${value.count} 个（项目根：${value.cwd ?? '未解析'}）`
        return [
          {
            type: 'text',
            text: [head, ...lines].join('\n'),
          },
        ]
      },
    },
    async execute(args, exec) {
      const { cwd, skills } = await listSkills(ctx, exec)
      const entries = await readSidecar(db)
      const limit = Number.isInteger(args.limit) && args.limit > 0 ? Math.min(args.limit, 500) : DEFAULT_LIST_LIMIT
      const query = typeof args.query === 'string' && args.query.trim() !== ''
        ? args.query.trim().toLowerCase()
        : undefined
      const rows = skills
        .map((/** @type {any} */ s) => {
          const entry = entries.get(`${scopeOf(s.source)}:${s.name}`)
          return {
            name: s.name,
            description: s.description,
            whenToUse: s.whenToUse ?? null,
            source: s.source,
            provider: s.provider,
            modelInvocable: isModelInvocable(s),
            path: s.path ?? null,
            displayName: entry?.displayName ?? null,
            displayDescription: entry?.displayDescription ?? null,
            i18nState: entry?.i18nState ?? 'none',
          }
        })
        .filter((/** @type {any} */ row) => query === undefined || [
          row.name,
          row.description,
          row.displayName ?? '',
          row.displayDescription ?? '',
        ].some((/** @type {any} */ field) => String(field ?? '').toLowerCase().includes(query)))
        .sort((/** @type {any} */ a, /** @type {any} */ b) => a.name.localeCompare(b.name))
      const total = rows.length
      const shown = rows.slice(0, limit)
      return { count: shown.length, total, truncated: shown.length < total, cwd, skills: shown }
    },
    presentCall(args) {
      return { card: 'generic', title: '列出技能', kind: 'read', rawInput: args }
    },
    isConcurrencySafe: true,
    timeoutMs: 15_000,
  })
}

/** @param {{ ctx: any, db: any, config: any, limit: any }} deps */
export function createSkillI18n({ ctx, db, config, limit }) {
  return defineTool({
    name: 'skill_i18n',
    description:
      '给一个技能写昵称与中文介绍，写入库级 sidecar 缓存（$DSH_HOME/dsh-skill/<id>.json）。昵称（displayName）由用户指定，本插件绝不生成名字；不写昵称也可以，列表会回落技能原本的英文名。中文介绍可手填，也可传 autoDescription: true 自动生成一句中文介绍（原文描述已经是短中文、或同内容在别的 scope 生成过时直接复用，不重复调模型；默认不覆盖已手填的介绍）。仅当用户明确说“把这个技能显示成 X / 起个昵称 / 写个中文介绍”时调用；浏览列表、导入技能都不会触发它。',
    parameters: {
      name: { type: 'string', required: true, description: '技能的官方 name（kebab-case），如 test-hello' },
      path: {
        type: 'string',
        description: '可选：技能文件或技能目录的绝对路径。同名技能同时存在于公共与多个工作区时用它精确指定（面板会带）',
      },
      displayName: { type: 'string', description: `昵称（最多 ${NAME_MAX} 个字），由用户指定，例如 "PDF 工具"；可以留空，留空就用技能原本的英文名` },
      displayDescription: { type: 'string', description: `可选：手填的中文介绍（最多 ${DESCRIPTION_MAX} 个字）；传了 autoDescription 时忽略本字段` },
      autoDescription: { type: 'boolean', description: '可选：true 时自动生成一句中文介绍（原文已是短中文或同内容生成过会直接复用）；绝不生成名字，昵称留空也能只生成介绍' },
      overwrite: { type: 'boolean', description: '可选：autoDescription 时是否覆盖已手填的中文介绍；默认 false（手填优先）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', description: 'sidecar 主键，形如 public:test-hello' },
          name: { type: 'string', description: '技能官方 name' },
          displayName: nullableString('昵称'),
          displayDescription: nullableString('中文介绍'),
          descriptionBy: { type: 'string', description: 'manual / model / source：中文介绍是手填、模型生成，还是直接复用了技能原文的中文描述' },
          i18nState: { type: 'string', description: 'none / manual' },
          status: { type: 'string', description: 'manual-written / description-generated / description-kept' },
          file: nullableString('sidecar 文件绝对路径'),
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: [
            `技能 ${value.name}（${value.id}）`,
            `昵称：${value.displayName ?? '（无）'}`,
            `中文介绍：${value.displayDescription ?? '（无）'}`,
            `介绍来源：${value.descriptionBy === 'model' ? '模型生成' : value.descriptionBy === 'source' ? '原文中文描述' : '手填'}`,
            `状态：${STATUS_TEXT[/** @type {keyof typeof STATUS_TEXT} */ (value.status)] ?? value.status}`,
            `文件：${value.file ?? '（未写入）'}`,
          ].join('\n'),
        },
      ],
    },
    async execute(args, exec) {
      const where = await lookup(ctx, exec)
      // 名字永远不自动生成；但昵称可以留空（列表回落英文名）。两个都不给就没内容可写，直接报错。
      if (
        args.autoDescription !== true
        && (args.displayName === undefined || args.displayName === null)
        && (args.displayDescription === undefined || args.displayDescription === null)
      ) {
        throw new Error('至少传 displayName 或 displayDescription（昵称可以留空，但不能两个都空）')
      }
      const summary = await resolveSkill(ctx, where, args.name, args.path)
      if (summary === undefined) {
        throw new Error(`skill "${args.name}" is unknown or no longer available`)
      }
      // path 要带上：指纹优先按磁盘文件算（注册表的 content 可能缺失）。
      const skill = {
        name: summary.name,
        description: summary.description,
        whenToUse: summary.whenToUse,
        content: summary.content,
        source: summary.source,
        path: summary.path,
      }
      // 自动生成介绍：模型只生成 displayDescription；昵称可选，留空就只写介绍。
      if (args.autoDescription === true) {
        const result = await ensureDescription(ctx, db, skill, { displayName: args.displayName ?? null }, config.i18n, {
          signal: exec.signal,
          timeoutMs: config.i18n.timeoutMs,
          limit,
          overwrite: args.overwrite === true,
        })
        return {
          id: result.id,
          name: summary.name,
          displayName: result.entry.displayName ?? null,
          displayDescription: result.entry.displayDescription ?? null,
          descriptionBy: result.entry.descriptionBy ?? null,
          i18nState: result.entry.i18nState,
          status: result.status,
          file: result.file ?? null,
        }
      }
      const result = await withLock(db, () =>
        writeManualI18n(db, skill, {
          displayName: args.displayName,
          displayDescription: args.displayDescription,
        }),
      )
      return {
        id: result.id,
        name: summary.name,
        displayName: result.entry.displayName ?? null,
        displayDescription: result.entry.displayDescription ?? null,
        descriptionBy: result.entry.descriptionBy ?? 'manual',
        i18nState: result.entry.i18nState,
        status: result.status,
        file: result.file ?? null,
      }
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: '写入手工昵称',
        kind: 'write',
        rawInput: args,
      }
    },
    timeoutMs: 15_000,
  })
}
