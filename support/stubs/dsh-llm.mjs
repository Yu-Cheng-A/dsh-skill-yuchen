// 测试替身：只实现本插件用到的两个成员（createUserMessage / BlockAssembler）。
export function createUserMessage({ content, source }) {
  return { role: 'user', content, source }
}

export class BlockAssembler {
  constructor() {
    this.parts = []
    this.finish = { kind: 'stop' }
  }

  push(chunk) {
    if (chunk?.type === 'text-delta') this.parts.push(chunk.delta ?? chunk.text ?? '')
    else if (chunk?.type === 'finish') this.finish = chunk.reason ?? { kind: 'stop' }
  }

  blocks() {
    return this.parts.length === 0 ? [] : [{ type: 'text', text: this.parts.join('') }]
  }
}
