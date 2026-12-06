/**
 * DSH 两个包的"够用就好"类型声明。
 *
 * 这些包在 DSH 运行时由宿主解析，本地只在测试里用 support/stubs 的替身，
 * 所以 tsc 找不到它们的类型。这里只声明本插件真正用到的表面，
 * 让 `tsc --checkJs` 能检查我们自己的代码，而不是卡在"模块不存在"上。
 *
 * 有意写得松（execute 的 args/exec 是 any）：工具入参本来就是运行时校验的 JSON，
 * 真正值得查的是我们自己函数之间的类型传递。
 */

declare module '@deepseek-ai/dsh-tools' {
  export interface RenderBlock {
    type: string
    text: string
  }

  export interface ToolConfig {
    name: string
    description: string
    parameters: Record<string, unknown>
    output?: {
      schema?: Record<string, unknown>
      render?: (args: any, value: any) => RenderBlock[]
    }
    execute: (args: any, exec: any) => Promise<any>
    presentCall?: (args: any) => unknown
    isConcurrencySafe?: boolean
    timeoutMs?: number
  }

  export function defineTool(config: ToolConfig): any
}

declare module '@deepseek-ai/dsh-skill' {
  export function isModelInvocable(skill: { invocation?: { model?: string } } | undefined): boolean
}

declare module '@deepseek-ai/dsh-llm' {
  export function createUserMessage(input: { content: any[]; source: any }): any
  export class BlockAssembler {
    finish: any
    push(chunk: any): void
    blocks(): { type: string; text: string }[]
  }
}

/**
 * 浏览器半侧（`src/client.js`）从平台模块表里 require 的 react。
 *
 * 只声明用到的那三个 API，且都写得松：`useState` 的返回值是 any，否则
 * `useState({ phase: 'loading' })` 会把状态锁成 `{ phase: string }`，
 * 后面 `setState({ phase: 'ok', body })` 反而不合法。
 */
declare module 'react' {
  export function createElement(
    type: unknown,
    props?: Record<string, unknown> | null,
    ...children: unknown[]
  ): unknown
  export function useState(initial?: unknown): [any, (next: any) => void]
  export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void
  export function useRef<T>(initial: T): { current: T }
}
