// 分辨请求是不是从这台 Mac 上发来的。
//
// 经 Tailscale 访问时，连接由 Tailscale 转发过来，launcher 看到的来源全是 127.0.0.1，分不出是本机还是手机。
// 所以另开一个只给 Tailscale 转发用的本地端口，让它在每条连接开头加一行真实来源（PROXY protocol v1）：
//   PROXY TCP4 <来源地址> <目标地址> <来源端口> <目标端口>\r\n
// 来源是这台 Mac 自己的地址，就是本机。转发要这样设置：
//   tailscale serve --bg --tcp 4320 --proxy-protocol 1 tcp://127.0.0.1:4322
// 平时用的端口不认这一行：没有设置 --proxy-protocol 时，远程的客户端可以自己写一行假的。
import net from 'node:net';
import os from 'node:os';

const MAX_HEADER = 107; // 协议规定的最大长度，含 \r\n
const HEADER_TIMEOUT_MS = 5000;
const addresses = new WeakMap(); // socket -> 真实来源地址

/** 解析 PROXY 那一行（不含 \r\n），返回来源地址；格式不对返回 null。 */
export function parseProxyLine(line) {
  const match = /^PROXY TCP([46]) (\S+) (\S+) \d{1,5} \d{1,5}$/.exec(line);
  return match && net.isIP(match[2]) === Number(match[1]) ? match[2] : null;
}

/** 开给 Tailscale 转发用的端口，读掉第一行后把连接交给 server（http.Server）。 */
export function listenForProxy(server, port, host) {
  const listener = net.createServer((socket) => {
    let buffered = Buffer.alloc(0);
    const drop = () => socket.destroy();
    const timer = setTimeout(drop, HEADER_TIMEOUT_MS);
    const onReadable = () => {
      for (let chunk = socket.read(); chunk !== null; chunk = socket.read()) {
        buffered = Buffer.concat([buffered, chunk]);
      }
      const end = buffered.indexOf('\r\n');
      if (end === -1 && buffered.length < MAX_HEADER) {
        return;
      }
      const address = end === -1 || end + 2 > MAX_HEADER ? null : parseProxyLine(buffered.toString('latin1', 0, end));
      if (!address) {
        drop();
        return;
      }
      clearTimeout(timer);
      socket.off('readable', onReadable);
      socket.off('error', drop);
      addresses.set(socket, address);
      const rest = buffered.subarray(end + 2);
      server.emit('connection', socket);
      if (rest.length) {
        socket.unshift(rest);
      }
      socket.resume();
    };
    socket.on('error', drop);
    socket.on('close', () => clearTimeout(timer));
    socket.on('readable', onReadable);
  });
  listener.on('error', (error) => console.error(`[client-address] 端口 ${port} 开不了：${error.message}`));
  listener.listen(port, host);
  return listener;
}

function ownAddresses() {
  return Object.values(os.networkInterfaces()).flat().map((item) => item.address.split('%')[0].toLowerCase());
}

/** 是不是本机发来的。没有真实来源的连接（平时用的端口）只能看网页地址是不是 localhost。 */
export function isThisMac(req, localHosts) {
  const address = addresses.get(req.socket);
  return address === undefined ? localHosts.has(req.headers.host) : ownAddresses().includes(address.toLowerCase());
}
