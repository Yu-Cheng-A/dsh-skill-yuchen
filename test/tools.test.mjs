/**
 * 工具层测试：直接用假的 ctx（skills / workingDirectory / tools）驱动真实工具代码。
 *
 * 为什么不用真的 DSH：工具层依赖两个包（dsh-tools / dsh-skill），
 * 它们在插件里由 DSH 安装解析，`node --test` 单独跑时解析不到。这里用
 * module.registerHooks 把这两个包换成 support/stubs/ 下的最小替身，
 * 其余逻辑（工具定义、校验、错误文案、锁、回滚）全部走真实实现。
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

import { buildZip, makeDirLink, SKILL_TEXT } from '../support/helpers.mjs'
import { extractZip, parseFrontmatter, scanCandidates } from '../src/import.js'
import { withLock } from '../src/trash.js'

const here = import.meta.dirname
const STUBS = {
  '@deepseek-ai/dsh-tools': join(here, '..', 'support', 'stubs', 'dsh-tools.mjs'),
  '@deepseek-ai/dsh-skill': join(here, '..', 'support', 'stubs', 'dsh-skill.mjs'),
  '@deepseek-ai/dsh-llm': join(here, '..', 'support', 'stubs', 'dsh-llm.mjs'),
}

registerHooks({
  resolve(specifier, context, next) {
    const stub = STUBS[specifier]
    if (stub !== undefined) return { url: pathToFileURL(stub).href, shortCircuit: true }
    return next(specifier, context)
  },
})

const { apply } = await import('../src/index.js')

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-tool-'))
  t.after(() => rm(dir, { recursive: true, force: true }).catch(() => {}))
  return dir
}

/** 写一个目录包：<root>/<dirName>/SKILL.md */
async function putSkill(root, dirName, name, description, extra = '') {
  const dir = join(root, dirName)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n${extra}---\n# ${name}\n`, 'utf8')
  return dir
}

async function putFlat(root, name, description) {
  const file = join(root, `${name}.md`)
  await writeFile(file, `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`, 'utf8')
  return file
}

function toSkill(text, dir, path, source) {
  const meta = parseFrontmatter(text)
  const disabled = String(meta['disable-model-invocation'] ?? '').toLowerCase() === 'true'
  return {
    name: meta.name,
    description: meta.description,
    whenToUse: meta['when-to-use'],
    content: text,
    source,
    provider: 'filesystem',
    path,
    invocation: { model: disabled ? 'off' : 'auto' },
    resourceBase: { kind: 'directory', path: dir },
  }
}

/** 假的官方注册表：每次调用都重扫磁盘，等价于 watcher 已经重扫过。 */
async function scanRoot(root, source) {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const out = []
  for (const entry of entries) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) {
      const text = await readFile(join(full, 'SKILL.md'), 'utf8').catch(() => undefined)
      if (text === undefined) continue
      out.push(toSkill(text, full, join(full, 'SKILL.md'), source))
    } else if (entry.name.endsWith('.md')) {
      const text = await readFile(full, 'utf8').catch(() => undefined)
      if (text !== undefined) out.push(toSkill(text, dirname(full), full, source))
    }
  }
  return out.filter((skill) => typeof skill.name === 'string' && skill.name !== '')
}

/**
 * 假 llm。
 * - `failures`：前 N 次调用返回 error finish（测失败重试）。
 * - `delays`：第 N 次调用要"想"多久（毫秒），用来把超时变成可测的东西：
 *   配一个很小的 config.timeoutMs，让第 1 次超时、第 2 次成功。
 * 流必须自己盯着 signal——真实现里超时是中断流，假实现不盯就永远等不到 abort。
 */
/**
 * 真宿主在 dispatch 前会逐字段比对准备好的配置：provider / model /
 * reasoningEffort / temperature / maxTokens / stop 任一不同就报
 * "prepared LLM call config changed before adapter dispatch"。
 * 假模型也照着比，避免调用方偷偷在 stream() 里改采样参数。
 */
function sameCallConfig(options, config) {
  for (const key of ['provider', 'model', 'reasoningEffort', 'temperature', 'maxTokens']) {
    if (options[key] !== config[key]) return false
  }
  const a = options.stop
  const b = config.stop
  if (a === undefined || b === undefined) return a === b
  return a.length === b.length && a.every((item, index) => item === b[index])
}

function fakeLlm({ reply = '{"displayName":"测试技能","displayDescription":"用来验证工具层的中文介绍"}', delays = [], failures = 0, providers = [] } = {}) {
  const state = { calls: 0, failures }
  const llm = {
    state,
    async prepareCall(config, _signal, configure) {
      let resolved = { ...config }
      if (typeof configure === 'function') {
        // 假模型有两档推理，最低档是 low；真实现由 prepareCall 在默认值与校验前调用。
        resolved = {
          ...resolved,
          ...configure({ ...resolved }, { reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'high' } }),
        }
      }
      state.lastConfig = resolved
      return {
        config: resolved,
        stream: async function* stream(options = {}) {
          if (!sameCallConfig(options, resolved)) {
            throw new Error('prepared LLM call config changed before adapter dispatch')
          }
          state.calls += 1
          const attempt = state.calls
          if (attempt <= state.failures) {
            yield { type: 'finish', reason: { kind: 'error', failure: { message: '模型炸了', code: 'E_TEST' } } }
            return
          }
          const delay = delays[attempt - 1] ?? 0
          if (delay > 0) {
            const aborted = await abortableSleep(delay, options.signal)
            if (aborted) {
              yield { type: 'finish', reason: { kind: 'aborted' } }
              return
            }
          }
          yield { type: 'text-delta', delta: reply }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }
  if (providers.length > 0) {
    llm.listProviders = async () => providers.map((provider) => ({ id: provider.id, name: provider.name ?? provider.id }))
    llm.listModels = async (id) => providers.find((provider) => provider.id === id)?.models ?? []
  }
  return llm
}

/** 睡 ms 毫秒；中途 signal abort 就提前返回 true。 */
function abortableSleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve(true)
      return
    }
    const finish = (aborted) => {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      resolve(aborted)
    }
    const onAbort = () => finish(true)
    const timer = setTimeout(() => finish(false), ms)
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

async function makeWorld(t, { llm = fakeLlm(), config = { i18n: { provider: 'test', model: 'test-model' } } } = {}) {
  const cwd = await tempDir(t)
  const home = join(cwd, 'home')
  const userRoot = join(home, 'skills')
  const projectRoot = join(cwd, '.dsh', 'skills')
  await mkdir(userRoot, { recursive: true })
  await mkdir(projectRoot, { recursive: true })

  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  })

  const registered = []
  const extra = []
  const allSkills = async () => [
    ...(await scanRoot(userRoot, 'user-dsh')),
    ...(await scanRoot(projectRoot, 'project-dsh')),
    ...extra,
  ]
  const ctx = {
    skills: {
      async list() {
        return allSkills()
      },
      async get(name) {
        return (await allSkills()).find((skill) => skill.name === name)
      },
    },
    tools: {
      register(tool) {
        registered.push(tool)
        return () => {}
      },
    },
    workingDirectory: { async ensure() { return cwd } },
    llm,
  }

  // 0.14.24 起插件不再 inject 'llm'：这里仍然把假 llm 塞进 ctx，
  // 任何一次 state.calls 大于 0 都说明有代码偷偷把模型调回来了。
  apply(ctx, config ?? {})
  const tools = new Map(registered.map((tool) => [tool.name, tool]))
  // exec.signal 要能被测试握住：取消行为（不重试）得靠它触发。
  const controller = new AbortController()
  const exec = { agent: { id: 'agent-test' }, signal: controller.signal }
  const run = (name, args) => {
    const tool = tools.get(name)
    assert.ok(tool !== undefined, `工具 ${name} 没有注册`)
    return tool.execute(args, exec)
  }
  const runWithoutAgent = (name, args) => {
    const tool = tools.get(name)
    assert.ok(tool !== undefined, `工具 ${name} 没有注册`)
    return tool.execute(args, { signal: controller.signal })
  }
  return {
    cwd,
    home,
    userRoot,
    projectRoot,
    metaDir: join(home, 'dsh-skill'),
    tools,
    run,
    runWithoutAgent,
    llm,
    extra,
    ctx,
    cancel: () => controller.abort(),
  }
}

// ---------------------------------------------------------------------------
// skill_list
// ---------------------------------------------------------------------------

test('skill_list：全量列出，按 name 排序，total/count 一致', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await putSkill(world.userRoot, 'beta', 'beta', '第二个技能')
  const value = await world.run('skill_list', {})
  assert.equal(value.count, 2)
  assert.equal(value.total, 2)
  assert.equal(value.truncated, false)
  assert.deepEqual(value.skills.map((s) => s.name), ['alpha', 'beta'])
  assert.equal(value.skills[0].source, 'user-dsh')
  assert.equal(value.skills[0].displayName, null)
})

test('skill_list：query 过滤 name/描述/昵称，不区分大小写', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', 'Write PPT decks')
  await putSkill(world.userRoot, 'beta', 'beta', '不相关的东西')
  const byName = await world.run('skill_list', { query: 'ALPH' })
  assert.deepEqual(byName.skills.map((s) => s.name), ['alpha'])
  const byDescription = await world.run('skill_list', { query: 'ppt' })
  assert.deepEqual(byDescription.skills.map((s) => s.name), ['alpha'])
  await world.run('skill_i18n', { name: 'beta', displayName: '乙技能' })
  const byChinese = await world.run('skill_list', { query: '乙技' })
  assert.deepEqual(byChinese.skills.map((s) => s.name), ['beta'])
})

test('skill_list：limit 截断并标 truncated；非法 limit 回落到默认 50', async (t) => {
  const world = await makeWorld(t)
  for (const name of ['alpha', 'beta', 'gamma']) await putSkill(world.userRoot, name, name, `描述 ${name}`)
  const one = await world.run('skill_list', { limit: 1 })
  assert.equal(one.count, 1)
  assert.equal(one.total, 3)
  assert.equal(one.truncated, true)
  const bad = await world.run('skill_list', { limit: 0 })
  assert.equal(bad.count, 3)
  assert.equal(bad.truncated, false)
})

