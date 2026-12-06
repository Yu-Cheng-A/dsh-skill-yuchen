# DSH 技能库插件 · 技术底座参考

> 本文是 `dsh-skill-yuchen` 的**技术底座速查**，只保留会反复用到的 DSH 官方技能机制硬事实与关键实现决策。
> **接手项目先读本文档的技术底座与关键实现决策**；逐版本变更看 `CHANGELOG.md`。
> 本文由 2026-11-28 的早期开发稿（1304 行）压缩而来，历史规划 / 核对记录 / 面板开发史已不再保留。

- 包名：`dsh-skill-yuchen`（设计稿里叫 `dsh-skill`，与官方注册表包重名，落地时改名）
- 本质：DSH（DeepSeek Harness）的 bundle 插件，一个**技能库**，收拢三类技能（公共 / 工具区 / 对话），做导入、命名、健康检查、回收站、自动优化。
- 技术底座：Cordis 插件体系，插件是 npm 包，导出 `apply(ctx)`。

---

## 1. 三条最容易走错的路

### 1.1 不要自己写技能发现链路（doctor 是唯一例外）

DSH 官方已有 `@deepseek-ai/dsh-skill-filesystem`：目录发现、优先级排序、frontmatter 解析、文件监听、坏文件降级都在里面。自己再实现一遍"发现 + 合并 + 裁决"，就是在维护两份真相。

正确做法：**技能目录、列表、正文全部读 `ctx.skills.list()` / `ctx.skills.get()`**。

**唯一例外是 doctor。** 坏文件在发现阶段就被 `continue` 丢掉（只留一条 `logger.warn`），`ctx.skills.list()` 只返回解析成功的技能，"frontmatter 解析失败""描述为空""name 不合法""文件编码坏了"这些信息永远不会从官方链路外泄。doctor 的诊断扫描器必须自己实现——但**只读、只诊断**，不参与发现与加载，也不改变任何技能在 DSH 里的可见性。

### 1.2 中文名绝对不能写进 SKILL.md

官方规定 `name` 必须是 kebab-case，中文名没有资格进 frontmatter，写了会导致**整个技能被丢弃**。

正确做法：中文名和中文介绍存在**库级 sidecar 文件**里，只用于给人看的列表；机器匹配仍读原文。昵称只由用户手填、可以留空（空则不写 `displayName`，列表回落英文名），不自动生成；中文介绍默认由模型生成（面板打开命名弹层时缺介绍就补一条，或显式传 `autoDescription: true`），已有介绍不覆盖。

### 1.3 启停开关不能只写配置

配置里的 overrides 只能让自己界面隐藏技能，模型走官方 `skill({name})` 工具照样能加载。真正的禁用只有两条路：

- 把技能目录移出扫描范围（回收站，可恢复）
- 改 frontmatter 的 `disable-model-invocation`（等于改用户文件）

本插件走第一条（回收站式禁用）。

---

## 2. 技术底座：官方技能三件套

| 包 | 角色 | 你关心什么 |
|---|---|---|
| `@deepseek-ai/dsh-skill` | 注册表，即 `ctx.skills` | `registerProvider` / `register` / `list` / `get` / `snapshot` |
| `@deepseek-ai/dsh-skill-filesystem` | 本地文件提供方 | 目录发现、rank 表、frontmatter 解析、Chokidar 监听 |
| `@deepseek-ai/dsh-tool-skill` | 消费方 | 会话目录 + 模型用的 `skill({name})` 加载工具 |

### 2.1 官方扫描规则（硬约束）

**只扫一层。** 只认两种：

- 目录包：`<root>/<name>/SKILL.md`
- 扁平文件：`<root>/<name>.md`

嵌套的 `**/SKILL.md` 刻意不认，这是设计选择，不是缺陷。

**默认根目录与优先级（rank 小者赢）：**

| rank | 名称 | 路径 |
|---|---|---|
| 100 | project-dsh | `<项目根>/.dsh/skills` |
| 200 | project-agents | `<项目根>/.agents/skills` |
| 300 | custom | `config.customSkillDirs` |
| 400 | user-dsh | `$DSH_HOME/skills`（默认 `~/.dsh/skills`） |
| 500 | user-agents | `$DSH_AGENTS_HOME/skills`（默认 `~/.agents/skills`） |
| 600 | bundled | `config.bundledSkillDir`（或 `$DSH_BUNDLED_SKILL_DIR`） |

