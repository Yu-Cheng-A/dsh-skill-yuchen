/**
 * 浏览器半侧的单元测试：不启动浏览器，只验证 bundle 的"形状"。
 *
 * 这块最容易出的错不是逻辑，而是契约——服务没走 `ctx.inject`（cordis 对未声明的
 * 服务直接抛错）、`guide` 写成对象而不是数组、slot 键名不对。这些在 DSH 里
 * 表现出来都只是"界面上什么都没有、也没有报错"，所以值得在本地先钉死。
 *
 * 形状的来源：`dsh-context@0.87.2` 的产物（能正常工作的实现）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const entries = []
globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      entries.push(entry)
    },
  },
}

await import(pathToFileURL(join(import.meta.dirname, '..', 'src', 'client.js')).href)

/** 极简 react 替身：够跑一次渲染即可。 */
const react = {
  createElement(type, props, ...children) {
    return { type, props: props ?? {}, children }
  },
  useState(initial) {
    return [initial, () => {}]
  },
  useEffect() {},
  useRef(initial) {
    return { current: initial }
  },
}

function loadPlugin() {
  assert.equal(entries.length, 1)
  assert.equal(entries[0].id, 'dsh-skill-yuchen')
  return entries[0].factory((id) => {
    if (id === 'react') return react
    throw new Error(`bundle 不该 require "${id}"`)
  })
}

/** 造一个能跑 apply 的 ctx；`withTabs: false` 用来测服务缺席时的降级。 */
function makeCtx({ withTabs = true } = {}) {
  const tabs = []
  const slots = []
  const scoped = {
    slots: {
      inject(name, callback) {
        callback()
        return () => slots.push({ injected: name })
      },
      register(definition, component) {
        slots.push({ definition, component })
        return () => {}
      },
    },
  }
  if (withTabs) {
    scoped.sidebarRightTabs = {
      register(definition) {
        tabs.push(definition)
        return () => {}
      },
    }
  }
  const ctx = {
    slots: scoped.slots,
    effect(fn) {
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    inject(deps, callback) {
      assert.deepEqual(deps, ['sidebarRightTabs'])
      return callback(scoped)
    },
  }
  return { ctx, tabs, slots }
}

/** 把元素树拍平成文本，用来断言渲染结果。 */
function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  return textOf(node.children)
}

/** 取根节点直接子元素的 className 顺序，用来断言布局位置。 */
function classesOf(root) {
  return root.children
    .filter((node) => node && typeof node === 'object' && typeof node.props?.className === 'string')
    .map((node) => node.props.className)
}

test('client bundle：注册一个 factory，返回带 apply 的 cordis 插件', () => {
  const plugin = loadPlugin()
  assert.equal(plugin.name, 'dsh-skill-yuchen')
  assert.equal(typeof plugin.apply, 'function')
  // inject 只写真正会阻塞的服务：写错一个服务名，插件就永远不 apply
  assert.deepEqual(plugin.inject, ['slots'])
})

test('client bundle：apply 注册右侧栏 tab（guide 是数组）与正文/标题 slot', () => {
  const plugin = loadPlugin()
  const { ctx, tabs, slots } = makeCtx()

  plugin.apply(ctx)

  assert.equal(tabs.length, 1)
  assert.equal(tabs[0].id, 'dsh-skill-yuchen')
  assert.equal(tabs[0].kind, 'skill-library')
  assert.equal(tabs[0].title(), '技能库')
  // dsh-context 的 guide 是数组；写成对象时注册会失败且不报错
  assert.equal(Array.isArray(tabs[0].guide), true)
  assert.equal(tabs[0].guide[0].id, 'dsh-skill-yuchen')
  assert.equal(tabs[0].guide[0].order, 30)
  assert.equal(tabs[0].guide[0].title(), '技能库')

  const registered = slots.filter((item) => item.definition !== undefined)
  // 先等槽就绪再注册左侧入口（panellist → main），再是右侧栏的正文与标题
  assert.deepEqual(
    registered.map((item) => item.definition.name),
    ['sidebar.panellist', 'main', 'sidebar.right.pane.tab', 'sidebar.right.pane.tab.title'],
  )
  assert.equal(registered[0].definition.id, 'dsh-skill-yuchen')
  assert.equal(registered[0].definition.label(), '技能库')
  assert.equal(registered[1].definition.key, 'dsh-skill-yuchen')
  assert.equal(registered[2].definition.key, 'dsh-skill-yuchen')
  assert.equal(registered[3].definition.key, 'dsh-skill-yuchen')
  assert.equal(typeof registered[2].component, 'function')
})

