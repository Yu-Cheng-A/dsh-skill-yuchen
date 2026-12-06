/**
 * 浏览器半侧用到的宿主全局。
 *
 * `window.__ModuleLoader__` 由 DSH 的客户端模块系统在页面 head 里注入（先是一层
 * queue facade，再由它创建真正的 module system）。插件 bundle 只做一件事：
 * 调 `load({ id, factory })` 注册一个 factory。
 */
interface Window {
  __ModuleLoader__: {
    load(entry: { id: string; factory: (require: (id: string) => any) => unknown }): void
  }
}