用户 DSH 根扫描时会跳过其 `.system` 子目录（bundled / 系统技能保护区）。项目根 = 最近的含 `.git` 的祖先目录；没有就用当前工作目录。

**frontmatter 字段：**

- `name`（必填，kebab-case）
- `description`（必填）
- `whenToUse`（可选）
- `metadata`（可选）
- `disable-model-invocation`（可选，布尔）
- `user-invocable`（可选，布尔）

布尔字段只接受 `true/false`、`yes/no`、`on/off`、`1/0`；写成 `disableModelInvocation` 这种驼峰形式，**整个技能会被丢弃**。

合法使用 `disable-model-invocation: true` 时，技能仍在注册表里，只是模型侧目录看不到、`skill` 调用报 `not available for model invocation`；驼峰写错时报的是 `unknown or no longer available`。doctor 靠这两条不同文案区分「被策略隐藏」和「被丢弃」。

**目录与正文生命周期分离：** 发现时只解析 frontmatter；每次加载正文都重新读文件。所以改正文不需要清缓存，改 frontmatter 才需要重新发现。

**坏文件处理：** 警告后跳过，模型侧拿不到任何诊断信息。

### 2.2 注册表的三个入口

```ts
// 1) 贡献一个技能来源（"技能从别处来"时用）
ctx.skills.registerProvider((control) => ({
  name: 'my-provider',
  async list(options) { /* 返回候选数组，或 { candidates, complete: false } */ },
  async get(candidate, options) { /* 返回正文 */ },
}))

// 2) 注册运行时内嵌技能（内存态，随注册所在的 scope 卸载消失）
ctx.skills.register({
  name: 'xxx',
  description: '...',
  content: '...',   // 正文键叫 content，不是 body
  source: 'runtime', // 必填（SkillSummary 字段）
})

// 3) 读
await ctx.skills.list({ cwd, scope })
await ctx.skills.get('skill-name', { cwd, scope })
await ctx.skills.snapshot({ cwd, scope })
```

同名技能裁决顺序：同层内按 rank → provider 注册顺序 → provider 内顺序；跨层最近 scope 赢。`RUNTIME_RANK = 250`，`BUNDLED_SKILL_RANK = 600`（DSH 0.2.2-rc.5 核对，升级后需重核）。

---

## 3. 核心架构：三类 Skill 怎么落

| 用户分类 | 实现机制 | 实际落点 | 说明 |
|---|---|---|---|
| 公共 Skill | 文件系统 provider 的 user root | `$DSH_HOME/skills/` | 跨项目可用 |
| 工具区 Skill | project root / custom dirs | `<项目>/.dsh/skills/` | 跟随项目 |
| 对话 Skill | `ctx.skills.register()` | 内存（rank 250） | 随注册所在的 scope 卸载消失 |

**分类来源不用猜：** `list()` 返回的 `source` 可直接映射——`user-dsh` / `user-agents` → 公共；`project-dsh` / `project-agents` / `custom` → 工具区；`runtime` → 对话。`SkillItem.scope` 是推导字段，不需要自己维护。

**工具区只收磁盘上的技能：** 其他插件运行时注册、且 `source` 不在上述五种之内的技能，一律不纳入技能库——它们没有文件可移动，混进来会让 `skill_disable` 出现"部分成功"语义，也让"禁用后重启确实消失"这条验收标准失效。

**收益：** 三类技能全部走官方链路，触发、加载、注入一个都不改。

---

## 4. 数据模型（以 `src/catalog.js` / `src/i18n.js` 当前实现为准）

核心字段：`id`（`${scope}:${name}`）、`name`、`description`、`displayName` / `displayDescription`（来自 sidecar，缺失回落原文）、`scope`（`public` / `toolbox` / `session`）、`dir`、`entryPath`、`hash`、`mtime`、`enabled`、`health`、`shadowedBy`。

