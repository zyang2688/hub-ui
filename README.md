# Hub UI

给 [Claude Code](https://code.claude.com/docs/en/overview) 用的网页界面：在浏览器里同时开多个 Claude Code 终端，用好读的版式看对话，手机上也能用。

基于 CloudCLI UI (https://github.com/siteboon/claudecodeui) 修改，是非官方的修改版，与 Siteboon 和 Anthropic 都没有关系。界面文字是中文。

![阅读视图](docs/images/reader.png)

## 能做什么

- **阅读视图**：把终端里的对话排成普通网页，表格、代码、工具调用都能展开看。和终端是同一个对话，随时切换。
- **终端不会断**：关掉网页、重启 Hub UI，正在运行的 Claude 都接着跑，回来时自动接上。
- **多个对话并排**：每个对话一个标签，侧边栏看得到哪个在忙、哪个在等你确认。标签可以成组保存，下次一起恢复。
- **待办**：给一个对话排好几件事，Claude 做完一件接着做下一件。
- **全局搜索**：在所有历史对话和记忆文件里找，支持中文。
- **引用会话**：在一个对话里提到另一个，Claude 能去看它，也能给它发消息。
- **Rewind**：在网页上退回到之前的某条消息。
- **侧边终端和远程目录**：旁边开普通终端；把 SSH 服务器上的文件夹加进文件列表，直接打开、编辑。
- **用量**：看套餐额度用了多少（用 API 密钥时没有这项）。
- **给 Claude 的工具**：Claude 可以提议新开一个会话、在网页上打开文件、把命令填进终端等你运行。

| 主页 | 侧边栏 | 手机 |
|---|---|---|
| ![主页](docs/images/home.png) | ![侧边栏](docs/images/side.png) | ![手机](docs/images/phone.png) |

只保留了终端这一种对话方式：上游通过 Agent SDK 聊天的功能关掉了，Codex、Cursor 等其他工具也不支持。

## 需要什么

| | |
|---|---|
| 系统 | macOS 或 Linux。Windows 不支持 |
| Node | 22.15 或更新 |
| Claude Code | 先在终端里运行 `claude`，登录好，能正常对话 |
| 磁盘 | 约 1.3 GB，几乎都是上游的依赖 |

Hub UI 只是给 Claude Code 接了一个网页界面，不管 Claude 的登录，用的就是你在终端里登录好的那个 `claude`。

上游 CloudCLI 固定用 1.37.7，装在程序自己的文件夹里，不影响你另外装的 CloudCLI。

测试过的环境：

- macOS 26（Apple 芯片）+ Node 24
- Debian 12（arm64，在 Docker 里）+ Node 22 和 24

都测了从头安装、打开网页、对话、重启后接回、自动启动。对话用的是真的 Claude Code，接的是模拟的接口，没有用真实账号测过从头安装的版本。没有测过 Intel 的 Mac、x64 的 Linux 和 WSL。

## 安装

```bash
curl -fsSL https://raw.githubusercontent.com/zyang2688/hub-ui/main/install.sh | sh
```

想先看看代码再装：

```bash
git clone https://github.com/zyang2688/hub-ui.git
cd hub-ui
./install.sh
```

装好后运行 `hub-ui start`，打开 <http://localhost:4320>。第一次会让你建一个用户名和密码，这是网页自己的，和 Claude 账号无关，只存在这台电脑上。

想登录电脑后自动启动（可选）：

```bash
hub-ui autostart on     # 取消用 autostart off
```

界面默认是中文。来自上游的部分可以在设置里换语言，Hub UI 加的部分只有中文。

## 更新和卸载

```bash
hub-ui update             # 更新
hub-ui doctor             # 出问题时先看这个
hub-ui uninstall          # 卸载，保留设置和数据
hub-ui uninstall --data   # 连设置和数据一起删
```

卸载的最后一步是自己删掉程序文件夹，命令会告诉你在哪。Claude Code 和它的对话记录不会动。

## 设置

都写在 `~/.hub-ui/config.json`，没有这个文件就全部用默认值。改完重启生效。

```json
{
  "port": 4320,
  "name": "Hub UI",
  "claude": "/opt/homebrew/bin/claude",
  "allowedHosts": []
}
```

| 名字 | 作用 |
|---|---|
| `port` | 网页的端口，默认 4320。它后面一个端口给内部后端用，也可以用 `backendPort` 单独指定 |
| `name` | 界面上显示的名字 |
| `claude` | `claude` 命令的完整路径，不写就自动找 |
| `allowedHosts` | 除了 localhost，还允许用哪些主机名或 IP 打开 |
| `tailscale` | 见下面 |

## 在手机或别的电脑上用

> **注意**：登录进来的人等于能在你的电脑上运行任何命令。不要把端口直接开到公网。

默认只有本机能打开。别的电脑可以用 SSH 转发：

```bash
ssh -L 4320:localhost:4320 你的电脑
```

手机上推荐用 [Tailscale](https://tailscale.com)。先在 `config.json` 里加上这台电脑在 Tailscale 里的名字和 IP：

```json
{
  "allowedHosts": ["my-mac", "100.x.y.z"],
  "tailscale": { "enabled": true }
}
```

重启 Hub UI，再运行：

```bash
tailscale serve --bg --tcp 4320 --proxy-protocol 1 tcp://127.0.0.1:4322
```

然后在手机上打开 `http://my-mac:4320`，可以加到主屏幕。

安卓手机上如果 VPN 位置已经被别的软件占着，可以用 [Hub UI 安卓 App](https://github.com/zyang2688/hub-ui-android)，它自己连 Tailscale，不占用系统 VPN。要自己编译。

## 常见问题

**提示“没找到 claude 命令”**
先在终端里确认 `claude` 能用。能用但还是找不到，就运行 `which claude`，把结果写进 `config.json` 的 `claude`。

**提示“没找到 ××，CloudCLI 可能已升级”**
装的上游版本不是 1.37.7。在程序文件夹里运行 `npm ci`。

**看到“CloudCLI UI 有可用更新”的提示**
不用理它，那是上游自己的提示。Hub UI 会在测试过之后跟进新版本，用 `hub-ui update` 更新。

**换了 Node 版本后不能自动启动**
自动启动记的是当时 Node 的完整路径。再运行一次 `hub-ui autostart on`。

**登录后自动启动的 Claude 找不到某个命令**
自动启动记的是当时终端里的 `PATH`。装了新工具后，也是再运行一次 `hub-ui autostart on`。

**忘了密码**
停掉 Hub UI，删除 `~/.hub-ui/cloudcli.db*` 这几个文件，再启动时重新建。会丢掉项目列表的整理和收藏，对话记录不受影响。

**Linux 上少了哪些功能**
在 Finder 里显示、用系统的终端窗口打开、粘贴在 Finder 里复制的文件，这些只有 macOS 有，Linux 上不显示。

**它会改动哪些地方**
自己的数据在 `~/.hub-ui`。Claude Code 的对话记录在 `~/.claude`，只读不写。上游 CloudCLI 启动时还会建 `~/.cloudcli`、`~/.claude-code-ui`、`~/.codex`、`~/.cursor` 几个文件夹。

## 工作原理

Hub UI 启动时加载 npm 上原版的 CloudCLI，在内存里改掉几处代码，前面再加一个只监听本机的网关，往网页里注入自己的脚本。磁盘上的上游文件不变。详细的说明和每个文件的用途在 [docs/how-it-works.md](docs/how-it-works.md)。

## 许可证

[AGPL-3.0-or-later](LICENSE)。本项目是 CloudCLI UI (https://github.com/siteboon/claudecodeui) 的非官方修改版，版权和来源说明见 [NOTICE](NOTICE)。Claude 和 Claude Code 是 Anthropic 的商标，这里只用来说明配合什么使用。

---

**In English**: Hub UI is an unofficial web interface for Claude Code, based on CloudCLI UI (https://github.com/siteboon/claudecodeui). It runs several Claude Code terminals side by side in the browser, shows each conversation in a readable layout, and keeps sessions running when the page or the server restarts. The interface is in Chinese. Requires macOS or Linux, Node 22.15+ and an installed, signed-in Claude Code. Install with the command above, run `hub-ui start`, and open http://localhost:4320. Not affiliated with Siteboon or Anthropic. Licensed under AGPL-3.0-or-later.
