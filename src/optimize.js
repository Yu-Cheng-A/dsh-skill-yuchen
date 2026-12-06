/**
 * 自动优化：只做“确定性、可回退”的瘦身，不调用模型、不改 frontmatter。
 *
 * 目前能安全处理两类问题：
 * 1. UTF-8 BOM：直接去掉；
 * 2. 正文超过 8192 字节：把不承担主流程的 H2 章节原样搬到 `references/`，
 *    SKILL.md 里只留标题、主流程和一个“按需读取”的索引。
 *
 * 为什么不去动“核心”章节：技能加载时只会自动读 SKILL.md，references 需要模型
 * 主动去读。把快速开始/工作流搬走，技能很可能“看起来还在、实际不会用”。所以
 * 命中 KEEP_RE 的章节一律不搬；搬不动就明确失败，交给用户手工精简。
 */
import { Buffer } from 'node:buffer'

export const BODY_WARN_BYTES = 8192

const KEEP_RE =
  /(quick[ -]?start|getting[ -]?started|快速开始|快速上手|usage|用法|workflow|工作流|流程|步骤|core|核心|overview|概览|checklist|检查清单|when[ -]?to[ -]?use|何时使用|trigger|触发)/iu
const REFERENCE_RE =
  /(reference|参考|example|示例|案例|api|config|配置|troubleshoot|排错|附录|appendix|detail|详细|notes?|说明|background|背景)/iu

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/u
const H2_RE = /^##[ \t]+/u

/** @param {string} text */
function bodyBytes(text) {
  return Buffer.byteLength(text, 'utf8')
}

/**
 * 轻量行级 diff：裁掉公共前后缀，中间按“先删后加”展示。
 *
 * 优化场景通常是把整段 H2 搬到 references/，改动集中且很大；不引入依赖，
 * 也不做 O(n²) 的 LCS，保证 50 个技能批量预览也不会卡。
 * @param {string} before
 * @param {string} after
 * @param {{ maxLines?: number, maxLineLength?: number }} [options]
 */
export function diffLines(before, after, options = {}) {
  const maxLines = Math.max(1, options.maxLines ?? 300)
  const maxLineLength = Math.max(40, options.maxLineLength ?? 500)
  const oldLines = String(before ?? '')
    .replace(/^\uFEFF/u, '')
    .replace(/\r\n?/gu, '\n')
    .split('\n')
  const newLines = String(after ?? '')
    .replace(/^\uFEFF/u, '')
    .replace(/\r\n?/gu, '\n')
    .split('\n')

  let start = 0
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start += 1
  }
  let oldEnd = oldLines.length
  let newEnd = newLines.length
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1
    newEnd -= 1
  }

  const removed = oldEnd - start
  const added = newEnd - start
  if (removed === 0 && added === 0) {
    return {
      lines: [],
      beforeLines: oldLines.length,
      afterLines: newLines.length,
      removed,
      added,
      truncated: false,
    }
  }

  let oldTake = removed
  let newTake = added
  if (oldTake + newTake > maxLines) {
    const half = Math.floor(maxLines / 2)
    if (oldTake <= half) {
      newTake = Math.min(newTake, maxLines - oldTake)
    } else if (newTake <= half) {
      oldTake = Math.min(oldTake, maxLines - newTake)
    } else {
      oldTake = half
      newTake = maxLines - half
    }
  }

  const clip = (text) => (text.length > maxLineLength ? `${text.slice(0, maxLineLength)}…` : text)
  const lines = []
  for (let index = 0; index < oldTake; index += 1) {
    lines.push({
      type: 'del',
      oldLine: start + index + 1,
      newLine: null,
      text: clip(oldLines[start + index]),
    })
  }
  for (let index = 0; index < newTake; index += 1) {
    lines.push({
      type: 'add',
      oldLine: null,
      newLine: start + index + 1,
      text: clip(newLines[start + index]),
    })
  }

  return {
    lines,
    beforeLines: oldLines.length,
    afterLines: newLines.length,
    removed,
    added,
    truncated: oldTake < removed || newTake < added,
  }
}

/**
 * 拆出 frontmatter（含闭合 ---）与正文；结构不完整就返回 null，绝不猜。
 * @param {string | undefined} text
 */
export function splitDocument(text) {
  const source = String(text ?? '')
  const bom = source.startsWith('\uFEFF')
  const normalized = source.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n')
  if (!normalized.startsWith('---\n')) return null
  const end = normalized.indexOf('\n---', 3)
  if (end === -1) return null
  return {
    bom,
    frontmatter: normalized.slice(0, end + 4),
    body: normalized.slice(end + 4),
  }
}

/**
 * 按 H2 切章节，代码围栏里的 `##` 不算标题。
 * 返回 preamble（第一个 H2 之前）和每个章节的原始文本。
 * @param {string | undefined} body
 */
export function splitSections(body) {
  const lines = String(body ?? '').split('\n')
  const sections = []
  let preambleEnd = lines.length
  let current = null
  let fence = null

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const fenceMatch = FENCE_RE.exec(line)
    if (fence === null && fenceMatch !== null) {
      fence = { char: fenceMatch[1][0], length: fenceMatch[1].length }
    } else if (
      fence !== null &&
      fenceMatch !== null &&
      fenceMatch[1][0] === fence.char &&
      fenceMatch[1].length >= fence.length
    ) {
      fence = null
    }

    if (fence === null && H2_RE.test(line)) {
      if (current !== null) sections.push(current)
      else preambleEnd = index
      current = { heading: line.replace(H2_RE, '').trim(), lines: [line] }
      continue
    }
    if (current === null) continue
    current.lines.push(line)
  }
  if (current !== null) sections.push(current)

  return {
    preamble: lines.slice(0, preambleEnd).join('\n'),
    sections: sections.map((section) => ({
      heading: section.heading,
      text: section.lines.join('\n'),
      bytes: bodyBytes(section.lines.join('\n')),
    })),
  }
}

