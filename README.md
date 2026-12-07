# dsh-gpt-web

在 DSH 里直接打开 **ChatGPT 网页版**（`https://chatgpt.com`）：右侧栏一个标签页，
登录后照常聊天，不跳系统浏览器、不依赖 API Key。

```
右侧栏「+」→ ChatGPT 网页版      （或）会话标题栏的 OpenAI 标志按钮
面板工具条的「浮窗」→ 弹成独立窗口（不依附会话，切会话也不关）
```

和姊妹插件 [dsh-deepseek-web](../dsh-deepseek-web) 同一套做法、同一套视觉语汇
（面板内标识同为官方品牌标志），两个可以同时装，图标在引导页和标题栏里**成对相邻**。

文案跟随 DSH 的语言设置（`ctx.locale.register` + `bind`，切换语言即时生效）。
面板标题栏不写标题文字，只剩**图标 + 一颗状态点**：绿=网页版已连上、黄=未登录/登录中、
红=加载失败、灰=启动中；完整文字在悬停提示里（`title` / `aria-label`），面板身份由侧栏标签名承载。

## 它怎么做到的

- chatgpt.com 回 `Content-Security-Policy: frame-ancestors 'none'`，**iframe 一定被拒**；
  唯一能内嵌的路是桌面壳批准的 Electron `<webview>` guest。
- 本插件调用桌面壳暴露的 `window.dshDesktop.browser`（`protocolVersion === 1`）：
  `acquire(workspace)` 拿一张租约 → 建 `<webview name=lease partition=partition src="about:blank#lease">`
  → `dom-ready` 后 `loadURL(...)`。主进程在 `will-attach-webview` 里逐项校验，租约之外一律拒绝挂载。
- guest 跑在独立沙箱里：`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`，
  没有 preload、没有下载、没有权限授予（摄像头/麦克风/剪贴板读取/通知一律拒绝）——
  网页拿不到 DSH 的任何东西。

分区键是 `dsh-gpt-web`，和 DeepSeek 面板的分区互不干扰，两边各登各的账号。

## 「带入 DSH」

工具条上的**带入 DSH** 把网页里的文字送进 DSH 的输入框，用来「让 DSH 接着聊网页里的那段内容」：

1. 优先取网页里**当前选中的文字**；
2. 没选中就取**最后一条回答**（`[data-message-author-role="assistant"]`）；
3. 都没有就把整页正文截 12000 字带走。

落点：宿主渲染进程的输入框（`[data-composer-input]`，Lexical contenteditable）。
用 `insertText` 填进去，并用 `textContent` 变化**验证**是否真的填上了；
填不进去就复制到剪贴板（提示「已复制到剪贴板」），绝不谎报成功。

> 为什么不学 DeepSeek 面板做「一键导入会话」：DSH 唯一支持的外来会话入口是官方
> `@deepseek-ai/dsh-deepseek-chat-import`，它只吃 DeepSeek 官网的导出 ZIP。ChatGPT 的
> 会话没有对应的导入器，硬塞只会写坏会话，所以这里只做「把文字带过去」。

## 独立浮窗（不依附会话）

右侧栏打不开的问题有明确的结构原因：`rightbar` 的子树 `rightbar.session`，以及标签页内容槽
`sidebar.right.pane.tab`，都声明成 **`scope: "session"`** —— 右侧栏是「会话的座位」，没有会话就
没有这棵子树，开合、宽度、选中标签全由宿主按会话管理。**这不是插件能改的**：我们注册的是
座位里的标签页，座位本身不属于我们。

所以面板另有一扇不依附会话的门：

- 浮窗挂在 **`shell.overlay`**（`kind: list, scope: root`，覆盖整个窗口的浮层）里，
  没有会话、刚启动、切会话时都不会被关掉。