test('skill_list：不传 limit 默认只回 50 条，其余标 truncated', async (t) => {
  const world = await makeWorld(t)
  for (let i = 0; i < 60; i += 1) {
    world.extra.push({
      name: `bulk-${String(i).padStart(2, '0')}`,
      description: '批量技能',
      source: 'user-dsh',
      provider: 'filesystem',
      invocation: { model: 'auto' },
    })
  }
  const byDefault = await world.run('skill_list', {})
  assert.equal(byDefault.total, 60)
  assert.equal(byDefault.count, 50)
  assert.equal(byDefault.truncated, true)
  const explicit = await world.run('skill_list', { limit: 100 })
  assert.equal(explicit.count, 60)
  assert.equal(explicit.truncated, false)
})

test('skill_list：render 文本带截断提示', async (t) => {
  const world = await makeWorld(t)
  for (const name of ['alpha', 'beta']) await putSkill(world.userRoot, name, name, `描述 ${name}`)
  const tool = world.tools.get('skill_list')
  const value = await world.run('skill_list', { limit: 1 })
  const [block] = tool.output.render({ limit: 1 }, value)
  assert.match(block.text, /过滤后共 2 个，已截断/u)
})

// ---------------------------------------------------------------------------
// skill_i18n
// ---------------------------------------------------------------------------

test('skill_i18n：写入手工昵称，sidecar 落盘、再次写入可覆盖', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  const first = await world.run('skill_i18n', { name: 'alpha', displayName: '甲技能', displayDescription: '手工写的介绍' })
  assert.equal(first.status, 'manual-written')
  assert.equal(first.i18nState, 'manual')
  assert.equal(first.displayName, '甲技能')
  assert.equal('model' in first, false)
  const saved = JSON.parse(await readFile(first.file, 'utf8'))
  assert.equal(saved.editedBy, 'manual')
  assert.equal(saved.displayName, '甲技能')

  const second = await world.run('skill_i18n', { name: 'alpha', displayName: '乙技能' })
  assert.equal(second.displayName, '乙技能')
  assert.equal(second.displayDescription, '手工写的介绍', '只改名字时旧介绍要保留')
  assert.equal(world.llm.state.calls, 0)
})

test('skill_i18n：昵称和介绍都不给直接报错，不会偷偷去调模型', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await assert.rejects(world.run('skill_i18n', { name: 'alpha' }), /至少传 displayName 或 displayDescription/u)
  assert.equal(world.llm.state.calls, 0)
  await assert.rejects(readFile(join(world.metaDir, 'public__alpha.json'), 'utf8'), /ENOENT/u)
})

test('skill_i18n：昵称留空只写介绍，sidecar 不落 displayName，列表回落英文名', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  const value = await world.run('skill_i18n', { name: 'alpha', displayDescription: '只给介绍' })
  assert.equal(value.displayName, null)
  assert.equal(value.displayDescription, '只给介绍')
  const entry = JSON.parse(await readFile(join(world.metaDir, 'public__alpha.json'), 'utf8'))
  assert.equal('displayName' in entry, false)

  const listed = await world.run('skill_list', {})
  const alpha = listed.skills.find((item) => item.name === 'alpha')
  assert.equal(alpha.displayName, null)
  assert.equal(alpha.displayDescription, '只给介绍')
})

test('skill_i18n：昵称传空串等于清掉昵称，介绍保留', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await world.run('skill_i18n', { name: 'alpha', displayName: '甲技能', displayDescription: '旧介绍' })
  const value = await world.run('skill_i18n', { name: 'alpha', displayName: '', displayDescription: '旧介绍' })
  assert.equal(value.displayName, null)
  assert.equal(value.displayDescription, '旧介绍')
  const entry = JSON.parse(await readFile(join(world.metaDir, 'public__alpha.json'), 'utf8'))
  assert.equal('displayName' in entry, false)
})

test('skill_i18n：手工名超长 / 与别的技能重名都拒绝，不静默改写', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await putSkill(world.userRoot, 'beta', 'beta', '第二个技能')
  await assert.rejects(world.run('skill_i18n', { name: 'alpha', displayName: '一二三四五六七八九十十一' }), /最多 10 个/u)
  await world.run('skill_i18n', { name: 'alpha', displayName: '甲技能' })
  await assert.rejects(world.run('skill_i18n', { name: 'beta', displayName: '甲技能' }), /已被/u)
})

test('skill_i18n：不存在的技能给官方同款文案', async (t) => {
  const world = await makeWorld(t)
  await assert.rejects(
    world.run('skill_i18n', { name: 'nope', displayName: '不存在' }),
    /skill "nope" is unknown or no longer available/u,
  )
})

test('skill_i18n：displayName 传 null 按未提供处理，不写空昵称', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await assert.rejects(world.run('skill_i18n', { name: 'alpha', displayName: null }), /displayName/u)
  await assert.rejects(readFile(join(world.metaDir, 'public__alpha.json'), 'utf8'), /ENOENT/u)
})

test('skill_i18n autoDescription：只生成介绍，名字仍用手填的 displayName', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', 'Build test skill for i18n')
  const value = await world.run('skill_i18n', { name: 'alpha', displayName: '甲技能', autoDescription: true })
  assert.equal(value.displayName, '甲技能')
  assert.equal(value.displayDescription, '用来验证工具层的中文介绍')
  assert.equal(value.descriptionBy, 'model')
  assert.equal(value.status, 'description-generated')
  assert.equal(world.llm.state.calls, 1)
  // 介绍只有一句：选最低推理档、temperature 0、输出上限跟随配置默认 512。
  // 这三个值必须在 prepareCall 里定好，dispatch 时不能再改（否则宿主直接报配置变化）。
  assert.equal(world.llm.state.lastConfig.reasoningEffort, 'low')
  assert.equal(world.llm.state.lastConfig.temperature, 0)
  assert.equal(world.llm.state.lastConfig.maxTokens, 512)
  const entry = JSON.parse(await readFile(join(world.metaDir, 'public__alpha.json'), 'utf8'))
  assert.equal(entry.displayName, '甲技能')
  assert.equal(entry.descriptionBy, 'model')
  const run = JSON.parse(await readFile(join(world.metaDir, 'i18n-runs.json'), 'utf8')).entries['public:alpha']
  assert.equal(run.ok, true)
  assert.equal(run.provider, 'test')
  assert.equal(run.model, 'test-model')
  assert.equal(typeof run.elapsedMs, 'number')
})

test('skill_i18n autoDescription：配置的 provider 不在时落到同名模型的其它路由', async (t) => {
  const world = await makeWorld(t, {
    llm: fakeLlm({
      providers: [
        {
          id: 'magpie',
          models: [{ id: 'auto/deepseek-v4.1-flash' }, { id: 'beichenapi/deepseek-v4.1-flash' }],
        },
      ],
    }),
    config: { i18n: { provider: 'beichen', model: 'deepseek-v4.1-flash' } },
  })
  await putSkill(world.userRoot, 'alpha', 'alpha', 'Build test skill for i18n')
  const value = await world.run('skill_i18n', { name: 'alpha', autoDescription: true })
  assert.equal(value.status, 'description-generated')
  assert.equal(value.descriptionBy, 'model')
  assert.equal(world.llm.state.calls, 1)
  // 不能因为宿主里没有 beichen 直连就报 no adapter registered；同名模型优先走 beichenapi/*。
  assert.equal(world.llm.state.lastConfig.provider, 'magpie')
  assert.equal(world.llm.state.lastConfig.model, 'beichenapi/deepseek-v4.1-flash')
})

test('skill_i18n autoDescription：原文描述本来就是短中文时直接复用，不调模型', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '一句话中文说明')
  const value = await world.run('skill_i18n', { name: 'alpha', autoDescription: true })
  assert.equal(value.status, 'description-generated')
  assert.equal(value.displayDescription, '一句话中文说明')
  assert.equal(value.descriptionBy, 'source')
  assert.equal(world.llm.state.calls, 0)
})

test('skill_i18n autoDescription：已有手填介绍默认不覆盖，也不调模型', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await world.run('skill_i18n', { name: 'alpha', displayName: '甲技能', displayDescription: '手工介绍' })
  const value = await world.run('skill_i18n', { name: 'alpha', displayName: '甲技能', autoDescription: true })
  assert.equal(value.status, 'description-kept')
  assert.equal(value.displayDescription, '手工介绍')
  assert.equal(value.descriptionBy, 'manual')
  assert.equal(world.llm.state.calls, 0)
})

test('skill_i18n autoDescription：overwrite 才覆盖手填介绍', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await world.run('skill_i18n', { name: 'alpha', displayName: '甲技能', displayDescription: '手工介绍' })
  const value = await world.run('skill_i18n', { name: 'alpha', displayName: '甲技能', autoDescription: true, overwrite: true })
  assert.equal(value.status, 'description-generated')
  assert.equal(value.displayDescription, '用来验证工具层的中文介绍')
  assert.equal(value.descriptionBy, 'model')
  assert.equal(world.llm.state.calls, 1)
})

test('skill_i18n autoDescription：不写昵称也能只生成介绍', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', 'Build test skill for i18n')
  const value = await world.run('skill_i18n', { name: 'alpha', autoDescription: true })
  assert.equal(value.displayName, null)
  assert.equal(value.displayDescription, '用来验证工具层的中文介绍')
  assert.equal(value.descriptionBy, 'model')
  assert.equal(value.status, 'description-generated')
  assert.equal(world.llm.state.calls, 1)
  const entry = JSON.parse(await readFile(join(world.metaDir, 'public__alpha.json'), 'utf8'))
  assert.equal('displayName' in entry, false)
  assert.equal(entry.descriptionBy, 'model')
})

test('skill_i18n autoDescription：读得懂模型只回一句纯文本', async (t) => {
  const world = await makeWorld(t, { llm: fakeLlm({ reply: '一句话中文介绍\n' }) })
  await putSkill(world.userRoot, 'alpha', 'alpha', 'Build test skill for i18n')
  const value = await world.run('skill_i18n', { name: 'alpha', autoDescription: true })
  assert.equal(value.displayDescription, '一句话中文介绍')
  assert.equal(value.descriptionBy, 'model')
})

