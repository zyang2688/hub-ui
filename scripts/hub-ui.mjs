#!/usr/bin/env node
// hub-ui 命令：启动、开机自启、更新、卸载。`hub-ui help` 看用法。
// 这个文件在老版本的 Node 上也要能运行到版本检查那一步，所以开头只用老语法和自带模块，其他的用到再加载。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LABEL = 'local.hub-ui'; // launchd 的名字；systemd 用 hub-ui.service
const MIN_NODE = [22, 15]; // 22.15 起有 module.registerHooks，launcher 靠它在内存里改上游的代码
const LINK = path.join(os.homedir(), '.local', 'bin', 'hub-ui');

const USAGE = `用法：hub-ui <命令>

  start            在当前终端里运行，Ctrl+C 停止
  doctor           检查依赖和设置
  autostart on     登录后自动启动（macOS 用 launchd，Linux 用 systemd 用户服务），并马上启动
  autostart off    停止并取消自动启动
  autostart        看自动启动的状态
  update           更新到最新版；设了自动启动的会重启，正在运行的 Claude 不受影响
  uninstall        取消自动启动、删掉 hub-ui 命令；加 --data 连设置和数据一起删
  help             显示这段说明`;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function checkNode() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

function requireNode() {
  if (!checkNode()) {
    fail(`Hub UI 需要 Node ${MIN_NODE.join('.')} 或更新的版本，现在是 ${process.versions.node}（${process.execPath}）。`);
  }
}

const run = (command, args, options = {}) => spawnSync(command, args, { encoding: 'utf8', ...options });

// ---------- 自动启动 ----------
const xml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 把自动启动要用的值填进模板。PATH 用现在终端里的：标签页里的 Claude 要用到 git、python 这些工具。 */
function fillTemplate(name, dataDir, escape) {
  const values = {
    NODE: process.execPath,
    ROOT,
    DATA: dataDir,
    HOME: os.homedir(),
    PATH: process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: process.env.LANG || 'en_US.UTF-8',
  };
  return fs.readFileSync(path.join(ROOT, 'scripts', name), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, key) => escape(values[key]));
}

function serviceFiles() {
  return process.platform === 'darwin'
    ? { file: path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`), target: `gui/${process.getuid()}/${LABEL}` }
    : { file: path.join(os.homedir(), '.config', 'systemd', 'user', 'hub-ui.service') };
}

function autostartInstalled() {
  return fs.existsSync(serviceFiles().file);
}

function stopService() {
  const { target } = serviceFiles();
  if (process.platform === 'darwin') {
    run('launchctl', ['bootout', target]);
    for (let i = 0; i < 50 && run('launchctl', ['print', target]).status === 0; i += 1) {
      run('sleep', ['0.2']); // 停干净了才能重新装
    }
  } else {
    run('systemctl', ['--user', 'disable', '--now', 'hub-ui.service']);
  }
}

async function autostartOn() {
  const { DATA_DIR, loadConfig } = await import('../server/config.mjs');
  const { port } = loadConfig();
  const { file } = serviceFiles();
  fs.mkdirSync(path.join(DATA_DIR, 'logs'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (autostartInstalled()) {
    stopService();
  }
  let started;
  if (process.platform === 'darwin') {
    fs.writeFileSync(file, fillTemplate('autostart.plist', DATA_DIR, xml));
    started = run('launchctl', ['bootstrap', `gui/${process.getuid()}`, file]);
  } else {
    // systemd 的值放在双引号里，% 要写成 %%
    fs.writeFileSync(file, fillTemplate('autostart.service', DATA_DIR, (text) => String(text).replace(/[\\"]/g, '\\$&').replace(/%/g, '%%')));
    run('systemctl', ['--user', 'daemon-reload']);
    started = run('systemctl', ['--user', 'enable', '--now', 'hub-ui.service']);
  }
  if (started.error || started.status !== 0) {
    fail(`没能设置自动启动：${started.error?.message || started.stderr.trim()}\n写好的文件在 ${file}`);
  }
  console.log(`已设置登录后自动启动，现在也启动了。\n  打开 http://localhost:${port}\n  日志在 ${path.join(DATA_DIR, 'logs', 'hub-ui.log')}`);
}

function autostartOff() {
  if (!autostartInstalled()) {
    console.log('没有设置自动启动。');
    return;
  }
  stopService();
  fs.rmSync(serviceFiles().file, { force: true });
  if (process.platform !== 'darwin') {
    run('systemctl', ['--user', 'daemon-reload']);
  }
  console.log('已停止，并取消了自动启动。标签页里正在运行的 Claude 没有结束。');
}

// ---------- 检查 ----------
async function doctor() {
  const rows = [];
  let ok = true;
  const row = (good, name, text) => { rows.push(`${good ? '✓' : '✗'} ${name}：${text}`); ok &&= good; };
  row(checkNode(), 'Node', `${process.versions.node}${checkNode() ? '' : `，需要 ${MIN_NODE.join('.')} 或更新`}`);
  const { CONFIG_FILE, DATA_DIR, findClaude, findCloudcli, loadConfig } = await import('../server/config.mjs');
  let config = null;
  try {
    config = loadConfig();
    row(true, '设置', fs.existsSync(CONFIG_FILE) ? CONFIG_FILE : `没有 ${CONFIG_FILE}，都用默认值`);
  } catch (error) {
    row(false, '设置', error.message);
  }
  const { version, expected } = findCloudcli();
  row(version === expected, 'CloudCLI', version === expected ? version
    : `${version ? `装的是 ${version}，要用 ${expected}` : '没装'}。在 ${ROOT} 里运行 npm ci`);
  const claude = findClaude(config?.claude);
  const asked = claude ? run(claude, ['--version'], { timeout: 20000 }) : null;
  row(Boolean(asked && asked.status === 0), 'Claude Code', !claude ? '没找到。安装方法见 https://code.claude.com/docs/en/setup'
    : asked.status === 0 ? `${asked.stdout.trim()}（${claude}）` : `${claude} 不能运行：${asked.error?.message || asked.stderr.trim()}`);
  const { holderDir } = await import('../server/holder-files.mjs');
  // 托管进程的 socket：macOS 的路径最长 104 字节，Linux 108
  const longest = Buffer.byteLength(path.join(holderDir(), `${'0'.repeat(16)}.sock`));
  row(longest <= 103, '数据目录', longest <= 103 ? DATA_DIR : `${DATA_DIR} 的路径太长，用环境变量 HUB_UI_DIR 换一个短的`);
  if (config) {
    const answer = await fetch(`http://127.0.0.1:${config.port}/__local/ui.js`).catch(() => null);
    rows.push(`· 服务：${answer?.ok ? `正在运行，http://localhost:${config.port}` : `端口 ${config.port} 上没有在运行`}`);
  }
  rows.push(`· 自动启动：${autostartInstalled() ? '已设置' : '没有设置'}`);
  console.log(rows.join('\n'));
  process.exitCode = ok ? 0 : 1;
}

// ---------- 更新、卸载 ----------
function update() {
  const git = (...args) => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim();
  if (!fs.existsSync(path.join(ROOT, '.git'))) {
    fail(`${ROOT} 不是用 git 下载的，没法自动更新。重新下载一份即可，设置和数据在 ~/.hub-ui，不受影响。`);
  }
  if (git('status', '--porcelain')) {
    fail(`${ROOT} 里有你自己改过的文件，先处理好（git status 查看）再更新。`);
  }
  const before = git('rev-parse', 'HEAD');
  execFileSync('git', ['-C', ROOT, 'pull', '--ff-only'], { stdio: 'inherit' });
  if (git('rev-parse', 'HEAD') === before && fs.existsSync(path.join(ROOT, 'node_modules'))) {
    console.log('已经是最新版。');
    return;
  }
  execFileSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: ROOT, stdio: 'inherit' });
  if (!autostartInstalled()) {
    console.log('更新好了，重新运行 hub-ui start 生效。');
    return;
  }
  // 用新版的代码重新写一遍自动启动的文件并重启
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'hub-ui.mjs'), 'autostart', 'on'], { stdio: 'inherit' });
}