test('client bundle：sidebarRightTabs 缺席时只警告，不抛也不注册', () => {
  const plugin = loadPlugin()
  const { ctx, tabs, slots } = makeCtx({ withTabs: false })
  const warnings = []
  const original = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    assert.doesNotThrow(() => plugin.apply(ctx))
  } finally {
    console.warn = original
  }
  assert.equal(tabs.length, 0)
  // 右侧栏缺席不影响左侧栏入口与整页
  assert.equal(slots.some((item) => item.definition?.name === 'sidebar.right.pane.tab'), false)
  assert.equal(slots.some((item) => item.definition?.name === 'sidebar.panellist'), true)
  assert.match(warnings.join('\n'), /sidebarRightTabs 一直没出现/u)
})

test('client bundle：面板首屏渲染出标题与加载态', () => {
  const plugin = loadPlugin()
  const { ctx, slots } = makeCtx()
  plugin.apply(ctx)

  const body = slots.find((item) => item.definition?.name === 'sidebar.right.pane.tab')
  const text = textOf(body.component())
  assert.match(text, /技能库/u)
  assert.match(text, /正在读取/u)
  // 首屏就该有的骨架：三段过滤、搜索占位、导入入口、禁用站
  assert.match(text, /全部/u)
  assert.match(text, /公共/u)
  assert.match(text, /工作区/u)
  assert.match(text, /导入/u)
  assert.match(text, /禁用站/u)
})

test('client bundle：行内操作与弹层标题叫「命名」，字段标签叫「昵称」', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  // 行内操作：点开命名弹层的那一颗（0.14.6 起收进「⋯」菜单，label 与 run 分开写）
  assert.match(source, /label: '命名', run: \(\) => props\.onI18n\(skill\)/u)
  // 弹层标题
  assert.match(source, /h\('h2', null, '命名'\)/u)
  // 操作项不该退回旧文案
  assert.doesNotMatch(source, /onI18n\(skill\) \}, '中文名'\)/u)
  assert.doesNotMatch(source, /h\('h2', null, '中文名'\)/u)
  // 「昵称」用来描述数据字段，不是操作项
  assert.match(source, /昵称（最多/u)
  // 搜索框占位只提名字与描述，不再引导用户去搜昵称
  assert.match(source, /搜索名字或描述/u)
  assert.doesNotMatch(source, /搜索名字、中文名或描述/u)
})

test('client bundle：多技能包在弹层里勾选后再导入', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  // /import 返回 choose 时留在弹层，装进 candidates 进第二屏（不关弹层、不只弹 toast）
  assert.match(source, /value\.mode === 'choose'/u)
  assert.match(source, /candidates, picked: \[\]/u)
  // 第二屏：候选行可勾选、全选、上一步
  assert.match(source, /className: `sl-cand\$\{/u)
  assert.match(source, /onPickAll/u)
  assert.match(source, /'上一步'/u)
  // 导入成功直接排队补中文介绍，不用用户再打开「命名」点按钮
  assert.match(source, /queueImportDescriptions\(imported, cwdOfTarget, value\.count\)/u)
  assert.match(source, /autoDescription: true/u)
  assert.match(source, /setTimeout\(\(\) => controller\.abort\(\), 30_000\)/u)
  assert.match(source, /Math\.min\(2, job\.queue\.length\)/u)
  // 弹层限高 + 列表滚动 + 描述只显示两行（0.14.14：修「滑不动、列表撑爆屏幕、描述一整坨」）
  assert.match(source, /sl-sheet sl-cand-sheet/u)
  assert.match(source, /max-height:34vh/u)
  assert.match(source, /-webkit-line-clamp:2/u)
  // 勾中的名字用逗号拼回去再发一次，走 names 参数
  assert.match(source, /body\.names = names/u)
  assert.match(source, /sheet\.picked\.join\(','\)/u)
  // 一个都没勾时按钮禁用 + 兜底报错
  assert.match(source, /disabled: picked\.length === 0/u)
  assert.match(source, /至少勾一个技能/u)
  // 换来源路径就回第一屏，旧候选作废
  assert.match(source, /candidates: \[\], picked: \[\], error: ''/u)
})

test('client bundle：批量模式整卡勾选，禁用直接走、删除先确认', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  // 工具栏：普通态有「多选」入口，多选态有计数 / 全选 / 禁用 / 删除 / 取消
  assert.match(source, /'多选'/u)
  assert.match(source, /已选 \$\{/u)
  assert.match(source, /'全选'/u)
  assert.match(source, /'全不选'/u)
  // 卡片进入批量态：整卡点选、勾选框、⋯菜单藏起来
  assert.match(source, /sl-card\$\{batchable \? ' batch'/u)
  assert.match(source, /sl-batch-box/u)
  assert.match(source, /batchable\s*\?\s*null\s*:\s*h\(\s*'div',\s*\{ className: `sl-more/u)
  // 只给「能管理的」技能勾选框，跟单卡片菜单同一个 editable 口径
  assert.match(source, /isManaged\(skill\.source\) && skill\.scope !== 'session'/u)
  // 逐个走单条路由：禁用直接执行，删除先弹确认层，失败按名字汇总
  assert.match(source, /\/dsh-skill-yuchen\/\$\{action\}/u)
  assert.match(source, /runBatch\('disable'\)/u)
  assert.match(source, /runBatch\('delete'\)/u)
  assert.match(source, /失败 \$\{failed\.length\} 个/u)
  assert.match(source, /function BatchDeleteSheet/u)
  assert.match(source, /确认删除 \$\{names\.length\} 个技能/u)
  // 确认弹层的名字在打开时快照，避免列表刷新后清空
  assert.match(source, /names: batchPickedSkills\.map/u)
})

