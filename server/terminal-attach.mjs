// 在 Mac 的终端窗口里接上标签页里正在运行的 Claude。
//
// 用 claude --resume 另开一个会让同一个对话同时有两个 Claude 在写；这里改成让终端窗口和网页一样，
// 接到同一个正在运行的终端上：看到同样的画面，输入也发给同一个 Claude。关掉终端窗口只是断开，
// Claude 继续在标签页里运行。
//
// launcher 在一个只有本用户能进的目录里开一个本地 socket；网页点“在终端打开”时，launcher 生成一个
// 一次性口令（60 秒内有效），在终端窗口里运行 attach-terminal.mjs，用口令换到对应的终端。
// 两边都用一行一个 JSON：
//   终端窗口 → launcher：{ token, cols, rows }（第一行），之后 { i: 输入 } 或 { r: [cols, rows] }
//   launcher → 终端窗口：{ o: 输出 }、{ exit: 退出码 }、{ error: 说明 }
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { ptyGone } from './tabs.mjs';
import { resizeAndRedraw, restoreFor } from './shell-redraw.mjs';

const TOKEN_MS = 60_000;
const tokens = new Map(); // 口令 -> { key, expires }

/** 给某个终端生成一次性口令。 */
export function createAttachToken(key) {
  const now = Date.now();
  for (const [token, entry] of tokens) {
    if (entry.expires < now) {
      tokens.delete(token);
    }
  }
  const token = crypto.randomBytes(18).toString('hex');
  tokens.set(token, { key, expires: now + TOKEN_MS });
  return token;
}

function takeToken(token) {
  const entry = typeof token === 'string' ? tokens.get(token) : null;
  tokens.delete(token);
  return entry && entry.expires >= Date.now() ? entry.key : null;
}

/** 按行读 JSON。 */
function onLines(socket, handle) {
  let pending = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    pending += chunk;
    let index;
    while ((index = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, index);
      pending = pending.slice(index + 1);
      try {
        handle(JSON.parse(line));
      } catch {
        // 不是 JSON 就忽略
      }
    }
  });
}

function sendLine(socket, message) {
  if (!socket.destroyed) {
    socket.write(`${JSON.stringify(message)}\n`);
  }
}

function attach(socket, getMap) {
  let pty = null;
  const disposers = [];
  const cleanup = () => {
    disposers.splice(0).forEach((dispose) => {
      try { dispose(); } catch { /* 已经结束 */ }
    });
  };
  socket.on('close', cleanup);
  socket.on('error', cleanup);

  onLines(socket, (message) => {
    if (!pty) {
      const key = takeToken(message.token);
      const entry = key ? getMap()?.get(key) : null;
      if (!entry?.pty || ptyGone(entry.pty)) {
        sendLine(socket, { error: key ? '这个终端已经结束了' : '口令无效或已过期，请回网页重新点“在终端打开”' });
        socket.end();
        return;
      }
      pty = entry.pty;
      sendLine(socket, { o: restoreFor(pty) });
      const output = pty.onData((data) => sendLine(socket, { o: data }));
      const exit = pty.onExit(({ exitCode }) => {
        sendLine(socket, { exit: exitCode });
        socket.end();
      });
      disposers.push(() => output.dispose(), () => exit.dispose());
      resizeAndRedraw(pty, message.cols, message.rows);
      return;
    }
    if (ptyGone(pty)) {
      return;
    }
    if (typeof message.i === 'string') {
      try { pty.write(message.i); } catch { /* 已经结束 */ }
    } else if (Array.isArray(message.r)) {
      resizeAndRedraw(pty, message.r[0], message.r[1]);
    }
  });
}

/**
 * 开本地 socket。目录权限 700、socket 600，只有本用户能连；口令再限定能接哪个终端。
 * 返回 socket 路径；开不了返回 null（“在终端打开”就退回用 --resume 另开）。
 */
export function startAttachServer(socketPath, getMap) {
  if (Buffer.byteLength(socketPath) > 100) { // macOS 的 socket 路径最长 104 字节
    console.error(`[terminal-attach] socket 路径太长：${socketPath}`);
    return null;
  }
  try {
    fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
    fs.chmodSync(path.dirname(socketPath), 0o700);
    fs.rmSync(socketPath, { force: true }); // 上次没清掉的
  } catch (error) {
    console.error('[terminal-attach] 准备目录失败：', error.message);
    return null;
  }
  const server = net.createServer((socket) => attach(socket, getMap));
  server.on('error', (error) => console.error('[terminal-attach]', error.message));
  server.listen(socketPath, () => {
    try { fs.chmodSync(socketPath, 0o600); } catch { /* 目录已经是 700 */ }
  });
  server.unref();
  return socketPath;
}