- 入口有两个：
  1. **左侧栏导航行「ChatGPT 网页版」**（`sidebar.panellist` 列表项 + 同名 `main` 面板，
     和「插件市场」完全同一机制）—— 与会话无关，**没有会话、刚启动时也在**；
     点它就在中间区域打开一个整幅面板，工具条上的「回到会话」返回对话；
  2. 面板工具条的「浮窗」按钮（面板已经打开时的一键弹窗）。
- 弹出去后侧栏显示占位卡片和「收回侧栏」。
- **只有一条标题栏**：浮窗直接复用面板那条工具栏（紧凑档：`带入 DSH` 保留文字，其余换成
  图标按钮：刷新 / 在浏览器打开 / 全屏 / 关闭），不再叠一条窗口标题栏。
- **可拖动**：按在标题条空白处拖；按在按钮上不算拖动。
- **可调大小**：**四条边 + 四个角共 8 个抓手**都能拖 —— 边只改一个方向，角同时改两个方向；
  拖左/上边会同时改位置和尺寸（右/下边保持不动）。最小 360×300，最大夹在窗口边缘内。
- **可全屏**：标题条的全屏按钮铺满整个应用窗口，Esc 或再点一次「还原」退出。
- **同一时刻只保留一份网页进程**：浮窗开着时，侧栏那个标签页显示占位卡片，
  不会在同一个账号分区里开两份 chatgpt.com。
- 本插件**不注册任何全局快捷键**，不会出现在「设置 → 快捷键」里，也不抢按键。

## 把 ChatGPT 的图拖进 DSH 会话

在网页里的**图片上按住，拖到 DSH 的会话区松手** —— 图就直接变成那条会话的附件，
和从 Finder 拖进来的文件一样（缩略图、上传、后续对话都走 DSH 自己的管线）。

- **整块会话区都认**：消息列表、输入框、会话空白处，落在哪儿都算（接管监听挂在 window 的
  capture 阶段，`dragenter` / `dragover` / `drop` 三步都接管，所以从进入窗口那一刻就允许投放）。
- **同一张图可以反复拖**：每次 `dragstart` 都会重新播报一遍当前这张图 —— 送出去之后宿主的
  状态会清空，不重新播报的话第二次拖同一张图就唤不醒它（会退化成原生拖拽，把 `blob:` 地址
  当文字插进输入框）。
- 也可以点工具条上那颗「带入图片」胶囊（只有抓到图时才会出现）。

### 为什么需要一条字节通道

ChatGPT 生成/上传的图在页面上是 `blob:https://chatgpt.com/…`。guest 与宿主是两个进程、
两个 origin，blob 地址出了 guest 就解析不了：原生拖拽能跨过窗口边界，但带过去的只有一个
**宿主读不到的地址**，而 DSH 的 `file-drag` 只收真正的 `File` —— 这就是「拖过去什么都不
发生」的原因。于是分两步：

1. **guest 侧**（`imageBridgeScript`）：在图上 `pointerdown` / `dragstart` 时
   `fetch(当前图 src)` → `FileReader.readAsDataURL` → 存进 `window.__dshGptImage`，
   并用 console 通道只报一句元信息（`dsh-gpt-web:image-ready:`、`dsh-gpt-web:image-drag:`）。
   图常被包在可拖拽的卡片里（`dragstart` 的 target 是包裹层而不是 `img`），所以按
   `elementFromPoint` → 祖先里找 `img` → 包裹层里**唯一一张图**的顺序定位。
2. **宿主侧**：接住 drop（或点按钮）时用 `executeJavaScript` 把 dataURL 拉回来
   （`pullImageScript`，还没好就短轮询 12×120ms）→ 还原成 `File`（`dataUrlToFile`）→
   在 `[data-composer-input]` 上按真实拖放顺序合成 `dragenter → dragover → drop`
   （`dropFileOnChat`，`DataTransfer` 里放真文件）→ 冒泡到 DSH 的「外部文件」投放层，
   附件由它自己建。只发孤零零一个 drop 不行：投放层要挨一下 dragover 才会进入接收状态。

