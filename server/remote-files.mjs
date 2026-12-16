// 文件目录里的远程（SSH）目录：每个项目可以配置几个远程服务器上的目录，和本地文件一样浏览、预览、修改。
//
// 远程文件在网页里用一种特殊路径表示：/__ssh__/<远程ID>/<远程绝对路径（去掉开头的 /）>。
// CloudCLI 自带的编辑器打开文件时把路径原样交给三个接口（读文本、读二进制、保存），launcher 认出这种路径后
// 改走 ssh（见 launcher.mjs 的 handleRemoteEditor），所以编辑器的语法高亮、Markdown、图片预览、保存都能直接用。
//
// 连接用系统的 ssh 命令和 ~/.ssh/config（主机别名、ProxyJump、密钥都照用），BatchMode 不会弹密码提示，
// 需要密码的服务器要先配好密钥。ControlMaster 复用连接，第一次之后每次操作不用重新握手。
// 配置存在 ~/.hub-ui/remotes.json：{ "<项目本地路径>": [{ id, host, path }] }，不放进项目目录。
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export const REMOTE_PREFIX = '/__ssh__/';
const HOST_PATTERN = /^[A-Za-z0-9_.@:%+-]+$/; // ssh 配置里的别名或 user@host，不能以 - 开头（会被当成参数）
const ID_PATTERN = /^[a-z0-9]{6,16}$/;
const MAX_TEXT_BYTES = 5 * 1024 * 1024;
const MAX_BINARY_BYTES = 50 * 1024 * 1024;
const MAX_LIST = 2000;
const SSH_TIMEOUT_MS = 30000;

/** 远程 shell 里的单引号转义：bash、zsh、fish 都认。 */
export function shq(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** 远程路径规范化（POSIX）：必须是绝对路径；去掉 . 和 ..。 */
function normalizeRemote(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\0')) {
    return null;
  }
  return path.posix.normalize(value).replace(/(.)\/+$/, '$1');
}

function inside(root, target) {
  return target === root || target.startsWith(root === '/' ? '/' : `${root}/`);
}

