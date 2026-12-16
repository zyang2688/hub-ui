# 工作原理

```
浏览器 ──→ 网关 127.0.0.1:4320 ──→ CloudCLI 后端 127.0.0.1:4321
             │  注入 web/ 的脚本            │
             │  /__local/ 下的接口          └─→ 终端 ─→ 托管进程 ─→ claude
             └─ 同一个进程：launcher.mjs
```

## 改上游代码的办法

`launcher.mjs` 用 Node 的 `module.registerHooks` 拦下模块加载，在内存里替换几段代码，再启动 CloudCLI。要改的地方都按原文查找：找不到就跳过那一项，打印一行“没找到 ××”，其他功能照常。所以上游换了版本也能启动，只是可能少几项功能。

网页的主程序也一样：网关把它取来，改好后换一个带 `?local=` 的地址发给浏览器，再用 import map 让其他代码块也指过去。

Agent SDK 换成了只会报错的空模块。所有对话都走终端里的 Claude Code。

## 终端为什么不会断

网页里的终端跑的是 `pty-client.mjs`，它连到一个独立的托管进程 `pty-holder.mjs`，真正的 `claude` 在托管进程里。Hub UI 停了，托管进程还在；重启时 `pty-hold.mjs` 把它们接回来。接回时让 Claude 重画屏幕，不回放旧的输出。

托管进程的 socket 在 `~/.hub-ui/holders/`，只有本用户能访问。

## 给 Claude 的工具

标签页里启动的 Claude 会带上一个本机的 MCP 服务（`/__local/mcp`）和一个 Stop 钩子（待办靠它接着做下一件）。这些写在启动参数里，不改你的 Claude Code 设置。每个 Claude 有自己的令牌。Claude 只能“提议”新会话，你在网页上点了才会启动。不想要的话，建一个空文件 `~/.hub-ui/no-session-tool`。

## 安全

- 网关和后端都只监听 127.0.0.1。
- 请求的 Host 必须是 localhost 或者 `allowedHosts` 里的名字，防止别的网站借你的浏览器访问。
- 读写数据的接口都要先登录。两个例外：安卓安装包的下载地址（默认没有文件）；文件预览用随机地址，地址本身就是凭证。
- 打开 Finder、终端窗口、读剪贴板里的文件，只接受这台电脑上打开的网页。

## 文件

| 位置 | 内容 |
|---|---|
| `launcher.mjs` | 主程序：改上游代码、网关、`/__local/` 接口 |
| `server/config.mjs` | 设置、路径、查找 claude 和 CloudCLI |
| `server/` 其他 | 一个文件一项功能，用途写在文件开头 |
| `web/` | 注入网页的脚本，没有构建步骤，刷新网页就生效。`viewer.html` 是文件预览页 |
| `bin/claude` | 标签页里的 `claude` 先到这里，判断该恢复还是接上后台会话 |
| `brand/` | 图标 |
| `scripts/` | `hub-ui` 命令、自动启动的模板、扫描脚本 |

`~/.hub-ui/` 里：`config.json` 设置，`cloudcli.db` 账号和项目列表，`search.db` 搜索索引（删了会重建），`todos.json` 待办，`logs/` 自动启动时的日志。

## 跟上游新版本

1. 改 `package.json` 里 CloudCLI 的版本，运行 `npm install`。
2. 运行 `npm test`。它会在临时目录里启动一次，有对不上的补丁就失败，并列出是哪几处。
3. 对照新代码改好，再在浏览器里试终端、阅读视图、重启接回。

发布前运行 `npm run scan`，检查有没有密钥和个人信息。自己要查的词（主机名、域名等）一行一个写进 `.scan-words`，这个文件不会提交。
