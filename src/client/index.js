/**
 * @yfwu2020/dsh-gpt-web —— 客户端半（右侧栏「ChatGPT 网页版」标签页）。
 *
 * 目标：在 DSH 里直接打开 https://chatgpt.com 并登录，登录后照常聊天，
 * 像桌面版客户端一样贴在本应用里。
 *
 * 实现走桌面壳的**唯一**合法通道：`window.dshDesktop.browser`（protocolVersion 1）。
 *   acquire(workspace) -> { lease, partition }   ← 主进程为这个 workspace 发一张 guest 租约
 *   <webview name=lease partition=partition src="about:blank#lease">
 *   dom-ready 之后 loadURL(...)                  ← 只有主进程批准的租约才允许挂载
 *   release(lease)                               ← 卸载时归还
 *
 * 为什么不用 iframe：chatgpt.com 回了 `Content-Security-Policy: frame-ancestors 'none'`，
 * iframe 一律被浏览器拒绝；只有独立的 webview guest 不受这条限制。
 *
 * 与 dsh-deepseek-web 的两处差异（都是有原因的，不是漏做）：
 *   1. 没有「一键导入会话」：DSH 只认 DeepSeek 官网的导出格式，ChatGPT 的会话没有对应
 *      的导入器。这里换成「带入 DSH」——把网页里选中的文字（没选中就取最后一条回答）
 *      直接填进 DSH 输入框，填不进去就复制到剪贴板。
 *   2. 没有登录态快照：ChatGPT 的会话是 **HttpOnly** Cookie（`__Secure-next-auth.session-token`），
 *      页面 JS 读不到、更写不回去；桌面壳给侧栏网页发的是内存分区，进程一退就没了。
 *      所以退出 DSH 后需要重新登录，界面上如实说明。
 */
