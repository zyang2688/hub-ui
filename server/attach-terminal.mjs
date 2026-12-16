// 在 Mac 终端窗口里运行：接上标签页里正在运行的 Claude（见 terminal-attach.mjs）。
// 用法：node attach-terminal.mjs <socket 路径> <口令>
// 关掉窗口或 Claude 退出时断开；断开不会结束 Claude，它继续在标签页里运行。
import net from 'node:net';
import { StringDecoder } from 'node:string_decoder';

const [socketPath, token] = process.argv.slice(2);
const { stdin, stdout } = process;
// 断开时把终端恢复正常：退出全屏、关鼠标和括号粘贴、显示光标。
const RESET = '\x1b[?1049l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[0m';

let finished = false;
function finish(text) {
  if (finished) {
    return;
  }
  finished = true;
  if (stdin.isTTY) {
    stdin.setRawMode(false);
  }
  stdout.write(RESET);
  if (text) {
    stdout.write(`\r\n${text}\r\n`);
  }
  process.exit(0);
}

const socket = net.connect(socketPath);
const send = (message) => socket.write(`${JSON.stringify(message)}\n`);

socket.on('connect', () => {
  send({ token, cols: stdout.columns, rows: stdout.rows });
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
});

let pending = '';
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
    } else if (message.error) {
      finish(message.error);
    } else if ('exit' in message) {
      finish(`Claude 已退出（退出码 ${message.exit}）。`);
    }
  }
});
socket.on('error', (error) => finish(`连不上 CloudCLI：${error.message}`));
socket.on('close', () => finish('已断开，Claude 仍在网页的标签页里运行。'));
