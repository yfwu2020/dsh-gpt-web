/**
 * 离线冒烟测试：在 Node 里跑 lib/client.js 的 ModuleLoader 工厂 + apply()，
 * 用假 ctx / 假 window 校验注册行为，不依赖 DSH 页面。
 *   node tests/smoke.mjs
 */
import fs from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = fs.readFileSync(join(ROOT, 'lib/client.js'), 'utf8')

let factory
const styleTags = []

const windowStub = {
  __ModuleLoader__: {
    load(definition) {
      if (typeof definition.factory !== 'function') throw new Error('factory missing')
      factory = definition.factory
    },
  },
  dshDesktop: { protocolVersion: 1, browser: { acquire: async () => ({ lease: 'l', partition: 'p' }), release: async () => {} } },
  localStorage: {
    store: new Map(),
    getItem(k) { return this.store.has(k) ? this.store.get(k) : null },
    setItem(k, v) { this.store.set(k, String(v)) },
    removeItem(k) { this.store.delete(k) },
  },
  navigator: { language: 'zh-CN', userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 DeepSeek Harness/0.2.2 Electron/40.0.0 Safari/537.36' },
  setTimeout: (fn) => setTimeout(fn, 0),
  clearTimeout,
  URL,
  console,
  open: () => { windowStub.openedExternally = (windowStub.openedExternally || 0) + 1 },
  // 面板要在 window 上挂 dragover/drop 接管跨 guest 的图片拖拽
  listeners: [],
  addEventListener(type, fn, capture) { windowStub.listeners.push({ type, fn, capture }) },
  removeEventListener(type, fn) { windowStub.listeners = windowStub.listeners.filter((item) => !(item.type === type && item.fn === fn)) },
}

/** 合成拖拽事件对象（只需要 dataTransfer.types/dataTransfer.files）。 */
function dragEvent(types, files = []) {
  return { dataTransfer: { types, files, dropEffect: 'none' } }
}

/** 建出来的 webview / 其它元素都记在这里，异步断言用。 */
const createdViews = []
/** 「输入框」桩：insertIntoComposer 会查询它、focus、execCommand 写进去。 */
const composerStub = {
  textContent: '',
  focused: false,
  dropped: [],
  focus() { this.focused = true },
  dispatchEvent(event) { this.dropped.push(event); return true },
}

function createElementStub(tagName) {
  const element = {
    tagName: String(tagName || '').toUpperCase(),
    className: '',
    dataset: {},
    style: {},
    attrs: {},
    listeners: {},
    loaded: null,
    url: 'about:blank#' + 'l',
    setAttribute(name, value) { this.attrs[name] = String(value) },
    getAttribute(name) { return this.attrs[name] === undefined ? null : this.attrs[name] },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn) },
    removeEventListener(type, fn) {
      const list = this.listeners[type] || []
      const index = list.indexOf(fn)
      if (index >= 0) list.splice(index, 1)
    },
    remove() { this.removed = true },
    appendChild() {},
    loadURL(url) { this.loaded = url; return Promise.resolve() },
    reload() { this.reloaded = true },
    getURL() { return this.url },
    /** guest 里的 executeJavaScript：记下最后一次脚本，异步校验用。 */
    executeJavaScript(script, _gesture) {
      this.lastExecute = script
      return Promise.resolve('')
    },
    /** 触发一次 guest 事件（模拟 dom-ready / did-navigate…）。 */
    emit(type, payload) {
      for (const fn of (this.listeners[type] || []).slice()) fn(payload || {}, 0, '')
    },
  }
  createdViews.push(element)
  return element
}

const documentStub = {
  documentElement: { getAttribute: (name) => (name === 'lang' ? 'zh' : null) },
  head: { appendChild: (tag) => styleTags.push(tag) },
  body: { appendChild() {}, removeChild() {} },
  querySelector: (selector) => (selector === '[data-composer-input]' ? composerStub : null),
  createElement: (tagName) => createElementStub(tagName),
  createTextNode: () => ({}),
  /** insertIntoComposer 用它把文本写进「输入框」。 */
  execCommand(command, _ui, value) {
    if (command === 'insertText') {
      composerStub.textContent = String(composerStub.textContent || '') + String(value || '')
      return true
    }
    return false
  },
}

/** DataTransfer / DragEvent 桩：DSH 靠 dataTransfer.files 收外部文件。 */
class DataTransferStub {
  constructor() { this.files = []; this.items = { add: (file) => { this.files.push(file) } }; this.types = [] }
}
class DragEventStub {
  constructor(type, init) {
    this.type = type
    this.bubbles = init && init.bubbles === true
    this.cancelable = init && init.cancelable === true
    this.dataTransfer = init ? init.dataTransfer : null
    this.defaultPrevented = false
  }
  preventDefault() { this.defaultPrevented = true }
  stopPropagation() {}
}