window.__ModuleLoader__.load({
  id: '@yfwu2020/dsh-gpt-web',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    var React = require('react')
    var h = React.createElement

    /** 标签页类型标识：注册类型、挂 body、开标签三处必须一致。 */
    var TAB_ID = '@yfwu2020/dsh-gpt-web'
    var TAB_KIND = 'gpt-web'
    /** 网页版主页；未登录时站点自己会跳到 /auth/login。 */
    var HOME = 'https://chatgpt.com/'
    var SIGN_IN = 'https://chatgpt.com/auth/login'
    /** 登录态快照只认这个 origin（本插件目前不存快照，保留常量做 origin 判断）。 */
    var HOME_ORIGIN = 'https://chatgpt.com'
    /** guest 分区键：主进程按它在本次进程内复用同一个分区（Cookie 因此跨标签页保留）。 */
    var WORKSPACE_KEY = 'dsh-gpt-web'
    /** 右侧栏里「网页」标签页的类型：网页版里点开的链接落到这里（DSH 自带浏览器标签）。 */
    var BROWSER_TAB_KIND = 'browser'
    /** guest → 宿主的链接点击通道：guest 里 console.log 前缀，宿主侧听 console-message 收。 */
    var LINK_CHANNEL = 'dsh-gpt-web:open-link:'
    /** 图片桥：图已抓好（只报元信息，字节由宿主按需拉）。 */
    var IMAGE_READY_CHANNEL = 'dsh-gpt-web:image-ready:'
    /** 图片桥：刚刚从一张图上开始拖拽 —— 只在此时接管 drop，避免误吞普通链接拖拽。 */
    var IMAGE_DRAG_CHANNEL = 'dsh-gpt-web:image-drag:'
    /** 拖拽接管窗口：guest 报 dragstart 之后这段时间内的 drop 才算「拖了一张图」。 */
    var IMAGE_DRAG_WINDOW_MS = 12000
    /** 图已就绪的保留窗口（工具栏那颗按钮的有效期）。 */
    var IMAGE_TTL_MS = 5 * 60 * 1000
    var HINT_KEY = 'dsh-gpt-web:hint-dismissed'
    /** 自动打开开关：默认关（DeepSeek 面板已经会自动开一个，两个一起开会太重）。 */
    var AUTO_OPEN_KEY = 'dsh-gpt-web:auto-open'
    var CSS_ID = '@yfwu2020/dsh-gpt-web/panel.css'
    /**
     * 登录流程会经过的站点：这些 host 的跳转/弹窗**不能**截到侧栏，否则登录断链。
     * 只放真正的身份站点 —— `openai.com` 的文档页不在此列，那种外链照常开侧栏网页标签。
     */
    var AUTH_HOSTS = [
      'auth.openai.com',
      'auth0.openai.com',
      'accounts.google.com',
      'appleid.apple.com',
      'login.microsoftonline.com',
      'login.live.com',
      'challenges.cloudflare.com',
    ]
    /** 点击拦截必须原地放行的 host：身份站点 + 站点自身（站内路由本来就不截）。 */
    var IN_PLACE_HOSTS = AUTH_HOSTS.concat(['chatgpt.com', 'chat.openai.com'])

    // ───────────────────────────── 文案 ─────────────────────────────

    var COPY = {
      zh: {
        title: 'ChatGPT 网页版',
        desc: '内嵌 chatgpt.com，登录后直接聊',
        openTitle: '打开 ChatGPT 网页版',
        reload: '刷新',
        signIn: '登录页',
        external: '在浏览器打开',
        retry: '重试',
        booting: '正在启动内嵌浏览器…',
        loading: '正在打开 chatgpt.com…',
        signInState: '未登录 · 邮箱 + 密码登录',
        readyState: '网页版已打开',
        failed: '加载失败',
        unsupported: '需要 DSH 桌面版（Electron）才能内嵌网页',
        unsupportedHint: '当前是浏览器版 DSH：chatgpt.com 不允许被 iframe 内嵌（frame-ancestors none），请到桌面版使用本面板。',
        hintTitle: '用邮箱 + 密码登录',
        hintBody: '登录状态只在本次 DSH 运行内保留：ChatGPT 的会话是 HttpOnly Cookie，面板读不到也存不下来，重启 DSH 后需要重新登录。Google / Apple 这类弹窗登录在沙箱内嵌环境里走不通。',
        hintOk: '知道了',
        errorFallback: '网络或站点返回错误',
        sendBtn: '带入 DSH',
        sendTitle: '把网页里选中的文字（没选中就取最后一条回答）填进 DSH 输入框；填不进去就复制到剪贴板',
        sending: '正在读取…',
        sendDone: '已填入 DSH 输入框',
        sendCopied: '已复制到剪贴板',
        sendEmpty: '这个页面没有可带走的文字',
        sendNoGuest: '网页还没打开',
        sendFailed: '没能填入输入框，也没能复制',
        imageBtn: '带入图片',
        imageShort: '图',
        imageTitle: '把 ChatGPT 刚生成/刚拖拽的图片送进 DSH 会话（拖到会话里也会自动接住）',
        imageDone: '图片已送入 DSH',
        imageFailed: '图片没能送入，试试拖到会话里',
        imageNone: '还没有可用的图片：先在网页里的图片上按住拖一下',
        floatTitle: 'ChatGPT 浮窗',
        floatOpen: '浮窗',
        navLabel: 'ChatGPT 网页版',
        panelBack: '回到会话',
        floatOpenTitle: '在独立浮窗里打开：不依附任何会话，切会话也不关',
        floatClose: '关闭',
        floatFull: '全屏',
        floatRestore: '还原',
        floatResize: '拖动调整大小',
        floatRunning: 'ChatGPT 正在独立浮窗里运行（同一个网页进程只保留一份）',
        floatBack: '收回侧栏',
        popupBlocked: '这个登录方式需要弹窗，内嵌环境不支持；请改用邮箱 + 密码登录',
      },
      en: {
        title: 'ChatGPT Web',
        desc: 'Embedded chatgpt.com — sign in and chat in place',
        openTitle: 'Open ChatGPT Web',
        reload: 'Reload',
        signIn: 'Sign in',
        external: 'Open in browser',
        retry: 'Retry',
        booting: 'Starting embedded browser…',
        loading: 'Opening chatgpt.com…',
        signInState: 'Signed out · email + password',
        readyState: 'Web chat loaded',
        failed: 'Failed to load',
        unsupported: 'Embedding needs DSH Desktop (Electron)',
        unsupportedHint: 'This is the browser build of DSH. chatgpt.com sends frame-ancestors none, so it cannot be iframed. Use DSH Desktop.',
        hintTitle: 'Sign in with email + password',
        hintBody: 'Login lasts only for this DSH run: the ChatGPT session is an HttpOnly cookie, so the panel can neither read nor store it, and a DSH restart means signing in again. Popup sign-in (Google / Apple) cannot complete inside the sandboxed guest.',
        hintOk: 'Got it',
        errorFallback: 'Network or site error',
        sendBtn: 'Send to DSH',
        sendTitle: 'Put the page selection (or the last answer) into the DSH composer; falls back to the clipboard',
        sending: 'Reading…',
        sendDone: 'Inserted into the DSH composer',
        sendCopied: 'Copied to clipboard',
        sendEmpty: 'Nothing to take from this page',
        sendNoGuest: 'The page is not open yet',
        sendFailed: 'Could not insert or copy',
        imageBtn: 'Send image',
        imageShort: 'Img',
        imageTitle: 'Send the image you just generated or dragged into the DSH chat (dropping it on the chat works too)',
        imageDone: 'Image sent to DSH',
        imageFailed: 'Could not send the image — try dropping it on the chat',
        imageNone: 'No image yet: press and drag on an image in the page first',
        floatTitle: 'ChatGPT floating panel',
        floatOpen: 'Float',
        navLabel: 'ChatGPT Web',
        panelBack: 'Back to chat',
        floatOpenTitle: 'Open in a floating window: tied to no session and survives session switches',
        floatClose: 'Close',
        floatFull: 'Full screen',
        floatRestore: 'Restore',
        floatResize: 'Drag to resize',
        floatRunning: 'ChatGPT is running in the floating panel (one live web page at a time)',
        floatBack: 'Move back to sidebar',
        popupBlocked: 'This sign-in method needs a popup, which the embedded guest cannot do; use email + password',
      },
    }

    function localeKey() {
      try {
        var nav = String(navigator.language || '')
        if (/^zh/i.test(nav)) return 'zh'
        var root = document.documentElement
        var lang = String(root.getAttribute('lang') || root.getAttribute('data-locale') || '')
        if (/^zh/i.test(lang)) return 'zh'
        if (/^en/i.test(nav)) return 'en'
        return 'zh'
      } catch (e) {
        return 'zh'
      }
    }

    var TEXT = COPY[localeKey()] || COPY.zh

    /**
     * 文案解析：优先用宿主 locale 服务（`ctx.locale.bind`，跟随「设置 → 通用 → 语言」，
     * 切换语言面板立刻跟着变），拿不到才退回按 navigator / <html lang> 选的字典。
     */
    var t = function (key) {
      var value = TEXT[key]
      return value === undefined ? key : value
    }

    // ───────────────────────────── 样式 ─────────────────────────────
    //
    // 类名前缀 gptw-：本插件的样式表和 dsh-deepseek-web 的 dsw- 前缀不共用，
    // 两个面板同时装在 profile 里也不会互相覆盖。

    var CSS = [
      '.gptw-root{position:relative;display:flex;flex-direction:column;height:100%;min-height:0;font:var(--dsw-font-s-14);color:var(--dsw-alias-label-primary)}',
      '.gptw-bar{flex:0 0 auto;box-sizing:border-box;display:flex;align-items:center;gap:8px;height:38px;padding:0 9px 0 11px;border-bottom:.5px solid var(--dsw-alias-border-l3);min-width:0}',
      '.gptw-logo{display:inline-flex;align-items:center;flex:0 0 auto;color:var(--dsw-alias-state-business-primary)}',
      // 连接状态：只有一颗点，文字放 title/aria-label。颜色即状态，悬停可读全文。
      '.gptw-state{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;flex:0 0 auto;color:var(--dsw-alias-label-tertiary);background:color-mix(in srgb,currentColor 16%,transparent)}',
      '.gptw-state .gptw-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:0 0 auto}',
      '.gptw-state.is-ready{color:var(--dsw-alias-state-success-primary)}',
      '.gptw-state.is-signin{color:var(--dsw-alias-state-warn-primary)}',
      '.gptw-state.is-error{color:var(--dsw-alias-state-error-primary)}',
      '.gptw-state.is-booting .gptw-dot,.gptw-state.is-loading .gptw-dot{animation:gptw-pulse 1.4s ease-in-out infinite}',
      '@keyframes gptw-pulse{0%,100%{opacity:1}50%{opacity:.35}}',
      '@media (prefers-reduced-motion:reduce){.gptw-state .gptw-dot{animation:none}}',
      '.gptw-grow{flex:1 1 auto;min-width:4px}',
      '.gptw-note{flex:0 1 auto;min-width:0;max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:var(--dsw-font-xxxs-11);color:var(--dsw-alias-label-tertiary)}',
      '.gptw-note.is-done{color:var(--dsw-alias-state-success-primary)}',
      '.gptw-note.is-error{color:var(--dsw-alias-state-error-primary)}',
      // 「带入图片」：只在 guest 里抓到了图时出现，带一颗小圆点表示有内容可送。
      '.gptw-pill{box-sizing:border-box;flex:0 0 auto;display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,var(--dsw-alias-border-l2));border-radius:999px;background:none;color:var(--dsw-alias-state-business-primary);font:var(--dsw-font-xxxs-11);cursor:pointer;white-space:nowrap}',
      '.gptw-pill:hover{background:var(--dsw-alias-state-business-tertiary)}',
      '.gptw-pill:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}',
      '.gptw-pill i{width:6px;height:6px;border-radius:50%;background:currentColor;flex:0 0 auto}',
      // 独立浮窗：挂在 shell.overlay（root 作用域）里，不依附会话。
      // 宽高一律由内联样式给（可拖动改），全屏时由 .is-full 接管。
      '.gptw-float{position:fixed;z-index:30;box-sizing:border-box;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;box-shadow:0 24px 64px rgba(0,0,0,.28);overflow:hidden}',
      '.gptw-float-title{flex:1 1 auto;min-width:0;font:var(--dsw-font-xxs-strong-12);color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.gptw-bar.is-compact{gap:6px;padding:0 6px 0 10px}',
      '.gptw-bar.is-drag{cursor:grab;touch-action:none;user-select:none}',
      '.gptw-bar.is-drag:active{cursor:grabbing}',
      '.gptw-icon{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:none;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.gptw-icon:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.gptw-icon:disabled{opacity:.45;cursor:default}',
      '.gptw-icon:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}',
      '.gptw-icon.is-primary{color:var(--dsw-alias-state-business-primary)}',
      // 八个抓手：四条边（细）+ 四个角（稍大）；都贴在框内侧，避免被 overflow 裁掉。
      '.gptw-grip{position:absolute;z-index:3;touch-action:none}',
      '.gptw-grip.is-n{top:0;left:12px;right:12px;height:5px;cursor:ns-resize}',
      '.gptw-grip.is-s{bottom:0;left:12px;right:12px;height:5px;cursor:ns-resize}',
      '.gptw-grip.is-w{left:0;top:12px;bottom:12px;width:5px;cursor:ew-resize}',
      '.gptw-grip.is-e{right:0;top:12px;bottom:12px;width:5px;cursor:ew-resize}',
      '.gptw-grip.is-nw{top:0;left:0;width:13px;height:13px;cursor:nwse-resize}',
      '.gptw-grip.is-ne{top:0;right:0;width:13px;height:13px;cursor:nesw-resize}',
      '.gptw-grip.is-sw{bottom:0;left:0;width:13px;height:13px;cursor:nesw-resize}',
      '.gptw-grip.is-se{bottom:0;right:0;width:15px;height:15px;cursor:nwse-resize}',
      '.gptw-grip.is-se:after{content:"";position:absolute;right:4px;bottom:4px;width:7px;height:7px;border-right:1.5px solid var(--dsw-alias-border-l2);border-bottom:1.5px solid var(--dsw-alias-border-l2);border-radius:0 0 2px 0}',
      '.gptw-float.is-full{inset:8px;width:auto;height:auto;border-radius:12px}',
      // 主区面板（左栏导航行点开后占满中间区域）与它自己的容器。
      '.gptw-main{display:flex;flex-direction:column;box-sizing:border-box;width:100%;height:100%;min-height:0;background:var(--dsw-alias-bg-base)}',
      '.gptw-swapped{flex:1 1 auto;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:28px;text-align:center;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);line-height:1.7}',
      '.gptw-swapped p{margin:0;max-width:300px}',
      '.gptw-tool{box-sizing:border-box;flex:0 0 auto;height:26px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:none;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxxs-11);cursor:pointer;white-space:nowrap}',
      '.gptw-tool:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}',
      '.gptw-tool:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}',
      '.gptw-tool.is-primary{color:var(--dsw-alias-state-business-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,var(--dsw-alias-border-l2))}',
      '.gptw-tool.is-busy{opacity:.6;cursor:progress}',
      '.gptw-tool[disabled]{opacity:.55;cursor:default}',
      '.gptw-tool[disabled]:hover{color:var(--dsw-alias-label-secondary);background:none}',
      '.gptw-hint{flex:0 0 auto;display:flex;align-items:flex-start;gap:9px;padding:8px 11px;border-bottom:.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxxs-11);line-height:1.65}',
      '.gptw-hint b{display:block;font:var(--dsw-font-xxs-strong-12);color:var(--dsw-alias-label-primary);margin-bottom:2px}',
      '.gptw-hint-body{flex:1 1 auto;min-width:0}',
      '.gptw-hint button{flex:0 0 auto;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);border-radius:6px;height:22px;padding:0 8px;font:var(--dsw-font-xxxs-11);cursor:pointer}',
      '.gptw-hint button:hover{color:var(--dsw-alias-label-primary)}',
      '.gptw-stage{flex:1 1 auto;min-height:0;display:flex;position:relative;background:var(--dsw-alias-bg-base)}',
      '.gptw-view{flex:1 1 auto;width:100%;height:100%;min-height:0;border:0;display:flex;background:var(--dsw-alias-bg-base)}',
      '.gptw-overlay{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:28px;text-align:center;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12);line-height:1.7;background:var(--dsw-alias-bg-base)}',
      '.gptw-overlay strong{color:var(--dsw-alias-label-primary);font:var(--dsw-font-s-strong-14)}',
      '.gptw-overlay p{margin:0;max-width:340px}',
      '.gptw-open{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:none;color:var(--dsw-alias-label-primary);cursor:pointer}',
      '.gptw-open:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.gptw-open:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}',
      '.gptw-open svg{display:block}',
    ].join('')

    var cssRefs = 0

    function injectCss() {
      cssRefs += 1
      if (typeof document === 'undefined') return false
      if (document.querySelector('style[data-plugin-css="' + CSS_ID + '"]') === null) {
        var tag = document.createElement('style')
        tag.dataset.plugin = '@yfwu2020/dsh-gpt-web'
        tag.dataset.pluginCss = CSS_ID
        tag.textContent = CSS
        document.head.appendChild(tag)
      }
      return true
    }

    function releaseCss() {
      cssRefs -= 1
      if (cssRefs > 0) return
      cssRefs = 0
      if (typeof document === 'undefined') return
      var tag = document.querySelector('style[data-plugin-css="' + CSS_ID + '"]')
      if (tag !== null) tag.remove()
    }

    // ───────────────────────────── 图标 ─────────────────────────────
    //
    // 就是 **OpenAI 官方标志**（24×24 原始路径，一笔不改），按 DSH 自带图标的密度
    // 几乎铺满画布（0.9 ≈ 57.6/64，四边各留 3.2）：15~26px 的小尺寸下不会缩成一个小点。
    //
    // 试过 DeepSeek 那套「标志 + 地址栏」的框：地址栏会把标志挤进上方的内容区
    // （40/64），小尺寸下花结只剩 8~9px，读不出来 —— 所以这个图标不带地址栏。
    // 两个插件靠 `order` 成对相邻（见 apply 里的注释），不靠同一个框。
    // 画布固定 64×64，尺寸变化只缩放。

    var MARK_BOX = 64
    /** OpenAI 官方标志：24×24 viewBox 的原始路径。 */
    var OPENAI_LOGO_PATH = 'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z'
    var OPENAI_LOGO_BOX = 24
    /** 标志占画布的比例：0.9 ≈ DSH 自带图标的密度（几乎画到边，只留一点点白边）。 */
    var MARK_FILL = 0.9

    /** 官方标志在 64 画布里的等比缩放与居中。 */
    function markLogo() {
      var size = MARK_BOX * MARK_FILL
      var scale = size / OPENAI_LOGO_BOX
      return { scale: scale, x: (MARK_BOX - size) / 2, y: (MARK_BOX - size) / 2 }
    }

    /**
     * 插件图标：OpenAI 官方标志（无地址栏、无装饰）。
     * @param input 数字尺寸，或 DSH 引导位传进来的 { size, className }。
     */
    function GPTMark(input) {
      var size = typeof input === 'number' ? input : input && typeof input.size === 'number' ? input.size : 16
      var className = input && typeof input === 'object' && typeof input.className === 'string' ? input.className : undefined
      var logo = markLogo()
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 ' + MARK_BOX + ' ' + MARK_BOX,
        className: className,
        'aria-hidden': true,
        focusable: false,
      },
      h('g', {
        transform: 'translate(' + logo.x.toFixed(2) + ' ' + logo.y.toFixed(2) + ') scale(' + logo.scale.toFixed(4) + ')',
      },
      h('path', { d: OPENAI_LOGO_PATH, fill: 'currentColor' })))
    }

    // ────────────────────────── 内嵌浏览器 ──────────────────────────

    function noop() {}

    /** host 是否属于某一组 host（含子域）。 */
    function hostIn(list, hostname) {
      var host = String(hostname || '').toLowerCase()
      if (host === '') return false
      for (var i = 0; i < list.length; i += 1) {
        var allowed = list[i]
        if (host === allowed || host.slice(-(allowed.length + 1)) === '.' + allowed) return true
      }
      return false
    }

    /** 身份站点（auth.openai.com / Google / Apple / Cloudflare 挑战…）。 */
    function isAuthHost(hostname) {
      return hostIn(AUTH_HOSTS, hostname)
    }

    /** 点击拦截必须原地放行的 host（身份站点 + 站点自身）。 */
    function isInPlaceHost(hostname) {
      return hostIn(IN_PLACE_HOSTS, hostname)
    }

    /** 当前地址 → 面板状态（登录中 / 已打开）。 */
    function signInFromUrl(url) {
      try {
        var parsed = new URL(url)
        var host = String(parsed.hostname || '').toLowerCase()
        // auth.openai.com / accounts.google.com …：正在登录流程里。
        if (isAuthHost(host)) return 'signin'
        if (host !== 'chatgpt.com' && host.slice(-12) !== '.chatgpt.com') return 'ready'
        return /^\/(auth|login|signin|sign-in)/i.test(parsed.pathname) ? 'signin' : 'ready'
      } catch (e) {
        return 'ready'
      }
    }

    /**
     * 给 guest 一个「普通浏览器」的 UA。
     *
     * Electron 默认 UA 里带 `DeepSeek Harness/x` 与 `Electron/x`，chatgpt.com 的
     * Cloudflare 风控会据此直接拦成「Verify you are human」死循环。把这两个 token
     * 从宿主 UA 里摘掉即可：仍然保留真实的 macOS / Chromium 版本，不做伪造版本号。
     */
    function guestUserAgent() {
      try {
        var ua = String(navigator.userAgent || '')
        ua = ua.replace(/\s*(?:Electron|DeepSeek Harness|dsh-desktop)\/[\w.\-]+/gi, '')
        return ua.replace(/\s{2,}/g, ' ').trim()
      } catch (e) {
        return ''
      }
    }

    /**
     * 挂一个主进程批准的 webview guest。
     *
     * 注意：租约在**主进程**里签发，渲染进程只是把 `<webview>` 的属性摆对：
     * name = lease、partition = 主进程给的、src = about:blank#lease。
     * 任何一项对不上，主进程的 will-attach-webview 会直接拒绝挂载（这是安全边界，
     * 不是可以绕开的限制）。
     */
    function useGuest(stageRef, onPhase, currentSessionId, onBlocked, onImageEvent, enabled) {
      var viewRef = React.useRef(null)

      var active = enabled !== false

      React.useEffect(function () {
        var stage = stageRef.current
        if (!stage) return
        // 「不挂载」= 这个实例暂时不该占一份网页进程（例如浮窗已经开着同一页）。
        if (!active) return

        var carrier = window.dshDesktop
        var bridge = carrier && carrier.protocolVersion === 1 ? carrier.browser : undefined
        if (!bridge || typeof bridge.acquire !== 'function') {
          onPhase({ phase: 'unsupported' })
          return
        }

        var disposed = false
        var view = null
        var lease = null
        var firstDocument = true
        var unsubscribeOpen = null

        /** 这个标签页属于哪个 DSH 会话：链接要落在同一个会话的右侧栏里。 */
        function tabSessionId() {
          try {
            return currentSessionId ? currentSessionId() : undefined
          } catch (error) {
            return undefined
          }
        }

        /** 网页版里点开的链接（window.open / 跨站 <a>）都在这里收口。 */
        function onLinkRequested(raw) {
          if (disposed) return
          var url = externalLink(raw)
          if (url === null) return
          var host = ''
          try { host = new URL(url).hostname } catch (error) { host = '' }
          // 身份站点的弹窗（Google / Apple / auth.openai.com…）搬到侧栏也登录不了：
          // 那不是「看个网页」，是 OAuth 回跳，只提示用户改用邮箱 + 密码。
          if (isAuthHost(host)) {
            if (typeof onBlocked === 'function') {
              try { onBlocked(t('popupBlocked')) } catch (error) { /* 面板已经卸了 */ }
            }
            return
          }
          openLinkInSidebar(url, tabSessionId())
        }

        function currentUrl() {
          try {
            return view && typeof view.getURL === 'function' ? view.getURL() || '' : ''
          } catch (e) {
            return ''
          }
        }

        function onNavigate() {
          if (disposed) return
          var url = currentUrl()
          if (!url || url.indexOf('about:blank') === 0) return
          onPhase({ phase: signInFromUrl(url), url: url })
        }

        /** 往 guest 注入一段脚本（链接拦截、图片抓取都在 dom-ready 挂）。 */
        function inject(script) {
          if (!view || typeof view.executeJavaScript !== 'function') return
          try {
            var injected = view.executeJavaScript(script, false)
            if (injected && typeof injected.catch === 'function') injected.catch(noop)
          } catch (e) { /* guest 还没就绪：下一份文档再挂 */ }
        }

        function onDomReady() {
          if (disposed || !view) return
          // 每份新文档都要重新挂：链接点击拦截 + 图片抓取（boot 文档也挂，无副作用）。
          inject(linkBridgeScript())
          inject(imageBridgeScript())
          if (firstDocument) {
            firstDocument = false
            onPhase({ phase: 'loading' })
            view.loadURL(HOME).catch(noop)
            return
          }
          onNavigate()
        }

        /**
         * guest 的 console 回传：链接点击 → 侧栏网页标签；图片就绪 / 开始拖图 → 面板。
         * 只认自己的前缀，其余日志一概不碰。
         */
        function onConsoleMessage(event, level, message) {
          if (disposed) return
          var text = event && typeof event.message === 'string' ? event.message : typeof message === 'string' ? message : ''
          if (text.slice(0, IMAGE_READY_CHANNEL.length) === IMAGE_READY_CHANNEL) {
            var ready = parseGuestText(text.slice(IMAGE_READY_CHANNEL.length))
            if (typeof onImageEvent === 'function' && ready) onImageEvent({ kind: 'ready', name: ready.name, type: ready.type, bytes: ready.bytes })
            return
          }
          if (text.slice(0, IMAGE_DRAG_CHANNEL.length) === IMAGE_DRAG_CHANNEL) {
            if (typeof onImageEvent === 'function') onImageEvent({ kind: 'drag' })
            return
          }
          var requested = linkRequestFromConsole(event, level, message)
          if (requested === null) return
          onLinkRequested(requested)
        }

        function onFinishLoad() {
          if (disposed) return
          onPhase({ phase: signInFromUrl(currentUrl()), url: currentUrl() })
        }

        function onFail(event) {
          if (disposed) return
          if (event && event.errorCode === -3) return
          if (event && event.isMainFrame === false) return
          onPhase({ phase: 'error', message: (event && event.errorDescription) || t('errorFallback') })
        }

        bridge.acquire(WORKSPACE_KEY).then(function (reservation) {
          if (disposed) {
            bridge.release(reservation.lease).catch(noop)
            return
          }
          lease = reservation.lease
          view = document.createElement('webview')
          view.className = 'gptw-view'
          view.setAttribute('name', lease)
          view.setAttribute('partition', reservation.partition)
          view.setAttribute('allowpopups', '')
          view.setAttribute('src', 'about:blank#' + lease)
          var ua = guestUserAgent()
          if (ua) view.setAttribute('useragent', ua)
          view.addEventListener('dom-ready', onDomReady)
          view.addEventListener('did-navigate', onNavigate)
          view.addEventListener('did-navigate-in-page', onNavigate)
          view.addEventListener('did-finish-load', onFinishLoad)
          view.addEventListener('did-fail-load', onFail)
          view.addEventListener('console-message', onConsoleMessage)
          // 主进程把 guest 的 window.open 转给租约持有者（正是我们）：别丢，开到侧栏里。
          if (typeof bridge.onOpenRequested === 'function') {
            try {
              unsubscribeOpen = bridge.onOpenRequested(lease, onLinkRequested)
            } catch (e) { /* 老壳没有这个通道：只靠点击拦截 */ }
          }
          viewRef.current = view
          // 调试钩子：控制台里 `__dshGptWeb.view` 可看 guest 当前地址 / UA。
          try {
            window.__dshGptWeb = window.__dshGptWeb || {}
            window.__dshGptWeb.view = view
            window.__dshGptWeb.linkBridge = typeof bridge.onOpenRequested === 'function' ? 'ipc+click' : 'click-only'
          } catch (e) { /* 忽略 */ }
          stage.appendChild(view)
        }).catch(function (error) {
          if (disposed) return
          onPhase({ phase: 'error', message: String((error && error.message) || error) })
        })

        return function () {
          disposed = true
          viewRef.current = null
          if (unsubscribeOpen !== null) {
            try { unsubscribeOpen() } catch (e) { /* 租约已经没了 */ }
            unsubscribeOpen = null
          }
          if (view !== null) {
            try {
              view.removeEventListener('dom-ready', onDomReady)
              view.removeEventListener('did-navigate', onNavigate)
              view.removeEventListener('did-navigate-in-page', onNavigate)
              view.removeEventListener('did-finish-load', onFinishLoad)
              view.removeEventListener('did-fail-load', onFail)
              view.removeEventListener('console-message', onConsoleMessage)
            } catch (e) { /* 元素随 guest 一起没了 */ }
            try { view.remove() } catch (e) { /* 同上 */ }
            view = null
          }
          if (lease !== null) {
            var owned = lease
            lease = null
            bridge.release(owned).catch(noop)
          }
        }
      }, [active])

      return viewRef
    }

    /** 工具栏小图标：24 格描边路径，永远跟 currentColor 走。 */
    function Glyph(input) {
      var size = typeof input === 'number' ? input : input && typeof input.size === 'number' ? input.size : 13
      var d = input && typeof input.path === 'string' ? input.path : ''
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: false,
      }, h('path', { d: d }))
    }

    var GLYPH = {
      // 刷新：环形箭头
      reload: 'M20 12a8 8 0 1 1-2.4-5.7M20 4v4h-4',
      // 在浏览器打开：方框 + 斜出的箭头
      external: 'M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
      // 全屏：四个角
      full: 'M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5',
      // 还原：四个角朝内
      restore: 'M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5',
      // 关闭
      close: 'M6 6l12 12M18 6L6 18',
      // 图片：山与太阳
      image: 'M4 5h16v14H4zM4 16l4-4 4 4 3-3 5 5',
      // 带入 DSH：把内容收进底槽
      send: 'M12 4v10M8 10l4 4 4-4M5 19h14',
      // 重试：同环形箭头
      retry: 'M20 12a8 8 0 1 1-2.4-5.7M20 4v4h-4',
      // 去登录：进门
      signIn: 'M10 4H5v16h5M14 8l4 4-4 4M18 12H9',
    }

    function IconButton(props) {
      return h('button', {
        type: 'button',
        className: 'gptw-icon' + (props.primary ? ' is-primary' : ''),
        title: props.title,
        'aria-label': props.title,
        onClick: props.onClick,
        disabled: props.disabled === true,
      }, Glyph({ path: props.path, size: 13 }))
    }

    function ToolButton(props) {
      return h('button', {
        type: 'button',
        className: 'gptw-tool' + (props.primary ? ' is-primary' : '') + (props.busy ? ' is-busy' : ''),
        onClick: props.onClick,
        title: props.title || props.children,
        disabled: props.disabled === true,
      }, props.children)
    }

    /** 只放行 http(s)、不带账号密码的链接；其余（javascript:、file:、data:…）一律丢弃。 */
    function externalLink(raw) {
      if (typeof raw !== 'string' || raw === '') return null
      var url
      try {
        url = new URL(raw)
      } catch (error) {
        return null
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
      if (url.username !== '' || url.password !== '') return null
      return url.href
    }

    /** apply() 里塞进来的客户端服务（只用于「链接开侧栏」；缺席不影响面板）。 */
    var services = {}

    /**
     * 右侧栏服务：可能比本插件晚就绪，所以每次现取；ctx 取不到时退回 apply 时那份。
     */
    function sidebarRightService() {
      var resolve = services.resolveSidebarRight
      if (typeof resolve === 'function') {
        try {
          var live = resolve()
          if (live) return live
        } catch (error) { /* 服务还没就绪：用下面那份 */ }
      }
      return services.sidebarRight
    }

    /**
     * 网页版里点出来的链接 → 右侧栏「网页」标签页（DSH 自带浏览器）。
     *
     * 为什么不是 `window.open`：guest 的弹窗被主进程按租约拒绝，渲染进程里再 open
     * 只会走系统浏览器；用户要的是「就在这里看」。所以优先用 DSH 的右侧栏浏览器标签，
     * 它跟官方会话里的链接是同一个去处（地址栏、前进后退、后台常驻都有）。
     * 万一那个标签类型没装（或当前没有会话在屏幕上），再退回系统浏览器，别把点击吞掉。
     */
    function openLinkInSidebar(raw, sessionId) {
      var url = externalLink(raw)
      if (url === null) return false
      var right = sidebarRightService()
      var params = { url: url }
      // openTab 打的是「屏幕上那个会话」，点链接时正是它；openTabIn 兜住后台会话。
      if (right && typeof right.openTab === 'function') {
        try {
          right.openTab(BROWSER_TAB_KIND, { params: params })
          return true
        } catch (error) { /* 没有会话在屏幕上：试下面按会话开 */ }
      }
      if (right && sessionId && typeof right.openTabIn === 'function') {
        try {
          right.openTabIn(sessionId, BROWSER_TAB_KIND, { params: params })
          return true
        } catch (error) { /* 网页标签类型不可用：往下走系统浏览器 */ }
      }
      try {
        window.open(url, '_blank', 'noopener')
        return true
      } catch (error) {
        return false
      }
    }

    /**
     * 注入 guest 的点击拦截脚本（每份新文档一份）。
     *
     * 主进程只把 `window.open` 的弹窗请求转给租约持有者；`<a href>` 的同标签跳转
     * 是允许的，会把整个面板导航走。这里在捕获阶段拦下「跨站 http(s) 链接」，
     * 既不改站内路由（相同 origin 直接放过），又把目标交给宿主开侧栏标签。
     * 登录站点白名单（IN_PLACE_HOSTS）不拦：那些跳转正是登录流程本身。
     * 通道用 console-message：guest 没有 preload，这是不碰主进程的唯一回传方式。
     */
    function linkBridgeScript() {
      return [
        '(function () {',
        '  if (window.__dshGptLinkBridge === true) return;',
        '  window.__dshGptLinkBridge = true;',
        '  var CHANNEL = ' + JSON.stringify(LINK_CHANNEL) + ';',
        '  var IN_PLACE = ' + JSON.stringify(IN_PLACE_HOSTS) + ';',
        '  function inPlace(host) {',
        '    for (var i = 0; i < IN_PLACE.length; i += 1) {',
        '      var allowed = IN_PLACE[i];',
        '      if (host === allowed || host.slice(-(allowed.length + 1)) === "." + allowed) return true;',
        '    }',
        '    return false;',
        '  }',
        '  function anchorOf(event) {',
        '    var path = typeof event.composedPath === "function" ? event.composedPath() : [];',
        '    for (var i = 0; i < path.length; i += 1) {',
        '      var node = path[i];',
        '      if (node && node.nodeType === 1 && node.tagName === "A") return node;',
        '    }',
        '    var element = event.target;',
        '    while (element && element.nodeType === 1) {',
        '      if (element.tagName === "A") return element;',
        '      element = element.parentNode;',
        '    }',
        '    return null;',
        '  }',
        '  document.addEventListener("click", function (event) {',
        '    if (event.defaultPrevented || event.button !== 0) return;',
        '    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;',
        '    var anchor = anchorOf(event);',
        '    if (anchor === null) return;',
        '    var href = anchor.getAttribute("href");',
        '    if (!href) return;',
        '    var url;',
        '    try { url = new URL(href, location.href); } catch (error) { return; }',
        '    if (url.protocol !== "http:" && url.protocol !== "https:") return;',
        '    if (url.username !== "" || url.password !== "") return;',
        '    if (url.origin === location.origin) return;',
        '    if (inPlace(url.hostname)) return;',
        '    event.preventDefault();',
        '    event.stopPropagation();',
        '    console.log(CHANNEL + url.href);',
        '  }, true);',
        '})();',
      ].join('\n')
    }

    /**
     * guest 里的 console 回传：只认自己的前缀，其余日志一概不碰。
     * 两代事件签名都认：新版是 (event)，event.message；旧版是 (event, level, message, …)。
     */
    function linkRequestFromConsole(event, level, message) {
      var text = ''
      if (event && typeof event.message === 'string') text = event.message
      else if (typeof message === 'string') text = message
      if (text.slice(0, LINK_CHANNEL.length) !== LINK_CHANNEL) return null
      return text.slice(LINK_CHANNEL.length)
    }

    // ───────────────── 图片桥（网页里的图 → DSH 会话附件） ─────────────────
    //
    // 为什么需要一条字节通道：ChatGPT 生成/上传的图在页面上是 `blob:https://chatgpt.com/…`。
    // guest 与宿主是两个进程、两个 origin，blob URL 出了 guest 就解析不了；原生拖拽能跨过
    // 窗口边界，但带过去的只有一个宿主读不到的 blob 地址，DSH 的 `file-drag` 只收真正的
    // `File`，于是「拖过去什么都不发生」。
    //
    // 所以分两步：
    //   ① guest 侧：在图上按下/开始拖时 `fetch(blobUrl)` → `FileReader` → dataURL 存进
    //      `window.__dshGptImage`，并用 console 通道报一句「图已就绪」（只报元信息）。
    //   ② 宿主侧：接住 drop（或点工具栏那颗按钮）时用 `executeJavaScript` 把 dataURL 拉回来，
    //      还原成 `File`，再合成一次 drop 交给 DSH 自己的拖放管线 —— 走的就是它平时收外部
    //      文件的那条路（全页投放层），附件、缩略图、后续上传都由 DSH 负责。

    /** 图片类型 → 文件后缀。 */
    var IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/svg+xml': 'svg', 'image/bmp': 'bmp' }

    function imageExt(mime) {
      var key = String(mime || '').toLowerCase()
      return IMAGE_EXT[key] || 'png'
    }

    /** 文件名：chatgpt-<年月日>-<时分秒>.<后缀>（DSH 侧能看到来源与时间）。 */
    function imageFileName(mime, at) {
      var date = new Date(typeof at === 'number' && isFinite(at) ? at : Date.now())
      function pad(value) { return value < 10 ? '0' + value : String(value) }
      return 'chatgpt-' + date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate())
        + '-' + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())
        + '.' + imageExt(mime)
    }

    /** base64 → 字节；环境不支持 atob 时返回 null。 */
    function base64Bytes(base64) {
      if (typeof base64 !== 'string' || base64 === '') return null
      var raw = null
      try { raw = atob(base64) } catch (error) { return null }
      var bytes = new Uint8Array(raw.length)
      for (var i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
      return bytes
    }

    /**
     * { dataUrl, type, name } → File。只认 `data:image/…;base64,` —— 别的形态一律不接，
     * 免得把 HTML/data 链接当图片塞进会话。
     */
    function dataUrlToFile(payload) {
      if (!payload || typeof payload.dataUrl !== 'string') return null
      var match = /^data:([^;,]+)?(;base64)?,/.exec(payload.dataUrl)
      if (match === null || match[2] !== ';base64') return null
      var mime = String(match[1] || payload.type || '').toLowerCase()
      if (mime.indexOf('image/') !== 0) return null
      var bytes = base64Bytes(payload.dataUrl.slice(match[0].length))
      if (bytes === null || bytes.length === 0) return null
      if (typeof File !== 'function') return null
      try {
        return new File([bytes], String(payload.name || imageFileName(mime)), { type: mime, lastModified: Date.now() })
      } catch (error) {
        return null
      }
    }

    /** 这个拖拽是不是「可能带着一张图」（但没有宿主读得到的文件）。 */
    function looksLikeImageDrag(event, hasImage) {
      if (hasImage !== true) return false
      var transfer = event && event.dataTransfer
      if (!transfer) return false
      var types = transfer.types
      if (!types) return false
      var types_ = []
      for (var i = 0; i < types.length; i += 1) types_.push(String(types[i]))
      // 带着真文件：那是正常拖放，交给 DSH 自己，别抢。
      if (types_.indexOf('Files') >= 0) return false
      return types_.indexOf('text/html') >= 0 || types_.indexOf('text/uri-list') >= 0
    }

    /**
     * 注入 guest 的图片抓取脚本（每份新文档一份）。
     *
     * 只在「图片上按下」和「从图上开始拖」两个时机抓字节，因为 blob 图只有在页面里
     * fetch 才读得到。抓到的 dataURL 存在 `window.__dshGptImage`，宿主 drop 时按需拉取。
     */
    function imageBridgeScript() {
      return [
        '(function () {',
        '  if (window.__dshGptImageBridge === true) return;',
        '  window.__dshGptImageBridge = true;',
        '  var READY = ' + JSON.stringify(IMAGE_READY_CHANNEL) + ';',
        '  var DRAG = ' + JSON.stringify(IMAGE_DRAG_CHANNEL) + ';',
        '  var state = { src: "", at: 0, pending: false, ready: false, payload: null, error: "" };',
        '  window.__dshGptImage = state;',
        '  function pickImage(event) {',
        '    var candidates = [];',
        '    try {',
        '      var hit = document.elementFromPoint(event.clientX, event.clientY);',
        '      if (hit) candidates.push(hit);',
        '    } catch (error) { /* 拿不到坐标就只走 path */ }',
        '    var path = typeof event.composedPath === "function" ? event.composedPath() : [];',
        '    for (var i = 0; i < path.length; i += 1) {',
        '      if (path[i] && path[i].nodeType === 1) candidates.push(path[i]);',
        '    }',
        '    for (var j = 0; j < candidates.length; j += 1) {',
        '      var node = candidates[j];',
        '      if (node.tagName === "IMG") return node;',
        '      if (typeof node.closest === "function") {',
        '        var close = node.closest("img");',
        '        if (close !== null) return close;',
        '      }',
        '      // 图常常被包在可拖拽的卡片/按钮里（target 是包裹层而不是 img）：',
        '      // 只有当这个包裹层里**恰好一张图**时才认，避免拖别的区域时抓错图。',
        '      if (typeof node.querySelectorAll === "function") {',
        '        var images = node.querySelectorAll("img");',
        '        if (images.length === 1) return images[0];',
        '      }',
        '    }',
        '    return null;',
        '  }',
        '  function stamp() {',
        '    var d = new Date();',
        '    function p(v) { return v < 10 ? "0" + v : String(v); }',
        '    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());',
        '  }',
        '  function ext(mime) {',
        '    var key = String(mime || "").toLowerCase();',
        '    if (key === "image/jpeg") return "jpg";',
        '    if (key === "image/webp") return "webp";',
        '    if (key === "image/gif") return "gif";',
        '    if (key === "image/avif") return "avif";',
        '    if (key === "image/svg+xml") return "svg";',
        '    if (key === "image/bmp") return "bmp";',
        '    return "png";',
        '  }',
        '  function capture(src) {',
        '    if (typeof src !== "string" || src === "") return;',
        '    var scheme = src.slice(0, 5);',
        '    if (scheme !== "blob:" && scheme !== "data:" && src.slice(0, 4) !== "http") return;',
        '    if (state.src === src && (state.ready === true || state.pending === true)) return;',
        '    state.src = src;',
        '    state.at = Date.now();',
        '    state.pending = true;',
        '    state.ready = false;',
        '    state.payload = null;',
        '    state.error = "";',
        '    fetch(src).then(function (response) {',
        '      if (response.ok !== true) throw new Error("HTTP " + response.status);',
        '      return response.blob();',
        '    }).then(function (blob) {',
        '      return new Promise(function (resolve, reject) {',
        '        var reader = new FileReader();',
        '        reader.onload = function () { resolve({ dataUrl: String(reader.result || ""), blob: blob }); };',
        '        reader.onerror = function () { reject(new Error("read-failed")); };',
        '        reader.readAsDataURL(blob);',
        '      });',
        '    }).then(function (result) {',
        '      var mime = String(result.blob.type || "").toLowerCase();',
        '      if (mime.indexOf("image/") !== 0) throw new Error("not-an-image");',
        '      if (result.blob.size === 0) throw new Error("empty");',
        '      state.payload = {',
        '        dataUrl: result.dataUrl,',
        '        type: mime,',
        '        name: "chatgpt-" + stamp() + "." + ext(mime),',
        '        bytes: result.blob.size,',
        '      };',
        '      state.pending = false;',
        '      state.ready = true;',
        '      console.log(READY + JSON.stringify({ name: state.payload.name, type: mime, bytes: state.payload.bytes }));',
        '    }).catch(function (error) {',
        '      state.pending = false;',
        '      state.ready = false;',
        '      state.error = String((error && error.message) || error);',
        '    });',
        '  }',
        '  document.addEventListener("pointerdown", function (event) {',
        '    var image = pickImage(event);',
        '    if (image !== null && image.currentSrc) capture(image.currentSrc);',
        '  }, true);',
        '  // 重新播报当前这张图：「送出去」之后宿主会清空状态，同一张图再拖一次也必须能唤醒它。',
        '  function announce() {',
        '    if (state.ready !== true || !state.payload) return;',
        '    console.log(READY + JSON.stringify({ name: state.payload.name, type: state.payload.type, bytes: state.payload.bytes }));',
        '  }',
        '  document.addEventListener("dragstart", function (event) {',
        '    var image = pickImage(event);',
        '    if (image === null || !image.currentSrc) return;',
        '    capture(image.currentSrc);',
        '    // capture 是异步的：这一轮先把已有的那份播报出去，新抓的完成时会自己再播一次。',
        '    announce();',
        '    console.log(DRAG + JSON.stringify({ at: Date.now() }));',
        '  }, true);',
        '})();',
      ].join('\n')
    }

    /** 宿主按需拉取：就读 guest 里已经抓好的那份（还没好就报 pending）。 */
    function pullImageScript() {
      return [
        '(function () {',
        '  var state = window.__dshGptImage;',
        '  if (!state) return JSON.stringify({ ok: false, reason: "no-state" });',
        '  if (state.payload && state.payload.dataUrl) {',
        '    return JSON.stringify({ ok: true, dataUrl: state.payload.dataUrl, type: state.payload.type, name: state.payload.name, bytes: state.payload.bytes, at: state.at });',
        '  }',
        '  return JSON.stringify({ ok: false, pending: state.pending === true, reason: state.error || "" });',
        '})()',
      ].join('\n')
    }

    /**
     * 把 File 交给 DSH 的拖放管线：按真实拖放的事件顺序合成一条 drop。
     *
     * 目标取输入框（`[data-composer-input]`），事件冒泡一路经过 composer → 会话 → body →
     * window，DSH 的 file-drag 那条「外部文件」通路就挂在这条链上，附件由它自己建。
     *
     * 为什么要先补 dragenter / dragover：投放层是「被拖到页面上」才点亮的，
     * 只发一个孤零零的 drop，它可能还没进入接收状态 —— 按 dragenter → dragover → drop
     * 的约定顺序走一遍最稳。
     */
    function dropFileOnChat(file) {
      if (!file || typeof document === 'undefined') return false
      var target = null
      try { target = document.querySelector('[data-composer-input]') } catch (error) { target = null }
      if (target === null) {
        try { target = document.querySelector('[data-conversation-content]') } catch (error) { target = null }
      }
      if (target === null) target = document.body
      if (!target) return false
      try {
        var transfer = new DataTransfer()
        transfer.items.add(file)
        var sequence = ['dragenter', 'dragover', 'drop']
        for (var i = 0; i < sequence.length; i += 1) {
          target.dispatchEvent(new DragEvent(sequence[i], { bubbles: true, cancelable: true, dataTransfer: transfer }))
        }
        if (typeof target.focus === 'function') target.focus()
        return true
      } catch (error) {
        return false
      }
    }

    // ───────────────────── 带入 DSH（网页文字 → DSH 输入框） ─────────────────────

    /**
     * guest 里取一段文字：优先当前选区，其次最后一条 assistant 回答，最后整页正文。
     * 返回 JSON 字符串（executeJavaScript 的返回值在两类壳上都当字符串收最稳）。
     */
    function guestTextScript() {
      return [
        '(function () {',
        '  function clean(text) {',
        '    return String(text === null || text === undefined ? "" : text)',
        '      .split(String.fromCharCode(160)).join(" ")',
        '      .trim();',
        '  }',
        '  var selected = "";',
        '  try { selected = clean(window.getSelection ? window.getSelection().toString() : ""); } catch (error) { selected = ""; }',
        '  if (selected !== "") return JSON.stringify({ ok: true, source: "selection", text: selected });',
        '  var all = document.querySelectorAll("[data-message-author-role]");',
        '  var last = null;',
        '  for (var i = all.length - 1; i >= 0; i -= 1) {',
        '    if (all[i].getAttribute("data-message-author-role") === "assistant") { last = all[i]; break; }',
        '  }',
        '  if (last === null && all.length > 0) last = all[all.length - 1];',
        '  if (last !== null) {',
        '    var text = clean(last.innerText || last.textContent || "");',
        '    if (text !== "") return JSON.stringify({ ok: true, source: "answer", text: text });',
        '  }',
        '  var body = clean(document.body && document.body.innerText ? document.body.innerText : "");',
        '  if (body === "") return JSON.stringify({ ok: false, reason: "empty" });',
        '  return JSON.stringify({ ok: true, source: "page", text: body.slice(0, 12000) });',
        '})()',
      ].join('\n')
    }

    /** guest 返回值归一：可能是字符串（JSON）也可能已经是对象。 */
    function parseGuestText(raw) {
      if (raw === null || raw === undefined) return null
      if (typeof raw === 'object') return raw
      try {
        var parsed = JSON.parse(String(raw))
        return parsed && typeof parsed === 'object' ? parsed : null
      } catch (error) {
        return null
      }
    }

    /**
     * 把文字填进 DSH 输入框。
     *
     * 输入框是 Lexical 的 contenteditable（宿主渲染的 `[data-composer-input]`），
     * 它认 `insertText` 这条 beforeinput；填完用 textContent 变化验证一次，
     * 没变就当没填上（调用方退回剪贴板），不要谎报成功。
     */
    function insertIntoComposer(text) {
      if (typeof text !== 'string' || text === '') return false
      if (typeof document === 'undefined') return false
      var input = null
      try {
        input = document.querySelector('[data-composer-input]')
      } catch (error) {
        input = null
      }
      if (input === null || typeof input.focus !== 'function') return false
      try {
        var before = String(input.textContent || '')
        input.focus()
        var inserted = false
        try { inserted = document.execCommand('insertText', false, text) } catch (error) { inserted = false }
        var after = String(input.textContent || '')
        if (after !== before) return true
        return inserted === true && after.length > 0
      } catch (error) {
        return false
      }
    }

    /** 剪贴板兜底：优先异步 API，拿不到再退回临时 textarea + execCommand。 */
    function copyText(text) {
      if (typeof text !== 'string' || text === '') return false
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          var pending = navigator.clipboard.writeText(text)
          if (pending && typeof pending.catch === 'function') pending.catch(noop)
          return true
        }
      } catch (error) { /* 下面走兜底 */ }
      try {
        var area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.left = '-9999px'
        document.body.appendChild(area)
        area.select()
        var copied = document.execCommand('copy')
        document.body.removeChild(area)
        return copied === true
      } catch (error) {
        return false
      }
    }

    // ─────────────────────────────── 面板 ───────────────────────────────

    function ChatGPTPage(props) {
      var stageRef = React.useRef(null)
      var [state, setState] = React.useState({ phase: 'booting' })
      var [notice, setNotice] = React.useState({ phase: 'idle', text: '' })
      var noticeTimer = React.useRef(null)
      var [hintOpen, setHintOpen] = React.useState(function () {
        try {
          return window.localStorage.getItem(HINT_KEY) !== '1'
        } catch (e) {
          return true
        }
      })
      // 浮窗与本标签页共用同一个账号分区：浮窗开着时就别在这里再开一份网页进程。
      var sidebarInstance = !!(props && props.sessionId)
      var mainInstance = !!(props && props.variant === 'main')
      var floatOpen = useFloatOpen()
      // 浮窗开着时，侧栏/主区这两个「容器」都让位：同一个账号只跑一份网页进程。
      var swapped = (sidebarInstance || mainInstance) && floatOpen

      // 图片桥状态：guest 里抓到一张图（有元信息即可），或刚刚从图上开始拖。
      var [image, setImage] = React.useState(null)
      var imageRef = React.useRef(null)
      var dragArmedRef = React.useRef(0)
      var sendingImageRef = React.useRef(false)
      var viewRef = useGuest(stageRef, setState, function () { return props ? props.sessionId : undefined }, function (text) {
        // 身份站点的弹窗被拦：只是提示，不改变面板状态。flash 是下面的函数声明（提升可用）。
        flash('error', text)
      }, function (event) {
        if (!event) return
        if (event.kind === 'drag') {
          // 只有「刚从一张图上开始拖」之后的 drop 才接管，普通链接拖拽不碰。
          dragArmedRef.current = Date.now()
          return
        }
        if (event.kind !== 'ready') return
        var next = { name: event.name || '', type: event.type || '', bytes: typeof event.bytes === 'number' ? event.bytes : 0, at: Date.now() }
        imageRef.current = next
        setImage(next)
      }, !swapped)

      // 保持最新快照（window 监听器里读 ref，免得每次重挂监听）。
      imageRef.current = image

      // 调试入口：控制台里 `__dshGptWeb.panel.sendImage()` 手动送一次；
      // `__dshGptWeb.panel.pull()` 看 guest 里抓到的图（会返回 dataURL，别在日志里刷）。
      React.useEffect(function () {
        try {
          var probe = (window.__dshGptWeb = window.__dshGptWeb || {})
          probe.panel = { sendImage: sendImage, pull: function () { return pullImage(0) } }
        } catch (error) { /* 忽略 */ }
        return function () {
          try {
            if (window.__dshGptWeb && window.__dshGptWeb.panel) delete window.__dshGptWeb.panel
          } catch (error) { /* 忽略 */ }
        }
      }, [])

      React.useEffect(function () {
        return function () {
          if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
          noticeTimer.current = null
        }
      }, [])

      // 拖拽接管：guest 里拖出来的图在宿主侧只剩一个读不到的 blob 地址，
      // 我们必须自己兜住 drop 再补上字节，否则「拖了半天什么都不发生」。
      React.useEffect(function () {
        function armed() {
          var ready = imageRef.current
          if (ready === null) return false
          var started = Math.max(dragArmedRef.current, 0)
          return Date.now() - started < IMAGE_DRAG_WINDOW_MS && Date.now() - ready.at < IMAGE_TTL_MS
        }
        function onDragOver(event) {
          if (!looksLikeImageDrag(event, armed())) return
          event.preventDefault()
          try { event.dataTransfer.dropEffect = 'copy' } catch (error) { /* 老壳 */ }
        }
        function onDragEnter(event) {
          // 和 dragover 同一套判定：进了这个窗口就算「被拖到会话区域」，
          // 于是整块会话区（消息区、输入框、空白处）都接受这张图。
          if (!looksLikeImageDrag(event, armed())) return
          event.preventDefault()
          try { event.dataTransfer.dropEffect = 'copy' } catch (error) { /* 老壳 */ }
        }
        function onDrop(event) {
          if (!looksLikeImageDrag(event, armed())) return
          event.preventDefault()
          event.stopPropagation()
          sendImage()
        }
        window.addEventListener('dragenter', onDragEnter, true)
        window.addEventListener('dragover', onDragOver, true)
        window.addEventListener('drop', onDrop, true)
        return function () {
          window.removeEventListener('dragenter', onDragEnter, true)
          window.removeEventListener('dragover', onDragOver, true)
          window.removeEventListener('drop', onDrop, true)
        }
      }, [])

      /** 工具条右侧的一行短反馈：几秒后自己消失（错误留久一点）。 */
      function flash(kind, text) {
        setNotice({ phase: kind, text: text })
        if (noticeTimer.current !== null) clearTimeout(noticeTimer.current)
        noticeTimer.current = setTimeout(function () {
          noticeTimer.current = null
          setNotice({ phase: 'idle', text: '' })
        }, kind === 'error' ? 6000 : 3000)
      }

      function withView(action) {
        var view = viewRef.current
        if (!view) return
        try {
          action(view)
        } catch (e) { /* guest 还没挂上 */ }
      }

      function dismissHint() {
        setHintOpen(false)
        try {
          window.localStorage.setItem(HINT_KEY, '1')
        } catch (e) { /* 隐私模式 */ }
      }

      /**
       * 「带入 DSH」：guest 取文字 → 填进 DSH 输入框；填不进去就复制到剪贴板。
       */
      function sendToDsh() {
        var view = viewRef.current
        if (!view) {
          flash('error', t('sendNoGuest'))
          return
        }
        if (typeof view.executeJavaScript !== 'function') {
          flash('error', t('sendFailed'))
          return
        }
        setNotice({ phase: 'working', text: t('sending') })
        var pending = null
        try { pending = view.executeJavaScript(guestTextScript(), true) } catch (error) { pending = null }
        if (!pending || typeof pending.then !== 'function') {
          flash('error', t('sendFailed'))
          return
        }
        pending.then(function (raw) {
          var payload = parseGuestText(raw)
          if (payload === null || payload.ok !== true || typeof payload.text !== 'string' || payload.text === '') {
            flash('error', t('sendEmpty'))
            return
          }
          if (insertIntoComposer(payload.text)) {
            flash('done', t('sendDone'))
            return
          }
          if (copyText(payload.text)) {
            flash('done', t('sendCopied'))
            return
          }
          flash('error', t('sendFailed'))
        }).catch(function () {
          flash('error', t('sendFailed'))
        })
      }

      /**
       * 从 guest 里拉图片字节（就绪/还没好/失败三种结果都如实返回）。
       * pending 时短轮询几次：`pointerdown` 就在抓，拖过去通常已经好了。
       */
      function pullImage(attempt) {
        var view = viewRef.current
        if (!view || typeof view.executeJavaScript !== 'function') return Promise.resolve(null)
        var pending = null
        try { pending = view.executeJavaScript(pullImageScript(), true) } catch (error) { pending = null }
        if (!pending || typeof pending.then !== 'function') return Promise.resolve(null)
        return pending.then(function (raw) {
          var parsed = parseGuestText(raw)
          if (parsed && parsed.ok === true && typeof parsed.dataUrl === 'string') return parsed
          if (parsed && parsed.pending === true && (attempt || 0) < 12) {
            return new Promise(function (resolve) { setTimeout(resolve, 120) }).then(function () { return pullImage((attempt || 0) + 1) })
          }
          return null
        }).catch(function () { return null })
      }

      /** 把 guest 里那张图还原成 File，交给 DSH 的拖放管线（拖进会话 / 点按钮共用）。 */
      function sendImage() {
        if (sendingImageRef.current) return
        var view = viewRef.current
        if (!view) {
          flash('error', t('sendNoGuest'))
          return
        }
        sendingImageRef.current = true
        setNotice({ phase: 'working', text: t('sending') })
        pullImage(0).then(function (payload) {
          sendingImageRef.current = false
          if (payload === null) {
            flash('error', imageRef.current === null ? t('imageNone') : t('imageFailed'))
            return
          }
          var file = dataUrlToFile(payload)
          if (file === null) {
            flash('error', t('imageFailed'))
            return
          }
          if (dropFileOnChat(file)) {
            flash('done', t('imageDone'))
            setImage(null)
            imageRef.current = null
            dragArmedRef.current = 0
            return
          }
          flash('error', t('imageFailed'))
        })
      }

      var status = state.phase === 'signin' ? t('signInState')
        : state.phase === 'ready' ? t('readyState')
          : state.phase === 'loading' ? t('loading')
            : state.phase === 'error' ? t('failed')
              : state.phase === 'unsupported' ? t('unsupported')
                : t('booting')

      if (swapped) {
        return h('div', { className: 'gptw-root' },
          h('div', { className: 'gptw-swapped' },
            h('span', { className: 'gptw-logo' }, GPTMark(26)),
            h('p', null, t('floatRunning')),
            h('button', {
              type: 'button',
              className: 'gptw-tool is-primary',
              onClick: function () { setFloatOpen(false) },
            }, t('floatBack'))))
      }

      // 浮窗实例用同一根标题栏（紧凑档）：图标按钮代替文字按钮，拖动区就在这条栏上，
      // 不再另开一条 —— 那会出现上下两条标题栏。
      var compact = !!(props && props.variant === 'float')
      var drag = compact && props ? props.drag : null
      var barProps = { className: 'gptw-bar' + (compact ? ' is-compact is-drag' : '') }
      if (drag && typeof drag.onPointerDown === 'function') {
        barProps.onPointerDown = drag.onPointerDown
        barProps.onPointerMove = drag.onPointerMove
        barProps.onPointerUp = drag.onPointerUp
        barProps.onPointerCancel = drag.onPointerUp
      }

      function action(kind, label, onClick, extra) {
        if (compact) {
          return h(IconButton, {
            title: label,
            path: GLYPH[kind],
            onClick: onClick,
            primary: extra && extra.primary === true,
          })
        }
        return h(ToolButton, {
          title: label,
          onClick: onClick,
          primary: extra && extra.primary === true,
          disabled: extra && extra.disabled === true,
        }, extra && extra.text ? extra.text : label)
      }

      return h('div', { className: 'gptw-root' },
        h('div', barProps,
          // 标题文字：侧栏里靠标签名识别，浮窗里需要一条自己的标题。
          h('span', { className: 'gptw-logo', title: t('title'), 'aria-label': t('title') }, GPTMark(15)),
          // 状态只留一个点：悬停看文字，省掉整句文案。
          h('span', {
            className: 'gptw-state is-' + state.phase,
            title: state.message || status,
            role: 'status',
            'aria-label': state.message || status,
          }, h('i', { className: 'gptw-dot' })),
          compact ? h('span', { className: 'gptw-float-title' }, t('floatTitle')) : null,
          h('span', { className: 'gptw-grow' }),
          notice.text !== ''
            ? h('span', { className: 'gptw-note is-' + notice.phase, title: notice.text }, notice.text)
            : null,
          sidebarInstance || mainInstance
            ? h(ToolButton, {
              title: t('floatOpenTitle'),
              primary: floatOpen,
              onClick: function () { toggleFloat() },
            }, t('floatOpen'))
            : null,
          image !== null
            ? h('button', {
              type: 'button',
              className: 'gptw-pill',
              title: image.name ? t('imageTitle') + ' · ' + image.name : t('imageTitle'),
              onClick: sendImage,
            }, h('i', null), compact ? t('imageShort') : t('imageBtn'))
            : null,
          action('send', t('sendTitle'), sendToDsh, { text: t('sendBtn'), disabled: state.phase === 'unsupported' }),
          state.phase === 'error'
            ? action('retry', t('retry'), function () { withView(function (view) { view.loadURL(HOME).catch(noop) }) }, { text: t('retry'), primary: true })
            : null,
          state.phase === 'signin'
            ? action('signIn', t('signIn'), function () { withView(function (view) { view.loadURL(SIGN_IN).catch(noop) }) }, { text: t('signIn'), primary: true })
            : null,
          action('reload', t('reload'), function () { withView(function (view) { view.reload() }) }, { text: t('reload') }),
          action('external', t('external'), function () {
            var url = null
            withView(function (view) { url = view.getURL() || null })
            window.open(url || HOME, '_blank')
          }, { text: t('external') }),
          compact
            ? h(IconButton, {
              title: props.fullscreen === true ? t('floatRestore') : t('floatFull'),
              path: props.fullscreen === true ? GLYPH.restore : GLYPH.full,
              onClick: props.onToggleFullscreen,
            })
            : null,
          mainInstance && !compact
            ? h(ToolButton, { title: t('panelBack'), onClick: props.onClose }, t('panelBack'))
            : null,
          compact
            ? h(IconButton, { title: t('floatClose'), path: GLYPH.close, onClick: props.onClose })
            : null),

        hintOpen && state.phase !== 'unsupported'
          ? h('div', { className: 'gptw-hint' },
            h('div', { className: 'gptw-hint-body' },
              h('b', null, t('hintTitle')),
              h('span', null, t('hintBody'))),
            h('button', { type: 'button', onClick: dismissHint }, t('hintOk')))
          : null,

        h('div', { className: 'gptw-stage', ref: stageRef },
          state.phase === 'unsupported'
            ? h('div', { className: 'gptw-overlay' },
              h('strong', null, t('unsupported')),
              h('p', null, t('unsupportedHint')))
            : state.phase === 'error'
              ? h('div', { className: 'gptw-overlay' },
                h('strong', null, t('failed')),
                h('p', null, state.message || t('errorFallback')),
                h('button', {
                  type: 'button',
                  className: 'gptw-tool is-primary',
                  onClick: function () { withView(function (view) { view.loadURL(HOME).catch(noop) }) },
                  style: { height: '26px', padding: '0 12px' },
                }, t('retry')))
              : null))
    }

    /** 左栏导航行与主区面板共用的 id（layout.selectPanel 认的就是它）。 */
    var PANEL_ID = 'gpt-web'
    /** layout 服务（点「回到会话」时清空 activePanelId）。 */
    var layoutService = null

    function closeMainPanel() {
      if (!layoutService || typeof layoutService.selectPanel !== 'function') return
      try { layoutService.selectPanel(null) } catch (error) { /* 面板已经卸了 */ }
    }

    // ──────────────────── 独立浮窗（不依附任何会话） ────────────────────
    //
    // 右侧栏是**会话的座位**：`rightbar` 的子树 `rightbar.session` 与
    // `sidebar.right.pane.tab` 都声明成 `scope: "session"`，没有会话就没有这棵子树 ——
    // 位置、开合、宽度全由宿主按会话管理，插件改不了它。所以「无会话也要能开」不能靠
    // 右侧栏，只能在 root 作用域里另开一扇门：`shell.overlay`（kind: list, scope: root,
    // 覆盖全窗口的浮层）放一个独立窗口，里面的面板与侧栏那套完全同源。
    //
    // 入口只有一处：会话面板工具条上的「浮窗」按钮（无会话时侧栏本来就打不开，
    // 所以那时也没有按钮 —— 面板不注册全局快捷键，避免抢用户按习惯的键）。

    var floatStore = { open: false, watchers: [] }

    /** 开关浮窗并通知所有订阅者（浮窗组件 + 侧栏里的按钮）。 */
    function setFloatOpen(open) {
      var next = open === true
      if (floatStore.open === next) return floatStore.open
      floatStore.open = next
      var watchers = floatStore.watchers.slice()
      for (var i = 0; i < watchers.length; i += 1) {
        try { watchers[i](next) } catch (error) { /* 单个组件出错不影响其它 */ }
      }
      return next
    }

    function toggleFloat() {
      return setFloatOpen(!floatStore.open)
    }

    /** 订阅浮窗开关状态。 */
    function useFloatOpen() {
      var [open, setOpen] = React.useState(floatStore.open)
      React.useEffect(function () {
        function watcher(next) { setOpen(next) }
        floatStore.watchers.push(watcher)
        setOpen(floatStore.open)
        return function () {
          var index = floatStore.watchers.indexOf(watcher)
          if (index >= 0) floatStore.watchers.splice(index, 1)
        }
      }, [])
      return open
    }

    function clampToViewport(value, min, max) {
      if (max < min) return min
      return Math.min(Math.max(value, min), max)
    }

    /** 浮窗最小尺寸：再小就放不下工具条与状态行了。 */
    var FLOAT_MIN = { width: 360, height: 300 }

    /** 拖动整体：只挪位置，尺寸不变（八向缩放的起点也用同一份 rect）。 */
    function rectAfterDrag(start, dx, dy, viewport) {
      return {
        x: clampToViewport(start.x + dx, 8, viewport.width - start.w - 8),
        y: clampToViewport(start.y + dy, 8, viewport.height - start.h - 8),
        w: start.w,
        h: start.h,
      }
    }

    /**
     * 按方向缩放：四条边各自独立，四个角等于相邻两条边同时生效。
     *   · 拖 w / n 是「改左上角 + 改尺寸」，右/下边保持不动
     *   · 拖 e / s 是只改右边 / 下边
     * 结果始终夹在视口里，且不小于 FLOAT_MIN。
     */
    function rectAfterResize(start, dir, dx, dy, viewport) {
      var left = start.x
      var top = start.y
      var right = start.x + start.w
      var bottom = start.y + start.h
      if (String(dir).indexOf('w') >= 0) left = clampToViewport(start.x + dx, 8, right - FLOAT_MIN.width)
      if (String(dir).indexOf('e') >= 0) right = clampToViewport(start.x + start.w + dx, left + FLOAT_MIN.width, viewport.width - 8)
      if (String(dir).indexOf('n') >= 0) top = clampToViewport(start.y + dy, 8, bottom - FLOAT_MIN.height)
      if (String(dir).indexOf('s') >= 0) bottom = clampToViewport(start.y + start.h + dy, top + FLOAT_MIN.height, viewport.height - 8)
      return { x: left, y: top, w: right - left, h: bottom - top }
    }

    /** 八个抓手：四条边 + 四个角。 */
    var FLOAT_GRIPS = ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']

    /**
     * 浮窗本体：面板 + 可拖动标题条 + 八向缩放 + 全屏。
     *
     * 位置与尺寸用同一份 `rect`（左上角 + 宽高）：拖动改 x/y，缩放按方向改边，
     * 这样四条边、四个角都只是「哪几条边跟着动」的差别，不会出现两套坐标系打架。
     * 未动过时是「锚定右上角」的默认尺寸，第一次拖动/缩放会先量出真实矩形再转成 rect。
     */
    function GptFloatWindow() {
      var open = useFloatOpen()
      var panelRef = React.useRef(null)
      var gestureRef = React.useRef(null)
      var [rect, setRect] = React.useState(null)
      var [full, setFull] = React.useState(false)

      // 全屏时按 Esc 还原（只在本窗口有焦点时触发；guest 里的按键到不了这里）。
      React.useEffect(function () {
        if (!full) return undefined
        function onKeyDown(event) {
          if (event && event.key === 'Escape') setFull(false)
        }
        window.addEventListener('keydown', onKeyDown, true)
        return function () { window.removeEventListener('keydown', onKeyDown, true) }
      }, [full])

      if (!open) return null

      function viewportSize() {
        return { width: window.innerWidth || 1024, height: window.innerHeight || 768 }
      }

      /** 当前真实矩形（默认态是 CSS 锚定的，只能量）。 */
      function measure() {
        var panel = panelRef.current
        if (!panel || typeof panel.getBoundingClientRect !== 'function') return null
        var box = panel.getBoundingClientRect()
        return { x: box.left, y: box.top, w: box.width, h: box.height }
      }

      /** 按在按钮上不算拖动（关闭/全屏要能正常点）。 */
      function isInteractive(target) {
        return !!(target && typeof target.closest === 'function' && target.closest('button'))
      }

      function beginGesture(event, mode, dir) {
        if (event.button !== 0) return
        if (mode === 'drag' && isInteractive(event.target)) return
        var start = measure()
        if (start === null) return
        event.preventDefault()
        event.stopPropagation()
        gestureRef.current = { mode: mode, dir: dir, px: event.clientX, py: event.clientY, start: start }
        if (event.currentTarget && typeof event.currentTarget.setPointerCapture === 'function') {
          try { event.currentTarget.setPointerCapture(event.pointerId) } catch (error) { /* 老壳 */ }
        }
      }

      function moveGesture(event) {
        var gesture = gestureRef.current
        if (!gesture || full) return
        var dx = event.clientX - gesture.px
        var dy = event.clientY - gesture.py
        var viewport = viewportSize()
        setRect(gesture.mode === 'drag'
          ? rectAfterDrag(gesture.start, dx, dy, viewport)
          : rectAfterResize(gesture.start, gesture.dir, dx, dy, viewport))
      }

      function endGesture() {
        gestureRef.current = null
      }

      // 默认（没动过）是右上角锚定；一旦拖动/缩放就转成绝对坐标。
      var defaultHeight = Math.min(720, (window.innerHeight || 900) - 96)
      var style = full
        ? undefined
        : rect === null
          ? { right: '16px', top: '64px', width: '460px', height: defaultHeight + 'px' }
          : { left: rect.x + 'px', top: rect.y + 'px', width: rect.w + 'px', height: rect.h + 'px' }

      var grips = full ? [] : FLOAT_GRIPS.map(function (dir) {
        return h('div', {
          key: dir,
          className: 'gptw-grip is-' + dir,
          'aria-hidden': true,
          onPointerDown: function (event) { beginGesture(event, 'resize', dir) },
          onPointerMove: moveGesture,
          onPointerUp: endGesture,
          onPointerCancel: endGesture,
        })
      })

      return h('div', {
        className: 'gptw-float' + (full ? ' is-full' : ''),
        role: 'dialog',
        'aria-label': t('floatTitle'),
        ref: panelRef,
        style: style,
      },
      h(ChatGPTPage, {
        variant: 'float',
        fullscreen: full,
        onClose: function () { setFull(false); setFloatOpen(false) },
        onToggleFullscreen: function () { setFull(!full) },
        drag: {
          onPointerDown: function (event) { beginGesture(event, 'drag') },
          onPointerMove: moveGesture,
          onPointerUp: endGesture,
        },
      }),
      grips)
    }

    // ────────────────────────────── 挂载 ──────────────────────────────

    function apply(ctx) {
      var probe = (window.__dshGptWeb = window.__dshGptWeb || {})
      probe.applied = true

      // 右侧栏服务（网页版里点链接 → 侧栏网页标签）。软取：缺席就退回系统浏览器。
      services.resolveSidebarRight = function () {
        return typeof ctx.get === 'function' ? ctx.get('sidebarRight') : undefined
      }
      try { services.sidebarRight = services.resolveSidebarRight() } catch (error) { services.sidebarRight = undefined }

      // 文案跟随宿主语言（设置 → 通用 → 语言），切换语言面板立刻生效。
      if (ctx.locale && typeof ctx.locale.register === 'function' && typeof ctx.locale.bind === 'function') {
        var LOCALE_NS = 'dsh-gpt-web'
        ctx.effect(function () { return ctx.locale.register(LOCALE_NS, COPY) }, 'dsh-gpt-web: locale')
        var bound = ctx.locale.bind(LOCALE_NS)
        t = function (key) {
          var value = bound(key)
          if (typeof value === 'string' && value !== key) return value
          var fallback = TEXT[key]
          return fallback === undefined ? key : fallback
        }
        probe.locale = 'bound'
      }

      var cssHold = injectCss()
      ctx.effect(function () { return function () { releaseCss(cssHold) } }, 'dsh-gpt-web: css')

      /** 打开（或聚焦）右侧栏的 ChatGPT 标签页。 */
      function openTab() {
        var right = ctx.get ? ctx.get('sidebarRight') : undefined
        if (right && typeof right.openTab === 'function') {
          try {
            right.openTab(TAB_KIND)
            return true
          } catch (error) {
            probe.openError = String((error && error.message) || error)
            return false
          }
        }
        probe.openError = 'sidebarRight 不可用'
        return false
      }
      probe.open = openTab
      // 调试/自检：控制台里 `__dshGptWeb.openLink('https://…')` 走一遍链接开侧栏。
      probe.openLink = openLinkInSidebar
      // 调试：控制台里 `__dshGptWeb.float(true)` 开关浮窗。
      probe.float = toggleFloat

      if (!ctx.slots || typeof ctx.slots.inject !== 'function') {
        probe.error = 'ctx.slots 不可用'
        return
      }

      // ① 标签页类型 + 右侧栏引导页入口
      ctx.effect(function () {
        return ctx.inject(['sidebarRightTabs'], function (scoped) {
          var tabs = scoped.get('sidebarRightTabs')
          if (!tabs || typeof tabs.register !== 'function') {
            probe.tabType = '服务未就绪'
            return
          }
          probe.tabType = 'registered'
          return tabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            title: function () { return t('title') },
            keepMounted: true,
            guide: [{
              id: 'open',
              order: 37,
              title: function () { return t('title') },
              description: function () { return t('desc') },
              icon: GPTMark,
            }],
          })
        })
      }, 'dsh-gpt-web: tab type')

      // ② 标签页内容
      ctx.effect(function () {
        return ctx.slots.inject('sidebar.right.pane.tab', function () {
          probe.tabBody = 'registered'
          return ctx.slots.register({
            name: 'sidebar.right.pane.tab',
            key: TAB_ID,
            inject: function (sessionId) { return { sessionId: sessionId } },
          }, ChatGPTPage)
        })
      }, 'dsh-gpt-web: tab body')

      // ③ 会话头部一键入口（不用先翻右侧栏的 +）
      ctx.effect(function () {
        return ctx.slots.inject('conversation.session.header.utilities', function () {
          probe.headerButton = 'registered'
          return ctx.slots.register({
            name: 'conversation.session.header.utilities',
            id: 'dsh-gpt-web:open',
            // 唯一值 8.6，紧贴 dsh-deepseek-web 的 8.4：这一行里 8 与 9 都被别的插件
            // 占着（pixel-room 8、think-flow 9、reply-visual 9.5），写整数只会排到
            // 别人旁边。两个网页版图标的 order 必须是一对相邻的唯一值。
            order: 8.6,
            registrant: 'dsh-gpt-web',
          }, function OpenGptButton() {
            return h('button', {
              type: 'button',
              className: 'gptw-open',
              title: t('openTitle'),
              'aria-label': t('openTitle'),
              onClick: openTab,
            }, GPTMark(15))
          })
        })
      }, 'dsh-gpt-web: open button')

      // ③.4 左栏导航行 + 主区面板：与会话无关的「真·侧边栏」入口。
      //      这一排（插件 / 插件市场 / 自动化任务 / 更多）读的就是 `sidebar.panellist`，
      //      每一项都配一个 `main` 槽里的同名面板；点行 → layout.selectPanel(id)。
      ctx.effect(function () {
        return ctx.inject(['layout'], function (scoped) {
          layoutService = scoped.layout
        })
      }, 'dsh-gpt-web: layout')

      ctx.effect(function () {
        return ctx.slots.inject('main', function () {
          probe.mainPanel = 'registered'
          var disposeMain = ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
          }, function GptMainPanel() {
            return h('div', { className: 'gptw-main' }, h(ChatGPTPage, { variant: 'main', onClose: closeMainPanel }))
          })
          return function () {
            if (typeof disposeMain === 'function') disposeMain()
            try {
              if (layoutService && layoutService.panelInfo && typeof layoutService.panelInfo.getSnapshot === 'function') {
                if (layoutService.panelInfo.getSnapshot().activePanelId === PANEL_ID) layoutService.selectPanel(null)
              }
            } catch (error) { /* layout 已经卸了 */ }
          }
        })
      }, 'dsh-gpt-web: main panel')

      ctx.effect(function () {
        return ctx.slots.inject('sidebar.panellist', function () {
          probe.navRow = 'registered'
          return ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 2,
            label: function () { return t('navLabel') },
          }, function GptNavGlyph(owner) {
            return GPTMark(owner && typeof owner.size === 'number' ? owner.size : 16)
          })
        })
      }, 'dsh-gpt-web: nav row')

      // ③.5 独立浮窗：root 作用域的 shell.overlay —— 不依附会话，没有会话也能开。
      ctx.effect(function () {
        return ctx.slots.inject('shell.overlay', function () {
          probe.floatWindow = 'registered'
          return ctx.slots.register({
            name: 'shell.overlay',
            id: 'dsh-gpt-web:float',
          }, GptFloatWindow)
        })
      }, 'dsh-gpt-web: float window')

      // ④ 自动打开：默认**关**（DeepSeek 面板已经会自动开一个，两个一起开太占资源）。
      //    想让它每次启动自动开：控制台执行
      //      localStorage.setItem('dsh-gpt-web:auto-open', 'on')
      ctx.effect(function () {
        var enabled = false
        try {
          enabled = window.localStorage.getItem(AUTO_OPEN_KEY) === 'on'
        } catch (e) { /* 隐私模式：按默认关处理 */ }
        if (!enabled) return undefined
        var timer = setTimeout(function () { openTab() }, 1500)
        return function () { clearTimeout(timer) }
      }, 'dsh-gpt-web: auto open')
    }

    exports.apply = apply
    /**
     * 硬依赖服务名。cordis 的 inject 是访问许可，不是可选项：活动中的插件 ctx 上读
     * `ctx.<service>` 时，若该服务不在 inject 里，会直接抛
     *   cannot get property "<service>" without inject
     * apply 当场失败 → fiber FAILED → 整个插件不激活（界面上什么都看不到）。
     *   · slots  —— ctx.slots.*（所有界面入口都走槽位注册）
     *   · locale —— ctx.locale.register / bind（文案跟随宿主语言）
     * 其余（sidebarRightTabs / sidebarRight）走 ctx.inject() 软依赖 + ctx.get()，
     * 服务缺席时插件照样能起来。
     */
    exports.inject = ['slots', 'locale']
    exports.__internals = {
      signInFromUrl: signInFromUrl,
      COPY: COPY,
      isAuthHost: isAuthHost,
      isInPlaceHost: isInPlaceHost,
      // 网页版里的链接 → 侧栏网页标签（tests/smoke.mjs 用）。
      LINK_CHANNEL: LINK_CHANNEL,
      externalLink: externalLink,
      openLinkInSidebar: openLinkInSidebar,
      linkBridgeScript: linkBridgeScript,
      linkRequestFromConsole: linkRequestFromConsole,
      // 图标（tests/smoke.mjs 用）。
      GPTMark: GPTMark,
      OPENAI_LOGO_PATH: OPENAI_LOGO_PATH,
      // 带入 DSH（tests/smoke.mjs 用）。
      guestTextScript: guestTextScript,
      parseGuestText: parseGuestText,
      insertIntoComposer: insertIntoComposer,
      copyText: copyText,
      // 图片桥（tests/smoke.mjs 用）。
      IMAGE_READY_CHANNEL: IMAGE_READY_CHANNEL,
      IMAGE_DRAG_CHANNEL: IMAGE_DRAG_CHANNEL,
      IMAGE_DRAG_WINDOW_MS: IMAGE_DRAG_WINDOW_MS,
      IMAGE_TTL_MS: IMAGE_TTL_MS,
      imageExt: imageExt,
      imageFileName: imageFileName,
      dataUrlToFile: dataUrlToFile,
      looksLikeImageDrag: looksLikeImageDrag,
      imageBridgeScript: imageBridgeScript,
      pullImageScript: pullImageScript,
      dropFileOnChat: dropFileOnChat,
      // 独立浮窗（tests/smoke.mjs 用）。
      GptFloatWindow: GptFloatWindow,
      FLOAT_GRIPS: FLOAT_GRIPS,
      FLOAT_MIN: FLOAT_MIN,
      rectAfterDrag: rectAfterDrag,
      rectAfterResize: rectAfterResize,
      ChatGPTPage: ChatGPTPage,
      PANEL_ID: PANEL_ID,
      setFloatOpen: setFloatOpen,
      toggleFloat: toggleFloat,
      floatStore: floatStore,
      // 常量（tests/smoke.mjs 用）。
      TAB_KIND: TAB_KIND,
      TAB_ID: TAB_ID,
      HOME: HOME,
      SIGN_IN: SIGN_IN,
      AUTO_OPEN_KEY: AUTO_OPEN_KEY,
      HINT_KEY: HINT_KEY,
    }

    return exports
  },
})