test('skill_i18n autoDescription：原文没变时复用模型介绍，不再调模型', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', 'Build test skill for i18n')
  const first = await world.run('skill_i18n', { name: 'alpha', autoDescription: true })
  assert.equal(first.status, 'description-generated')
  assert.equal(world.llm.state.calls, 1)

  const second = await world.run('skill_i18n', { name: 'alpha', autoDescription: true })
  assert.equal(second.status, 'description-kept')
  assert.equal(second.displayDescription, first.displayDescription)
  assert.equal(world.llm.state.calls, 1)

  await putSkill(world.userRoot, 'alpha', 'alpha', 'Changed test skill description')
  const third = await world.run('skill_i18n', { name: 'alpha', autoDescription: true })
  assert.equal(third.status, 'description-generated')
  assert.equal(world.llm.state.calls, 2)
})

test('skill_i18n autoDescription：模型失败抛错，不写 sidecar', async (t) => {
  const world = await makeWorld(t, { llm: fakeLlm({ failures: 2 }) })
  await putSkill(world.userRoot, 'alpha', 'alpha', 'Build test skill for i18n')
  await assert.rejects(world.run('skill_i18n', { name: 'alpha', displayName: '甲技能', autoDescription: true }), /模型炸了/u)
  await assert.rejects(readFile(join(world.metaDir, 'public__alpha.json'), 'utf8'), /ENOENT/u)
  const run = JSON.parse(await readFile(join(world.metaDir, 'i18n-runs.json'), 'utf8')).entries['public:alpha']
  assert.equal(run.ok, false)
  assert.match(run.error, /模型炸了/u)
  assert.equal(typeof run.sourceKey, 'string')
})

// ---------------------------------------------------------------------------
// skill_import
// ---------------------------------------------------------------------------

test('skill_import：导入成功的回显不再打印 displayName undefined', async (t) => {
  const world = await makeWorld(t)
  const src = join(world.cwd, 'src-pkg')
  await putSkill(world.cwd, 'src-pkg', 'delta', '第四个技能')
  const tool = world.tools.get('skill_import')
  const value = await world.run('skill_import', { source: src, scope: 'public' })
  const [block] = tool.output.render({}, value)
  assert.doesNotMatch(block.text, /undefined/u)
})

test('skill_import：目录导入 + rename 冲突，frontmatter 里的 name 同步改写', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  const src = join(world.cwd, 'src-pkg')
  await putSkill(world.cwd, 'src-pkg', 'alpha', '另一个 alpha 包')

  const first = await world.run('skill_import', { source: src, scope: 'public', onConflict: 'rename' })
  const one = first.items[0]
  assert.equal(one.name, 'alpha-2')
  assert.equal(one.conflict, 'renamed')
  assert.equal(one.renamedFrom, 'alpha')
  const text = await readFile(join(world.userRoot, 'alpha-2', 'SKILL.md'), 'utf8')
  assert.match(text, /^name: alpha-2$/mu)
  const listed = await world.run('skill_list', {})
  assert.deepEqual(listed.skills.map((s) => s.name), ['alpha', 'alpha-2'])
})

test('skill_import：overwrite 能把同名扁平 .md 挪进禁用站', async (t) => {
  const world = await makeWorld(t)
  await putFlat(world.userRoot, 'beta', '扁平版 beta')
  const src = join(world.cwd, 'beta-pkg')
  await putSkill(world.cwd, 'beta-pkg', 'beta', '目录版 beta')

  const value = await world.run('skill_import', { source: src, scope: 'public', onConflict: 'overwrite' })
  const overwritten = value.items[0]
  assert.equal(overwritten.conflict, 'overwritten')
  assert.equal(overwritten.path, join(world.userRoot, 'beta'))
  const leftovers = await readdir(world.userRoot)
  assert.equal(leftovers.includes('beta.md'), false)
  const listed = await world.run('skill_list', {})
  const beta = listed.skills.find((s) => s.name === 'beta')
  assert.equal(beta.path, join(world.userRoot, 'beta', 'SKILL.md'))
})

test('skill_import：overwrite 的旧版本进禁用站索引，能被 skill_enable 还原', async (t) => {
  const world = await makeWorld(t)
  const flat = await putFlat(world.userRoot, 'beta', '扁平版 beta')
  const src = join(world.cwd, 'beta-pkg')
  await putSkill(world.cwd, 'beta-pkg', 'beta', '目录版 beta')

  await world.run('skill_import', { source: src, scope: 'public', onConflict: 'overwrite' })

  // 备份必须是"有索引的禁用站条目"：否则 origin 未知、skill_enable 找不到、purge all 会顺手删掉
  const trash = await world.run('skill_trash_list', {})
  assert.equal(trash.count, 1)
  assert.equal(trash.entries[0].name, 'beta')
  assert.equal(trash.entries[0].origin, flat)

  // 删掉新版腾出位置，再把旧版搬回来
  await rm(join(world.userRoot, 'beta'), { recursive: true, force: true })
  const enabled = await world.run('skill_enable', { name: 'beta' })
  assert.equal(enabled.origin, flat)
  assert.match(await readFile(flat, 'utf8'), /扁平版 beta/u)
})

test('skill_enable：origin 已不在可编辑根下时拒绝，不在陈旧路径上建目录', async (t) => {
  const world = await makeWorld(t)
  const stale = join(world.cwd, 'old-project', '.dsh', 'skills', 'ghost')
  const trashDir = join(world.metaDir, 'trash')
  const id = '111-ghost'
  await mkdir(join(trashDir, id), { recursive: true })
  await writeFile(
    join(trashDir, id, 'SKILL.md'),
    '---\nname: ghost\ndescription: 旧项目里的技能\n---\n# ghost\n',
    'utf8',
  )
  await writeFile(
    join(trashDir, 'index.json'),
    JSON.stringify([{ id, name: 'ghost', scope: 'toolbox', kind: 'dir', origin: stale, at: new Date().toISOString() }]),
    'utf8',
  )

  await assert.rejects(world.run('skill_enable', { name: 'ghost' }), /可编辑根之外/u)
  // 关键：没有在 old-project 下凭空造出 .dsh/skills/ghost
  await assert.rejects(readFile(join(stale, 'SKILL.md'), 'utf8'), /ENOENT/u)
  assert.equal((await world.run('skill_trash_list', {})).count, 1)
})

test('skill_import：多技能包先返回候选清单，零写入', async (t) => {
  const world = await makeWorld(t)
  const src = join(world.cwd, 'multi-pkg')
  await putSkill(src, 'gamma', 'gamma', '第一个候选')
  await putSkill(src, 'delta', 'delta', '第二个候选')

  const choose = await world.run('skill_import', { source: src, scope: 'public' })
  assert.equal(choose.mode, 'choose')
  assert.equal(choose.imported, false)
  assert.equal(choose.count, 0)
  assert.deepEqual(choose.candidates.map((c) => c.name).sort(), ['delta', 'gamma'])
  assert.deepEqual(await readdir(world.userRoot), [])
  assert.match(choose.nextStep, /names/u)
})

test('skill_import：names 点名才落盘，只导指定的那个', async (t) => {
  const world = await makeWorld(t)
  const src = join(world.cwd, 'multi-pkg')
  await putSkill(src, 'gamma', 'gamma', '第一个候选')
  await putSkill(src, 'delta', 'delta', '第二个候选')

  const done = await world.run('skill_import', { source: src, scope: 'public', names: 'gamma' })
  assert.equal(done.mode, 'single')
  assert.equal(done.count, 1)
  assert.equal(done.items[0].name, 'gamma')
  assert.deepEqual(await readdir(world.userRoot), ['gamma'])

  await assert.rejects(
    world.run('skill_import', { source: src, scope: 'public', names: 'nope' }),
    /包里没有这些技能：nope/u,
  )
})

test('skill_import：扁平 .md 候选被 names 点名后包装成目录', async (t) => {
  const world = await makeWorld(t)
  const zip = buildZip([
    { name: 'one.md', data: SKILL_TEXT.replace('demo-skill', 'one') },
    { name: 'two.md', data: SKILL_TEXT.replace('demo-skill', 'two') },
  ])
  const file = join(world.cwd, 'flats.zip')
  await writeFile(file, zip)

  const choose = await world.run('skill_import', { source: file, scope: 'public' })
  assert.equal(choose.mode, 'choose')
  assert.deepEqual(choose.candidates.map((c) => c.name).sort(), ['one', 'two'])

  const done = await world.run('skill_import', { source: file, scope: 'public', names: 'two' })
  assert.equal(done.items[0].name, 'two')
  const wrapped = await readFile(join(world.userRoot, 'two', 'SKILL.md'), 'utf8')
  assert.match(wrapped, /^name: two$/mu)
  assert.equal((await readdir(world.userRoot)).includes('two.md'), false)
})

test('skill_import：来源不存在给"找不到来源"，不抛裸 ENOENT', async (t) => {
  const world = await makeWorld(t)
  const missing = join(world.cwd, 'no-such-dir')
  await assert.rejects(world.run('skill_import', { source: missing, scope: 'public' }), /找不到来源/u)
  await assert.rejects(world.run('skill_import', { source: missing, scope: 'public' }), (error) => {
    assert.doesNotMatch(error.message, /ENOENT/u)
    return true
  })
})

test('skill_import：非法 name 拒绝且零残留', async (t) => {
  const world = await makeWorld(t)
  const src = join(world.cwd, 'cjk')
  await mkdir(src, { recursive: true })
  await writeFile(join(src, 'SKILL.md'), '---\nname: 中文技能\ndescription: 不合法\n---\n', 'utf8')
  await assert.rejects(world.run('skill_import', { source: src, scope: 'public' }), /不是 kebab-case/u)
  assert.deepEqual(await readdir(world.userRoot), [])
})

// ---------------------------------------------------------------------------
// skill_export
// ---------------------------------------------------------------------------

const LIMITS = { maxSkillBytes: 262_144, maxBundleBytes: 10_485_760 }

test('skill_export：目录包导出后能被自己的 extractZip 原样读回', async (t) => {
  const world = await makeWorld(t)
  const dir = await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await mkdir(join(dir, 'references'), { recursive: true })
  await writeFile(join(dir, 'references', 'notes.md'), '参考内容', 'utf8')

  const value = await world.run('skill_export', { name: 'alpha' })
  assert.equal(value.exported, true)
  assert.equal(value.files, 2)
  assert.equal(value.path, join(world.cwd, '.dsh', 'exports', 'alpha.zip'))
  assert.ok(value.bytes > 0)

  const out = await tempDir(t)
  await extractZip(await readFile(value.path), out, LIMITS)
  const found = await scanCandidates(out)
  assert.equal(found.length, 1)
  assert.equal(found[0].name, 'alpha')
  assert.equal(await readFile(join(out, 'alpha', 'references', 'notes.md'), 'utf8'), '参考内容')
})