test('client bundle：禁用站也有批量（整行勾选，恢复逐个走、删除一次走 /trash-purge）', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  // TrashSheet 批量态：行级勾选框、头部「已选 / 全选 / 恢复 / 删除 / 取消」
  assert.match(source, /sl-trash-row\$\{batchMode \? ' batch'/u)
  assert.match(source, /function startTrashBatch/u)
  assert.match(source, /runTrashBatchRestore/u)
  // 恢复批量：逐个 /enable 并带条目自己的 cwd；无索引条目跳过并计入失败
  assert.match(source, /dsh-skill-yuchen\/enable\$\{search\}/u)
  // 同名技能散在多个工作区时按条目 id 精确恢复
  assert.match(source, /body: \{ name: item\.name, id: item\.id \}/u)
  // 批量彻底删除失败要留在确认层里显示原因
  assert.match(source, /const ok = await runTrashPurge\(batchRemove\.ids\)/u)
  assert.match(source, /if \(!ok\) return/u)
  assert.match(source, /无索引/u)
  // 删除批量：一次 /trash-purge 按 ids 精确清，名字与 id 都在打开确认层时快照
  assert.match(source, /dsh-skill-yuchen\/trash-purge/u)
  assert.match(source, /entries: ids/u)
  assert.match(source, /kind: 'trash'/u)
  assert.match(source, /ids: trashPickedItems\.map/u)
  // 确认弹层按 kind 分发：trash 走 purge、skills 走循环单删
  assert.match(source, /batchRemove\.kind === 'trash'/u)
  assert.match(source, /await runBatch\('delete'\)/u)
  // 弹层限高 + 列表内滚动
  assert.match(source, /sl-trash-sheet/u)
  assert.match(source, /sl-trash-list/u)
  // 禁用站按「公共 / 工作区」分段，工作区段内再按 cwd 分小组，小组头显示工作区名
  assert.match(source, /groupHead\('公共', SCOPE\.public\.color, publicItems\.length\)/u)
  assert.match(source, /groupHead\('工作区', SCOPE\.toolbox\.color, toolboxItems\.length\)/u)
  assert.match(source, /sl-ws-group/u)
  assert.match(source, /byCwd\.get\(cwd\)\.map\(rowOf\)/u)
  assert.match(source, /workspaces\.find\(\(entry\) => pathKey\(entry\.path\) === key\)/u)
  // 小组头用工作区名，不是技能名：名字来自工作区列表，拿不到才退回路径末段
  assert.match(source, /const wsTitleOf = \(cwd\) =>/u)
  assert.match(source, /sl-ws-name/u)
  // 插件关开不重载页面：样式必须每次挂载刷新，否则新加的类永远拿不到样式
  assert.match(source, /style\.textContent !== CSS\) style\.textContent = CSS/u)
  assert.match(source, /dsh-skill-library-styles/u)
  // 勾选态的对勾：主面板卡片与禁用站行都要把字符从透明翻成白色
  assert.match(source, /\.sl-trash-row\.batch\.on \.sl-batch-box\{background:var\(--sl-accent\)/u)
})