/**
 * 用空行拼块，避免前一块的尾换行和下一块叠成三四个空行。
 * @param {string[]} blocks
 */
function joinBlocks(blocks) {
  return blocks
    .map((block) => String(block).replace(/^\n+/u, '').replace(/\n+$/u, ''))
    .filter((block) => block !== '')
    .join('\n\n')
}

/** @param {Array<{ file: string, heading: string }>} moved */
function buildIndex(moved) {
  const lines = [
    '## 详细参考（按需读取）',
    '',
    '以下内容已拆到 `references/`，需要时再读，避免每次加载都占上下文：',
    '',
  ]
  for (const item of moved) {
    lines.push(`- \`references/${item.file}\` — 原「${item.heading}」章节`)
  }
  return lines.join('\n')
}

/**
 * 生成优化计划。不写盘。
 * @param {string} text 原始 SKILL.md 内容
 * @param {{ form?: 'dir' | 'flat', targetBytes?: number, filePrefix?: string }} [options]
 */
export function planOptimize(text, options = {}) {
  const form = options.form === 'flat' ? 'flat' : 'dir'
  const targetBytes = typeof options.targetBytes === 'number' && Number.isInteger(options.targetBytes) && options.targetBytes > 0
    ? options.targetBytes
    : BODY_WARN_BYTES
  const filePrefix = typeof options.filePrefix === 'string' && /^[a-z0-9-]+$/u.test(options.filePrefix)
    ? options.filePrefix
    : 'details'
  const doc = splitDocument(text)
  if (doc === null) {
    return {
      changed: false,
      reason: 'frontmatter 不完整，自动优化不动它',
      beforeBytes: bodyBytes(String(text ?? '')),
      afterBytes: bodyBytes(String(text ?? '')),
      targetBytes,
      moved: [],
      kept: [],
      files: [],
      nextText: '',
      bomRemoved: false,
    }
  }

  const beforeBytes = bodyBytes(doc.body)
  const base = {
    beforeBytes,
    afterBytes: beforeBytes,
    targetBytes,
    moved: [],
    kept: [],
    files: [],
    nextText: '',
    bomRemoved: doc.bom,
  }

  if (beforeBytes <= targetBytes) {
    if (!doc.bom) {
      return { ...base, changed: false, reason: `正文 ${beforeBytes} 字节，未超过 ${targetBytes}，无需拆分` }
    }
    return {
      ...base,
      changed: true,
      reason: '只去掉 UTF-8 BOM，正文未动',
      afterBytes: beforeBytes,
      nextText: doc.frontmatter + doc.body,
    }
  }

  if (form === 'flat') {
    return {
      ...base,
      changed: false,
      reason: '扁平 .md 技能不能拆 references（同根下会多出一个不是技能的目录），请先转成目录包再优化',
    }
  }

  const { preamble, sections } = splitSections(doc.body)
  if (sections.length === 0) {
    return { ...base, changed: false, reason: '正文超限，但没有 H2 章节可拆；请手工精简' }
  }

  // 第一个 H2 通常是主流程入口，永远留在 SKILL.md；命中 KEEP_RE 的章节也不搬。
  const candidates = sections
    .map((section, index) => ({ section, index, reference: REFERENCE_RE.test(section.heading) }))
    .filter((item) => item.index > 0 && !KEEP_RE.test(item.section.heading))
    .sort((left, right) => {
      if (left.reference !== right.reference) return left.reference ? -1 : 1
      return right.section.bytes - left.section.bytes || left.index - right.index
    })

  if (candidates.length === 0) {
    return {
      ...base,
      changed: false,
      reason: '超长部分都在核心章节（第一个 H2 或命中“快速开始/流程/用法”等关键词），自动拆分不安全；请手工精简',
    }
  }

  const movedIndexes = new Set()
  let nextText = ''
  let afterBytes = beforeBytes
  for (const candidate of candidates) {
    movedIndexes.add(candidate.index)
    const moved = sections
      .map((section, index) => ({ ...section, index }))
      .filter((section) => movedIndexes.has(section.index))
      .sort((left, right) => left.index - right.index)
      .map((section, order) => ({
        heading: section.heading,
        file: `${filePrefix}-${String(order + 1).padStart(2, '0')}.md`,
        bytes: section.bytes,
        text: section.text,
      }))
    const kept = sections.filter((section, index) => !movedIndexes.has(index))
    const body = joinBlocks([preamble, ...kept.map((section) => section.text), buildIndex(moved)])
    nextText = `${doc.frontmatter}\n${body}`
    afterBytes = bodyBytes(`\n${body}`)
    if (afterBytes <= targetBytes) {
      return {
        ...base,
        changed: true,
        reason: `正文 ${beforeBytes} → ${afterBytes} 字节，拆出 ${moved.length} 个章节`,
        afterBytes,
        nextText,
        moved: moved.map(({ text: _text, ...item }) => item),
        kept: kept.map((section) => section.heading),
        files: moved.map((item) => ({
          path: `references/${item.file}`,
          text: item.text,
        })),
      }
    }
  }

  return {
    ...base,
    changed: false,
    reason: `拆出所有可搬章节后仍有 ${afterBytes} 字节，超过 ${targetBytes}；剩余内容属于核心章节，请手工精简`,
  }
}
