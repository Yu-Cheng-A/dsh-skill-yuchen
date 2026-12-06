# dsh-skill-yuchen

DSH 技能库插件：可视化管理 DSH 技能——查看、导入、命名、禁用/恢复、移动/复制与永久删除，检测 frontmatter、正文结构、引用与元数据问题，自动优化超长正文，优化后可单条或批量还原；中文介绍可自动生成、补全与观测。除自动生成介绍外纯本地运行。

> 这个包是 DSH（DeepSeek Harness）的 bundle 插件，不能独立运行，需要装进某个 DSH profile。
>
> **接手开发先看 [DEVELOPMENT.md](./DEVELOPMENT.md)**（技术底座、关键实现决策）；逐版本变更看 `CHANGELOG.md`。

## 它提供什么

16 个工具。模型在对话里调用时读官方技能注册表；面板走 HTTP 没有 agent scope，注册表只会返回全局层，所以面板改读四个技能根目录的磁盘快照（`src/catalog.js`）：

| 工具 | 作用 |
|---|---|
| `skill_list` | 列出当前会话可见的技能（可 `query` 过滤；默认回 50 条，`limit` 到 500），带来源层与昵称 |
| `skill_i18n` | 写手工昵称 / 中文介绍；昵称可留空（列表回落技能原本的英文名），中文介绍可选自动生成 |
| `skill_import` | 一键导入目录 / zip / 单个 `.md`；校验、迁移、失败回滚 |
| `skill_export` | 把一个或几个技能打包成 zip（导入的逆操作）：单用 `name`、多用 `names: "a,b"`；默认写 `<项目根>/.dsh/exports/`。面板不再放导出按钮，但对话里仍可用来备份 |
| `skill_move` | 在「公共」与「工作区」之间搬技能——唯一能真正改变"哪些会话看得见"的手段；优化历史里的原路径会跟着改到新位置 |
| `skill_copy` | 把同一个技能复制到多个位置（`public` 和/或若干项目根）：每处各留一份、互不影响，原位置不动——想让一个技能在多个工作区都能用就走它；目标已有同名技能只跳过那一项，不覆盖 |
| `skill_disable` | 把技能整棵移进禁用站（不删除文件），只允许用户与项目技能根下的技能 |
| `skill_enable` | 从禁用站搬回原路径，并确认官方注册表重新认出它 |
| `skill_trash_list` | 列禁用站条目（含原路径、时间、大小），索引丢了也能按磁盘对账 |
| `skill_trash_purge` | 彻底删除禁用站条目（不可恢复）：按条目 id 精确删 / 按名字 / 按天数 / 清空全部；原路径已空时一并清理该技能的优化备份 |
| `skill_delete` | **永久删除一个技能**（不可恢复）：确认已从注册表消失后清掉文件、昵称、禁用站条目和该技能的优化备份。面板点「删除」会先弹确认 |
| `skill_doctor` | 检测：只读扫磁盘 + 对照注册表，报 frontmatter、正文结构与引用、元数据等问题（官方会静默跳过的那些）；面板顶部「检测」是它的图形入口（面板无会话上下文，只查磁盘、不比对注册表） |
| `skill_optimize` | 自动优化：去 UTF-8 BOM；正文超过建议大小时，把不承担主流程的 H2 章节原样拆到 `references/`，`SKILL.md` 保留主流程与「按需读取」索引。默认只预览，`apply: true` 才写，写前备份原文件；不改 frontmatter、不删内容。只在对话里调用，面板不放入口 |
| `skill_optimize_batch` | 批量优化：`paths`（面板按检测结果传）与 `names`（对话里按名字）必须且只能给一个，一次最多 50 个；默认只预览，`apply: true` 才逐个写。每个技能仍独立备份、独立留历史、可单独还原，一个失败不影响其他。面板检测弹层左下角的「优化技能」是它的入口，点开先多选再预览 |
| `skill_optimize_history` | 列自动优化的备份历史：时间、技能名、原路径、前后字节、拆出的 references，以及是否可还原。旧版无清单备份标 `legacy`，不冒充可还原 |
| `skill_optimize_restore` | 按历史 id 还原：默认只预览；`apply: true` 才写。写前把当前版本另存为 `pre-restore` 快照作写盘兜底，成功后把这次用掉的优化备份和快照一起删除；优化后文件又被改过时必须 `force: true`，否则拒绝覆盖 |