test('skill_export：会话在仓库子目录时，默认与相对 dest 都按项目根解析', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.projectRoot, 'alpha', 'alpha', '第一个技能')
  // 用 .git 标出项目根；会话 cwd 在 packages/app 这样的子目录里。
  await mkdir(join(world.cwd, '.git'), { recursive: true })
  const sub = join(world.cwd, 'packages', 'app')
  await mkdir(sub, { recursive: true })
  world.ctx.workingDirectory.ensure = async () => sub

  const value = await world.run('skill_export', { name: 'alpha' })
  assert.equal(value.path, join(world.cwd, '.dsh', 'exports', 'alpha.zip'))

  const relative = await world.run('skill_export', { name: 'alpha', dest: 'out/rel.zip' })
  assert.equal(relative.path, join(world.cwd, 'out', 'rel.zip'))
})

test('skill_export：扁平 .md 导成 <name>/SKILL.md；dest 传目录时自动拼文件名', async (t) => {
  const world = await makeWorld(t)
  await putFlat(world.userRoot, 'beta', '扁平技能')
  const destDir = join(world.cwd, 'out')
  await mkdir(destDir)

  const value = await world.run('skill_export', { name: 'beta', dest: destDir })
  assert.equal(value.path, join(destDir, 'beta.zip'))

  const out = await tempDir(t)
  await extractZip(await readFile(value.path), out, LIMITS)
  assert.match(await readFile(join(out, 'beta', 'SKILL.md'), 'utf8'), /扁平技能/u)
})

test('skill_export：目标已存在要 overwrite，dest 不是 .zip 也拒绝', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await world.run('skill_export', { name: 'alpha' })

  await assert.rejects(world.run('skill_export', { name: 'alpha' }), /目标已存在/u)
  const again = await world.run('skill_export', { name: 'alpha', overwrite: true })
  assert.equal(again.exported, true)
  await assert.rejects(
    world.run('skill_export', { name: 'alpha', dest: join(world.cwd, 'x.txt') }),
    /\.zip/u,
  )
})

test('skill_export：names 批量导出，默认文件名带数量与时间，包内是多个目录', async (t) => {
  const world = await makeWorld(t)
  for (const name of ['alpha', 'beta', 'gamma']) await putSkill(world.userRoot, name, name, `描述 ${name}`)

  const value = await world.run('skill_export', { names: 'alpha, beta' })
  assert.equal(value.exported, true)
  assert.equal(value.count, 2)
  assert.match(value.path, /skills-2-\d{8}-\d{4}\.zip$/u)
  assert.deepEqual(value.items.map((item) => item.name).sort(), ['alpha', 'beta'])

  const out = await tempDir(t)
  await extractZip(await readFile(value.path), out, LIMITS)
  const found = await scanCandidates(out)
  assert.deepEqual(found.map((item) => item.name).sort(), ['alpha', 'beta'])
})

test('skill_export：name 与 names 必须且只能给一个；批量里有一个不存在就整批拒绝', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')

  await assert.rejects(world.run('skill_export', {}), /必须且只能给一个/u)
  await assert.rejects(world.run('skill_export', { name: 'alpha', names: 'alpha' }), /必须且只能给一个/u)
  await assert.rejects(world.run('skill_export', { names: 'alpha,nope' }), /找不到这些技能：nope/u)

  const leftover = await readdir(join(world.cwd, '.dsh', 'exports')).catch(() => [])
  assert.deepEqual(leftover, [], '整批拒绝时不该留下半个 zip')
})

test('skill_export：names 里重复点名只导一次，单个仍是 <name>.zip', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  const value = await world.run('skill_export', { names: 'alpha, alpha' })
  assert.equal(value.count, 1)
  assert.equal(value.path, join(world.cwd, '.dsh', 'exports', 'alpha.zip'))
})

test('skill_export：技能里含软链时拒绝导出（否则做出一个自己都装不回去的包）', async (t) => {
  const world = await makeWorld(t)
  const dir = await putSkill(world.userRoot, 'gamma', 'gamma', '含软链的技能')
  const outside = join(world.cwd, 'outside')
  await mkdir(outside)
  try {
    await makeDirLink(outside, join(dir, 'linked'))
  } catch (error) {
    t.skip(`当前环境建不了目录链接，跳过：${error.code ?? error.message}`)
    return
  }
  await assert.rejects(world.run('skill_export', { name: 'gamma' }), /软链/u)
  const leftovers = await readdir(join(world.cwd, '.dsh', 'exports')).catch(() => [])
  assert.deepEqual(leftovers, [])
})

// ---------------------------------------------------------------------------
// skill_move
// ---------------------------------------------------------------------------

test('skill_move：公共 → 工作区，目录搬走、注册表跟着认', async (t) => {
  const world = await makeWorld(t)
  const from = await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')

  const value = await world.run('skill_move', { name: 'alpha', scope: 'toolbox' })
  assert.equal(value.moved, true)
  assert.equal(value.fromScope, 'public')
  assert.equal(value.toScope, 'toolbox')
  assert.equal(value.fromPath, from)
  assert.equal(value.toPath, join(world.projectRoot, 'alpha'))
  assert.deepEqual(await readdir(world.userRoot), [])

  const listed = await world.run('skill_list', {})
  assert.equal(listed.skills.length, 1)
  assert.equal(listed.skills[0].source, 'project-dsh')
})

test('skill_move：昵称跟着换作用域键，不会"搬一次就丢"', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await world.run('skill_i18n', { name: 'alpha', displayName: '甲技能' })

  const value = await world.run('skill_move', { name: 'alpha', scope: 'toolbox' })
  assert.equal(value.sidecar, 'moved')

  const listed = await world.run('skill_list', {})
  assert.equal(listed.skills[0].displayName, '甲技能')
  assert.equal((await readdir(world.metaDir)).filter((f) => f.endsWith('.json')).length, 1)
})

test('skill_move：生成观测跟着作用域键迁移，不留给旧位置同名技能', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await mkdir(world.metaDir, { recursive: true })
  await writeFile(
    join(world.metaDir, 'i18n-runs.json'),
    JSON.stringify({
      version: 1,
      entries: {
        'public:alpha': { at: '2026-12-06T00:00:00.000Z', ok: false, sourceKey: 'old', error: 'boom' },
      },
    }),
    'utf8',
  )

  const value = await world.run('skill_move', { name: 'alpha', scope: 'toolbox' })
  assert.equal(value.moved, true)
  const entries = JSON.parse(await readFile(join(world.metaDir, 'i18n-runs.json'), 'utf8')).entries
  assert.equal(entries['public:alpha'], undefined)
  assert.equal(entries['toolbox:alpha'].error, 'boom')
})

test('skill_move：扁平 .md 搬过去还是扁平文件', async (t) => {
  const world = await makeWorld(t)
  await putFlat(world.userRoot, 'beta', '扁平技能')
  const value = await world.run('skill_move', { name: 'beta', scope: 'toolbox' })
  assert.equal(value.toPath, join(world.projectRoot, 'beta.md'))
  assert.match(await readFile(value.toPath, 'utf8'), /扁平技能/u)
})

test('skill_move：优化历史跟着技能路径迁移，删除新位置时能清干净', async (t) => {
  const world = await makeWorld(t)
  const { result } = await optimizeBigSkill(world)
  const moved = await world.run('skill_move', { name: 'big-skill', scope: 'toolbox' })
  assert.equal(moved.moved, true)

  const history = await world.run('skill_optimize_history', {})
  assert.equal(history.entries[0].path, join(moved.toPath, 'SKILL.md'))
  const deleted = await world.run('skill_delete', { name: 'big-skill' })
  assert.equal(deleted.backupsRemoved, 1)
  await assert.rejects(readFile(result.backup), /ENOENT/u)
})

test('skill_move：目标已有同名时拒绝，两边都不动', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '公共那份')
  await putSkill(world.projectRoot, 'alpha', 'alpha', '工作区那份')

  await assert.rejects(world.run('skill_move', { name: 'alpha', scope: 'toolbox' }), /目标位置已有同名技能/u)
  assert.deepEqual(await readdir(world.userRoot), ['alpha'])
  assert.deepEqual(await readdir(world.projectRoot), ['alpha'])
})

test('skill_move：目标有同名扁平 .md 也算冲突（不能搬出两个 alpha）', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '公共的目录包')
  await putFlat(world.projectRoot, 'alpha', '工作区的扁平版')

  await assert.rejects(world.run('skill_move', { name: 'alpha', scope: 'toolbox' }), /alpha\.md/u)
  assert.deepEqual(await readdir(world.projectRoot), ['alpha.md'])
})

test('skill_move：同作用域不搬；根外来源（custom）与非法 scope 都拒绝', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await assert.rejects(world.run('skill_move', { name: 'alpha', scope: 'public' }), /已经在公共里了/u)
  await assert.rejects(world.run('skill_move', { name: 'alpha', scope: 'session' }), /只能是 public 或 toolbox/u)

  world.extra.push({
    name: 'custom-one',
    description: '别处来的技能',
    source: 'custom',
    provider: 'somewhere',
    path: join(world.cwd, 'elsewhere', 'custom-one', 'SKILL.md'),
    invocation: { model: 'auto' },
  })
  await assert.rejects(world.run('skill_move', { name: 'custom-one', scope: 'public' }), /不在可编辑的根下/u)
})

// ---------------------------------------------------------------------------
// 同名技能跨作用域：按 path 精确定位
// ---------------------------------------------------------------------------

test('同名技能：skill_disable 带 path 只禁用工作区那份，公共原样保留', async (t) => {
  const world = await makeWorld(t)
  const shared = await putSkill(world.userRoot, 'alpha', 'alpha', '公共那份')
  const own = await putSkill(world.projectRoot, 'alpha', 'alpha', '工作区那份')

  const value = await world.run('skill_disable', { name: 'alpha', path: join(own, 'SKILL.md') })
  assert.equal(value.disabled, true)
  assert.equal(value.origin, own)
  assert.deepEqual(await readdir(world.userRoot), ['alpha'])
  assert.deepEqual(await readdir(world.projectRoot), [])
  const listed = await world.run('skill_list', {})
  assert.deepEqual(listed.skills.map((s) => s.source), ['user-dsh'])
  assert.equal(join(shared, 'SKILL.md'), join(world.userRoot, 'alpha', 'SKILL.md'))
})

