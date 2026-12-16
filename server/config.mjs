// 所有设置和路径都从这里来。顺序：环境变量 > ~/.hub-ui/config.json > 默认值。
//
// config.json 的写法（都可以不写）：
//   {
//     "port": 4320,                  网页的端口
//     "backendPort": 4321,           CloudCLI 后端的端口，只在本机内部用
//     "name": "Hub UI",              界面上显示的名字
//     "claude": "/路径/claude",       不写就自动找
//     "allowedHosts": ["my-mac"],    除了 localhost，还允许用哪些主机名、IP 打开（不写端口）
//     "tailscale": { "enabled": false, "port": 4322 }   见 client-address.mjs
//   }
// 会话数据仍然是 Claude Code 自己的 ~/.claude，这里只读（重新排列会话列表时只改自己的数据库）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const IS_MAC = process.platform === 'darwin';
export const DATA_DIR = path.resolve(process.env.HUB_UI_DIR || path.join(os.homedir(), '.hub-ui'));
export const CLAUDE_DIR = path.resolve(process.env.HUB_UI_CLAUDE_DIR || path.join(os.homedir(), '.claude'));
export const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

export class ConfigError extends Error {}

function readConfig() {
  let text;
  try {
    text = fs.readFileSync(CONFIG_FILE, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return {};
    }
    throw new ConfigError(`读不了 ${CONFIG_FILE}：${error.message}`);
  }
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value;
    }
  } catch (error) {
    throw new ConfigError(`${CONFIG_FILE} 不是有效的 JSON：${error.message}`);
  }
  throw new ConfigError(`${CONFIG_FILE} 的最外层要是一个 { }`);
}

function port(value, fallback, label) {
  if (value === undefined || value === '') {
    return fallback;
  }
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 65535) {
    throw new ConfigError(`${label} 要是 1 到 65535 之间的整数，现在是 ${JSON.stringify(value)}`);
  }
  return number;
}

/** 读一次设置；写错了抛 ConfigError，文字可以直接给人看。 */
export function loadConfig(env = process.env) {
  const file = readConfig();
  const publicPort = port(env.HUB_UI_PORT ?? file.port, 4320, '端口 port');
  const hosts = file.allowedHosts ?? [];
  if (!Array.isArray(hosts) || !hosts.every((host) => typeof host === 'string' && /^[A-Za-z0-9._-]+$/.test(host))) {
    throw new ConfigError('allowedHosts 要是主机名或 IP 的数组，不带 http:// 和端口');
  }
  const config = {
    port: publicPort,
    backendPort: port(env.HUB_UI_BACKEND_PORT ?? file.backendPort, publicPort + 1, '端口 backendPort'),
    tailscale: {
      enabled: file.tailscale?.enabled === true,
      port: port(file.tailscale?.port, publicPort + 2, '端口 tailscale.port'),
    },
    allowedHosts: hosts.map((host) => host.toLowerCase()),
    claude: env.HUB_UI_CLAUDE || file.claude || null,
  };
  const used = [config.port, config.backendPort, ...(config.tailscale.enabled ? [config.tailscale.port] : [])];
  if (new Set(used).size !== used.length) {
    throw new ConfigError(`几个端口不能相同：${used.join('、')}`);
  }
  return config;
}

/** 界面上的名字。会写进网页和主程序的代码里，所以去掉引号、尖括号这些。 */
export function displayName() {
  let name = process.env.HUB_UI_NAME;
  try {
    name ||= readConfig().name;
  } catch { /* 启动时 loadConfig 会报出来 */ }
  return (typeof name === 'string' && name.replace(/["'`\\<>&$\p{Cc}]/gu, '').trim().slice(0, 40)) || 'Hub UI';
}

const executable = (file) => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/**
 * 找 Claude Code 的命令。给了 configured 就只认它；否则先看 PATH，再看几个常见的安装位置
 * （开机自启时 PATH 往往很短）。跳过自己的 bin/claude，不然会绕回来。找不到返回 null。
 */
export function findClaude(configured, env = process.env) {
  if (configured) {
    const file = path.resolve(String(configured).replace(/^~(?=\/)/, os.homedir()));
    return executable(file) ? file : null;
  }
  const own = path.join(ROOT, 'bin');
  const dirs = [
    ...String(env.PATH || '').split(path.delimiter).filter((dir) => path.isAbsolute(dir)),
    path.join(os.homedir(), '.local', 'bin'),
    path.join(os.homedir(), '.claude', 'local'),
    path.dirname(process.execPath),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  return dirs.filter((dir) => path.resolve(dir) !== own).map((dir) => path.join(dir, 'claude')).find(executable) ?? null;
}

const PACKAGE = path.join('node_modules', '@cloudcli-ai', 'cloudcli');

/** 上游 CloudCLI 装在哪、是什么版本、这个项目是按哪个版本做的。没装时 version 是 null。 */
export function findCloudcli() {
  const root = process.env.HUB_UI_CLOUDCLI ? fs.realpathSync(process.env.HUB_UI_CLOUDCLI) : path.join(ROOT, PACKAGE);
  const expected = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).dependencies['@cloudcli-ai/cloudcli'];
  let version = null;
  try {
    version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  } catch { /* 没装 */ }
  return { root, version, expected };
}