### 守卫

- **只接管真正的图拖拽**：drop 期间没有 `Files`、但带 `text/html` / `text/uri-list`，
  且 12 秒内刚从图上开始拖过（`IMAGE_DRAG_WINDOW_MS`）。普通链接拖拽、真实文件拖放都不碰。
- 只认 `data:image/…;base64,`；`data:text/html`、坏 base64、0 字节一律拒绝。
- 图的有效期 5 分钟（`IMAGE_TTL_MS`），送出去就清空，不会拿旧图误替新拖拽。
- 图片字节全程留在本机进程内，不落地、不上传。

### 边界

- 图片得在**页面里能 fetch 到**：同源 `blob:` 一定行；`files.oaiusercontent.com` 这类跨域
  图源如果没有 CORS 头，抓不到 —— 此时没有「带入图片」按钮，也接不住拖拽（只能右键复制后粘贴）。
- 十几 MB 的大图会明显慢一拍（base64 + 内存往返），仍在可用范围。

## 网页版里的链接：点一下就开在右侧栏

回答里的外链**不被吞掉**：点一下，DSH 就在右侧栏开一个自带的「网页」标签页显示它——
地址栏、前进后退、切走再回来都还在，ChatGPT 那个标签页原样留在旁边。

两条路都接了：

1. **`window.open` 弹窗**：桌面壳按租约把弹窗请求转给租约持有者（本插件，走
   `dshDesktop.browser.onOpenRequested`），我们把它交给右侧栏网页标签。
2. **`<a href>` 同标签跳转**：`dom-ready` 时往 guest 注入一段捕获阶段监听，跨站 http(s)
   链接就地拦下、经 `console-message` 回传给宿主，同样开成侧栏网页标签。

守卫一：只放行 `http(s)` 且不带账号密码的 URL；`javascript:`/`file:`/`data:` 一律丢弃。

守卫二：**身份站点一律不拦**。`auth.openai.com`、`auth0.openai.com`、`accounts.google.com`、
`appleid.apple.com`、`login.microsoftonline.com`、`login.live.com`、`challenges.cloudflare.com`
（含子域）留在原地跳转——把登录跳转搬进侧栏网页标签，等于把登录流程切断。`chatgpt.com`
站内路由本来就不拦；`openai.com` 之类的**普通外链不在白名单里**，照常开侧栏网页标签。

## 登录态能保持多久

| 场景 | 结果 |
| --- | --- |
| 关掉标签页再打开 | 仍登录（分区按 workspace 常驻于本次进程） |
| 切换会话 / 切换右侧栏标签 | 仍登录（标签页 `keepMounted`） |
| **退出 DSH 再启动** | **需要重新登录** |

这是本插件和 DeepSeek 面板最大的差别，原因是硬限制，不是没做：

- ChatGPT 的会话是 **HttpOnly Cookie**（`__Secure-next-auth.session-token`），
  `document.cookie` 读不到，也就存不下来、写不回去；
- 桌面壳给侧栏网页发的是**内存分区**（`dsh-sidebar-browser-<uuid>`，没有 `persist:` 前缀），
  进程一退 Cookie 和 localStorage 一起没。分区由主进程签发，插件改不了。

DeepSeek 面板能跨重启续期，是因为它的登录凭据在 `localStorage.userToken`（JS 可读）。
ChatGPT 没有这个前提，所以面板里第一屏就如实写了「重启后需要重新登录」。

## 已知边界

- 只在 **DSH 桌面版**可用：Web 版 DSH 没有 `dshDesktop.browser`，面板会给出说明而不是白屏。
- **Google / Apple / 微软 单点登录走不通**：那是弹窗 + `postMessage` 回跳，主进程把 guest 的
  弹窗一律拒绝（`setWindowOpenHandler` → `deny`）。点这类按钮会提示「请改用邮箱 + 密码登录」。