async function uninstall(withData) {
  const { DATA_DIR } = await import('../server/config.mjs');
  const { holderDir, listHolders, stopHolder } = await import('../server/holder-files.mjs');
  if (autostartInstalled()) {
    autostartOff();
  }
  const dir = holderDir();
  const running = listHolders(dir);
  for (const holder of running) {
    stopHolder(dir, holder.id);
  }
  if (running.length) {
    console.log(`结束了 ${running.length} 个标签页里的 Claude。对话记录都还在，可以用 claude --resume 继续。`);
  }
  if (fs.lstatSync(LINK, { throwIfNoEntry: false })?.isSymbolicLink() && fs.realpathSync(LINK) === fileURLToPath(import.meta.url)) {
    fs.rmSync(LINK);
  }
  if (withData) {
    for (let i = 0; i < 50 && listHolders(dir).length; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 200); });
    }
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
    console.log(`已删除 ${DATA_DIR}。`);
  } else {
    console.log(`设置和数据还在 ${DATA_DIR}，不要了可以自己删。`);
  }
  console.log(`最后删掉程序文件夹就全部卸载了：\n  rm -rf ${ROOT}\nClaude Code 本身和它的对话记录（~/.claude）没有动。`);
}

// ---------- 入口 ----------
const [command = 'help', option] = process.argv.slice(2);
if (process.platform === 'win32') {
  fail('不支持直接在 Windows 上运行。可以试试 WSL，但没有测试过。');
}
if (command === 'start') {
  requireNode();
  await import('../launcher.mjs');
} else if (command === 'doctor') {
  await doctor();
} else if (command === 'autostart') {
  requireNode();
  if (option === 'on') {
    await autostartOn();
  } else if (option === 'off') {
    autostartOff();
  } else {
    console.log(autostartInstalled() ? `已设置自动启动（${serviceFiles().file}）。` : '没有设置自动启动。hub-ui autostart on 可以打开。');
  }
} else if (command === 'update') {
  requireNode();
  update();
} else if (command === 'uninstall') {
  requireNode();
  await uninstall(option === '--data');
} else {
  console.log(USAGE);
  process.exitCode = ['help', '--help', '-h'].includes(command) ? 0 : 1;
}
