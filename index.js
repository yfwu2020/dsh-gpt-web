/**
 * @yfwu2020/dsh-gpt-web —— 宿主半。
 *
 * 这个插件的主体在客户端：右侧栏注册「ChatGPT 网页版」标签页，用桌面壳批准的
 * Electron <webview> 内嵌 chatgpt.com；网页的载入、登录态、Cookie 全在桌面壳的沙箱
 * guest 里，宿主不碰。
 *
 * 所以宿主半什么都不做 —— 没有路由、没有服务、没有状态。之所以仍然需要一个宿主半：
 * bundle patch 的 insert 行指向包名，loader 会解析到 package main 并调用 apply()；
 * 少了它，这条 entry 会激活失败（控制台报 inactive），客户端的标签页也就没有归属。
 *
 * 留一个 `name` 导出，插件市场/诊断页能拿它当条目标识。
 */
export const name = '@yfwu2020/dsh-gpt-web'

/** 没有宿主侧依赖：客户端半自带全部能力（见 src/client/index.js）。 */
export const inject = []

export function apply(ctx) {
  ctx.logger?.info?.('[dsh-gpt-web] 客户端标签页插件已装配（宿主半无操作）')
}
