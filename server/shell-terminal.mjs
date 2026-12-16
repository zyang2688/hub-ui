// 让页面脚本拿到 Shell 的 xterm 实例。
// 主程序建好终端后不对外提供它，这里在打开终端的地方加一次回调，交给 ui.js 的 __cloudcliTerminalOpened：
// 修拖动选字中断、Cmd 快捷键。对不上就跳过，Shell 照常工作，只是没有这些修正。

// terminal.open(container),ref.current=installMobileTerminalSelection(terminal,container,{onFontSizeChange…
const OPEN = /([\w$]+)\.open\(([\w$]+)\),(?=[\w$]+\.current=[\w$]+\(\1,\2,\{onFontSizeChange)/g;

/** 改主程序里打开终端的那一处。 */
export function patchTerminalOpen(source) {
  const matches = [...source.matchAll(OPEN)];
  if (matches.length !== 1) {
    console.error(`[shell-terminal] 主程序里打开终端的代码找到 ${matches.length} 处，CloudCLI 可能已升级；本次跳过这项修正。`);
    return source;
  }
  const [whole, terminal] = matches[0];
  return source.replace(whole, () => `${whole}globalThis.__cloudcliTerminalOpened?.(${terminal}),`);
}

// ---------- 终端里的网址链接 ----------
// xterm 的网址链接只在空格和英文标点处结束，“（http://127.0.0.1:8860/）换成……”会一直连到行尾，点开的地址也是错的。
// 改成遇到中文、中文标点（）。，等）、全角符号和中文引号也结束。网址里直接写汉字的（少见）会在第一个汉字前截断。
const CJK_STOP = String.raw`‘-‟…⺀-鿿가-힯豈-﫿︰-﹏＀-￯`;
const URL_REGEX = String.raw`/(https?|HTTPS?):[/]{2}[^\s"'!*(){}|\\\^<>` + '`' + String.raw`]*[^\s"':,.!?{}|\\\^~\[\]` + '`' + '()<>]/';

/** 改主程序里 xterm 的网址规则。 */
export function patchUrlRegex(source) {
  const count = source.split(URL_REGEX).length - 1;
  if (count !== 1) {
    console.error(`[shell-terminal] 终端网址规则找到 ${count} 处，CloudCLI 可能已升级；本次跳过这项修正。`);
    return source;
  }
  const patched = URL_REGEX.replace(/<>`\]\*\[/, '<>`' + CJK_STOP + ']*[').replace(/\(\)<>\]\/$/, '()<>' + CJK_STOP + ']/');
  return source.replace(URL_REGEX, () => patched);
}

// /clear、新对话第一次有了会话 ID 时，网页跟到新会话的地址（见 ui.js 的 followShell、workspace-ui.js 的 followNewSession）。
// 终端还是同一个，但主程序只要选中的会话 ID 一变就断开 Shell 重连，Claude 再整屏重画，要卡一会儿。
// 这里在断开前问一下网页：是它自己跟过去的（window.__cloudcliKeepShell(旧 ID, 新 ID) 为真）就不断开。
const KEEP_SHELL = /const ([\w$]+)=([\w$]+)\?\.id\?\?null;([\w$]+)\.current!==\1&&([\w$]+)&&([\w$]+)\(\),\3\.current=\1\}/g;

export function patchKeepShell(source) {
  const found = source.match(KEEP_SHELL) || [];
  if (found.length !== 1) {
    console.error(`[shell-terminal] 切换会话时断开 Shell 的代码找到 ${found.length} 处，CloudCLI 可能已升级；本次跳过这项修正。`);
    return source;
  }
  return source.replace(KEEP_SHELL, (match, id, session, last, ready, disconnect) =>
    `const ${id}=${session}?.id??null;${last}.current!==${id}&&${ready}&&!(window.__cloudcliKeepShell&&window.__cloudcliKeepShell(${last}.current,${id}))&&${disconnect}(),${last}.current=${id}}`);
}
