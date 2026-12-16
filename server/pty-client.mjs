// 标签页终端里运行的客户端：连上替它运行 Claude 的托管进程（pty-holder.mjs），转发输入输出和窗口大小。
// 托管进程还没有时先启动它（脱离当前进程组，launcher 重启也不结束）。Claude 退出时用同样的退出码退出，
// 网页照常显示 Process exited with code …；托管进程意外不在了也退出。
// 用法：node pty-client.mjs <目录> <ID>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { holderFiles } from './holder-files.mjs';

const [dir, id] = process.argv.slice(2);
const files = holderFiles(dir, id);
const { stdin, stdout } = process;
const START_WAIT_MS = 8000;

let finished = false;
function finish(code, text) {
  if (finished) {
    return;
  }
  finished = true;
  if (stdin.isTTY) {
    try {
      stdin.setRawMode(false);
    } catch {
      // 终端已经关了
    }
  }
  if (text) {
    stdout.write(`\r\n\x1b[33m${text}\x1b[0m\r\n`);
  }
  // 等输出写完再退出
  stdout.write('', () => process.exit(code));
  setTimeout(() => process.exit(code), 500).unref();
}

function startHolder() {
  const holder = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pty-holder.mjs');
  const child = spawn(process.execPath, [holder, dir, id], {
    detached: true, // 自己一个进程组和会话：launcher 和这个终端结束都不影响它
    stdio: 'ignore',
    env: process.env,
  });
  child.unref();
}

function connect(deadline) {
  const socket = net.connect(files.sock);
  socket.once('error', (error) => {
    if (Date.now() < deadline && (error.code === 'ENOENT' || error.code === 'ECONNREFUSED')) {
      setTimeout(() => connect(deadline), 100);
      return;
    }
    finish(1, `连不上运行 Claude 的托管进程：${error.message}`);
  });
  socket.once('connect', () => attach(socket));
}

function attach(socket) {
  const send = (message) => socket.write(`${JSON.stringify(message)}\n`);
  send({ cols: stdout.columns || 80, rows: stdout.rows || 24 });
  if (stdin.isTTY) {
    stdin.setRawMode(true);
  }
  const decoder = new StringDecoder('utf8'); // 中文等多字节字符可能被拆在两次读取里
  stdin.on('data', (chunk) => {
    const text = decoder.write(chunk);
    if (text) {
      send({ i: text });
    }
  });
  stdout.on('resize', () => send({ r: [stdout.columns, stdout.rows] }));

  let pending = '';
  let exitCode = null;
  socket.setEncoding('utf8');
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
      if (typeof message.o === 'string') {
        stdout.write(message.o);
      } else if ('exit' in message) {
        exitCode = Number.isInteger(message.exit) ? message.exit : 1;
      }
    }
  });
  socket.on('error', () => {});
  socket.on('close', () => finish(exitCode ?? 1, exitCode === null ? 'Claude 的托管进程已经不在了。' : null));
}

if (!fs.existsSync(files.sock)) {
  if (!fs.existsSync(files.spec)) {
    finish(1, '这个 Claude 已经结束了。');
  } else {
    startHolder();
    connect(Date.now() + START_WAIT_MS);
  }
} else {
  connect(Date.now() + START_WAIT_MS);
}