- `name` / `description` / `whenToUse` / `path` / `source` / `provider` / `resourceBase` / `invocation` 直接映射 `ctx.skills.list()` 的 `SkillSummary`；`dir` / `hash` / `mtime` / `health` / `shadowedBy` 由插件自己 stat 或计算；`displayName` / `displayDescription` 来自 sidecar。
- 扁平技能 `<root>/<name>.md` 的 `dir` 是根目录本身，不是技能专属目录——所以「移技能目录」必须分两种：目录包移 `<name>/`，扁平文件只移那个 `.md`。

**sidecar**（中文名仓储，绝不放进技能目录内部）：

```
<DSH_HOME>/dsh-skill/<id 里的 : 换成 __>.json
```

- 文件名：`id` 含 `:`（Windows 非法字符），落盘替换为 `__`（`public:test-hello` → `public__test-hello.json`）；读的时候按条目里的 `id` 建索引，不靠文件名反解。
- `metaDir` 放在插件自己的数据目录 `$DSH_HOME/dsh-skill/`，**不要**放在 `$DSH_HOME/skills/`，否则会被 filesystem provider 当成技能扫进去。

**插件配置：**

```json
{
  "schemaVersion": 1,
  "scopeRoots": { "public": "$DSH_HOME/skills", "toolbox": "<project>/.dsh/skills" },
  "overrides": { "public:pdf": { "enabled": false } },
  "limits": { "maxSkillBytes": 262144, "maxBundleBytes": 10485760 }
}
```

顶层键 `scopeRoots` / `overrides` / `limits` **冻结不改名**，新增能力一律加子键。

---

## 5. 关键实现决策（浓缩自早期变更记录）

