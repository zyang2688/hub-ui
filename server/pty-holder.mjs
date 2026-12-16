// 终端托管进程：替标签页运行 Claude，launcher 重启也不结束。
//
// 以前标签里的 Claude 直接跑在 launcher 开的终端（PTY）里，launcher 一退出终端就关了，Claude 跟着退出。
// 现在 launcher 开的终端里跑的是 pty-client.mjs，它启动（或连上）这个托管进程；托管进程自己开终端运行 Claude，
// 并且脱离 launcher 的进程组，launcher 重启时不受影响。launcher 起来后重新连上它（见 pty-hold.mjs）。
//
// 用法（由 pty-client.mjs 启动）：node pty-holder.mjs <目录> <ID>
// 和客户端之间一行一个 JSON（和 terminal-attach.mjs 的协议一样）：
//   客户端 → 托管进程：{ cols, rows }（第一行），之后 { i: 输入 } 或 { r: [cols, rows] }
//   托管进程 → 客户端：{ o: 输出 }、{ exit: 退出码 }
// 新客户端连上时先发恢复终端模式的序列，再让 Claude 按客户端的大小重画（和 shell-redraw.mjs 接回时一样）。
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { holderFiles, readJson, removeHolderFiles, writeJson } from './holder-files.mjs';
import { resizeAndRedraw, restoreFor, trackPty } from './shell-redraw.mjs';

const [dir, id] = process.argv.slice(2);
const files = holderFiles(dir, id);
const KILL_GRACE_MS = 3000;

function log(...parts) {
  try {
    fs.appendFileSync(files.log, `${new Date().toISOString()} ${parts.join(' ')}\n`);
  } catch {
    // 写不了日志也不影响运行
  }
}

process.on('uncaughtException', (error) => log('uncaught', error?.stack || error));
process.on('SIGHUP', () => {}); // 不跟着任何终端挂断；只有 SIGTERM（关标签）才结束

const spec = readJson(files.spec);
if (!spec || typeof spec.command !== 'string') {
  log('没有启动参数');
  process.exit(1);
}
try {
  fs.unlinkSync(files.spec);
} catch {
  // 已经删了
}

const pty = createRequire(path.join(spec.appRoot, 'package.json'))('node-pty');
const validSize = (value) => Number.isInteger(value) && value > 1 && value < 1000;
const child = pty.spawn('bash', ['-c', spec.command], {
  name: 'xterm-256color',
  cols: validSize(spec.cols) ? spec.cols : 80,
  rows: validSize(spec.rows) ? spec.rows : 24,
  cwd: spec.cwd,
  env: process.env, // 客户端传下来的：就是 CloudCLI 给终端设的那些
});
trackPty(child); // 记下 Claude 开着的终端模式，新客户端连上时恢复

const clients = new Set();
function send(socket, message) {
  if (!socket.destroyed) {
    socket.write(`${JSON.stringify(message)}\n`);
  }
}
function broadcast(message) {
  for (const socket of clients) {
    send(socket, message);
  }
}

// 第一个客户端连上之前的输出先攒着（比如恢复对话失败的报错），连上后原样给它。
let early = [];
let earlySize = 0;
child.onData((data) => {
  if (early) {
    if (earlySize < 1024 * 1024) {
      early.push(data);
      earlySize += data.length;
    }
    return;
  }
  broadcast({ o: data });
});

let exited = false;
child.onExit(({ exitCode, signal }) => {
  exited = true;
  const code = signal ? 128 + signal : exitCode;
  broadcast({ exit: code });
  for (const socket of clients) {
    socket.end();
  }
  server.close();
  removeHolderFiles(dir, id);
  setTimeout(() => process.exit(0), 200).unref();
});

// 关标签：先挂断（和关掉终端窗口一样，Claude 正常退出），几秒后还在就强制结束整个进程组。
process.on('SIGTERM', () => {
  if (exited) {
    return;
  }
  try {
    child.kill();
  } catch {
    // 已经退出
  }
  setTimeout(() => {
    for (const target of [-child.pid, child.pid]) {
      try {
        process.kill(target, 'SIGKILL');
      } catch {
        // 已经退出
      }
    }
    setTimeout(() => process.exit(0), 500).unref();
  }, KILL_GRACE_MS).unref();
});

const server = net.createServer((socket) => {
  socket.setEncoding('utf8');
  let pending = '';
  let greeted = false;
  socket.on('data', (chunk) => {
    pending += chunk;
    let index;
    while ((index = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, index);
      pending = pending.slice(index + 1);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (!greeted) {
        greeted = true;
        clients.add(socket);
        if (early) {
          send(socket, { o: early.join('') });
          early = null;
        } else {
          send(socket, { o: restoreFor(child) });
        }
        resizeAndRedraw(child, message.cols, message.rows);
      } else if (typeof message.i === 'string') {
        try {
          child.write(message.i);
        } catch {
          // 已经退出
        }
      } else if (Array.isArray(message.r) && validSize(message.r[0]) && validSize(message.r[1])) {
        resizeAndRedraw(child, message.r[0], message.r[1]);
      }
    }
  });
  socket.on('close', () => clients.delete(socket));
  socket.on('error', () => clients.delete(socket));
});

try {
  fs.unlinkSync(files.sock);
} catch {
  // 没有旧的
}
server.listen(files.sock, () => {
  fs.chmodSync(files.sock, 0o600);
  writeJson(files.meta, {
    id,
    key: spec.key,
    projectPath: spec.projectPath,
    cwd: spec.cwd,
    sessionId: spec.sessionId ?? null,
    openedBy: spec.openedBy ?? null, // 由哪个标签里的 Claude 提议打开（见 session-tool.mjs）
    title: spec.title ?? null,
    bypass: spec.bypass === true,
    holderPid: process.pid,
    childPid: child.pid,
    cols: child.cols,
    rows: child.rows,
    createdAt: spec.createdAt ?? Date.now(),
  });
});
server.on('error', (error) => {
  log('socket', error?.message);
  try {
    child.kill();
  } catch {
    // 已经退出
  }
});