const sandbox = {
  window: windowStub,
  document: documentStub,
  navigator: windowStub.navigator,
  localStorage: windowStub.localStorage,
  setTimeout: windowStub.setTimeout,
  clearTimeout,
  console,
  URL,
  queueMicrotask,
  atob,
  File,
  Blob,
  DataTransfer: DataTransferStub,
  DragEvent: DragEventStub,
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(source, sandbox, { filename: 'lib/client.js' })

if (typeof factory !== 'function') throw new Error('factory 未注册')

const registered = []
const registeredSlots = []
const registeredTabTypes = []
const registeredShortcuts = []
const effects = []

const ctx = {
  effect(fn, label) {
    const dispose = fn()
    effects.push({ label, dispose })
    return dispose
  },
  get() { return undefined },
  inject(services, fn) {
    return fn({
      get(name) {
        if (name === 'sidebarRightTabs') {
          return { register: (definition) => { registeredTabTypes.push(definition); return () => {} } }
        }
        if (name === 'shortcuts') {
          return { register: (definition) => { registeredShortcuts.push(definition); return () => {} } }
        }
        return undefined
      },
    })
  },
  slots: {
    inject(name, fn) {
      return fn()
    },
    register(options, component) {
      registeredSlots.push({ options, component })
      return () => {}
    },
  },
  locale: {
    register(ns, copy) { registered.push({ ns, copy }) },
    bind() { return (key) => key },
  },
  logger: { info() {} },
}

/** 待执行 effect：真实 React 在提交后跑 effect，这里也必须延迟到组件返回之后。 */
const pendingEffects = []

const react = {
  createElement: (...args) => {
    const props = args[1]
    // 模拟提交阶段挂 ref：带 ref 的节点给一个可 appendChild 的容器。
    if (props && props.ref && typeof props.ref === 'object') props.ref.current = documentStub.createElement('div')
    return { type: args[0], props, children: args.slice(2) }
  },
  useRef: (initial) => ({ current: initial }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: (fn) => { pendingEffects.push(fn); return () => {} },
}

const exportsObject = factory((id) => {
  if (id === 'react') return react
  throw new Error('unexpected require: ' + id)
})

exportsObject.apply(ctx)

const problems = []
let assertions = 0
function check(label, condition) {
  assertions += 1
  if (!condition) problems.push(label)
}

// ① 硬依赖声明
check('inject 必须声明 slots/locale', Array.isArray(exportsObject.inject) && exportsObject.inject.includes('slots') && exportsObject.inject.includes('locale'))

// ② 标签页类型
check('标签页类型未注册', registeredTabTypes.length === 1)
const tabType = registeredTabTypes[0] || {}
check('标签页 kind 不对', tabType.kind === 'gpt-web')
check('标签页 id 不对', tabType.id === '@yfwu2020/dsh-gpt-web')
check('标签页必须 keepMounted', tabType.keepMounted === true)
check('引导位必须一条', Array.isArray(tabType.guide) && tabType.guide.length === 1 && tabType.guide[0].order === 37)
check('引导位必须有图标', typeof tabType.guide[0].icon === 'function')

// ③ 槽位
const bodySlot = registeredSlots.find((entry) => entry.options.name === 'sidebar.right.pane.tab')
check('标签页内容未注册到 sidebar.right.pane.tab', bodySlot !== undefined)
check('标签页内容 key 必须等于 TAB_ID', bodySlot && bodySlot.options.key === '@yfwu2020/dsh-gpt-web')
const headerSlot = registeredSlots.find((entry) => entry.options.name === 'conversation.session.header.utilities')
check('会话头部入口未注册', headerSlot !== undefined)
// 8.6 是唯一值，紧贴 dsh-deepseek-web 的 8.4（8 被 pixel-room 占、9 被 think-flow 占）
check('会话头部入口 order 必须是 8.6（贴着 deepseek 的 8.4）', headerSlot && headerSlot.options.order === 8.6)

// ④ 文案
check('locale 未注册中英两套', registered.length === 1 && registered[0].copy.zh && registered[0].copy.en)
check('文案命名空间不对', registered[0].ns === 'dsh-gpt-web')

// ⑤ 样式
check('样式未注入', styleTags.length === 1)
const cssText = styleTags[0].textContent
check('样式类名前缀必须是 gptw-', cssText.includes('.gptw-root') && !cssText.includes('.dsw-root'))
check('样式必须用主题 token', cssText.includes('var(--dsw-alias-label-primary)'))

// ⑥ 图标：OpenAI 官方标志铺满画布（无地址栏、无装饰）
const mark = exportsObject.__internals.GPTMark(16)
check('图标必须是 svg', mark.type === 'svg')
check('图标必须有 viewBox', mark.props.viewBox === '0 0 64 64')
check('图标只有官方标志一层（g > path），不带地址栏', mark.children.length === 1)

const logoGroup = mark.children[0]
check('官方标志必须在 <g> 里等比缩放', logoGroup.type === 'g' && typeof logoGroup.props.transform === 'string')
const logoPath = logoGroup.children[0]
check('官方标志必须用 OpenAI 原始路径', logoPath.props.d === exportsObject.__internals.OPENAI_LOGO_PATH)
check('官方标志路径必须是官方形状（M22.2819…）', exportsObject.__internals.OPENAI_LOGO_PATH.startsWith('M22.2819 9.8211'))
check('官方标志必须用 currentColor 跟随主题', logoPath.props.fill === 'currentColor')
// 密度：0.9 × 64 / 24 = 2.4 —— 铺满画布，不是缩在中间的小图（也防止以后再被「加地址栏」挤小）
const scaleMatch = /scale\(([\d.]+)\)/.exec(logoGroup.props.transform)
check('官方标志必须铺满画布（scale≈2.4）', scaleMatch !== null && Math.abs(Number(scaleMatch[1]) - 2.4) < 0.01)
check('官方标志居中（四边各留 3.2）', logoGroup.props.transform.startsWith('translate(3.20 3.20)'))

// ⑦ 状态判定
const signInFromUrl = exportsObject.__internals.signInFromUrl
check('chatgpt.com 首页应为 ready', signInFromUrl('https://chatgpt.com/') === 'ready')
check('chatgpt.com/auth/login 应为 signin', signInFromUrl('https://chatgpt.com/auth/login') === 'signin')
check('auth.openai.com 应为 signin', signInFromUrl('https://auth.openai.com/u/login') === 'signin')
check('坏 URL 必须兜成 ready', signInFromUrl('not a url') === 'ready')

// ⑧ 链接白名单：登录站点不拦，外部站点放行
const isInPlaceHost = exportsObject.__internals.isInPlaceHost
const isAuthHost = exportsObject.__internals.isAuthHost
check('auth.openai.com 必须原地跳', isInPlaceHost('auth.openai.com') === true)
check('accounts.google.com 必须原地跳', isInPlaceHost('accounts.google.com') === true)
check('chatgpt.com 站内必须原地跳', isInPlaceHost('chatgpt.com') === true)
check('chatgpt.com 子域必须原地跳', isInPlaceHost('cdn.chatgpt.com') === true)
check('openai.com 文档外链不能被吞', isInPlaceHost('openai.com') === false)
check('example.com 不能被白名单吞掉', isInPlaceHost('example.com') === false)
check('openai.com 不是身份站点', isAuthHost('openai.com') === false)
check('auth0.openai.com 是身份站点', isAuthHost('auth0.openai.com') === true)
check('challenges.cloudflare.com 是身份站点', isAuthHost('challenges.cloudflare.com') === true)
check('chatgpt.com 不是身份站点（弹窗按普通链接开侧栏）', isAuthHost('chatgpt.com') === false)

// ⑨ 只放行 http(s)
const externalLink = exportsObject.__internals.externalLink
check('javascript: 必须丢弃', externalLink('javascript:alert(1)') === null)
check('file: 必须丢弃', externalLink('file:///etc/passwd') === null)
check('带账号密码的 URL 必须丢弃', externalLink('https://a:b@example.com/') === null)
check('普通外链必须放行', externalLink('https://example.com/x') === 'https://example.com/x')

// ⑩ 链接桥脚本
const bridge = exportsObject.__internals.linkBridgeScript()
check('链接桥必须带上 channel', typeof bridge === 'string' && bridge.includes('dsh-gpt-web:open-link:'))
check('链接桥必须带登录白名单', bridge.includes('auth.openai.com'))
check('链接桥必须拦默认行为', bridge.includes('preventDefault'))

// ⑪ guest 取字脚本
const guest = exportsObject.__internals.guestTextScript()
check('取字脚本必须有选区分支', guest.includes('getSelection'))
check('取字脚本必须认 assistant 消息', guest.includes('data-message-author-role'))
check('取字脚本必须返回 JSON', guest.includes('JSON.stringify'))

const parseGuestText = exportsObject.__internals.parseGuestText
check('parseGuestText 认 JSON 字符串', parseGuestText('{"ok":true,"text":"hi"}').text === 'hi')
check('parseGuestText 认对象', parseGuestText({ ok: true, text: 'x' }).text === 'x')
check('parseGuestText 对垃圾返回 null', parseGuestText('not json') === null)
check('parseGuestText 对 null 返回 null', parseGuestText(null) === null)

// ⑫ 输入框填入：没有输入框时必须老实报失败（先模拟「没有输入框」）
const originalQuerySelector = documentStub.querySelector
documentStub.querySelector = () => null
check('没有 [data-composer-input] 时必须返回 false', exportsObject.__internals.insertIntoComposer('hi') === false)
documentStub.querySelector = originalQuerySelector
check('空文本必须返回 false', exportsObject.__internals.insertIntoComposer('') === false)

// ⑬ 自动打开默认关：没有开 timer，就不该有 openTab 的副作用
check('effect 数量应覆盖 locale/css/tab/body/header/auto-open', effects.length >= 5)
const autoOpenEffect = effects.find((entry) => entry.label === 'dsh-gpt-web: auto open')
check('自动打开 effect 必须存在', autoOpenEffect !== undefined)

// ⑭ 面板组件能渲染（不抛）
const Page = bodySlot && bodySlot.component
check('面板组件必须是函数', typeof Page === 'function')
if (typeof Page === 'function') {
  const tree = Page({ sessionId: 's1' })
  check('面板根节点类名不对', tree && tree.props && tree.props.className === 'gptw-root')
}

// ⑭.5 独立浮窗：无会话也能开（右侧栏是会话座位，浮窗挂在 root 作用域的 shell.overlay）
const floatSlot = registeredSlots.find((entry) => entry.options.name === 'shell.overlay')
check('浮窗必须注册到 shell.overlay', floatSlot !== undefined)
check('浮窗槽位 id 不对', floatSlot && floatSlot.options.id === 'dsh-gpt-web:float')
check('浮窗组件必须是函数', floatSlot && typeof floatSlot.component === 'function')

// 面板不再注册任何全局快捷键（不加进「设置 → 快捷键」）
check('不该注册全局快捷键', registeredShortcuts.length === 0)
check('默认不渲染浮窗', floatSlot.component() === null)
exportsObject.__internals.setFloatOpen(true)
check('打开后浮窗必须处于打开态', exportsObject.__internals.floatStore.open === true)
const floatTree = floatSlot.component()
check('打开后必须渲染浮窗根节点', floatTree && floatTree.props && floatTree.props.className === 'gptw-float')
check('浮窗必须是 dialog 语义', floatTree && floatTree.props.role === 'dialog')
// 单栏：浮窗直接承载面板（不再有第二条标题栏），并带右下角缩放把手
const Panel = exportsObject.__internals.ChatGPTPage
check('浮窗必须直接承载面板', floatTree.children[0] && floatTree.children[0].type === Panel)
check('浮窗必须把浮窗态传给面板', floatTree.children[0].props.variant === 'float' && floatTree.children[0].props.fullscreen === false)
// 八个抓手：四条边 + 四个角，都可拖
// grips 以数组形式作为子节点传入，先摊平再看
const floatChildren = floatTree.children.flat()
const grips = floatChildren.filter((child) => child && child.props && /gptw-grip/.test(String(child.props.className)))
check('浮窗必须有八个缩放抓手（四边 + 四角）', grips.length === 8)
check('八个抓手必须覆盖 n/s/w/e/nw/ne/sw/se',
  ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'].every((dir) => grips.some((grip) => grip.props.className === 'gptw-grip is-' + dir)))
check('每个抓手都必须能开始缩放', grips.every((grip) => typeof grip.props.onPointerDown === 'function' && typeof grip.props.onPointerMove === 'function'))

const fakeDrag = { onPointerDown() {}, onPointerMove() {}, onPointerUp() {} }
const compactPanel = Panel({ variant: 'float', fullscreen: false, drag: fakeDrag, onClose() {}, onToggleFullscreen() {} })
const floatBar = compactPanel.children[0]
check('面板只有一条标题栏', compactPanel.children.filter((child) => child && child.props && /gptw-bar/.test(String(child.props.className))).length === 1)
check('浮窗标题栏必须是紧凑可拖动档',
  floatBar.props.className === 'gptw-bar is-compact is-drag'
  && typeof floatBar.props.onPointerDown === 'function'
  && typeof floatBar.props.onPointerMove === 'function')
check('浮窗标题栏必须有全屏按钮', floatBar.children.some((child) => child && child.props && child.props.title === '全屏'))
check('浮窗标题栏必须有关闭按钮', floatBar.children.some((child) => child && child.props && child.props.title === '关闭'))
check('浮窗标题栏必须用图标按钮（不再是文字按钮）',
  floatBar.children.filter((child) => child && child.props && child.props.className === 'gptw-icon').length === 0
  && floatBar.children.filter((child) => child && typeof child.type === 'function' && child.props && child.props.path).length >= 2)
const fullBar = Panel({ variant: 'float', fullscreen: true, drag: fakeDrag, onClose() {}, onToggleFullscreen() {} }).children[0]
check('全屏态按钮必须变成还原', fullBar.children.some((child) => child && child.props && child.props.title === '还原'))
exportsObject.__internals.setFloatOpen(false)
check('再收一次必须关闭', exportsObject.__internals.floatStore.open === false)
check('侧栏实例仍是文字按钮（非紧凑档）', Panel({ sessionId: 's1' }).children[0].props.className === 'gptw-bar')

// ⑭.6 左栏导航行 + 主区面板：与会话无关的入口（和「插件市场」同一机制）
const navRow = registeredSlots.find((entry) => entry.options.name === 'sidebar.panellist')
check('左栏导航行必须注册到 sidebar.panellist', navRow !== undefined)
check('导航行 id 必须等于面板 id', navRow && navRow.options.id === exportsObject.__internals.PANEL_ID)
check('导航行必须有 label', navRow && typeof navRow.options.label === 'function')
if (navRow && typeof navRow.component === 'function') {
  const glyph = navRow.component({ size: 18 })
  check('导航行必须画品牌标志', glyph && glyph.type === 'svg' && glyph.props.width === 18)
}
const mainPanel = registeredSlots.find((entry) => entry.options.name === 'main')
check('必须注册同名的主区面板', mainPanel !== undefined)
check('主区面板 key 必须等于面板 id', mainPanel && mainPanel.options.key === exportsObject.__internals.PANEL_ID)
if (mainPanel && typeof mainPanel.component === 'function') {
  const tree = mainPanel.component()
  check('主区面板必须挂面板本体', tree && tree.props.className === 'gptw-main' && tree.children[0].type === exportsObject.__internals.ChatGPTPage)
  check('主区面板必须带「回到会话」', 
    exportsObject.__internals.ChatGPTPage({ variant: 'main', onClose() {} }).children[0].children
      .some((child) => child && child.props && child.props.title === '回到会话'))
}

// ⑭.7 浮窗几何：拖动只挪位置，八向缩放各改各的边
const geom = exportsObject.__internals
const VIEW = { width: 1200, height: 900 }
const BASE = { x: 100, y: 100, w: 460, h: 600 }
const same = (rect, x, y, w, h) => rect.x === x && rect.y === y && rect.w === w && rect.h === h

check('拖动只挪位置', same(geom.rectAfterDrag(BASE, 40, 30, VIEW), 140, 130, 460, 600))
check('拖动不能跑出左上边界', same(geom.rectAfterDrag(BASE, -500, -500, VIEW), 8, 8, 460, 600))
check('拖动不能跑出右下边界', same(geom.rectAfterDrag(BASE, 5000, 5000, VIEW), VIEW.width - 460 - 8, VIEW.height - 600 - 8, 460, 600))

check('拖右边缘只改宽', same(geom.rectAfterResize(BASE, 'e', 40, 0, VIEW), 100, 100, 500, 600))
check('拖左边缘改 x 和宽', same(geom.rectAfterResize(BASE, 'w', 50, 0, VIEW), 150, 100, 410, 600))
check('拖下边缘只改高', same(geom.rectAfterResize(BASE, 's', 0, 30, VIEW), 100, 100, 460, 630))
check('拖上边缘改 y 和高', same(geom.rectAfterResize(BASE, 'n', 0, 30, VIEW), 100, 130, 460, 570))
check('拖右下角同时改宽高', same(geom.rectAfterResize(BASE, 'se', 40, 30, VIEW), 100, 100, 500, 630))
check('拖左上角同时改位置与宽高', same(geom.rectAfterResize(BASE, 'nw', 20, 10, VIEW), 120, 110, 440, 590))
check('拖右上角', same(geom.rectAfterResize(BASE, 'ne', 20, 10, VIEW), 100, 110, 480, 590))
check('拖左下角', same(geom.rectAfterResize(BASE, 'sw', 20, -30, VIEW), 120, 100, 440, 570))

check('宽度不能小于最小值', geom.rectAfterResize(BASE, 'e', -400, 0, VIEW).w === geom.FLOAT_MIN.width)
check('高度不能小于最小值', geom.rectAfterResize(BASE, 's', 0, -900, VIEW).h === geom.FLOAT_MIN.height)
check('最小宽度约束在左边缘方向同样成立',
  geom.rectAfterResize(BASE, 'w', 400, 0, VIEW).w === geom.FLOAT_MIN.width)
check('缩放不能超出视口右边', same(geom.rectAfterResize({ x: 800, y: 100, w: 400, h: 600 }, 'e', 300, 0, VIEW), 800, 100, VIEW.width - 8 - 800, 600))
check('缩放不能超出视口底边', same(geom.rectAfterResize({ x: 100, y: 100, w: 460, h: 300 }, 's', 0, 900, VIEW), 100, 100, 460, VIEW.height - 8 - 100))

// ⑮ 图片桥：guest 抓字节 → 宿主还原 File → 合成 drop 交给 DSH
const internals = exportsObject.__internals

// 1x1 透明 PNG
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const pngDataUrl = 'data:image/png;base64,' + PNG_1PX

const file = internals.dataUrlToFile({ dataUrl: pngDataUrl, type: 'image/png', name: 'chatgpt-test.png' })
check('dataURL 必须能还原成 File', file !== null && typeof file.size === 'number' && file.size > 0)
check('File 必须带图片 MIME', file !== null && file.type === 'image/png')
check('File 必须用给的名字', file !== null && file.name === 'chatgpt-test.png')
check('非图片 dataURL 必须拒绝', internals.dataUrlToFile({ dataUrl: 'data:text/html;base64,PGI+SGk8L2I+' }) === null)
check('非 base64 dataURL 必须拒绝', internals.dataUrlToFile({ dataUrl: 'data:image/png,raw' }) === null)
check('http 地址必须拒绝（不是图片字节）', internals.dataUrlToFile({ dataUrl: 'https://example.com/a.png' }) === null)
check('空 payload 必须拒绝', internals.dataUrlToFile(null) === null)
check('坏 base64 必须拒绝', internals.dataUrlToFile({ dataUrl: 'data:image/png;base64,@@@@' }) === null)

// 文件名 / 后缀
check('jpeg 后缀', internals.imageExt('image/jpeg') === 'jpg' && internals.imageExt('IMAGE/JPEG') === 'jpg')
check('未知后缀兜 png', internals.imageExt('application/octet-stream') === 'png')
const named = internals.imageFileName('image/webp', new Date(2026, 11, 5, 10, 50, 7).getTime())
check('文件名必须是 chatgpt-年月日-时分秒.后缀', named === 'chatgpt-20261205-105007.webp')

// 拖拽判定：只接管「没有真文件、但看着像图」的拖拽
check('没有就绪图时不接管', internals.looksLikeImageDrag(dragEvent(['text/html']), false) === false)
check('带真文件时交给 DSH 自己', internals.looksLikeImageDrag(dragEvent(['Files', 'text/html'], [{ size: 1 }]), true) === false)
check('没带文件的 html 拖拽要接管', internals.looksLikeImageDrag(dragEvent(['text/html']), true) === true)
check('没带文件的 uri-list 拖拽要接管', internals.looksLikeImageDrag(dragEvent(['text/uri-list']), true) === true)
check('纯文本拖拽不接管', internals.looksLikeImageDrag(dragEvent(['text/plain']), true) === false)
check('没有 dataTransfer 不接管', internals.looksLikeImageDrag({}, true) === false)

// guest 脚本：抓字节的三个关键动作 + 两个通道
const guestImage = internals.imageBridgeScript()
check('guest 脚本必须带就绪通道', guestImage.includes(internals.IMAGE_READY_CHANNEL))
check('guest 脚本必须带拖拽通道', guestImage.includes(internals.IMAGE_DRAG_CHANNEL))
check('guest 脚本必须在 pointerdown 预抓', guestImage.includes('pointerdown'))
check('guest 脚本必须拦 dragstart', guestImage.includes('dragstart'))
check('guest 脚本必须 fetch blob', guestImage.includes('fetch(src)'))
check('guest 脚本必须转 dataURL', guestImage.includes('readAsDataURL'))
check('guest 脚本必须只认图片 MIME', guestImage.includes('indexOf("image/")'))
check('guest 脚本必须能在拖拽时重新播报（同一张图拖第二次也要能唤醒宿主）',
  guestImage.includes('function announce()') && guestImage.includes('announce();'))
check('guest 脚本必须认包裹层里的唯一一张图', guestImage.includes('images.length === 1'))

// 拉取脚本
const pull = internals.pullImageScript()
check('拉取脚本必须读 __dshGptImage', pull.includes('__dshGptImage'))
check('拉取脚本必须返回 dataUrl', pull.includes('dataUrl'))

// 合成 drop：按真实顺序 dragenter → dragover → drop，都落在输入框上且带 File
composerStub.dropped.length = 0
const dropped = internals.dropFileOnChat(file)
check('合成 drop 必须成功', dropped === true)
check('必须补全 dragenter/dragover/drop 顺序',
  composerStub.dropped.length === 3
  && composerStub.dropped[0].type === 'dragenter'
  && composerStub.dropped[1].type === 'dragover'
  && composerStub.dropped[2].type === 'drop')
check('每个事件都必须带上 File', composerStub.dropped.every((event) => event.dataTransfer.files.length === 1))
check('drop 必须冒泡（DSH 在祖先上收）', composerStub.dropped.every((event) => event.bubbles === true))
check('drop 必须可取消', composerStub.dropped.every((event) => event.cancelable === true))
check('没有文件时不合成 drop', internals.dropFileOnChat(null) === false)


// ───────────── 异步部分：webview 租约契约 + 带入 DSH 成功路径 ─────────────

const asyncProblems = []
function checkAsync(label, condition) {
  assertions += 1
  if (!condition) asyncProblems.push(label)
}

// React 在提交后才跑 effect：先把面板挂载期间攒下的 effect 跑一遍（此时 stageRef 已挂好）。
for (const fn of pendingEffects.splice(0)) fn()

// 面板必须在 window 上接管跨 guest 的图片拖拽（capture 阶段，抢在 DSH 自己的处理器之前）
const dragTypes = windowStub.listeners.filter((item) => item.type === 'dragenter' || item.type === 'dragover' || item.type === 'drop')
checkAsync('面板必须在 window 上接管 dragenter/dragover/drop（整块会话区）', dragTypes.length >= 3)
checkAsync('接管必须用 capture（先于 DSH）', dragTypes.every((item) => item.capture === true))
// acquire 是 promise：让微任务跑完，webview 才会被建出来。
await new Promise((resolve) => setTimeout(resolve, 0))

const view = createdViews.find((element) => element.tagName === 'WEBVIEW')
checkAsync('必须建出 webview 元素', view !== undefined)

if (view !== undefined) {
  // 主进程在 will-attach-webview 里逐项校验这三项：任何一项对不上直接拒绝挂载。
  checkAsync('webview name 必须是租约', view.getAttribute('name') === 'l')
  checkAsync('webview partition 必须是主进程给的那个', view.getAttribute('partition') === 'p')
  checkAsync('webview src 必须是 about:blank#lease', view.getAttribute('src') === 'about:blank#l')
  checkAsync('webview 必须 allowpopups（弹窗请求走 onOpenRequested）', view.getAttribute('allowpopups') === '')
  const ua = view.getAttribute('useragent') || ''
  checkAsync('UA 必须摘掉 Electron token', !/Electron\//.test(ua))
  checkAsync('UA 必须摘掉 DSH token', !/DeepSeek Harness\//.test(ua))
  checkAsync('UA 必须保留真实 Chromium 版本', /Chrome|Safari/.test(ua) || ua === '')

  // 第一份文档 dom-ready → 装载 chatgpt.com
  const domReady = (view.listeners['dom-ready'] || [])
  checkAsync('webview 必须监听 dom-ready', domReady.length === 1)
  if (domReady.length === 1) {
    domReady[0]({}, 0, '')
    checkAsync('dom-ready 后必须 loadURL chatgpt.com', view.loaded === 'https://chatgpt.com/')
    checkAsync('首份文档必须注入链接桥脚本', view.lastExecute !== undefined)
  }
}

// 带入 DSH 成功路径：有输入框时应该真的写进去，并返回 true
composerStub.textContent = ''
const inserted = exportsObject.__internals.insertIntoComposer('hello from chatgpt')
checkAsync('有输入框时必须填进去', inserted === true)
checkAsync('填入内容必须落到输入框', composerStub.textContent.includes('hello from chatgpt'))
checkAsync('填入前必须 focus 输入框', composerStub.focused === true)

// ───────────── 端到端：guest 报图 → 宿主接住 drop → 合成 drop 落到输入框 ─────────────

if (view !== undefined) {
  // guest 侧：拉到的是「已抓好的那张图」
  view.executeJavaScript = function (script) {
    if (String(script).indexOf('__dshGptImage') >= 0) {
      return Promise.resolve(JSON.stringify({ ok: true, dataUrl: pngDataUrl, type: 'image/png', name: 'chatgpt-e2e.png', bytes: 70 }))
    }
    return Promise.resolve('')
  }
  // ① guest 报「图已就绪」② 报「刚开始从图上拖拽」
  view.emit('console-message', { message: internals.IMAGE_READY_CHANNEL + JSON.stringify({ name: 'chatgpt-e2e.png', type: 'image/png', bytes: 70 }) })
  view.emit('console-message', { message: internals.IMAGE_DRAG_CHANNEL + JSON.stringify({ at: Date.now() }) })

  const dropListener = windowStub.listeners.find((item) => item.type === 'drop')
  const drag = {
    dataTransfer: { types: ['text/html'], files: [], dropEffect: 'none' },
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() { this.stopped = true },
  }
  composerStub.dropped.length = 0
  if (dropListener) dropListener.fn(drag)
  checkAsync('跨 guest 的图片拖拽必须被接管（preventDefault）', drag.defaultPrevented === true)
  checkAsync('接管后必须阻止继续冒泡', drag.stopped === true)

  await new Promise((resolve) => setTimeout(resolve, 80))
  const synthDrop = composerStub.dropped.filter((event) => event.type === 'drop')
  checkAsync('接管后必须往输入框合成一次 drop', synthDrop.length === 1)
  checkAsync('合成的大拖拽必须带 File', synthDrop.length === 1 && synthDrop[0].dataTransfer.files.length === 1)
  checkAsync('送出的 File 必须是图片', synthDrop.length === 1 && String(synthDrop[0].dataTransfer.files[0].type).indexOf('image/') === 0)
  checkAsync('合成拖拽必须补全 dragenter/dragover', composerStub.dropped.length === 3)

  // ── 回归：第一张图送出去之后，同一张图再拖一次必须仍然成功（曾经的 bug：变成一行地址）
  view.emit('console-message', { message: internals.IMAGE_READY_CHANNEL + JSON.stringify({ name: 'chatgpt-e2e.png', type: 'image/png', bytes: 70 }) })
  view.emit('console-message', { message: internals.IMAGE_DRAG_CHANNEL + JSON.stringify({ at: Date.now() }) })
  const secondDrag = {
    dataTransfer: { types: ['text/uri-list'], files: [], dropEffect: 'none' },
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() {},
  }
  composerStub.dropped.length = 0
  if (dropListener) dropListener.fn(secondDrag)
  checkAsync('第二次拖同一张图必须仍被接管（不再掉成地址文本）', secondDrag.defaultPrevented === true)
  await new Promise((resolve) => setTimeout(resolve, 80))
  checkAsync('第二次拖拽也必须真的合成 drop', composerStub.dropped.filter((event) => event.type === 'drop').length === 1)

  // ── 浮窗与侧栏互斥：同一账号只保留一份网页进程
  exportsObject.__internals.setFloatOpen(true)
  const swappedTree = Page({ sessionId: 's1' })
  checkAsync('浮窗打开时侧栏实例必须让位（不建第二份 guest）',
    swappedTree && swappedTree.children[0] && swappedTree.children[0].props.className === 'gptw-swapped')
  checkAsync('占位卡片必须能一键收回侧栏',
    swappedTree && swappedTree.children[0].children.some((child) => child && child.props && child.props.onClick))
  exportsObject.__internals.setFloatOpen(false)
  const normalTree = Page({ sessionId: 's1' })
  checkAsync('浮窗收起后侧栏恢复正常面板',
    normalTree && normalTree.children[0] && normalTree.children[0].props.className === 'gptw-bar')

  // 图已经送出去了（imageRef 清空）→ 之后的普通链接拖拽不能再被抢
  const idleDrag = {
    dataTransfer: { types: ['text/html'], files: [], dropEffect: 'none' },
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() {},
  }
  if (dropListener) dropListener.fn(idleDrag)
  checkAsync('图送出后不再接管普通拖拽', idleDrag.defaultPrevented === false)
}

const allProblems = problems.concat(asyncProblems)

if (allProblems.length > 0) {
  console.error('FAIL')
  for (const problem of allProblems) console.error('  · ' + problem)
  process.exit(1)
}

console.log('PASS · smoke（' + assertions + ' 条断言，' + (registered.length + registeredSlots.length + registeredTabTypes.length) + ' 个注册点，' + styleTags.length + ' 份样式，' + createdViews.length + ' 个元素桩）')