test('client bundle：移动弹层可多选，勾一个移动、勾多个复制到多个工作区', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  // 菜单项：移动和复制收在同一个弹层里
  assert.match(source, /label: '移动 \/ 复制…'/u)
  assert.match(source, /onMove: openMove/u)
  assert.match(source, /function MoveSheet\(props\)/u)
  assert.match(source, /h\('h2', null, '移动 \/ 复制技能'\)/u)
  assert.match(source, /h\(MoveSheet,/u)
  // 目标取自宿主的工作区列表（空工作区也能收技能），不是 /state 的技能分组
  assert.match(source, /targets = workspaceTargets/u)
  assert.match(source, /scope: 'toolbox',\s+cwd: workspace\.path/u)
  assert.match(source, /label: workspace\.title \|\| workspace\.path/u)
  assert.match(source, /request\('\/dsh-skill-yuchen\/workspaces'\)/u)
  assert.match(source, /label: '公共（所有会话）'/u)
  // 多选：勾一个跨作用域走移动，其余（多个 / 同作用域换项目）走复制
  assert.match(source, /function toggleMoveTarget\(target\)/u)
  assert.match(source, /function confirmMove\(\)/u)
  assert.match(source, /const moving = single !== null && single\.scope !== skill\.scope/u)
  assert.match(source, /dsh-skill-yuchen\/move\$\{search\}/u)
  assert.match(source, /const cwd = single\.scope === 'toolbox' \? single\.cwd : skill\.ws/u)
  // 带着技能文件路径：同名技能散在公共与多个工作区时，服务端按路径才定位到点中的那份
  assert.match(source, /body: \{ name: skill\.name, scope: single\.scope, path: skill\.path \}/u)
  assert.match(source, /dsh-skill-yuchen\/copy\$\{search\}/u)
  assert.match(source, /targets: picked\.map/u)
})

test('client bundle：顶部工具条有「检测」，弹层只读展示问题清单', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  assert.match(source, /onClick: openDoctor \}, '检测'/u)
  assert.match(source, /function DoctorSheet\(props\)/u)
  assert.match(source, /h\('h2', null, '技能检测'\)/u)
  assert.match(source, /h\(DoctorSheet,/u)
  assert.match(source, /\/dsh-skill-yuchen\/doctor/u)
  assert.match(source, /检测通过，没有发现问题/u)
  assert.match(source, /重新检查/u)
  // 面板没有会话上下文：明确写“未对照注册表”，不能把每条技能都当错误
  assert.match(source, /只读检查，不会修改任何文件/u)
  assert.match(source, /检查项：缺少 SKILL\.md/u)
  assert.match(source, /面板里没有对话上下文/u)
  assert.match(source, /面板未对照注册表/u)
  assert.match(source, /sl-doc-note/u)
  // 问题按 severity 上色，路径给等宽小字
  assert.match(source, /sl-doc-row \$\{row\.severity\}/u)
  assert.match(source, /sl-doc-path/u)
})

test('client bundle：卡片菜单不再放「自动优化」，单技能优化入口已删', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  assert.doesNotMatch(source, /label: '自动优化'/u)
  assert.doesNotMatch(source, /onOptimize/u)
  assert.doesNotMatch(source, /function OptimizeSheet\(props\)/u)
  assert.doesNotMatch(source, /自动优化技能/u)
  // 批量入口与还原链路保留
  assert.match(source, /function BatchOptimizeSheet\(props\)/u)
  assert.match(source, /\/dsh-skill-yuchen\/optimize-batch/u)
})

test('client bundle：检测弹层左下角批量优化，支持多选后再预览', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  assert.match(source, /function BatchOptimizeSheet\(props\)/u)
  assert.match(source, /'选择要优化的技能' : '批量优化预览'/u)
  assert.match(source, /BatchOptimizeSheet,/u)
  assert.match(source, /onBatchOptimize: openBatchOptimize/u)
  assert.match(source, /function openBatchOptimize\(items\)/u)
  assert.match(source, /function toggleBatchPath\(path\)/u)
  assert.match(source, /function toggleAllBatch\(\)/u)
  assert.match(source, /async function previewBatchOptimize\(\)/u)
  assert.match(source, /async function applyBatchOptimize\(\)/u)
  assert.match(source, /\/dsh-skill-yuchen\/optimize-batch/u)
  assert.match(source, /body: \{ paths \}/u)
  assert.match(source, /body: \{ paths, apply: true \}/u)
  assert.match(source, /优化技能（\$\{optimizeItems\.length\}）/u)
  assert.match(source, /props\.onBatchOptimize\?\.\(optimizeItems\)/u)
  assert.match(source, /row\.code !== 'body-too-large' && row\.code !== 'bom'/u)
  assert.match(source, /预览选中 \$\{picked\.length\} 个/u)
  assert.match(source, /应用 \$\{data\.changed\} 个/u)
  assert.match(source, /role: 'checkbox'/u)
  assert.match(source, /onToggleAll: toggleAllBatch/u)
  assert.match(source, /逐个写入；每个技能单独备份、单独可还原/u)
})