export function createRemoteFiles({ configPath, controlDir, appRoot, run }) {
  // 测试时可以换成在本机执行的 run(host, script, input)
  const runRemote = run ?? ((host, script, input, maxBytes) => new Promise((resolve) => {
    const child = execFile('/usr/bin/ssh', [
      '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=10',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ControlMaster=auto',
      '-o', `ControlPath=${path.join(controlDir, 'ssh-%C')}`,
      '-o', 'ControlPersist=600',
      '--', host, `sh -c ${shq(script)}`,
    ], { encoding: 'buffer', maxBuffer: maxBytes + 1024 * 1024, timeout: SSH_TIMEOUT_MS }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout, stderr: stderr.toString('utf8'), killed: Boolean(error?.killed) });
    });
    if (input !== undefined) {
      child.stdin.end(input);
    } else {
      child.stdin.end();
    }
  }));

  let mime = null;
  try {
    mime = createRequire(path.join(appRoot, 'package.json'))('mime-types'); // CloudCLI 自己用的同一个包
  } catch {
    mime = null; // 没有就按扩展名的小表猜
  }

  function contentType(filePath) {
    const guessed = mime?.lookup?.(filePath);
    if (guessed) {
      return guessed;
    }
    const ext = path.extname(filePath).toLowerCase();
    return {
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
      '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm',
    }[ext] ?? 'application/octet-stream';
  }

  // ---------- 配置 ----------

  function readConfig() {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeConfig(config) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
    const temp = `${configPath}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, configPath);
  }

  function remotesOf(projectPath) {
    const list = readConfig()[projectPath];
    return Array.isArray(list) ? list.filter((item) => item && ID_PATTERN.test(item.id) && HOST_PATTERN.test(item.host) && normalizeRemote(item.path)) : [];
  }

  function remoteById(projectPath, id) {
    return remotesOf(projectPath).find((item) => item.id === id) ?? null;
  }

  function failure(result, fallback) {
    if (result.killed) {
      return '连接远程服务器超时';
    }
    const text = result.stderr.trim().split('\n').filter((line) => line && !/^Warning: Permanently added/.test(line)).pop();
    if (result.code === 255) {
      return `连不上服务器：${text || '未知错误'}。需要能免密码登录（配好密钥），第一次连新服务器请先在终端里 ssh 一次确认主机指纹`;
    }
    return text || fallback;
  }

  function error(message, statusCode) {
    const failed = new Error(message);
    failed.statusCode = statusCode;
    return failed;
  }

  // ~ 开头的路径在远程展开成家目录；其他照原样（必须是绝对路径）。
  function cdTarget(input) {
    const value = String(input || '').trim();
    if (value === '' || value === '~') {
      return '"$HOME"';
    }
    if (value.startsWith('~/')) {
      return `"$HOME"/${shq(value.slice(2))}`;
    }
    if (!value.startsWith('/')) {
      throw error('远程路径要以 / 或 ~ 开头', 400);
    }
    return shq(value);
  }

  /** 添加远程目录：先连一次，确认目录存在，并换成绝对路径。 */
  async function addRemote(projectPath, host, remotePath) {
    host = String(host || '').trim();
    if (!HOST_PATTERN.test(host) || host.startsWith('-')) {
      throw error('服务器写 ~/.ssh/config 里的别名或 user@host', 400);
    }
    const result = await runRemote(host, `cd -- ${cdTarget(remotePath)} && pwd -P`, undefined, 64 * 1024);
    if (result.code !== 0) {
      throw error(result.code === 255 ? failure(result) : '远程目录不存在或没有权限', 400);
    }
    const resolved = normalizeRemote(result.stdout.toString('utf8').trim());
    if (!resolved) {
      throw error('读不到远程目录的绝对路径', 502);
    }
    const config = readConfig();
    const list = Array.isArray(config[projectPath]) ? config[projectPath] : [];
    const existing = list.find((item) => item.host === host && item.path === resolved);
    if (existing) {
      return existing;
    }
    const entry = { id: crypto.randomBytes(4).toString('hex'), host, path: resolved };
    config[projectPath] = [...list, entry];
    writeConfig(config);
    return entry;
  }

  function removeRemote(projectPath, id) {
    const config = readConfig();
    const list = Array.isArray(config[projectPath]) ? config[projectPath] : [];
    const next = list.filter((item) => item.id !== id);
    if (next.length === list.length) {
      return false;
    }
    if (next.length) {
      config[projectPath] = next;
    } else {
      delete config[projectPath];
    }
    writeConfig(config);
    return true;
  }

  /** ~/.ssh/config 里的主机别名（不含通配符），给添加表单做候选。 */
  function sshHosts(sshConfigPath) {
    let text = '';
    try {
      text = fs.readFileSync(sshConfigPath, 'utf8');
    } catch {
      return [];
    }
    const hosts = new Set();
    for (const line of text.split('\n')) {
      const match = line.match(/^\s*Host\s+(.+)$/i);
      if (match) {
        match[1].split(/\s+/).filter((name) => name && !/[*?!]/.test(name)).forEach((name) => hosts.add(name));
      }
    }
    return [...hosts];
  }

  // ---------- 路径 ----------

  /** 网页里的特殊路径 → { remote, remotePath }；不是远程路径返回 null。 */
  function parseMarker(projectPath, marker) {
    if (typeof marker !== 'string' || !marker.startsWith(REMOTE_PREFIX)) {
      return null;
    }
    const rest = marker.slice(REMOTE_PREFIX.length);
    const slash = rest.indexOf('/');
    const id = slash === -1 ? rest : rest.slice(0, slash);
    const remote = remoteById(projectPath, id);
    if (!remote) {
      throw error('这个远程目录已经不在项目配置里了', 404);
    }
    const remotePath = normalizeRemote(`/${slash === -1 ? '' : rest.slice(slash + 1)}`);
    if (!remotePath || !inside(remote.path, remotePath)) {
      throw error('只能访问配置的远程目录里面的文件', 403);
    }
    return { remote, remotePath };
  }

  function markerOf(remote, remotePath) {
    return `${REMOTE_PREFIX}${remote.id}${remotePath}`;
  }

  // ---------- 操作 ----------

  /** 列出一层：[{ name, path（特殊路径）, type, size, modified }]。 */
  async function listDirectory(remote, remotePath) {
    // GNU find（Linux）一次拿到类型、大小、时间；没有 -printf（macOS 等）时退回逐个判断。
    const script = `cd -- ${shq(remotePath)} || exit 3
if find . -maxdepth 0 -printf '' 2>/dev/null; then
  find . -mindepth 1 -maxdepth 1 -printf '%Y\\t%s\\t%T@\\t%f\\0' 2>/dev/null
else
  for f in .[!.]* ..?* *; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    if [ -d "$f" ]; then t=d; else t=f; fi
    printf '%s\\t0\\t0\\t%s\\0' "$t" "$f"
  done
fi
exit 0`;
    const result = await runRemote(remote.host, script, undefined, 16 * 1024 * 1024);
    if (result.code === 3) {
      throw error('远程文件夹不存在或没有权限', 404);
    }
    if (result.code !== 0) {
      throw error(failure(result, '读取远程文件夹失败'), 502);
    }
    const entries = [];
    for (const record of result.stdout.toString('utf8').split('\0')) {
      const parts = record.split('\t');
      if (parts.length < 4) {
        continue;
      }
      const name = parts.slice(3).join('\t');
      if (!name || name === '.' || name === '..' || name === '.git' || name === 'node_modules' || name === '.DS_Store') {
        continue;
      }
      const seconds = Number(parts[2]);
      const full = remotePath === '/' ? `/${name}` : `${remotePath}/${name}`;
      entries.push({
        name,
        path: markerOf(remote, full),
        type: parts[0] === 'd' ? 'directory' : 'file',
        size: Number(parts[1]) || 0,
        modified: seconds > 0 ? new Date(seconds * 1000).toISOString() : null,
      });
    }
    entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === 'directory' ? -1 : 1));
    return { entries: entries.slice(0, MAX_LIST), truncated: entries.length > MAX_LIST };
  }

  async function readBytes(remote, remotePath, limit) {
    const script = `[ -f ${shq(remotePath)} ] || exit 3
[ -r ${shq(remotePath)} ] || exit 4
size=$(wc -c < ${shq(remotePath)}) || exit 4
[ "$size" -le ${limit} ] || exit 5
cat -- ${shq(remotePath)}`;
    const result = await runRemote(remote.host, script, undefined, limit);
    if (result.code === 3) {
      throw error('File not found', 404);
    }
    if (result.code === 4) {
      throw error('Permission denied', 403);
    }
    if (result.code === 5) {
      throw error(`文件超过 ${Math.round(limit / 1024 / 1024)}MB，不在这里打开`, 413);
    }
    if (result.code !== 0) {
      throw error(failure(result, '读取远程文件失败'), 502);
    }
    return result.stdout;
  }

  async function readText(remote, remotePath) {
    return (await readBytes(remote, remotePath, MAX_TEXT_BYTES)).toString('utf8');
  }

  async function readBinary(remote, remotePath) {
    return { buffer: await readBytes(remote, remotePath, MAX_BINARY_BYTES), contentType: contentType(remotePath) };
  }

  /** 保存：先写到同目录的临时文件，传完整了再覆盖原文件（cat > 原文件，保留原来的权限）。 */
  async function writeText(remote, remotePath, content) {
    const temp = `${remotePath}.cloudcli-${crypto.randomBytes(4).toString('hex')}.tmp`;
    const script = `cat > ${shq(temp)} || { rm -f -- ${shq(temp)}; exit 4; }
cat -- ${shq(temp)} > ${shq(remotePath)} || { rm -f -- ${shq(temp)}; exit 4; }
rm -f -- ${shq(temp)}`;
    const result = await runRemote(remote.host, script, Buffer.from(content, 'utf8'), 64 * 1024);
    if (result.code === 4) {
      throw error('Permission denied', 403);
    }
    if (result.code !== 0) {
      throw error(failure(result, '保存远程文件失败'), 502);
    }
  }

  return {
    remotesOf, remoteById, addRemote, removeRemote, sshHosts, parseMarker, markerOf,
    listDirectory, readText, readBinary, writeText,
  };
}