test('同名技能：skill_delete 带 path 只删工作区那份，公共技能不受牵连', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '公共那份')
  const own = await putSkill(world.projectRoot, 'alpha', 'alpha', '工作区那份')

  const value = await world.run('skill_delete', { name: 'alpha', path: join(own, 'SKILL.md') })
  assert.equal(value.deleted, true)
  assert.equal(value.origin, own)
  assert.deepEqual(await readdir(world.userRoot), ['alpha'])
  assert.deepEqual(await readdir(world.projectRoot), [])
})

test('同名技能：skill_i18n 带 path 只改工作区那份的昵称', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '公共那份')
  const own = await putSkill(world.projectRoot, 'alpha', 'alpha', '工作区那份')

  const value = await world.run('skill_i18n', { name: 'alpha', path: join(own, 'SKILL.md'), displayName: '工作区甲' })
  assert.equal(value.id, 'toolbox:alpha')
  const listed = await world.run('skill_list', {})
  const bySource = Object.fromEntries(listed.skills.map((s) => [s.source, s.displayName]))
  assert.equal(bySource['project-dsh'], '工作区甲')
  assert.equal(bySource['user-dsh'], null)
})

test('skill_i18n 的 path 传技能目录也认（导入工具回的就是目录）', async (t) => {
  const world = await makeWorld(t)
  const own = await putSkill(world.userRoot, 'alpha', 'alpha', '公共那份')

  const value = await world.run('skill_i18n', { name: 'alpha', path: own, displayName: '目录路径' })
  assert.equal(value.id, 'public:alpha')
  const listed = await world.run('skill_list', {})
  assert.equal(listed.skills.find((s) => s.name === 'alpha').displayName, '目录路径')
})

test('导入返回的 items[].path 能直接拿去生成中文介绍（目录 path 回归）', async (t) => {
  const world = await makeWorld(t)
  const source = await tempDir(t)
  const src = await putSkill(source, 'alpha', 'alpha', '导入来源那份')

  const imported = await world.run('skill_import', { source: src, scope: 'public' })
  const path = imported.items[0].path
  assert.equal(path, join(world.userRoot, 'alpha'))

  const value = await world.run('skill_i18n', { name: 'alpha', path, displayName: '导入后命名' })
  assert.equal(value.id, 'public:alpha')
  const listed = await world.run('skill_list', {})
  assert.equal(listed.skills.find((s) => s.name === 'alpha').displayName, '导入后命名')
})

test('同名技能：skill_copy 带 path 复制工作区那份，不是公共那份', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '公共那份')
  const own = await putSkill(world.projectRoot, 'alpha', 'alpha', '工作区那份')
  const other = join(world.cwd, 'other')
  await mkdir(other, { recursive: true })

  const value = await world.run('skill_copy', { name: 'alpha', path: join(own, 'SKILL.md'), targets: [other] })
  assert.equal(value.copied, 1)
  assert.match(await readFile(join(other, '.dsh', 'skills', 'alpha', 'SKILL.md'), 'utf8'), /工作区那份/u)
  assert.match(await readFile(join(world.userRoot, 'alpha', 'SKILL.md'), 'utf8'), /公共那份/u)
})

test('同名技能：skill_move 带 path 认得工作区来源，报的是目标冲突而不是"已经在公共里了"', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '公共那份')
  const own = await putSkill(world.projectRoot, 'alpha', 'alpha', '工作区那份')

  await assert.rejects(
    world.run('skill_move', { name: 'alpha', scope: 'public', path: join(own, 'SKILL.md') }),
    /目标位置已有同名技能/u,
  )
  assert.deepEqual(await readdir(world.projectRoot), ['alpha'])
})

test('同名技能：path 不存在或与 name 对不上时明确报错，不误伤同名的另一份', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '公共那份')
  const own = await putSkill(world.projectRoot, 'alpha', 'alpha', '工作区那份')

  await assert.rejects(
    world.run('skill_disable', { name: 'alpha', path: join(world.cwd, 'nope', 'SKILL.md') }),
    /找不到/u,
  )
  await assert.rejects(
    world.run('skill_disable', { name: 'beta', path: join(own, 'SKILL.md') }),
    /路径与名字对不上/u,
  )
  assert.deepEqual(await readdir(world.userRoot), ['alpha'])
  assert.deepEqual(await readdir(world.projectRoot), ['alpha'])
})

// ---------------------------------------------------------------------------
// skill_copy
// ---------------------------------------------------------------------------

test('skill_copy：一个公共技能复制到多个工作区，每处一份、公共原样保留', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  const ws2 = join(world.cwd, 'ws-two')
  const ws3 = join(world.cwd, 'ws-three')
  await mkdir(ws2, { recursive: true })
  await mkdir(ws3, { recursive: true })

  const value = await world.run('skill_copy', { name: 'alpha', targets: [ws2, ws3] })
  assert.equal(value.copied, 2)
  assert.deepEqual(value.items.map((item) => item.ok), [true, true])
  assert.match(
    await readFile(join(ws2, '.dsh', 'skills', 'alpha', 'SKILL.md'), 'utf8'),
    /第一个技能/u,
  )
  assert.match(
    await readFile(join(ws3, '.dsh', 'skills', 'alpha', 'SKILL.md'), 'utf8'),
    /第一个技能/u,
  )
  // 原位置不动，列表里还是只有公共那一份
  assert.deepEqual(await readdir(world.userRoot), ['alpha'])
  const listed = await world.run('skill_list', {})
  assert.equal(listed.skills.length, 1)
  assert.equal(listed.skills[0].source, 'user-dsh')
})

test('skill_copy：工作区 → 公共，昵称与中文介绍补一份到新作用域', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.projectRoot, 'alpha', 'alpha', '工作区技能')
  await world.run('skill_i18n', { name: 'alpha', displayName: '甲技能', displayDescription: '给工作区用的' })

  const value = await world.run('skill_copy', { name: 'alpha', targets: ['public'] })
  assert.equal(value.copied, 1)
  assert.equal(value.sidecar, 'copied')
  assert.match(await readFile(join(world.userRoot, 'alpha', 'SKILL.md'), 'utf8'), /工作区技能/u)
  // 工作区那份还在
  assert.match(await readFile(join(world.projectRoot, 'alpha', 'SKILL.md'), 'utf8'), /工作区技能/u)
  // public:alpha 与 toolbox:alpha 各一条 sidecar
  assert.equal((await readdir(world.metaDir)).filter((file) => file.endsWith('.json')).length, 2)
})

test('skill_copy：扁平 .md 复制过去还是扁平文件', async (t) => {
  const world = await makeWorld(t)
  await putFlat(world.userRoot, 'beta', '扁平技能')
  const ws2 = join(world.cwd, 'ws-two')
  await mkdir(ws2, { recursive: true })

  const value = await world.run('skill_copy', { name: 'beta', targets: [ws2] })
  assert.equal(value.copied, 1)
  assert.match(await readFile(join(ws2, '.dsh', 'skills', 'beta.md'), 'utf8'), /扁平技能/u)
})

test('skill_copy：某个目标已有同名时只跳过那一项，其余照常复制、不覆盖', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '公共那份')
  const ws2 = join(world.cwd, 'ws-two')
  const ws3 = join(world.cwd, 'ws-three')
  await putSkill(join(ws2, '.dsh', 'skills'), 'alpha', 'alpha', '工作区已有的')
  await mkdir(ws3, { recursive: true })

  const value = await world.run('skill_copy', { name: 'alpha', targets: [ws2, ws3] })
  assert.equal(value.copied, 1)
  const conflict = value.items.find((item) => item.target === ws2)
  assert.equal(conflict.ok, false)
  assert.match(conflict.error, /同名技能/u)
  // 原有那份没被覆盖
  assert.match(await readFile(join(ws2, '.dsh', 'skills', 'alpha', 'SKILL.md'), 'utf8'), /工作区已有的/u)
  assert.match(await readFile(join(ws3, '.dsh', 'skills', 'alpha', 'SKILL.md'), 'utf8'), /公共那份/u)
})

test('skill_copy：复制到原地 / 目录不存在 / 空 targets 都拒绝', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')

  // 公共技能再复制到公共 = 原地
  await assert.rejects(world.run('skill_copy', { name: 'alpha', targets: ['public'] }), /已经在公共里了/u)
  // 工作区技能复制到自己所在的项目 = 原地
  await putSkill(world.projectRoot, 'gamma', 'gamma', '工作区技能')
  await assert.rejects(world.run('skill_copy', { name: 'gamma', targets: [world.cwd] }), /已经在这个位置了/u)
  // 目标目录不存在
  const missing = join(world.cwd, 'no-such-workspace')
  const partial = await world.run('skill_copy', { name: 'alpha', targets: [missing] }).catch((error) => error)
  assert.match(partial.message, /项目目录不存在/u)
  // 空列表
  await assert.rejects(world.run('skill_copy', { name: 'alpha', targets: [] }), /至少要给一个/u)
  // 根外来源（custom）
  world.extra.push({
    name: 'custom-one',
    description: '别处来的技能',
    source: 'custom',
    provider: 'somewhere',
    path: join(world.cwd, 'elsewhere', 'custom-one', 'SKILL.md'),
    invocation: { model: 'auto' },
  })
  await assert.rejects(world.run('skill_copy', { name: 'custom-one', targets: ['public'] }), /不在可编辑的根下/u)
})

// ---------------------------------------------------------------------------
// skill_disable / skill_enable / skill_trash_*
// ---------------------------------------------------------------------------

test('skill_disable：bundled 来源拒绝，提示停用插件而不是移文件', async (t) => {
  const world = await makeWorld(t)
  world.extra.push({
    name: 'office',
    description: '内置技能',
    content: '',
    source: 'bundled',
    provider: 'bundle',
    path: join(world.cwd, 'bundle', 'office', 'SKILL.md'),
  })
  await assert.rejects(
    world.run('skill_disable', { name: 'office' }),
    /来自 bundled 技能包，不允许禁用/u,
  )
})