test('client bundle：批量优化预览能展开只读 diff', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  assert.match(source, /function DiffView\(props\)/u)
  assert.match(source, /查看差异（\+\$\{diff\.added\} \/ -\$\{diff\.removed\}/u)
  assert.match(source, /sl-diff-\$\{line\.type\}/u)
  assert.match(source, /h\(DiffView, \{ diff: item\.diff \}\)/u)
  assert.match(source, /item\.ok === true \? h\(DiffView/u)
})

test('client bundle：介绍补全只列缺失/过期/失败，支持单条与全部', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  assert.match(source, /function I18nAuditSheet\(props\)/u)
  assert.match(source, /pendingDescription = skills\.filter/u)
  assert.match(source, /descriptionStatus === 'missing'/u)
  assert.match(source, /descriptionStatus === 'stale'/u)
  assert.match(source, /descriptionStatus === 'failed'/u)
  assert.match(source, /async function fillAudit\(items\)/u)
  assert.match(source, /body: \{ name: skill\.name, path: skill\.path, autoDescription: true \}/u)
  assert.match(source, /全部补全（\$\{items\.length\}）/u)
  assert.match(source, /label: '补全介绍'/u)
  assert.match(source, /auditCount: pendingDescription\.length/u)
  assert.match(source, /onAudit: openAudit/u)
  assert.match(source, /介绍待更新/u)
  assert.match(source, /上次生成失败/u)
})

