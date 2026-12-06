// 测试替身：真实的 defineTool 只是给工具定义做类型标注，运行时返回原对象。
export const defineTool = (definition) => definition