test('skill_disable：根外技能（custom）被 assertEditable 拒绝', async (t) => {
  const world = await makeWorld(t)
  const outside = join(world.cwd, 'elsewhere')
  const dir = await putSkill(outside, 'custom-skill', 'custom-skill', '根外的技能')
  world.extra.push({
    name: 'custom-skill',
    description: '根外的技能',
    content: '',
    source: 'custom',
    provider: 'filesystem',
    path: join(dir, 'SKILL.md'),
  })
  await assert.rejects(
    world.run('skill_disable', { name: 'custom-skill' }),
    /不在可编辑的根下/u,
  )
})

test('skill_disable → skill_trash_list → skill_enable 往返', async (t) => {
  const world = await makeWorld(t)
  const dir = await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')

  const disabled = await world.run('skill_disable', { name: 'alpha' })
  assert.equal(disabled.disabled, true)
  assert.equal(disabled.kind, 'dir')
  assert.equal(disabled.origin, dir)
  assert.equal((await world.run('skill_list', {})).count, 0)

  const trash = await world.run('skill_trash_list', {})
  assert.equal(trash.count, 1)
  assert.equal(trash.entries[0].name, 'alpha')
  assert.equal(trash.entries[0].origin, dir)

  const enabled = await world.run('skill_enable', { name: 'alpha' })
  assert.equal(enabled.enabled, true)
  assert.equal(enabled.origin, dir)
  assert.equal((await world.run('skill_list', {})).count, 1)
  assert.equal((await world.run('skill_trash_list', {})).count, 0)
})

test('skill_enable：给了条目 id 就按 id 精确找，对不上直接报错', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  const disabled = await world.run('skill_disable', { name: 'alpha' })
  await assert.rejects(world.run('skill_enable', { name: 'alpha', id: 'no-such-id' }), /没有 id 为/u)
  const enabled = await world.run('skill_enable', { name: 'alpha', id: disabled.entryId })
  assert.equal(enabled.enabled, true)
  assert.equal(enabled.origin, disabled.origin)
})

test('skill_enable：目标位置被占用时拒绝，不做覆盖', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await world.run('skill_disable', { name: 'alpha' })
  await putSkill(world.userRoot, 'alpha', 'alpha', '重新出现的技能')
  await assert.rejects(world.run('skill_enable', { name: 'alpha' }), /目标位置已被占用/u)
})

test('skill_trash_purge：按名字删掉条目，之后再 purge 报没有', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await world.run('skill_disable', { name: 'alpha' })
  const purged = await world.run('skill_trash_purge', { name: 'alpha' })
  assert.equal(purged.purged, 1)
  assert.equal((await world.run('skill_trash_list', {})).count, 0)
  await assert.rejects(world.run('skill_trash_purge', { name: 'alpha' }), /没有叫/u)
})

test('skill_trash_purge：彻底删除禁用站条目时一并清理该技能的优化备份', async (t) => {
  const world = await makeWorld(t)
  const { result } = await optimizeBigSkill(world)
  await world.run('skill_disable', { name: 'big-skill' })

  const purged = await world.run('skill_trash_purge', { name: 'big-skill' })
  assert.equal(purged.purged, 1)
  assert.equal(purged.backupsRemoved, 1)
  assert.equal((await world.run('skill_optimize_history', {})).total, 0)
  await assert.rejects(readFile(result.backup), /ENOENT/u)
  await assert.rejects(readFile(result.backup.replace(/\.md$/u, '.json')), /ENOENT/u)
})

test('skill_trash_purge：all 清空禁用站，olderThanDays: 0 也能全删', async (t) => {
  const world = await makeWorld(t)
  for (const name of ['alpha', 'beta']) {
    await putSkill(world.userRoot, name, name, `技能 ${name}`)
    await world.run('skill_disable', { name })
  }
  const purged = await world.run('skill_trash_purge', { all: true })
  assert.equal(purged.purged, 2)
  assert.equal((await world.run('skill_trash_list', {})).count, 0)

  await putSkill(world.userRoot, 'gamma', 'gamma', '技能 gamma')
  await world.run('skill_disable', { name: 'gamma' })
  const byAge = await world.run('skill_trash_purge', { olderThanDays: 0 })
  assert.equal(byAge.purged, 1)
})

test('skill_trash_purge：name / olderThanDays / all 必须且只能给一个', async (t) => {
  const world = await makeWorld(t)
  await assert.rejects(world.run('skill_trash_purge', {}), /必须且只能给一个/u)
  await assert.rejects(world.run('skill_trash_purge', { all: true, olderThanDays: 1 }), /必须且只能给一个/u)
  await assert.rejects(world.run('skill_trash_purge', { olderThanDays: -1 }), /非负数/u)
})

test('skill_trash_purge：按 ids 精确删，不误删同名条目；空数组与混用拒绝', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '技能 alpha')
  await world.run('skill_disable', { name: 'alpha' })
  await putSkill(world.userRoot, 'alpha', 'alpha', '技能 alpha 第二条')
  await world.run('skill_disable', { name: 'alpha' })
  const list = await world.run('skill_trash_list', {})
  assert.equal(list.count, 2)
  const [first, second] = list.entries

  const purged = await world.run('skill_trash_purge', { ids: [first.id] })
  assert.equal(purged.purged, 1)
  const rest = await world.run('skill_trash_list', {})
  assert.equal(rest.count, 1)
  assert.equal(rest.entries[0].id, second.id)

  await assert.rejects(world.run('skill_trash_purge', { ids: [] }), /至少要有一个/u)
  await assert.rejects(world.run('skill_trash_purge', { ids: [second.id], name: 'alpha' }), /必须且只能给一个/u)
  // 不存在的 id 一个都删不掉
  await assert.rejects(world.run('skill_trash_purge', { ids: ['no-such-id'] }), /没有符合条件的条目/u)
})

test('skill_delete：永久删除，禁用站不留条目，昵称 sidecar 一并清掉', async (t) => {
  const world = await makeWorld(t)
  const dir = await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await world.run('skill_i18n', { name: 'alpha', displayName: '甲技能' })
  assert.equal((await world.run('skill_list', {})).count, 1)

  const deleted = await world.run('skill_delete', { name: 'alpha' })
  assert.equal(deleted.deleted, true)
  assert.equal(deleted.name, 'alpha')
  assert.equal(deleted.origin, dir)
  assert.equal((await world.run('skill_list', {})).count, 0)
  // 删除走的是「禁用 → 按 id 精确清掉」，不是 by name，不会留下禁用站条目
  assert.equal((await world.run('skill_trash_list', {})).count, 0)
  // 技能文件与 sidecar 都不在了，否则 doctor 会报 orphan-sidecar
  await assert.rejects(readFile(join(dir, 'SKILL.md')), /ENOENT/u)
  const files = await readdir(world.metaDir)
  assert.equal(files.some((file) => file.includes('alpha')), false)
  // 再删一次应当失败：技能已经不存在
  await assert.rejects(world.run('skill_delete', { name: 'alpha' }), /unknown or no longer available/u)
})

test('skill_delete：永久删除时一并清理该技能的优化备份，保留别的技能', async (t) => {
  const world = await makeWorld(t)
  const { result } = await optimizeBigSkill(world)
  const other = await putOversized(world, 'other-skill')
  const otherPlan = await world.run('skill_optimize', { path: join(other.dir, 'SKILL.md'), apply: true })
  assert.equal((await world.run('skill_optimize_history', {})).total, 2)

  const deleted = await world.run('skill_delete', { name: 'big-skill' })
  assert.equal(deleted.backupsRemoved, 1)
  const history = await world.run('skill_optimize_history', {})
  assert.equal(history.total, 1)
  assert.equal(history.entries[0].name, 'other-skill')
  await assert.rejects(readFile(result.backup), /ENOENT/u)
  await assert.rejects(readFile(result.backup.replace(/\.md$/u, '.json')), /ENOENT/u)
  assert.ok((await readFile(otherPlan.backup, 'utf8')).length > 0)
})

test('skill_delete：bundled 来源同样被拒绝，不会误删只读技能', async (t) => {
  const world = await makeWorld(t)
  world.extra.push({
    name: 'office',
    description: '内置技能',
    content: '',
    source: 'bundled',
    provider: 'bundle',
    path: join(world.cwd, 'bundle', 'office', 'SKILL.md'),
  })
  await assert.rejects(
    world.run('skill_delete', { name: 'office' }),
    /来自 bundled 技能包，不允许禁用/u,
  )
})

test('并发禁用两个技能：索引不丢条目（withLock 回归）', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '第一个技能')
  await putSkill(world.userRoot, 'beta', 'beta', '第二个技能')
  await Promise.all([
    world.run('skill_disable', { name: 'alpha' }),
    world.run('skill_disable', { name: 'beta' }),
  ])
  const trash = await world.run('skill_trash_list', {})
  assert.equal(trash.count, 2)
  assert.deepEqual(trash.entries.map((e) => e.name).sort(), ['alpha', 'beta'])
})

// ---------------------------------------------------------------------------
// skill_doctor（元数据检查）
// ---------------------------------------------------------------------------

test('skill_doctor：孤儿 sidecar 报 orphan-sidecar', async (t) => {
  const world = await makeWorld(t)
  await mkdir(world.metaDir, { recursive: true })
  await writeFile(
    join(world.metaDir, 'public__ghost.json'),
    JSON.stringify({ id: 'public:ghost', displayName: '幽灵', i18nState: 'auto', editedBy: 'auto' }),
    'utf8',
  )
  await putSkill(world.userRoot, 'alpha', 'alpha', '存在的技能')
  const report = await world.run('skill_doctor', {})
  assert.ok(report.issues.some((row) => row.code === 'orphan-sidecar'), JSON.stringify(report.issues))
})

test('skill_doctor：i18n-runs.json 是观测文件，不当成缺 id 的 sidecar', async (t) => {
  const world = await makeWorld(t)
  await mkdir(world.metaDir, { recursive: true })
  await writeFile(
    join(world.metaDir, 'i18n-runs.json'),
    JSON.stringify({ version: 1, entries: { 'public:alpha': { ok: true } } }),
    'utf8',
  )
  await putSkill(world.userRoot, 'alpha', 'alpha', '存在的技能')
  const report = await world.run('skill_doctor', {})
  assert.equal(report.issues.some((row) => row.code === 'sidecar-invalid'), false, JSON.stringify(report.issues))
})

