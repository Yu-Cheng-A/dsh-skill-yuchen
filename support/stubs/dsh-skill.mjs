// 测试替身：真实实现依据 frontmatter 的 invocation 策略判断，这里按同一语义简化。
export const isModelInvocable = (skill) => skill?.invocation?.model !== 'off'