test('client bundle：禁用走面板自己的确认层，不依赖 window.confirm', () => {  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  assert.equal(/window\.confirm\s*\(/u.test(source), false)
  assert.match(source, /function DisableSheet\(props\)/u)
  assert.match(source, /onDisable: openDisable/u)
  assert.match(source, /h\(DisableSheet,/u)
  assert.match(source, /async function confirmDisable\(\)/u)
})

test('client bundle：批量勾选用技能路径当键，同名技能不会被串选', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  assert.match(source, /const keyOf = \(skill\) => skill\?\.path \?\? skill\?\.name \?\? ''/u)
  assert.match(source, /batchPickedSkills = visible\.filter\(\(skill\) => batch\.picked\.includes\(keyOf\(skill\)\)\)/u)
  assert.match(source, /batchableVisible\.every\(\(skill\) => batch\.picked\.includes\(keyOf\(skill\)\)\)/u)
  assert.match(source, /picked: batch\.picked\.includes\(keyOf\(skill\)\)/u)
})

test('client bundle：命名弹层只自动生成介绍，名字仍手填', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  // 有「自动生成」按钮，但只生成介绍；旧的全自动 runI18n 入口仍不存在
  assert.match(source, /自动生成/u)
  assert.match(source, /onAuto/u)
  assert.doesNotMatch(source, /runI18n/u)
  // 保存只提交手填内容；昵称可以留空，两个都空才拦住
  assert.match(source, /async function saveI18n\(\)/u)
  assert.match(source, /onSave: saveI18n/u)
  assert.match(source, /昵称和中文介绍至少要填一个/u)
  assert.doesNotMatch(source, /至少要填一个昵称/u)
  // 自动生成只生成介绍，不要求先填昵称，也不偷偷生成名字
  assert.doesNotMatch(source, /先填昵称，再生成介绍/u)
  assert.match(source, /autoDescription: true/u)
  // 工作区技能要带 cwd（服务端才扫得到项目根），并带 path 精确指定同名里的那一份
  assert.match(source, /i18n\$\{cwdSearchOf\(i18n\.skill\)\}/u)
  assert.match(source, /path: i18n\.skill\.path/u)
  // 中文介绍默认自动生成：打开弹层时没有已存介绍就静默补一条，已有则不动
  assert.match(source, /if \(\(skill\.displayDescription \?\? ''\)\.trim\(\) === ''\) \{/u)
  assert.match(source, /generateDescription\(skill, '', false\)/u)
  assert.match(source, /中文介绍（自动生成，最多 50 个字，可修改）/u)
  assert.match(source, /function autoDescribeI18n\(\) \{\s+return generateDescription\(i18n\.skill, i18n\.displayName, true, true\)/u)
  // 关弹层/重复生成要中断在途请求；模型卡住时 30 秒看门狗把按钮放回来
  assert.match(source, /i18nJob = useRef\(/u)
  assert.match(source, /seq: 0,\s+controller: null,/u)
  assert.match(source, /function cancelI18nJob\(\)/u)
  assert.match(source, /controller\.abort\(\)/u)
  assert.match(source, /30_000/u)
  assert.match(source, /if \(overwrite\) body\.overwrite = true/u)
  assert.match(source, /signal: controller\.signal/u)
  assert.match(source, /onClose: closeI18n/u)
})

test('client bundle：导出按钮换成「删除」，走自定义确认弹层', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  assert.match(source, /onDelete: openDelete/u)
  assert.match(source, /label: '删除', danger: true, run: \(\) => props\.onDelete\(skill\)/u)
  assert.match(source, /h\('h2', null, '确认删除'\)/u)
  assert.match(source, /dsh-skill-yuchen\/delete/u)
  assert.match(source, /无法恢复，也不会进入禁用站/u)
  // 确认删除弹窗不再提「昵称」（自动生成入口已删，弹窗提它反而误导）
  assert.doesNotMatch(source, /中文名和介绍会被彻底移除/u)
  assert.match(source, /删除后技能文件、介绍和它的自动优化备份都会被彻底移除/u)
  // 面板里不该再有导出按钮；导出工具仍在宿主侧，供对话调用
  assert.doesNotMatch(source, /\}, '导出'\)/u)
  assert.doesNotMatch(source, /onExport/u)
  // 禁用站术语生效
  assert.match(source, /禁用站 \$\{/u)
  assert.doesNotMatch(source, /回收站/u)
})

test('client bundle：导入/禁用站工具条在面板最上面', () => {
  const plugin = loadPlugin()
  const { ctx, slots } = makeCtx()
  plugin.apply(ctx)
  const body = slots.find((item) => item.definition?.name === 'sidebar.right.pane.tab')
  const classes = classesOf(body.component())

  const barAt = classes.indexOf('sl-bar')
  assert.ok(barAt >= 0, '顶部工具条应存在')
  assert.equal(classes[0], 'sl-head', '第一行仍是标题栏')
  assert.equal(barAt, 1, '工具条紧跟标题栏，位于最上面')
  assert.ok(barAt < classes.indexOf('sl-seg'), '工具条应在范围分段之前')
  assert.ok(barAt < classes.indexOf('sl-search'), '工具条应在搜索框之前')
  assert.ok(barAt < classes.indexOf('sl-empty'), '工具条应在列表之前')

  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  assert.doesNotMatch(source, /sl-foot/u, '不应再有底部栏类名')
  assert.match(source, /border-bottom:1px solid var\(--sl-line\)/u, '顶部工具条分割线朝下')
  // 顶部不再有工作区下拉：列表本身按「公共 + 各工作区」分组，工具条只剩导入与禁用站
  assert.doesNotMatch(source, /workspacePicker/u)
  assert.doesNotMatch(source, /sl-cwd/u)
  assert.doesNotMatch(source, /up: false/u)
})

test('client bundle：删掉顶部工作区下拉，列表按公共 + 各工作区分组渲染', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  // 不再有「项目目录」内联输入
  assert.doesNotMatch(source, /项目目录/u)
  assert.doesNotMatch(source, /readCwd|writeCwd/u)
  // /state 的分组被拍平成 sections，按组渲染标题（公共标题 / 各工作区 title）
  assert.match(source, /const sections = groups/u)
  assert.match(source, /className: 'sl-group-t'/u)
  assert.match(source, /SCOPE\[section\.scope\]\.color/u)
  // 写操作按技能所属工作区带 cwd，不再依赖全局选中工作区
  assert.match(source, /function cwdSearchOf\(skill\)/u)
  assert.match(source, /disable\$\{cwdSearchOf\(skill\)\}/u)
  assert.match(source, /delete\$\{cwdSearchOf\(skill\)\}/u)
  // 恢复禁用站条目也按条目自己的 cwd，而不是某个全局工作区
  assert.match(source, /const cwd = typeof item\.cwd === 'string'/u)
  // 长列表滚动时分组标题吸顶，必须有和面板一致的底色，不能透出下面的卡片文字
  assert.match(source, /\.sl-page\{[^}]*background-color:inherit/u)
  assert.match(source, /font-size:12px;background-color:inherit\}/u)
  assert.match(source, /padding:0 4px 6px;background-color:inherit\}/u)
  assert.match(source, /background-color:inherit;-webkit-backdrop-filter:blur\(10px\);backdrop-filter:blur\(10px\)/u)
})