- **Cloudflare**：guest 的 UA 摘掉 `Electron/x`、`DeepSeek Harness/x` 两个 token（保留真实
  Chromium 版本），但 chatgpt.com 的风控仍有可能弹 Turnstile 人机校验；沙箱 guest 没有
  平台认证器，极少数情况下会卡在那一屏。
- 不授予任何浏览器权限：语音输入、摄像头、通知、剪贴板读取、下载在网页版里都不可用
  （网页里点「导出数据」之类的下载会被主进程拦掉）。
- 自动打开默认**关**：DeepSeek 面板已经会在启动时自动开一个，再开一个 ChatGPT 太重。
  想让它也自动开：

  ```js
  localStorage.setItem('dsh-gpt-web:auto-open', 'on')
  ```

- 想关掉第一屏那条登录说明：`localStorage.setItem('dsh-gpt-web:hint-dismissed', '1')`。

## 装配

```jsonc
// profile package.json
"dependencies": { "@yfwu2020/dsh-gpt-web": "link:/path/to/dsh-gpt-web" },
"dsh": { "profile": { "bundles": [ ..., "@yfwu2020/dsh-gpt-web" ] } }
```

或把 `cordis.patch.yml` 里的 insert 行并进 profile 的 patch；也可以直接
`dev_install_package` / `dev_inject_plugin` 热装配（免重启）。

## 构建与自检

```sh
npm install
npm run build   # src/client/index.js -> lib/client.js（ModuleLoader 懒加载格式）
npm test        # 离线冒烟：假 window/ctx 跑一遍 apply，校验注册结果
```

冒烟覆盖：标签页类型与引导位、两个槽位注册、中英文案、样式前缀与主题 token、
官方标志几何（路径 = 官方原始 d、铺满画布）、图片桥（dataURL→File、拖拽判定、合成 drop）、状态判定、登录白名单、链接放行规则、取字脚本、输入框填入的失败路径、
面板组件可渲染。

## 文件

| 文件 | 作用 |
| --- | --- |
| `index.js` | 宿主半，只有 `apply()` 与 `name`（bundle patch 的落点；宿主侧无操作） |
| `src/client/index.js` | 客户端半全部逻辑（webview 租约、状态、链接桥、带入 DSH、图片桥、图标、文案、样式） |
| `lib/client.js` | `npm run build` 产物，页面按 `./client` 导出加载它 |
| `cordis.patch.yml` | bundle patch：把 `gpt-web` 这条 entry 插进 loader 树 |
| `icon.svg` | 插件卡片图标：OpenAI 官方标志（24×24 原始路径），铺满卡片 |
| `tests/smoke.mjs` | 离线冒烟 |

## 和 DeepSeek 图标成对

两个图标**不共用同一个框**，这是量出来的结论：DeepSeek 是「官方鲸鱼 + 地址栏」
（57×42 的扁标志铺满内容区），而这个图标是纯官方花结铺满画布（0.9 ≈ 57.6/64）。
把花结塞进 DeepSeek 那套框里时只剩 40/64，15px 的标题栏按钮上读不出来 —— 方形标志
和扁的标志没法共用一套框，所以宁可不同框。

为了让它们在**会话标题栏**那一行里必然相邻，两者用了唯一且相邻的 `order`：

| 插件 | 标题栏 order | 引导页 order |
| --- | --- | --- |
| `dsh-deepseek-web` | 8.4 | 36 |
| `dsh-gpt-web` | 8.6 | 37 |

同一行里 8 被 `dsh-pixel-room` 占着、9 被 `dsh-think-flow`、9.5 被 `dsh-reply-visual`、
10 被 `dsh-better-sidebar` 的停靠开关占着 —— 写整数会排到别人旁边，所以两边都取唯一的小数值。
**改任何一个的值都要成对改**，否则中间会插进别人的图标。