另有一个**右侧栏面板**：顶部工具条放「导入 / 多选 / 检测 / 禁用站」，下面按 `公共 + 各工作区` 分组平铺技能（三段过滤：全部 / 公共 / 工作区）、搜索，行内「⋯」菜单里是命名 / 补全介绍 / 移动或复制（公共 ↔ 工作区）/ 删除（二次确认）/ 禁用。移动弹层可多选：勾一个且跨作用域＝移动，勾多个（或换同作用域里的另一个项目）＝复制，每处各留一份。导入既能手贴路径，也能点「浏览…」在面板内逐级选目录或 `.zip` / `.md`，并选装到公共或某个工作区。检测弹层左下角有「优化技能（N）」：点开先勾选要处理的技能（默认全选），再汇总预览（每个技能可展开看只读 diff），确认后逐个写盘；还有「补全介绍（N）」：只列缺失、过期或上次失败的技能，支持全部补全和单条重试；「优化历史」可以单条预览后还原，也可以在左下角「批量还原」里勾选多条，统一预览后逐条还原。面板只是工具的另一张脸，校验与回滚一条没重写。

> 面板的 `/state` 读磁盘目录快照（`catalog`），不读注册表：注册表在没有 agent scope 时只读全局层，用户根与项目根的技能会全部漏掉，导入后的「有没有被发现」校验也会假失败并回滚。导入、命名、删除、禁用、恢复仍全部转手给上面的工具，工具在无 scope 时同样按磁盘判断。

## 安装

```bash
# 在 DSH 里用插件管理器安装（target 是包目录绝对路径或 npm 包名）
plugin_manager install_bundle { "target": "dsh-skill-yuchen" }
```

安装后重载一次插件即可；`skill_list` 出现在工具列表里就说明生效了。

## 配置

可选，写在 profile 的 `cordis.patch.yml` 里该 entry 的 `config` 下：

```yaml
- id: dsh-skill-yuchen
  name: dsh-skill-yuchen
  config:
    limits:
      maxSkillBytes: 262144       # 单个技能文件上限（≤ 4 MiB）
      maxBundleBytes: 10485760    # 整个导入包上限（≤ 100 MiB）
    i18n:
      provider: beichen
      model: deepseek-v4.1-flash
      timeoutMs: 60000
      maxOutputTokens: 512
      maxConcurrent: 2
```

昵称手填（面板「命名」，或 `skill_i18n` 带 `displayName`），**不自动生成，也可以留空**——留空时列表直接显示技能原本的英文名。中文介绍默认自动生成：**导入技能成功后**面板会按导入结果 2 路并发补介绍，不用再打开命名弹层；打开命名弹层时如果还没有介绍也会自动补一条。同一技能原文没变会直接复用上次的模型介绍；原文描述本身就是一句短中文、或同内容在别的 scope 生成过，也会直接复用，不重复调模型。已有介绍（手填或上次生成）普通导入不覆盖；覆盖或改名导入会按新内容重新生成；手动点「自动生成」才用当前昵称覆盖重来。对话侧用 `skill_i18n` 传 `autoDescription: true`。没配 `i18n.provider` / `i18n.model` 时自动生成会报错，手填不受影响；配置的 provider 不在宿主里时，会自动换到同名模型的其它路由（优先 `beichenapi/*`），一个都找不到才报错。昵称和介绍不能同时为空。列表与导入工具本身都不会产生模型请求；导入后的补介绍是面板额外发起的。关弹层或重复生成会中断上一单；客户端 30 秒没等到结果会停止转圈并提示重试。

## 数据落在哪

- 昵称缓存：`$DSH_HOME/dsh-skill/<id>.json`（`id` 里的 `:` 落盘成 `__`）
- 禁用站：`$DSH_HOME/dsh-skill/trash/`，条目是普通目录 + 一份 `index.json`，手工也能搬回去

这两个目录都不在 DSH 的技能扫描范围内。

## 开发

```bash
npm run build    # src/ → lib/（纯拷贝；安装前 lib/ 必须存在）
npm test         # 227 个用例，不启动 DSH
npm run check    # 语法 + package.json + lib/ 与 src/ 一致
npm run verify   # 上面两个一起跑（要求先 build）
npm run verify:loop # 真实 HTTP 闭环自检：导入→导出→禁用→恢复→工作区隔离→永久删除→移动/复制→自动优化→优化历史/还原→批量优化→批量还原→检测（临时沙箱，不碰用户技能）
npm run typecheck # 需要先 npm install（typescript 只是 devDependency）
```

CI 在 ubuntu / windows / macos × node 22 / 24 上跑 `verify`（`.github/workflows/ci.yml`）；类型检查是单独的 job，只有它需要 `npm ci`。运行时依赖为 0，`devDependencies` 只有 `typescript` 与 `@types/node`。

改完代码要重新 `npm run build`，然后在 DSH 里把插件关一次、开一次——没有热重载。

`DEVELOPMENT.md` 是开发交接文档（接口取证、踩坑记录、验收结果），不随包发布。

## 许可

MIT