test('client bundle：切换浏览目录时保留旧列表，避免整块闪一下', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  // 用序号做竞态保护：快速点两次目录时，只有最后一次算数
  assert.match(source, /const seq = \+\+browseSeq\.current/u)
  assert.match(source, /if \(seq !== browseSeq\.current\) return/u)
  // 切换时不清空旧列表、不进「正在读取…」，只在首次打开时显示 loading
  assert.match(source, /const hadEntries = browse\.entries\.length > 0/u)
  assert.match(source, /phase: hadEntries \? prev\.phase : 'loading'/u)
  // 有旧列表时失败也不整块换成错误页，改用 toast 提示
  assert.match(source, /phase: hadEntries \? 'ok' : 'error'/u)
  assert.match(source, /if \(hadEntries\) say\(message\)/u)
})

test('client bundle：行内操作收进「⋯」菜单，fixed 定位避免被列表裁切', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  assert.match(source, /className: 'sl-more-btn'/u)
  assert.match(source, /'⋯'/u)
  assert.match(source, /className: 'sl-more-menu', role: 'menu'/u)
  // 卡片在 .sl-list（overflow:auto）里，菜单必须 fixed，否则会被裁掉
  assert.match(source, /\.sl-more-menu\{position:fixed;z-index:65/u)
  assert.match(source, /getBoundingClientRect\(\)/u)
  assert.match(source, /label: '删除', danger: true/u)
  assert.match(source, /label: '禁用', run: \(\) => props\.onDisable\(skill\)/u)
  // 菜单以整张卡片为锚，落在卡片下方（贴着按钮会把卡片的右下角压住）
  assert.match(source, /event\.currentTarget\.closest\('\.sl-card'\)/u)
  // 会话内技能与 bundled/custom 不给删/禁用
  assert.match(source, /const editable = skill\.scope !== 'session' && managed/u)
  // 旧的三个常驻小按钮不应再出现
  assert.doesNotMatch(source, /className: 'sl-acts'/u)
})