- **engines.dsh 范围**：`>=0.2.2-rc.0 <0.3.0`。注意 semver 预发布规则——"看起来更自然"的 `>=0.2.0 <0.3.0` 实测为 false。
- **导入临时区同卷**：`<root>/.import-<hash>/`，最后一步是整目录 rename；跨盘会 `EXDEV`，同卷才能保证原子。单个 `.md` 来源先包装成 `<name>/SKILL.md` 再落盘，统一目录包语义。
- **导入多候选不自动挑**：先返回 `mode: "choose"` + 候选清单（零写入），带 `names` 重调才落盘；单个候选直接导。
- **rename 冲突必须同时改 frontmatter 的 `name`**：官方以 frontmatter 为准，只改目录名不改 frontmatter，结果是"文件在、注册表认不出"。
- **禁用参数用 `name` 不用 `id`**；回收站条目 id（`<毫秒时间戳>-<name>`）只作内部标识。
- **保护规则**：可编辑判断是「父目录必须恰好等于四个可编辑根之一」，一条规则同时挡住 customSkillDirs、bundled、`.system` 与"根下面第二层"。
- **回收站条目真相是磁盘目录**，索引只存"恢复时搬回哪"；索引丢/坏时仍能列出条目（原路径标未知）。
- **禁用/恢复问注册表确认**（3 秒轮询），文件系统状态不算数：禁用后仍被认出 → 整棵搬回；恢复后认不出 → 退回回收站。跨卷（`EXDEV`）退化为"整树复制 + 删源"。
- **doctor 两个错误代码**：`not-discovered`（error，谁都没认）与 `shadowed`（warn，被同名技能遮蔽）。`name: 中文技能` 会被官方整条丢弃，`bad-name` 定 error；目录名与 name 不一致（`name-dir-mismatch`）只记 warn。
- **写操作要带 `?cwd=`**：禁用 / 删除 / 恢复 / 导入到工作区时，不带 cwd 算不出项目根，会被 `assertEditable` 当只读来源拒掉。
- **来源标签看官方 `source`，不看 import 的 `scope` 入参**：把包导入 toolbox 后，若项目根也在扫描范围，列表标签是 `project-dsh`；`skill_i18n` 的 id 用的是 `scopeOf()` 映射。两者不同不算 bug。
- **跨会话锁 `withLock`**：`<metaDir>/.lock` 用 mkdir 原子性占锁，10s 超时，mtime 超 10s 的死锁接管；锁入口先 `mkdir(db.dir)`（metaDir 首次可能不存在）。
- **手工中文名 `writeManualI18n`**：超长 / 重名报错，不截断、不自动加「（2）」；`editedBy: manual` 优先于指纹。
- **`skill_trash_purge` 之后保留 `index.json`（内容 `[]`）**：索引是回收站账本，删掉会让"空"和"不存在"混为一谈。
- **`skill_trash_purge` 的 `name` / `olderThanDays` / `all` 三者必须且只能给一个**：`all` 不可恢复，必须显式；混给直接报错。
- **测试命令**：用 `node --test`，**不能**写 `node --test test/`（Node 会把目录当模块解析）。工具层测试用 `module.registerHooks` 把 `@deepseek-ai/*` 重定向到 `support/stubs/`，离线可跑，运行时仍 import 真实包。
- **UTF-8 文本绝不走 PowerShell 5.1 的 `Get-Content -Raw` → `WriteAllText` 往返**：无 BOM 会被按 ANSI 解码成乱码，只能整份重写。改文本用编辑器工具或 node；改完先 `JSON.parse` 验一遍。
- **本地 `link:` 安装的 bundle 用 `remove_bundle` 会被拒（`not-removable`）**：是 manager 对开发态链接包的保护，不是插件缺陷，删依赖或 `set_plugin enabled:false`。
- **0.14.24 起昵称只手填**：`skill_i18n` 昵称路径走 `writeManualI18n`，`skill_import` 不带 `i18n` 参数；`inject` 的 `llm` 只为「自动生成中文介绍」保留，名字永不生成。
- **0.17.24 起自动生成要可中断**：面板每次生成用 `AbortController` 记在 `i18nJob`，关弹层 / 重复生成 / 保存成功都先 abort；客户端 30 秒看门狗；`POST /i18n` 用 `signalOfRequest` 同时监听 `request.aborted` / `response.close`，客户端断开后服务端模型调用必须跟着取消，否则会占满 `maxConcurrent` 的闸。生成时 `prepareCall` 的第三个参数按模型 `reasoning.efforts[0]` 选最低推理档。
- **0.17.25 起导入后自动补介绍**：`runImport` 成功后把 `items` 里非 skipped 的技能塞进 `importAuto` 队列，调 `/i18n`（`autoDescription: true`，工作区带 `cwd`），每成功一个 `refresh()`。`skill_import` 工具本身仍零模型，队列只存在于面板。
- **0.17.26 起 `path` 目录/文件都收**：`skill_import` 返回的 `items[].path` 是技能目录，`skill_i18n` 原先只按 `...\SKILL.md` 精确匹配，导致导入自动生成必报「找不到技能文件」。`resolveSkill` 现在同时把「目录」和「目录\SKILL.md」作为候选；传文件路径时行为不变。
- **0.17.27 起自动补介绍提速**：提示词改成纯文本单句（不再要求 JSON），`maxTokens` 上限 128、`temperature: 0`；客户端 `importAuto` 改成 2 个 worker 并发，服务端 `maxConcurrent` 默认 2（`cordis.patch.yml` 同步为 2）；`ensureDescription` 在原文指纹没变时直接复用上次的模型介绍，不重复调模型。实测单条 2–3 秒，两条并发约 2.7 秒。
- **0.17.28 起采样参数必须在 `prepareCall` 里定**：宿主的 prepared call 在 dispatch 前会逐字段比对配置（provider / model / reasoningEffort / temperature / maxTokens / stop），`call.stream()` 里再传 `temperature` 会报 `prepared LLM call config changed before adapter dispatch`。改采样参数只能写在 `prepareCall(route, signal, (controls, model) => ...)` 的 configure 回调里，`stream()` 只传 `...call.config` 和请求内容（messages / system / signal）。测试桩也按这个规则严格比对。
- **0.17.29 起输出上限不能再压到 128**：推理模型的 `reasoning_tokens` 也算在 completion 里，128 会被思考耗尽、正文为空，宿主重试后表现为约 21 秒的 `Request timed out.`。上限跟随 `i18n.maxOutputTokens`（默认 512，代码里最高 1024）。另外 `ensureDescription` 有两条免模型路径：原文描述是短中文（中文占比过半、≤50 字）直接当介绍（`descriptionBy: "source"`）；同一指纹在别的 scope 生成过则复用旧介绍。提示词只喂 400 字描述 / 200 字 whenToUse / 800 字正文。
- **0.17.30 起自动生成先按宿主路由换 provider**：`i18n.provider` 可能已经不在 `ctx.llm.listProviders()` 里（例如 `beichen` 直连被改成 `magpie` 下的 `beichenapi/*`），直接 `prepareCall` 会 400 `no adapter registered for provider "beichen"`。`generateDescription` 现在先读 `listProviders()` / `listModels()`：配置原样可用就原样用；否则找同名模型挂在别的 provider 下（优先 `beichenapi/*`，比 `auto/*` 少一层路由），再退到任意 flash；目录接口不存在或读失败才按原配置走。测试桩的 `fakeLlm` 可传 `providers` 复现这个场景。同版 `GET /ping` 增加 `version` 字段（运行时读包根 `package.json`），用于确认宿主加载的是哪一版。
- **0.17.31 起加体检 2.0 / diff / 介绍观测**：`doctor.js` 的 `inspectBodyStructure` 只解析 ATX 标题并跳过 fenced code；`inspectReferences` 只认反引号里以 `scripts/`、`references/` 等开头的相对路径和 Markdown 相对链接，跳过 URL、锚点、通配符、`..`，上限 50 条，避免把命令/变量名误报成缺文件。`optimize.js` 的 `diffLines` 是纯函数，按公共前后缀裁剪，中间先删后加，单条 300 行 / 批量 60 行；面板用 `<details>` 折叠展示，增删行由 `.sl-diff-del` / `.sl-diff-add` 分色。`i18n.js` 新增 `sourceKeyOf`（同步指纹，catalog 复用）与 `i18n-runs.json`（最近 200 次生成；`removeRun` 在永久删除时清理）；`catalog.js` 用 `descriptionStatusOf` 生成 `manual/fresh/stale/failed/missing` 和 `lastAttempt`。`i18n-runs.json` 没有 `id`，`readSidecar` 会忽略，`diagnoseMeta` 也必须显式跳过，否则会误报 `sidecar-invalid`。
- **0.17.32 修空章节误报**：父标题下只有更深一级子标题、没有直接正文时，`inspectBodyStructure` 曾把父标题误报为 `empty-section`；现在 `hasSubsection` 把紧跟的子标题视为内容，真正空的子节仍单独报。真实 12 个技能扫描里 12 条误报全部消失。技能卡片同时移除「无中文介绍」标签，状态字段与补全入口不变。`skill_move` 现在调用 `moveRun` 把 `i18n-runs.json` 的观测键从旧作用域迁到新键，避免旧键被之后导入的同名技能继承。
- **1.0.0 起进入正式版本线**：功能与 `0.17.32` 相同，只更新 `package.json` / `package-lock.json` 和文档；后续行为变化继续按补丁位递增，满 9 个补丁进位到下一个次版本。

