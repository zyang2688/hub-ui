// Shell 顶部两个按钮改名，配合 launcher.mjs 改过的行为：
// - Restart → Refresh：Claude 还在运行时只是重新接上并重画，不再结束它（见 tabs.mjs 的 reuseOnRestart）。
// - Disconnect → Exit：结束这个 Claude 并关掉标签（点击在 workspace-ui.js 里接管）。
// 文字在主程序的翻译表里，这里替换英文和简体中文两份；对不上就跳过，按钮照常工作，只是名字不变。

const REPLACEMENTS = [
  [
    'disconnect:"Disconnect",disconnectTitle:"Disconnect from shell",restart:"Restart",restartTitle:"Restart Shell"',
    'disconnect:"Exit",disconnectTitle:"Exit Claude and close this tab (ends the shell)",restart:"Refresh",restartTitle:"Reconnect to the running shell (does not restart it)"',
  ],
  ['restarting:"Restarting..."', 'restarting:"Refreshing..."'],
  [
    'disconnect:"断开连接",disconnectTitle:"断开 Shell 连接",restart:"重启",restartTitle:"重启 Shell（请先断开连接）"',
    'disconnect:"退出",disconnectTitle:"退出 Claude 并关闭这个标签（结束终端）",restart:"刷新",restartTitle:"重新接上正在运行的终端（不会重启）"',
  ],
];

/** 改主程序里的按钮文字。 */
export function patchShellLabels(source) {
  let result = source;
  for (const [from, to] of REPLACEMENTS) {
    if (result.split(from).length !== 2) {
      console.error(`[shell-labels] 没找到按钮文字 ${from.slice(0, 40)}…，CloudCLI 可能已升级；本次跳过这一处。`);
      continue;
    }
    result = result.replace(from, () => to);
  }
  return result;
}