test('client bundle：分类段不铺满、无昵称时英文名当主标题、卡片不重复作用域', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  // 三段分类收成左侧紧凑胶囊：铺满整行时像一根空进度条
  assert.match(source, /\.sl-seg\{display:inline-flex;align-self:flex-start/u)
  assert.match(source, /\.sl-seg button\{flex:none;min-width:0;height:24px/u)
  // 没有昵称（displayName）时，英文名升级成主标题，不再用等宽小字当副标题
  assert.match(source, /\.sl-name\.solo \.sl-en\{font-family:inherit;font-size:12\.5px;font-weight:600/u)
  assert.match(source, /className: `sl-name\$\{skill\.displayName \? '' : ' solo'\}`/u)
  // 卡片不再重复分组已经说过的「公共 / 工作区」
  assert.doesNotMatch(source, /skill\.source === 'custom' \? '自定义' : scope\.label/u)
  // 空态给原因 + 可直接点的「导入技能」
  assert.match(source, /'导入技能'/u)
  assert.match(source, /\.sl-empty-d\{margin:6px auto 0;max-width:420px/u)
})

test('client bundle：控件收成一套 token（ghost 按钮 / 圆角 6·10 / accent 只给选中与主操作）', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  // 多一档 hover 底色，供所有 ghost 控件共用
  assert.match(source, /--sl-hover:color-mix\(in srgb,currentColor 9%,transparent\)/u)
  // 次要按钮统一成 ghost：透明底、透明边框，hover 只上浅底（不再出现一排描边方角）
  assert.match(source, /\.sl-btn\{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px;border-radius:6px;border:1px solid transparent/u)
  assert.match(source, /\.sl-btn:hover\{background:var\(--sl-hover\);color:inherit\}/u)
  // accent 不再被当成 hover 描边用（鼠标一动满屏闪蓝是噪声来源）
  assert.doesNotMatch(source, /border-color:var\(--sl-accent\);color:var\(--sl-accent\)/u)
  // 键盘焦点统一可见（原来只有 :hover，Tab 过去没反馈）
  assert.match(source, /:focus-visible\{outline:2px solid var\(--sl-accent\);outline-offset:1px\}/u)
  // 行内 pill 去掉 1px 描边，改浅底
  assert.match(source, /\.sl-pill\{font-size:10px;line-height:16px;padding:0 6px;border-radius:99px;border:1px solid transparent;background:var\(--sl-soft\)/u)
})

test('client bundle：「浏览文件」弹层用网格行、长名字单行省略、不留占位破折号', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  // 三列网格：图标 / 名字 / 选择。行高固定，长名字必须单行省略
  // （button 里不做 display:block 时 text-overflow 不生效，长文件名会折成两行把行撑高）
  assert.match(source, /\.sl-browse-row\{display:grid;grid-template-columns:16px minmax\(0,1fr\) auto/u)
  assert.match(source, /\.sl-browse-name\{display:block;width:100%;[^}]*text-overflow:ellipsis[^}]*white-space:nowrap/u)
  // 快捷位置单行横滚，不再换行成一堆参差的方块
  assert.match(source, /\.sl-browse-shortcuts\{display:flex;gap:4px;flex-wrap:nowrap;overflow-x:auto/u)
  // 弹层自己有最大高度：内容再多也不会顶出屏幕
  assert.match(source, /\.sl-sheet\.sl-browse\{width:min\(560px,94vw\);max-height:min\(600px,86vh\)/u)
  // 不可选的文件不再用「—」占位，右侧那一列直接空着
  assert.doesNotMatch(source, /h\('span', \{ className: 'sl-browse-ico' \}, '—'\)/u)
  // 上级 / 刷新是两个图标按钮
  assert.match(source, /'↑', '上级目录'/u)
  assert.match(source, /'↻', '刷新'/u)
})

test('client bundle：导入弹层有「浏览…」按钮，走 /browse 面板内文件浏览器', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  assert.match(source, /'浏览…'/u)
  assert.match(source, /onBrowse: openBrowse/u)
  assert.match(source, /onPick: pickBrowse/u)
  assert.match(source, /function BrowseSheet/u)
  assert.match(source, /\/dsh-skill-yuchen\/browse/u)
  assert.match(source, /选择当前目录/u)
  assert.match(source, /sl-browse-shortcuts/u)
  // 目录列表来自宿主只读列目录，不依赖 Electron 拿不到绝对路径的 <input type="file">
  assert.doesNotMatch(source, /type: 'file'/u)
})

test('client bundle：优化历史分成预览层，并支持批量还原', () => {
  const source = readFileSync(join(import.meta.dirname, '..', 'src', 'client.js'), 'utf8')
  assert.match(source, /onHistory: openHistory/u)
  assert.match(source, /'优化历史'/u)
  assert.match(source, /function HistorySheet/u)
  assert.match(source, /function RestoreSheet/u)
  assert.match(source, /function BatchRestoreSheet/u)
  assert.match(source, /batch: historyPick\.on/u)
  assert.match(source, /onStartBatch: startHistoryBatch/u)
  assert.match(source, /onBatchRestore: previewBatchRestore/u)
  assert.match(source, /onApply: applyBatchRestore/u)
  assert.match(source, /h\(BatchRestoreSheet, \{/u)
  assert.match(source, /\/dsh-skill-yuchen\/optimize-history/u)
  assert.match(source, /\/dsh-skill-yuchen\/optimize-restore/u)
  assert.match(source, /选中一条可以预览，也可以批量勾选后一起还原/u)
  assert.match(source, /还原成功后原备份和还原前快照都会删除/u)
  assert.match(source, /function startHistoryBatch\(\)/u)
  assert.match(source, /function toggleHistoryPicked\(id\)/u)
  assert.match(source, /function toggleHistoryAll\(\)/u)
  assert.match(source, /async function previewBatchRestore\(\)/u)
  assert.match(source, /async function applyBatchRestore\(\)/u)
  assert.match(source, /'批量还原'/u)
  assert.match(source, /预览还原 \$\{picked\.length\} 条/u)
  assert.match(source, /确认还原 \$\{ready\} 条/u)
  assert.match(source, /同技能已选/u)
  assert.match(source, /id: item\.id,\s*apply: true,\s*force: item\.preview\.changedSinceOptimize === true/u)
  // 清单存在但缺原路径/版本不符时 restorable=false，不能只写“可还原”却没有按钮
  assert.match(source, /item\.restorable\s*\? '可还原'\s*: '不可还原'/u)
})