**明确未做（别在后续实现里偷偷加上）**

- 中文名（昵称）自动生成 / 异步补全——只由用户手填；自动生成仅限中文介绍
- 设置页 / GUI——配置只在 `cordis.patch.yml`
- 会话级技能（`runtime` source）的禁用、导入、分类管理——只读展示
- Claude Code 专有字段（`allowed-tools`、`paths`）的语义兼容——原样保留
- 技能市场、推荐、评分

---

## 6. 硬性约束（开发时不可违反）

1. **不臆造 DSH 的 API、事件名、配置字段。** 不确定就标 `// TODO: 待确认`，并在回复末尾列出待确认清单。
2. **一次只做一个改动**，做完停下来等确认，不要连续输出多个模块。
3. **不改 DSH 源码**，不写本项目目录以外的文件。
4. **不执行**技能目录里的任何脚本。
5. 不写 mock 数据冒充真实结果；跑不通就说跑不通。
6. 每个改动末尾附一句"怎么验证这一步真的成了"。

---

## 7. 参考资料

| 主题 | 链接 |
|---|---|
| DSH 官网 / 插件总览 | https://dshai.org/ |
| Quickstart（最小插件示例） | https://dshai.org/quickstart |
| 官方 skill provider | https://www.npmjs.com/package/@deepseek-ai/dsh-skill-filesystem |
| 注册表接口 | https://www.npmjs.com/package/@deepseek-ai/dsh-skill |
| 社区中文文档（skills 内部机制） | https://dshx.dev/docs/internals/skills/ |
| Claude Code 格式兼容 provider（导入参考） | https://www.npmjs.com/package/@dsh-cc/skill-loader |
| 跨 agent 技能库产品（形态参考） | https://skillsmanager.dev/zh |