test('skill_doctor：会话在仓库子目录时按项目根核对 sidecar，不误报孤儿', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.projectRoot, 'alpha', 'alpha', '存在的项目技能')
  await world.run('skill_i18n', { name: 'alpha', displayName: '甲技能' })
  // 项目根有 .git，但会话 cwd 在子目录；sidecar 的 toolbox 根仍应是项目根。
  await mkdir(join(world.cwd, '.git'), { recursive: true })
  const sub = join(world.cwd, 'packages', 'app')
  await mkdir(sub, { recursive: true })
  world.ctx.workingDirectory.ensure = async () => sub

  const report = await world.run('skill_doctor', {})
  assert.equal(report.issues.some((row) => row.code === 'orphan-sidecar'), false, JSON.stringify(report.issues))
})

test('skill_doctor：禁用站索引与磁盘不一致时给 warn', async (t) => {
  const world = await makeWorld(t)
  await mkdir(join(world.metaDir, 'trash'), { recursive: true })
  await writeFile(
    join(world.metaDir, 'trash', 'index.json'),
    JSON.stringify([{ id: '1-gone', name: 'gone', scope: 'public', kind: 'dir', origin: 'x', at: new Date().toISOString() }]),
    'utf8',
  )
  const report = await world.run('skill_doctor', {})
  assert.ok(report.issues.some((row) => row.code === 'trash-index-broken'), JSON.stringify(report.issues))
})

test('skill_doctor：无 agent 时不拿全局注册表误报 not-discovered', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '存在的技能')
  // 模拟面板 HTTP：没有 agent scope，注册表只能读到全局层（空）。
  world.ctx.skills.list = async () => []
  const report = await world.runWithoutAgent('skill_doctor', {})
  assert.equal(report.registryChecked, false)
  assert.equal(report.issues.some((row) => row.code === 'not-discovered'), false, JSON.stringify(report.issues))
  assert.ok(report.issues.every((row) => row.severity !== 'error'), JSON.stringify(report.issues))
})

test('skill_doctor：有 agent 时仍对照注册表，报 not-discovered', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'alpha', 'alpha', '存在的技能')
  world.ctx.skills.list = async () => []
  const report = await world.run('skill_doctor', {})
  assert.equal(report.registryChecked, true)
  assert.ok(report.issues.some((row) => row.code === 'not-discovered'), JSON.stringify(report.issues))
})

// ---------------------------------------------------------------------------
// skill_optimize（自动优化）
// ---------------------------------------------------------------------------

function oversizedSkill(name = 'big-skill') {
  return `---\nname: ${name}\ndescription: 一个正文很长的测试技能，用来验证自动拆分。\n---\n\n# Big Skill\n\n简介留在主文件。\n\n## 快速开始\n\n${'开始步骤\n'.repeat(80)}\n\n## 示例\n\nEXAMPLE_MARKER\n${'示例内容\n'.repeat(2000)}\n\n## API 参考\n\nAPI_MARKER\n${'接口说明\n'.repeat(2000)}\n`
}

test('skill_optimize：默认只预览，不写盘', async (t) => {
  const world = await makeWorld(t)
  const dir = join(world.userRoot, 'big-skill')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), oversizedSkill(), 'utf8')

  const before = await readFile(join(dir, 'SKILL.md'), 'utf8')
  const plan = await world.run('skill_optimize', { name: 'big-skill' })
  assert.equal(plan.changed, true)
  assert.equal(plan.applied, false)
  assert.ok(plan.moved.length > 0)
  assert.equal(plan.diff.added > 0, true)
  assert.equal(plan.diff.removed > 0, true)
  assert.ok(plan.diff.lines.some((line) => line.type === 'del' && /EXAMPLE_MARKER/u.test(line.text)))
  assert.equal(await readFile(join(dir, 'SKILL.md'), 'utf8'), before)
  await assert.rejects(readdir(join(dir, 'references')), /ENOENT/u)
})

test('skill_optimize：apply 后写 references、主文件变小并保留备份', async (t) => {
  const world = await makeWorld(t)
  const dir = join(world.userRoot, 'big-skill')
  await mkdir(dir, { recursive: true })
  const text = oversizedSkill()
  await writeFile(join(dir, 'SKILL.md'), text, 'utf8')

  const result = await world.run('skill_optimize', { name: 'big-skill', apply: true })
  assert.equal(result.applied, true)
  assert.ok(result.backup !== null)
  assert.equal(await readFile(result.backup, 'utf8'), text)

  const after = await readFile(join(dir, 'SKILL.md'), 'utf8')
  assert.ok(after.length < text.length)
  assert.match(after, /## 详细参考（按需读取）/u)
  assert.doesNotMatch(after, /EXAMPLE_MARKER/u)
  const refs = await readdir(join(dir, 'references'))
  assert.ok(refs.length > 0)
  assert.ok(refs.every((name) => name.endsWith('.md')))
})

test('skill_optimize：没有可改内容时返回未改动', async (t) => {
  const world = await makeWorld(t)
  await putSkill(world.userRoot, 'small', 'small', '一个很短、不需要优化的技能。')
  const result = await world.run('skill_optimize', { name: 'small', apply: true })
  assert.equal(result.changed, false)
  assert.equal(result.applied, false)
  assert.equal(result.backup, null)
})

test('skill_optimize：面板没有 agent 时按 path 反推项目根，可预览项目技能', async (t) => {
  const world = await makeWorld(t)
  const dir = join(world.projectRoot, 'big-skill')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), oversizedSkill(), 'utf8')

  const plan = await world.runWithoutAgent('skill_optimize', { path: join(dir, 'SKILL.md') })
  assert.equal(plan.changed, true)
  assert.equal(plan.applied, false)
  assert.ok(plan.moved.length > 0)
})

test('skill_optimize：拒绝改可编辑根之外的文件', async (t) => {
  const world = await makeWorld(t)
  const dir = join(world.cwd, 'outside')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), oversizedSkill(), 'utf8')
  await assert.rejects(
    world.run('skill_optimize', { path: join(dir, 'SKILL.md'), apply: true }),
    /不在可编辑的根下/u,
  )
})

// ---------------------------------------------------------------------------
// skill_optimize_batch（一键优化全部超限）
// ---------------------------------------------------------------------------

async function putOversized(world, name) {
  const dir = join(world.userRoot, name)
  await mkdir(dir, { recursive: true })
  const text = oversizedSkill(name)
  await writeFile(join(dir, 'SKILL.md'), text, 'utf8')
  return { dir, text }
}

test('skill_optimize_batch：默认只预览，两个技能都不写盘', async (t) => {
  const world = await makeWorld(t)
  const one = await putOversized(world, 'big-one')
  const two = await putOversized(world, 'big-two')

  const result = await world.run('skill_optimize_batch', {
    paths: [join(one.dir, 'SKILL.md'), join(two.dir, 'SKILL.md')],
  })
  assert.equal(result.count, 2)
  assert.equal(result.changed, 2)
  assert.equal(result.applied, 0)
  assert.equal(result.failed, 0)
  assert.equal(result.apply, false)
  assert.equal(result.items.every((item) => item.ok === true && item.changed === true), true)
  assert.equal(result.items.every((item) => item.backup === null), true)
  assert.equal(result.items.every((item) => item.diff !== undefined && item.diff.lines.length > 0), true)
  assert.equal(await readFile(join(one.dir, 'SKILL.md'), 'utf8'), one.text)
  assert.equal(await readFile(join(two.dir, 'SKILL.md'), 'utf8'), two.text)
  await assert.rejects(readdir(join(one.dir, 'references')), /ENOENT/u)
  await assert.rejects(readdir(join(two.dir, 'references')), /ENOENT/u)
  const history = await world.run('skill_optimize_history', {})
  assert.equal(history.total, 0, '预览不该产生备份')
})

