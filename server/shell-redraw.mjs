// 重新接回 Claude 终端时，让画面重画，而不是回放历史输出。
//
// CloudCLI 接回已有终端时，会把这个终端攒下的原始输出（最多 5000 段）原样回放给网页。
// Claude Code 是全屏界面，这些输出是在不同窗口大小下画的，夹着大量光标跳转，回放到一个
// 新的 xterm 里就会文字重叠、滚动错乱。标签页让终端长期在后台运行，切回来时几乎都会接回，
// 问题就很明显。缓存满了以后，开头切换全屏、开启鼠标滚轮的那几条控制序列也被挤掉了。
//
// 改成：清空网页终端，恢复 Claude 当前开着的终端模式（全屏、鼠标、括号粘贴、光标），
// 再改一下终端大小让 Claude 收到 SIGWINCH，按网页现在的大小把整个界面重画一遍。
// 只用于 Claude 终端；普通 Shell 仍按原样回放。
import { isClaudePty } from './shell-follow.mjs';

// 只记录接回时需要恢复的模式。2026（同步输出）不恢复：只剩开没有关会让网页一直不刷新。
const ALT_SCREEN = [1049, 1047, 47];
const TRACKED = new Set([...ALT_SCREEN, 1, 25, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 2004]);
const DECSET = /\x1b\[\?([\d;]+)([hl])/g;
const modesByPty = new WeakMap(); // pty -> Map<模式, 是否开启>
const REDRAW_DELAY_MS = 80;

/** 终端启动时调用：从输出里记下各个模式最后的开关状态。 */
export function trackPty(pty) {
  if (!pty || modesByPty.has(pty)) {
    return;
  }
  const modes = new Map();
  modesByPty.set(pty, modes);
  pty.onData((chunk) => {
    if (typeof chunk !== 'string' || !chunk.includes('\x1b[?')) {
      return;
    }
    for (const [, list, flag] of chunk.matchAll(DECSET)) {
      for (const part of list.split(';')) {
        const mode = Number(part);
        if (TRACKED.has(mode)) {
          modes.set(mode, flag === 'h');
        }
      }
    }
  });
}

/** 要发给网页的开头：全部重置，再按 Claude 当前的状态打开各个模式（全屏要最先）。 */
export function restoreSequence(modes) {
  let out = '\x1bc';
  const ordered = [...modes].sort(([a], [b]) => Number(ALT_SCREEN.includes(b)) - Number(ALT_SCREEN.includes(a)));
  for (const [mode, on] of ordered) {
    if (mode === 25) {
      out += on ? '' : '\x1b[?25l'; // 光标重置后默认显示，只需处理隐藏
    } else if (on) {
      out += `\x1b[?${mode}h`;
    }
  }
  return out;
}

const validSize = (value) => Number.isInteger(value) && value > 1 && value < 1000;

/** 新接上的画面开头要发的内容：清空并恢复 Claude 当前的终端模式。没记录过就只清空。 */
export function restoreFor(pty) {
  const modes = pty && modesByPty.get(pty);
  return modes ? restoreSequence(modes) : '\x1bc';
}

/** 把终端改成 cols×rows，让 Claude 收到 SIGWINCH 按新大小重画；大小没变就先缩一行再改回来。 */
export function resizeAndRedraw(pty, cols, rows) {
  const width = validSize(cols) ? cols : pty.cols;
  const height = validSize(rows) ? rows : pty.rows;
  try {
    if (pty.cols === width && pty.rows === height) {
      const shrunk = Math.max(height - 1, 2);
      pty.resize(width, shrunk);
      setTimeout(() => {
        // 等待期间网页又发来新大小的话，以新的为准。改回旧的会让 Claude 按错误的宽度画，右侧的字被切掉。
        if (pty.cols !== width || pty.rows !== shrunk) {
          return;
        }
        try { pty.resize(width, height); } catch { /* 终端已经结束 */ }
      }, REDRAW_DELAY_MS);
    } else {
      pty.resize(width, height);
    }
  } catch {
    // 终端已经结束
  }
}

/**
 * 给 shell-websocket.service 用：接回终端时调用。处理了返回 true，CloudCLI 就不再回放历史。
 * data 是网页发来的 init 消息，里面有网页终端现在的大小。
 */
export function redrawOnReattach(key, session, ws, data) {
  const pty = session?.pty;
  if (!pty || !modesByPty.has(pty) || !isClaudePty(key)) {
    return false;
  }
  ws.send(JSON.stringify({ type: 'output', data: restoreFor(pty) }));
  // 等 CloudCLI 把这个网页设为终端的接收方之后再改大小，重画的内容才会发到这里。
  setTimeout(() => resizeAndRedraw(pty, data?.cols, data?.rows), 0);
  return true;
}