test('skill_optimize_batch：apply 逐个写盘、各自备份、可单独还原', async (t) => {
  const world = await makeWorld(t)
  const one = await putOversized(world, 'big-one')
  const two = await putOversized(world, 'big-two')

  const result = await world.run('skill_optimize_batch', {
    paths: [join(one.dir, 'SKILL.md'), join(two.dir, 'SKILL.md')],
    apply: true,
  })
  assert.equal(result.applied, 2)
  assert.equal(result.failed, 0)
  assert.equal(result.items.every((item) => item.ok === true && item.applied === true), true)
  assert.equal(result.items.every((item) => typeof item.backup === 'string'), true)
  assert.ok(result.beforeBytes > result.afterBytes)
  assert.ok((await readFile(join(one.dir, 'SKILL.md'), 'utf8')).length < one.text.length)
  assert.ok((await readdir(join(one.dir, 'references'))).length > 0)
  assert.ok((await readdir(join(two.dir, 'references'))).length > 0)

  const history = await world.run('skill_optimize_history', {})
  assert.equal(history.total, 2, '两个技能各自留一条历史')
  const first = history.entries.find((entry) => entry.name === 'big-one' && entry.kind === 'optimize')
  const firstBackup = result.items.find((item) => item.name === 'big-one').backup
  const restored = await world.run('skill_optimize_restore', { id: first.id, apply: true })
  assert.equal(restored.restored, true)
  assert.equal(restored.backupRemoved, true)
  assert.equal(restored.preRestoreRemoved, true)
  assert.equal(await readFile(join(one.dir, 'SKILL.md'), 'utf8'), one.text)
  assert.match(await readFile(join(two.dir, 'SKILL.md'), 'utf8'), /## 详细参考（按需读取）/u)
  await assert.rejects(readFile(firstBackup), /ENOENT/u)
  await assert.rejects(readFile(restored.preRestoreBackup), /ENOENT/u)

  const after = await world.run('skill_optimize_history', {})
  assert.equal(after.entries.find((entry) => entry.name === 'big-one' && entry.kind === 'optimize'), undefined)
  assert.equal(after.entries.find((entry) => entry.name === 'big-one' && entry.kind === 'pre-restore'), undefined)
  assert.equal(
    after.entries.find((entry) => entry.name === 'big-two' && entry.kind === 'optimize').status,
    'applied',
  )
})

test('skill_optimize_batch：单个失败不影响其他；paths 与 names 必须二选一', async (t) => {
  const world = await makeWorld(t)
  const one = await putOversized(world, 'big-one')
  const missing = join(world.userRoot, 'missing', 'SKILL.md')

  const result = await world.run('skill_optimize_batch', {
    paths: [join(one.dir, 'SKILL.md'), missing],
    apply: true,
  })
  assert.equal(result.count, 2)
  assert.equal(result.applied, 1)
  assert.equal(result.failed, 1)
  assert.equal(result.items.find((item) => item.path === missing).ok, false)
  assert.match(result.items.find((item) => item.path === missing).error, /ENOENT|不存在/u)
  assert.equal(result.items.find((item) => item.path === join(one.dir, 'SKILL.md')).applied, true)
  assert.match(result.note, /1 个失败/u)

  await assert.rejects(world.run('skill_optimize_batch', { paths: [], names: '' }), /必须且只能给一个/u)
  await assert.rejects(
    world.run('skill_optimize_batch', { paths: [join(one.dir, 'SKILL.md')], names: 'big-one' }),
    /必须且只能给一个/u,
  )
})

// ---------------------------------------------------------------------------
// skill_optimize_history / skill_optimize_restore（优化历史与还原）
// ---------------------------------------------------------------------------

async function optimizeBigSkill(world) {
  const dir = join(world.userRoot, 'big-skill')
  await mkdir(dir, { recursive: true })
  const text = oversizedSkill()
  await writeFile(join(dir, 'SKILL.md'), text, 'utf8')
  const result = await world.run('skill_optimize', { name: 'big-skill', apply: true })
  return { dir, text, result }
}

test('skill_optimize_history：列出新备份清单，旧 .md 标 legacy', async (t) => {
  const world = await makeWorld(t)
  const { dir, result } = await optimizeBigSkill(world)
  const history = await world.run('skill_optimize_history', {})
  assert.equal(history.total, 1)
  assert.equal(history.entries[0].id, result.backup.split(/[\\/]/u).pop().replace(/\.md$/u, ''))
  assert.equal(history.entries[0].name, 'big-skill')
  assert.equal(history.entries[0].path, join(dir, 'SKILL.md'))
  assert.equal(history.entries[0].restorable, true)
  assert.equal(history.entries[0].legacy, false)
  assert.ok(history.entries[0].beforeBytes > history.entries[0].afterBytes)
  assert.ok(history.entries[0].created > 0)

  await mkdir(join(world.metaDir, 'backups'), { recursive: true })
  await writeFile(join(world.metaDir, 'backups', '2026-12-01T00-00-00-000Z-legacy.md'), 'old backup', 'utf8')
  const withLegacy = await world.run('skill_optimize_history', {})
  assert.equal(withLegacy.total, 2)
  const legacy = withLegacy.entries.find((entry) => entry.legacy === true)
  assert.equal(legacy.restorable, false)
  assert.equal(legacy.path, null)
})

test('skill_optimize_restore：预览不写盘，列出会删的 references', async (t) => {
  const world = await makeWorld(t)
  const { dir, result } = await optimizeBigSkill(world)
  const optimized = await readFile(join(dir, 'SKILL.md'), 'utf8')
  const id = result.backup.split(/[\\/]/u).pop().replace(/\.md$/u, '')

  const preview = await world.run('skill_optimize_restore', { id })
  assert.equal(preview.restored, false)
  assert.equal(preview.changedSinceOptimize, false)
  assert.ok(preview.removed.length > 0)
  assert.equal(preview.preRestoreBackup, null)
  assert.equal(await readFile(join(dir, 'SKILL.md'), 'utf8'), optimized)
  await readdir(join(dir, 'references'))
})

test('skill_optimize_restore：apply 还原原文件、删 references、原备份和还原前快照', async (t) => {
  const world = await makeWorld(t)
  const { dir, text, result } = await optimizeBigSkill(world)
  const id = result.backup.split(/[\\/]/u).pop().replace(/\.md$/u, '')
  const backupManifest = result.backup.replace(/\.md$/u, '.json')

  const restored = await world.run('skill_optimize_restore', { id, apply: true })
  assert.equal(restored.restored, true)
  assert.equal(restored.backupRemoved, true)
  assert.equal(restored.preRestoreRemoved, true)
  assert.ok(restored.preRestoreBackup !== null)
  assert.equal(await readFile(join(dir, 'SKILL.md'), 'utf8'), text)
  await assert.rejects(readdir(join(dir, 'references')), /ENOENT/u)
  await assert.rejects(readFile(result.backup), /ENOENT/u)
  await assert.rejects(readFile(backupManifest), /ENOENT/u)
  await assert.rejects(readFile(restored.preRestoreBackup), /ENOENT/u)
  await assert.rejects(readFile(restored.preRestoreBackup.replace(/\.md$/u, '.json')), /ENOENT/u)

  const history = await world.run('skill_optimize_history', {})
  assert.equal(history.entries.find((entry) => entry.id === id), undefined)
  assert.equal(history.entries.some((entry) => entry.kind === 'pre-restore'), false)
})

test('skill_optimize_restore：优化后又改文件时拒绝，force 才覆盖并清理当前版本快照', async (t) => {
  const world = await makeWorld(t)
  const { dir, text, result } = await optimizeBigSkill(world)
  const id = result.backup.split(/[\\/]/u).pop().replace(/\.md$/u, '')
  const modified = `${await readFile(join(dir, 'SKILL.md'), 'utf8')}\n<!-- later edit -->\n`
  await writeFile(join(dir, 'SKILL.md'), modified, 'utf8')

  const preview = await world.run('skill_optimize_restore', { id })
  assert.equal(preview.changedSinceOptimize, true)
  await assert.rejects(world.run('skill_optimize_restore', { id, apply: true }), /force: true/u)

  const restored = await world.run('skill_optimize_restore', { id, apply: true, force: true })
  assert.equal(restored.restored, true)
  assert.equal(restored.preRestoreRemoved, true)
  assert.equal(await readFile(join(dir, 'SKILL.md'), 'utf8'), text)
  await assert.rejects(readFile(restored.preRestoreBackup), /ENOENT/u)
})

test('skill_optimize_restore：同一毫秒还原同名技能，pre-restore 快照都能清理', async (t) => {
  const world = await makeWorld(t)
  const one = join(world.userRoot, 'same-name')
  const two = join(world.projectRoot, 'same-name')
  await mkdir(one, { recursive: true })
  await mkdir(two, { recursive: true })
  await writeFile(
    join(one, 'SKILL.md'),
    oversizedSkill('same-name').replace('一个正文很长的测试技能，用来验证自动拆分。', '一个正文很长的测试技能，ONE。'),
    'utf8',
  )
  await writeFile(
    join(two, 'SKILL.md'),
    oversizedSkill('same-name').replace('一个正文很长的测试技能，用来验证自动拆分。', '一个正文很长的测试技能，TWO。'),
    'utf8',
  )

  const firstPlan = await world.run('skill_optimize', { path: join(one, 'SKILL.md'), apply: true })
  const secondPlan = await world.run('skill_optimize', { path: join(two, 'SKILL.md'), apply: true })
  const firstId = firstPlan.backup.split(/[\\/]/u).pop().replace(/\.md$/u, '')
  const secondId = secondPlan.backup.split(/[\\/]/u).pop().replace(/\.md$/u, '')
  assert.notEqual(firstId, secondId)

  // 固定时间：两次还原的 stamp 相同；前一份快照清理后，后一份可以复用文件名，
  // 关键是两边都不留文件，而不是强行让文件名不同。
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 1, 0, 0, 0) })
  const first = await world.run('skill_optimize_restore', { id: firstId, apply: true })
  const second = await world.run('skill_optimize_restore', { id: secondId, apply: true })
  assert.equal(first.preRestoreRemoved, true)
  assert.equal(second.preRestoreRemoved, true)
  await assert.rejects(readFile(first.preRestoreBackup), /ENOENT/u)
  await assert.rejects(readFile(second.preRestoreBackup), /ENOENT/u)

  const history = await world.run('skill_optimize_history', {})
  assert.equal(history.entries.some((entry) => entry.kind === 'pre-restore'), false)
})

test('skill_optimize_restore：旧版无清单备份拒绝自动还原', async (t) => {
  const world = await makeWorld(t)
  await mkdir(join(world.metaDir, 'backups'), { recursive: true })
  await writeFile(join(world.metaDir, 'backups', '2026-12-01T00-00-00-000Z-legacy.md'), 'old backup', 'utf8')
  const history = await world.run('skill_optimize_history', {})
  const id = history.entries[0].id
  await assert.rejects(world.run('skill_optimize_restore', { id }), /旧版备份/u)
})

test('skill_optimize_restore：清单的 backupFile 与备份文件名不匹配时拒绝还原', async (t) => {
  const world = await makeWorld(t)
  const { dir, result } = await optimizeBigSkill(world)
  const id = result.backup.split(/[\\/]/u).pop().replace(/\.md$/u, '')
  const manifestFile = result.backup.replace(/\.md$/u, '.json')
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
  manifest.backupFile = 'other.md'
  await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  const before = await readFile(join(dir, 'SKILL.md'), 'utf8')
  await assert.rejects(world.run('skill_optimize_restore', { id, apply: true }), /不匹配/u)
  assert.equal(await readFile(join(dir, 'SKILL.md'), 'utf8'), before)

  const history = await world.run('skill_optimize_history', {})
  assert.equal(history.entries.find((entry) => entry.id === id).restorable, false)
})

// ---------------------------------------------------------------------------
// withLock
// ---------------------------------------------------------------------------

test('withLock：锁被占用时超时并给出人话', async (t) => {
  const dir = await tempDir(t)
  await mkdir(join(dir, '.lock'), { recursive: true })
  await assert.rejects(
    withLock({ dir }, async () => 'never', { timeoutMs: 150, staleMs: 60_000 }),
    /另一个会话正在改技能/u,
  )
})

test('withLock：陈旧的锁（进程崩了）会被接管', async (t) => {
  const dir = await tempDir(t)
  const lock = join(dir, '.lock')
  await mkdir(lock, { recursive: true })
  const old = new Date(Date.now() - 60_000)
  await utimes(lock, old, old)
  const value = await withLock({ dir }, async () => 'ok', { timeoutMs: 1_000, staleMs: 10_000 })
  assert.equal(value, 'ok')
  await assert.rejects(readdir(lock))
})