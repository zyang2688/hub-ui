#!/usr/bin/env node
// Hub UI 的启动器：运行上游的 CloudCLI UI（https://github.com/siteboon/claudecodeui），加载时在内存里改它的代码，
// 不修改 npm 包里的文件。平时用 scripts/hub-ui.mjs 启动，它会先检查 Node 等依赖。
//   1. 把所有 Agent SDK 换成只会报错的空模块，聊天、Fork、AI 提交信息等都无法调用 SDK，只用终端里的 Claude Code。
//   2. 终端里的 claude 先经过 bin/claude，再到你自己安装的那个。
//   3. 前置一个只监听本机的网关，往页面里注入 web/ 里的脚本，并提供 /__local/ 下的接口。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import zlib from 'node:zlib';
import http from 'node:http';
import { createRequire, registerHooks } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { CLAUDE_DIR, ConfigError, DATA_DIR as LOCAL_DIR, IS_MAC, ROOT as HERE, findClaude, findCloudcli, loadConfig } from './server/config.mjs';
import { lastMessageAt, shouldSkipUpsert, startSessionFix } from './server/session-fix.mjs';
import { adoptSession, backgroundRecords, followTarget, holderOf, ptyKey, ptyRecord, recordStatus } from './server/shell-follow.mjs';
import { NAME, brandHtml, brandIcon, brandManifest, patchBrand } from './server/brand.mjs';
import { ENTRY_PATH, PATCH_VERSION, patchBundle, rewriteHtml } from './server/recent-fix.mjs';
import { closePty, keepPty, listPtys, ptyGone, reuseOnRestart, watchExit } from './server/tabs.mjs';
import { patchShellLabels } from './server/shell-labels.mjs';
import { patchKeepShell, patchTerminalOpen, patchUrlRegex } from './server/shell-terminal.mjs';
import { createAttachToken, startAttachServer } from './server/terminal-attach.mjs';
import { newForks, sessionOfJob } from './server/fork-watch.mjs';
import { isThisMac, listenForProxy } from './server/client-address.mjs';
import { attachmentDir, hasSpaceFor, resolveUploadDir, saveUpload } from './server/drop-upload.mjs';
import { copyInto, matchDropped, readClipboardFiles, readDragFiles } from './server/clipboard-files.mjs';
import { redrawOnReattach, trackPty } from './server/shell-redraw.mjs';
import { findPaths, openPlan, validRows } from './server/path-links.mjs';
import { PREVIEW_PREFIX, createPreviews } from './server/preview-files.mjs';
import { createIgnoredFiles } from './server/ignored-files.mjs';
import { REMOTE_PREFIX, createRemoteFiles } from './server/remote-files.mjs';
import { createHolds } from './server/pty-hold.mjs';
import { GroupError, createProjectGroups } from './server/project-groups.mjs';
import { createRecentProjects } from './server/recent-projects.mjs';
import { createSessionLinks } from './server/session-links.mjs';
import { createClaudeInfo } from './server/claude-info.mjs';
import { MAX_BODY, createSessionTool } from './server/session-tool.mjs';
import { createTodos } from './server/todos.mjs';
import { listHolders, readHolder } from './server/holder-files.mjs';
import { MAX_SESSIONS, createWorkspaceSnapshots } from './server/workspace-snapshots.mjs';
import { MAX_GROUP_SESSIONS, createSavedGroups } from './server/saved-groups.mjs';
import { createTranscripts } from './server/transcript.mjs';
import { createSearch } from './server/search.mjs';
import { createUiTools } from './server/ui-tools.mjs';

function quit(message) {
  console.error(message);
  process.exit(1);
}

let config;
try {
  config = loadConfig();
} catch (error) {
  quit(error instanceof ConfigError ? error.message : error.stack);
}
// 配套的安卓 App 的安装包，见下面处理它的地方
const HUB_APP_FILES = { '/__local/hub-app/latest.json': 'application/json; charset=utf-8', '/__local/hub-app/hub.apk': 'application/vnd.android.package-archive' };
// 注入到页面里的脚本（在 web/ 里），按这个顺序执行
const PAGE_SCRIPTS = ['ui.js', 'workspace-ui.js', 'path-links.js', 'usage.js', 'slash.js', 'dialog.js', 'reader.js', 'todos.js', 'side.js', 'search.js', 'tips.js'];
const LOOPBACK = '127.0.0.1';
const PUBLIC_PORT = config.port;
const BACKEND_PORT = config.backendPort;
const DRY_RUN = process.env.HUB_UI_DRY_RUN === '1'; // 测试用：不真的打开 Finder 和终端窗口
const CLAUDE_BIN = findClaude(config.claude);
const CLOUDCLI = findCloudcli();
const APP_ROOT = CLOUDCLI.root;
const SERVER_ENTRY = path.join(APP_ROOT, 'dist-server', 'server', 'index.js');
const UTILS_URL = pathToFileURL(path.join(APP_ROOT, 'dist-server', 'server', 'shared', 'utils.js')).href;
const SHELL_URL = pathToFileURL(path.join(APP_ROOT, 'dist-server', 'server', 'modules', 'websocket', 'services', 'shell-websocket.service.js')).href;
const UPSERT_URL = pathToFileURL(path.join(APP_ROOT, 'dist-server', 'server', 'modules', 'websocket', 'services', 'session-upsert-broadcast.service.js')).href;
const CODEX_SYNC_URL = pathToFileURL(path.join(APP_ROOT, 'dist-server', 'server', 'modules', 'providers', 'list', 'codex', 'codex-session-synchronizer.provider.js')).href;
// 这套界面只开 Claude 的 Shell，Codex 的对话不读进来（点开也只会用 claude --resume 打开，打不开）。
// 想恢复就建一个空文件 ~/.hub-ui/show-codex 再重启。
const SKIP_CODEX = !fs.existsSync(path.join(LOCAL_DIR, 'show-codex'));
const SESSION_FIX_STATE = path.join(LOCAL_DIR, 'session-fix-state.json');
const SESSION_FIX_INTERVAL = 30000;
const SAFE_ID = /^[A-Za-z0-9_.:-]+$/;
// 请求里的 Host 必须是这些，防止别的网站把自己的域名指到 127.0.0.1 来访问（DNS rebinding）。
// 想用别的主机名或 IP 打开，写进 config.json 的 allowedHosts。
const LOCAL_HOSTS = new Set(['localhost', LOOPBACK].map((host) => `${host}:${PUBLIC_PORT}`));
const ALLOWED_HOSTS = new Set([...LOCAL_HOSTS, ...config.allowedHosts.map((host) => `${host}:${PUBLIC_PORT}`)]);

if (process.platform === 'win32') {
  quit('不支持直接在 Windows 上运行。可以试试 WSL，但没有测试过。');
}
if (!fs.existsSync(SERVER_ENTRY)) {
  quit(`没找到 CloudCLI（${APP_ROOT}）。请在 ${HERE} 里运行 npm ci。`);
}
if (CLOUDCLI.version !== CLOUDCLI.expected) {
  console.error(`注意：装的 CloudCLI 是 ${CLOUDCLI.version}，Hub UI 是按 ${CLOUDCLI.expected} 做的。`
    + `能启动，但有的功能可能会缺；下面会列出对不上的地方。在 ${HERE} 里运行 npm ci 可以换回 ${CLOUDCLI.expected}。`);
}
if (!CLAUDE_BIN) {
  quit(config.claude ? `配置里的 claude 不存在或者不能运行：${config.claude}`
    : '没找到 claude 命令。先安装 Claude Code（https://code.claude.com/docs/en/setup）并登录；装在特别的位置时，把完整路径写进 ~/.hub-ui/config.json 的 claude。');
}
fs.mkdirSync(LOCAL_DIR, { recursive: true, mode: 0o700 });

process.env.HOST = LOOPBACK;
process.env.SERVER_PORT = String(BACKEND_PORT);
process.env.DATABASE_PATH ||= path.join(LOCAL_DIR, 'cloudcli.db'); // 不和单独安装的 CloudCLI 共用数据库
process.env.CLAUDE_CLI_PATH = CLAUDE_BIN;
process.env.HUB_UI_CLAUDE = CLAUDE_BIN; // 给 bin/claude 用
process.env.HUB_UI_NODE = process.execPath;
process.env.PATH = `${path.join(HERE, 'bin')}${path.delimiter}${process.env.PATH}`;
// 在系统的终端窗口里运行 bin/claude 时没有上面的环境变量，写在命令里带过去
const CLAUDE_COMMAND = `HUB_UI_CLAUDE=${shellQuote(CLAUDE_BIN)} HUB_UI_NODE=${shellQuote(process.execPath)} HUB_UI_CLAUDE_DIR=${shellQuote(CLAUDE_DIR)} ${shellQuote(path.join(HERE, 'bin', 'claude'))}`;

// ---------- 禁用 SDK ----------
const BLOCKED_SDK = /^(@anthropic-ai\/claude-agent-sdk|@openai\/codex-sdk|@opencode-ai\/sdk)(\/|$)/;
const STUB_PREFIX = 'cloudcli-sdk-blocked:';
const STUB_SOURCE = `
function blocked(name) {
  const error = new Error('SDK 已禁用（' + name + '）：这个界面只用于查看历史和打开 Shell。');
  console.error('[sdk-blocked] ' + name);
  return error;
}
export function query() { throw blocked('query'); }
export function forkSession() { throw blocked('forkSession'); }
export function createOpencodeClient() { throw blocked('createOpencodeClient'); }
export function createOpencodeServer() { throw blocked('createOpencodeServer'); }
export class Codex { constructor() { throw blocked('Codex'); } }
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (BLOCKED_SDK.test(specifier)) {
      return { url: `${STUB_PREFIX}${specifier}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith(STUB_PREFIX)) {
      return { format: 'module', source: STUB_SOURCE, shortCircuit: true };
    }
    const result = nextLoad(url, context);
    if (url === UTILS_URL) {
      return patchSource(result, 'readFileTimestamps', 'export async function readFileTimestamps(filePath) {', `export async function readFileTimestamps(filePath) {
    const base = await __originalReadFileTimestamps(filePath);
    const messageAt = await globalThis.__cloudcliLastMessageAt?.(filePath);
    return messageAt ? { ...base, updatedAt: messageAt } : base;
}
async function __originalReadFileTimestamps(filePath) {`);
    }
    if (url === SHELL_URL) {
      // 原来恢复失败时会静默新开对话（|| claude），改成直接显示错误。
      const noFallback = patchSource(result, 'claude --resume 的回退', '`claude --resume "${resumeSessionId}"${launchFlags} || claude${launchFlags}`', '`claude --resume "${resumeSessionId}"${launchFlags}`');
      // 按 Claude 当前所在的会话找终端，/clear 之后不会错接或重复打开。见 shell-follow.mjs。
      const keyLine = 'ptySessionKey = `${projectPath}_${sessionId ?? \'default\'}${commandSuffix}`;';
      const followed = patchSource(noFallback, '终端保存键', keyLine, `${keyLine}
                ptySessionKey = globalThis.__cloudcliPtyKey?.(ptySessionsMap, ptySessionKey, {
                    sessionId, provider, isPlainShell, projectPath, resumeId: resolveResumeSessionId(data, dependencies),
                    fresh: data?.localFresh === true,
                    attachKey: typeof data?.localAttachKey === 'string' ? data.localAttachKey : null,
                }) ?? ptySessionKey;`);
      // 标签页：Claude 终端在网页断开后不再 30 分钟自动结束，关标签才结束。见 tabs.mjs。
      const kept = patchSource(followed, '终端断开计时', 'session.timeoutId = setTimeout(() => {', `if (globalThis.__cloudcliKeepPty?.(ptySessionKey)) {
            return;
        }
        session.timeoutId = setTimeout(() => {`);
      if (kept === followed) {
        return followed; // 不能保证后台一直运行，就不提供标签页，免得关标签以外的方式结束终端
      }
      // 接回 Claude 终端时让它重画，不回放历史输出，否则画面会重叠错乱。见 shell-redraw.mjs。
      // 两处任何一处没对上，都会退回原来的回放。
      const tracked = patchSource(kept, '终端启动', 'ptySessionsMap.set(ptySessionKey, {', `globalThis.__cloudcliTrackPty?.(shellProcess);
                ptySessionsMap.set(ptySessionKey, {`);
      const redrawn = patchSource(tracked, '接回终端', 'if (existingSession.buffer.length > 0) {', `if (globalThis.__cloudcliRedrawPty?.(ptySessionKey, existingSession, ws, data)) {
                        // 已经让 Claude 重画
                    }
                    else if (existingSession.buffer.length > 0) {`);
      // 终端退出后，接回的连接还拿着它：不再给它发输入、改大小，否则报 ioctl(2) failed, EBADF。见 tabs.mjs。
      const guardedInput = patchSource(redrawn, '终端输入', 'shellProcess.write(readString(data.data));', `if (!globalThis.__cloudcliPtyGone?.(shellProcess)) {
                        try { shellProcess.write(readString(data.data)); } catch { /* 终端已经结束 */ }
                    }`);
      const guarded = patchSource(guardedInput, '终端改大小', 'shellProcess.resize(readNumber(data.cols, 80), readNumber(data.rows, 24));', `if (!globalThis.__cloudcliPtyGone?.(shellProcess)) {
                        try { shellProcess.resize(readNumber(data.cols, 80), readNumber(data.rows, 24)); } catch { /* 终端已经结束 */ }
                    }`);
      // Claude 交给托管进程运行，launcher 重启也不结束（见 pty-hold.mjs、pty-holder.mjs）。
      const held = patchSource(guarded, '托管进程', "const shellArgs = os.platform() === 'win32' ? ['-Command', shellCommand] : ['-c', shellCommand];",
        "const shellArgs = os.platform() === 'win32' ? ['-Command', shellCommand] : ['-c', globalThis.__cloudcliHoldCommand?.(ptySessionKey, shellCommand, data, resolvedProjectPath) ?? shellCommand];");
      // Refresh（原 Restart）和断线后的“继续”：Claude 还在运行就接上，不结束它。见 tabs.mjs。两处要一起改，
      // 只改了一处会让新旧两个终端同时存在，所以有一处没对上就都不改。真的要重启时（Bypass），先让旧的托管进程结束 Claude。
      const restartChecked = patchSource(held, '强制重启', 'if (isLoginCommand || forceRestart) {', `const restartForReal = forceRestart && !globalThis.__cloudcliReuseOnRestart?.(ptySessionsMap, ptySessionKey, data);
                if (restartForReal) {
                    globalThis.__cloudcliReleaseHolder?.(ptySessionKey);
                }
                if (isLoginCommand || restartForReal) {`);
      const restartReused = restartChecked === held ? held
        : patchSource(restartChecked, '强制重启接回', 'isLoginCommand || forceRestart ? null', 'isLoginCommand || restartForReal ? null');
      const reused = restartReused === restartChecked ? held : restartReused;
      return { ...reused, source: `${reused.source}\nglobalThis.__cloudcliPtyMap = ptySessionsMap;\n` };
    }
    if (url === CODEX_SYNC_URL && SKIP_CODEX) {
      // 不扫描 ~/.codex/sessions：启动时的全量扫描和文件监听都不再把 Codex 对话写进数据库。
      const noScan = patchSource(result, 'Codex 全量扫描', 'async synchronize(since) {', 'async synchronize(since) {\n        return 0;');
      return patchSource(noScan, 'Codex 单个文件', 'async synchronizeFile(filePath) {', 'async synchronizeFile(filePath) {\n        return null;');
    }
    if (url === UPSERT_URL) {
      // force：照常记录签名，但不跳过。
      const patched = patchSource(result, 'buildSessionUpsertedEvent', 'const projectPath = row.project_path;', `if (globalThis.__cloudcliSkipUpsert?.(row) && !arguments[1]?.force) {
        return null;
    }
    const projectPath = row.project_path;`);
      if (patched === result) {
        return result;
      }
      // 会话接续到新 ID 后，告诉网页新会话就是旧会话（providerSessionId 写旧 ID）：
      // 网页会把旧的那行换成新的，正在看旧会话的页面也会跳过去。见 session-fix.mjs。
      return { ...patched, source: `${patched.source}
globalThis.__cloudcliAnnounceReplacement = async (sessionId, replacedId) => {
    const event = await buildSessionUpsertedEvent(sessionId, { force: true });
    if (event) {
        sendToConnectedClients([JSON.stringify({ ...event, providerSessionId: replacedId })]);
    }
};
` };
    }
    return result;
  },
});

// ---------- 会话修正 ----------
// 在内存里替换 CloudCLI 的代码，不改磁盘上的 npm 包；升级后对不上就跳过，不影响启动。
function patchSource(result, label, marker, replacement) {
  const source = result.source.toString();
  if (!source.includes(marker)) {
    console.error(`[session-fix] 没找到 ${label}，CloudCLI 可能已升级；本次跳过这项修正。`);
    return result;
  }
  return { ...result, source: source.replace(marker, () => replacement) };
}

// ---------- 网关 ----------
function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function backendJson(apiPath, authorization) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: LOOPBACK, port: BACKEND_PORT, path: apiPath, headers: { authorization } },
      (response) => {
        let raw = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { raw += chunk; });
        response.on('end', () => {
          try {
            resolve({ status: response.statusCode, body: JSON.parse(raw) });
          } catch {
            resolve({ status: response.statusCode, body: null });
          }
        });
      },
    );
    request.on('error', reject);
    request.end();
  });
}

function readBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > limit) {
        reject(new Error('body too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function openTerminal(command) {
  // 命令作为 argv 传入，不拼接进 AppleScript 源码。
  const script = [
    'on run argv',
    'tell application "Terminal"',
    'activate',
    'do script (item 1 of argv)',
    'end tell',
    'end run',
  ];
  const args = script.flatMap((line) => ['-e', line]).concat('--', command);
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', args, { timeout: 15000 }, (error, _stdout, stderr) => {
      if (error) {
        reject(new Error(String(stderr || error.message).trim()));
      } else {
        resolve();
      }
    });
  });
}

async function handleOpenTerminal(req, res) {
  if (!fromLocalPage(req)) {
    return sendJson(res, 403, { error: '终端窗口只能在 Mac 本机打开' });
  }
  let sessionId;
  let projectId;
  try {
    ({ sessionId, projectId } = JSON.parse(await readBody(req)));
  } catch {
    return sendJson(res, 400, { error: '请求格式错误' });
  }
  const authorization = String(req.headers.authorization || '');
  if (sessionId == null && typeof projectId === 'string' && SAFE_ID.test(projectId)) {
    return openNewSession(res, projectId, authorization);
  }
  if (typeof sessionId !== 'string' || !SAFE_ID.test(sessionId)) {
    return sendJson(res, 400, { error: '会话 ID 无效' });
  }

  // 项目路径和 Claude 会话 ID 都向后端查询，同时完成登录校验。
  const id = encodeURIComponent(sessionId);
  const details = await backendJson(`/api/providers/sessions/${id}`, authorization);
  if (details.status !== 200) {
    return sendJson(res, details.status === 401 || details.status === 403 ? 401 : 404, { error: '未登录或会话不存在' });
  }
  const session = details.body?.data ?? details.body;
  if (session?.provider !== 'claude') {
    return sendJson(res, 400, { error: '只支持 Claude 会话' });
  }
  // 这个对话正在标签页里运行：终端窗口接到同一个 Claude 上，不另开一个。见 terminal-attach.mjs。
  const live = attachSocket && listPtys(globalThis.__cloudcliPtyMap)
    .find((tab) => tab.sessionId === sessionId || tab.sessionId === session.sessionId);
  if (live) {
    const token = createAttachToken(live.key);
    return runInTerminal(res, [process.execPath, path.join(HERE, 'server', 'attach-terminal.mjs'), attachSocket, token].map(shellQuote).join(' '));
  }
  const cwd = session.project?.fullPath;
  if (!cwd || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
    return sendJson(res, 404, { error: '项目目录不存在' });
  }
  const mapped = await backendJson(`/api/providers/sessions/${encodeURIComponent(session.sessionId)}/provider-id`, authorization);
  const resumeId = (mapped.body?.data ?? mapped.body)?.sessionId;
  if (mapped.status !== 200 || typeof resumeId !== 'string' || !SAFE_ID.test(resumeId)) {
    return sendJson(res, 409, { error: '这个会话暂时没有可恢复的 ID' });
  }

  // 走 bin/claude 而不是直接调 claude，这样后台运行的会话会自动改用 attach。
  return runInTerminal(res, `cd ${shellQuote(cwd)} && ${CLAUDE_COMMAND} --resume ${shellQuote(resumeId)}`);
}

// 向后端读项目列表，同时完成登录校验。失败时返回 { status }，成功时返回 { projects }。
async function listProjects(authorization) {
  const listed = await backendJson('/api/projects?skipSync=1&sessionsLimit=1', authorization);
  if (listed.status !== 200) {
    return { status: listed.status === 401 || listed.status === 403 ? 401 : 502 };
  }
  const body = listed.body?.data ?? listed.body;
  const projects = Array.isArray(body) ? body : body?.projects;
  return { projects: Array.isArray(projects) ? projects : [] };
}

// 按项目 ID 找到存在的项目目录；找不到时直接回复错误并返回 null。
async function projectDirectory(res, projectId, authorization) {
  const listed = await listProjects(authorization);
  if (!listed.projects) {
    sendJson(res, listed.status, { error: '未登录或读取项目失败' });
    return null;
  }
  const cwd = listed.projects.find((item) => item?.projectId === projectId)?.fullPath;
  if (typeof cwd !== 'string' || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
    sendJson(res, 404, { error: '项目目录不存在' });
    return null;
  }
  return cwd;
}

// 新对话页面还没有会话 ID，只能按项目打开：在项目目录里启动一个全新的 claude。
async function openNewSession(res, projectId, authorization) {
  const cwd = await projectDirectory(res, projectId, authorization);
  if (cwd) {
    return runInTerminal(res, `cd ${shellQuote(cwd)} && ${CLAUDE_COMMAND}`);
  }
}

// 只接受在 Mac 本机打开的页面发来的请求：窗口开在这台 Mac 上，远程打开没有意义，也防止其他网站跨站触发。
// 是不是本机见 client-address.mjs；Origin 要和网页自己的地址一样（地址已经在 ALLOWED_HOSTS 里检查过）。
function fromOwnPage(req) {
  const origin = String(req.headers.origin || '').replace(/^http:\/\//, '');
  return origin !== '' && origin === req.headers.host;
}

// 网页是不是就在这台 Mac 上打开的。Linux 上一律不是：那些功能（Finder、终端窗口、读剪贴板里的文件）只有 macOS 有。
function onThisMac(req) {
  return IS_MAC && isThisMac(req, LOCAL_HOSTS);
}

function fromLocalPage(req) {
  return fromOwnPage(req) && onThisMac(req);
}

async function readJsonBody(req, limit) {
  try {
    return JSON.parse(await readBody(req, limit));
  } catch {
    return null;
  }
}

// 在 Finder 里打开项目文件夹；给了 path 就在 Finder 里选中这个文件或文件夹。
// path 必须在项目目录里面，免得网页能让 Finder 打开任意位置。
async function handleOpenFinder(req, res) {
  if (!fromLocalPage(req)) {
    return sendJson(res, 403, { error: 'Finder 只能在 Mac 本机打开' });
  }
  const body = await readJsonBody(req);
  const projectId = body?.projectId;
  if (typeof projectId !== 'string' || !SAFE_ID.test(projectId)) {
    return sendJson(res, 400, { error: '项目 ID 无效' });
  }
  if (body.path != null && (typeof body.path !== 'string' || !path.isAbsolute(body.path))) {
    return sendJson(res, 400, { error: '路径无效' });
  }
  const cwd = await projectDirectory(res, projectId, String(req.headers.authorization || ''));
  if (!cwd) {
    return;
  }
  const root = path.resolve(cwd);
  const target = body.path == null ? root : path.resolve(body.path);
  if (target !== root && !target.startsWith(root + path.sep)) {
    return sendJson(res, 403, { error: '只能打开项目目录里的文件' });
  }
  if (!fs.existsSync(target)) {
    return sendJson(res, 404, { error: '文件不存在' });
  }
  // 路径都是绝对路径（以 / 开头），不会被 open 当成选项。
  const args = target === root ? [root] : ['-R', target];
  if (DRY_RUN) {
    return sendJson(res, 200, { ok: true, dryRun: true, args });
  }
  execFile('/usr/bin/open', args, { timeout: 15000 }, (error, _stdout, stderr) => {
    if (error) {
      sendJson(res, 500, { error: `无法打开 Finder：${String(stderr || error.message).trim()}` });
    } else {
      sendJson(res, 200, { ok: true });
    }
  });
}

// ---------- 终端对话里的路径（见 path-links.mjs、path-links.js） ----------
// 对话里的路径常在项目外面（临时目录、下载等），所以不限制在项目目录里；登录靠读项目列表来验证，和其他接口一样。
// 认路径和预览，登录后在别的设备上也能用（登录后本来就有终端，能读的没有变多）；打开应用和 Finder 只能在本机。
async function pathRequest(req, res, { localOnly = false } = {}) {
  if (!(localOnly ? fromLocalPage(req) : fromOwnPage(req))) {
    sendJson(res, 403, { error: localOnly ? '只能在 Mac 本机打开' : '请求来源不对' });
    return null;
  }
  const body = await readJsonBody(req, 64 * 1024); // 几行终端文字
  if (typeof body?.projectId !== 'string' || !SAFE_ID.test(body.projectId)) {
    sendJson(res, 400, { error: '项目 ID 无效' });
    return null;
  }
  const cwd = await projectDirectory(res, body.projectId, String(req.headers.authorization || ''));
  return cwd ? { body, cwd: path.resolve(cwd) } : null;
}

async function handleFindPaths(req, res) {
  const request = await pathRequest(req, res);
  if (!request) {
    return;
  }
  const { rows, target } = request.body;
  if (!validRows(rows, target)) {
    return sendJson(res, 400, { error: '内容无效' });
  }
  sendJson(res, 200, { paths: await findPaths(request.cwd, rows, target) });
}

// POST { projectId, lines: [文字] }：一次认很多行（工具、任务详情里的输出），每行单独看，返回同样顺序的 [[{ path, start, end… }]]。
async function handleFindPathLines(req, res) {
  const request = await pathRequest(req, res);
  if (!request) {
    return;
  }
  const { lines } = request.body;
  if (!Array.isArray(lines) || lines.length > 60 || !lines.every((line) => validRows([{ text: line }], 0))) {
    return sendJson(res, 400, { error: '内容无效' });
  }
  const found = [];
  for (const text of lines) {
    found.push(await findPaths(request.cwd, [{ text, joins: false }], 0));
  }
  sendJson(res, 200, { lines: found });
}

// ---------- 斜杠命令清单、套餐用量（见 claude-info.mjs） ----------
const claudeInfo = createClaudeInfo({ bin: path.join(HERE, 'bin', 'claude'), home: os.homedir() });

// GET ?projectId=：在这个项目里能用的斜杠命令（内置的、技能、插件、项目自己的）和可选的模型
async function handleCommands(req, res) {
  const params = new URL(req.url, 'http://local').searchParams;
  const projectId = params.get('projectId') || '';
  if (!SAFE_ID.test(projectId)) {
    return sendJson(res, 400, { error: '项目无效' });
  }
  const cwd = await projectDirectory(res, projectId, String(req.headers.authorization || ''));
  if (!cwd) {
    return undefined;
  }
  try {
    return sendJson(res, 200, await claudeInfo.commands(path.resolve(cwd), params.get('fresh') === '1'));
  } catch (error) {
    return sendJson(res, 502, { error: error.message });
  }
}

// GET ?fresh=1&detail=1：套餐用量；detail 连“什么在占用额度”一起
async function handleUsage(req, res) {
  if (!(await signedIn(req))) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const params = new URL(req.url, 'http://local').searchParams;
  try {
    return sendJson(res, 200, await claudeInfo.usage({ fresh: params.get('fresh') === '1', detail: params.get('detail') === '1' }));
  } catch (error) {
    return sendJson(res, 502, { error: error.message });
  }
}

// ---------- 手机阅读视图（见 transcript.mjs、reader.js） ----------
const transcripts = createTranscripts();

// GET ?key=<标签的终端>&epoch=&since=：那个终端里的 Claude 现在这个会话的内容，以及它在干什么。
// 没有终端时（还没连上）按 ?session= 读。
let ptysReady = false; // 重启后把还在运行的 Claude 都接回来了
async function handleTranscript(req, res) {
  const params = new URL(req.url, 'http://local').searchParams;
  const auth = await backendJson('/api/auth/user', String(req.headers.authorization || ''));
  if (auth.status !== 200) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const key = params.get('key');
  if (key && !ptysReady) {
    return sendJson(res, 503, { error: '正在启动' }); // 还没接回终端，别说成“对话是空的”
  }
  const pty = key ? listPtys(globalThis.__cloudcliPtyMap).find((item) => item.key === key) : null;
  const sessionId = pty ? (pty.cleared ? null : pty.sessionId) : params.get('session');
  const status = pty?.status ?? null;
  const base = { sessionId: sessionId ?? null, status: status?.status ?? null, waitingFor: status?.waitingFor ?? null, live: Boolean(pty) };
  if (!sessionId || !SAFE_ID.test(sessionId)) {
    return sendJson(res, 200, { ...base, empty: true });
  }
  const snapshot = await transcripts.read(sessionId, params.get('epoch'), Number(params.get('since')) || 0);
  const body = JSON.stringify(snapshot ? { ...base, ...snapshot } : { ...base, empty: true });
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  // 第一次可能有几百 KB，手机网络上压缩一下
  if (body.length > 16 * 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    res.writeHead(200, { ...headers, 'content-encoding': 'gzip', vary: 'accept-encoding' });
    return res.end(zlib.gzipSync(body));
  }
  res.writeHead(200, headers);
  return res.end(body);
}

// 刷新时不闪白：在任何样式、脚本之前，按 CloudCLI 存的主题（localStorage 的 user-preferences.theme，
// system 时看系统设置）先加上 dark 并定好底色。颜色和 CloudCLI 的 theme-color 一样，之后由它自己的样式接手。
// 顺便把 CloudCLI 自己那部分的语言默认设成中文，和这里加的界面一致；在设置里选过语言的不动。
const EARLY_THEME = '<style>html{background:#f6f4ef}html.dark{background:#141414}</style><script>(function(){try{'
  + 'var p=JSON.parse(localStorage.getItem("user-preferences")||"{}")||{};var t=p.theme;'
  + 'var d=t==="dark"||(t!=="light"&&!!(window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches));'
  + 'if(d){document.documentElement.classList.add("dark");}'
  + 'if(!p.userLanguage){if(!localStorage.getItem("userLanguage")){localStorage.setItem("userLanguage","zh-CN");}'
  + 'p.userLanguage=localStorage.getItem("userLanguage");localStorage.setItem("user-preferences",JSON.stringify(p));}}catch(e){}})();</script>';

// Google 字体的样式表会挡住整个页面的首次绘制（网络慢或连不上时白屏很久），改成加载好了再用。
function deferWebFonts(html) {
  return html.replace(/<link\b[^>]*href="https:\/\/fonts\.googleapis\.com[^"]*"[^>]*>/g, (tag) => (
    /rel="stylesheet"/.test(tag) && !/\bmedia=/.test(tag) ? tag.replace('rel="stylesheet"', 'rel="stylesheet" media="print" onload="this.media=\'all\'"') : tag
  ));
}

// 阅读视图用主程序自带的 Markdown 和清理 HTML 的库；侧边栏的终端用它自带的 xterm。
// 依赖可能在 CloudCLI 自己的 node_modules 里，也可能被 npm 提到了上一层，所以一层层往上找。
function vendorFile(...parts) {
  for (let dir = APP_ROOT; ; dir = path.dirname(dir)) {
    const file = path.join(dir, 'node_modules', ...parts);
    if (fs.existsSync(file)) {
      return file;
    }
    if (dir === path.dirname(dir)) {
      console.error(`没找到 ${parts.join('/')}，阅读视图或侧边栏的终端可能用不了。`);
      return path.join(APP_ROOT, 'node_modules', ...parts);
    }
  }
}
const VENDOR = {
  '/__local/vendor/marked.js': vendorFile('marked', 'lib', 'marked.umd.js'),
  '/__local/vendor/purify.js': vendorFile('dompurify', 'dist', 'purify.min.js'),
  '/__local/vendor/xterm.js': vendorFile('@xterm', 'xterm', 'lib', 'xterm.js'),
  '/__local/vendor/xterm.css': vendorFile('@xterm', 'xterm', 'css', 'xterm.css'),
  '/__local/vendor/addon-fit.js': vendorFile('@xterm', 'addon-fit', 'lib', 'addon-fit.js'),
};

// 发一个不用登录就能读的预览地址，见 preview-files.mjs。
const previews = createPreviews();

async function handlePreview(req, res) {
  const request = await pathRequest(req, res);
  if (!request) {
    return;
  }
  const target = request.body.path;
  if (typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0')) {
    return sendJson(res, 400, { error: '路径无效' });
  }
  try {
    sendJson(res, 200, { url: await previews.issue(request.cwd, target) });
  } catch {
    sendJson(res, 404, { error: '文件不存在，可能已经移走或删除' });
  }
}

async function handleOpenPath(req, res) {
  const request = await pathRequest(req, res, { localOnly: true });
  if (!request) {
    return;
  }
  const target = request.body.path;
  if (typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0')) {
    return sendJson(res, 400, { error: '路径无效' });
  }
  const plan = openPlan(path.resolve(target), request.body.reveal === true);
  if (!plan) {
    return sendJson(res, 404, { error: '文件不存在，可能已经移走或删除' });
  }
  if (DRY_RUN) {
    return sendJson(res, 200, { ok: true, dryRun: true, ...plan });
  }
  const run = (args) => new Promise((resolve) => {
    execFile('/usr/bin/open', args, { timeout: 15000 }, (error, _stdout, stderr) => {
      resolve(error ? String(stderr || error.message).trim() : null);
    });
  });
  let { revealed } = plan;
  let failure = await run(plan.args);
  if (failure && !revealed) { // 多半是没有应用能打开这种文件
    revealed = true;
    failure = await run(['-R', path.resolve(target)]);
  }
  if (failure) {
    return sendJson(res, 500, { error: `打开失败：${failure}` });
  }
  sendJson(res, 200, { ok: true, revealed });
}

// 标签页列表：每个运行 Claude 的终端一个标签，附上会话标题和所属项目。见 tabs.mjs。
// 标签里执行 /fork 后要给分支开的新标签。保留两分钟，网页轮询时取走；分支的会话后端还不认识时下次再查。
const FORK_KEEP_MS = 120_000;
const forkEvents = []; // { id, fromKey, jobId, at, foundAt, session }

async function collectForks(ptys, lookup) {
  const now = Date.now();
  for (const pty of ptys) {
    for (const fork of newForks(pty.sessionId)) {
      forkEvents.push({ id: fork.uuid, fromKey: pty.key, jobId: fork.jobId, at: fork.at, foundAt: now, session: null });
    }
  }
  for (let i = forkEvents.length - 1; i >= 0; i -= 1) {
    if (now - forkEvents[i].foundAt > FORK_KEEP_MS) {
      forkEvents.splice(i, 1);
    }
  }
  for (const event of forkEvents) {
    if (!event.session) {
      event.session = await lookup(sessionOfJob(event.jobId));
    }
  }
  return forkEvents.filter((event) => event.session).map((event) => ({
    id: event.id,
    fromKey: event.fromKey,
    sessionId: event.session.sessionId,
    title: event.session.summary || null,
    projectId: event.session.project?.projectId ?? null,
    projectName: event.session.project?.displayName || '',
    ageMs: now - event.at,
  }));
}

// 侧边栏的会话列表（见 workspace-ui.js）除了标签，还要：
//   - background：后台运行、还没有标签的 Claude（会话里用 /bg、claude --bg 开的，或者分支的标签没打开）。
//   - 每一项的 parentKey（从哪个会话 /fork 出来的）和 links（和哪些会话互发过消息，sent 是它发出的条数）。
const sessionLinks = createSessionLinks();
async function describeSessions(ptys, tabs, lookup) {
  const nodes = ptys.map((pty, index) => ({ record: pty.record, item: tabs[index] })).filter((node) => node.record);
  const background = [];
  for (const record of backgroundRecords()) {
    if (nodes.some((node) => node.record.pid === record.pid)) {
      continue;
    }
    const session = await lookup(record.sessionId);
    if (!session?.project) {
      continue; // 还没有对话内容，或者不在 CloudCLI 的项目里
    }
    const status = recordStatus(record);
    const item = {
      key: `bg:${record.jobId ?? record.sessionId}`,
      background: true,
      sessionId: session.sessionId,
      title: session.summary || null,
      projectId: session.project.projectId ?? null,
      projectName: session.project.displayName || '',
      projectPath: session.project.fullPath || record.cwd || '',
      pid: record.pid,
      status: status?.status ?? null,
      statusAt: status?.at ?? null,
      waitingFor: status?.waitingFor ?? null,
    };
    background.push(item);
    nodes.push({ record, item });
  }
  const holders = new Map(tabs.map((tab) => [tab.key, readHolder(holds.dir, holderOf(tab.key))]));
  // 由别的会话提议打开的，排在提议的会话下面。key 可能重复使用，比它晚启动的就不是当初那个。
  const openedBy = (key) => {
    const own = holders.get(key);
    const parent = own?.openedBy ? holders.get(own.openedBy) : null;
    return parent && parent.createdAt < own.createdAt ? own.openedBy : null;
  };
  const { parents, messages } = sessionLinks.links(nodes.map((node) => node.record));
  const byPid = new Map(nodes.map((node) => [node.record.pid, node.item]));
  for (const { record, item } of nodes) {
    item.agentName = typeof record.name === 'string' ? record.name : null; // 让 Claude 给它发消息时用的名字
    item.parentKey = byPid.get(parents.get(record.pid))?.key ?? openedBy(item.key);
    item.links = [];
  }
  const link = (item, other) => {
    let entry = item.links.find((candidate) => candidate.key === other.key);
    if (!entry) {
      entry = { key: other.key, sent: 0, received: 0, lastAt: 0 };
      item.links.push(entry);
    }
    return entry;
  };
  for (const message of messages) {
    const from = byPid.get(message.from);
    const to = byPid.get(message.to);
    const sent = link(from, to);
    const received = link(to, from);
    sent.sent += message.count;
    received.received += message.count;
    sent.lastAt = Math.max(sent.lastAt, message.lastAt);
    received.lastAt = Math.max(received.lastAt, message.lastAt);
  }
  return background;
}

async function handleListTabs(req, res) {
  const authorization = String(req.headers.authorization || '');
  const auth = await backendJson('/api/auth/user', authorization);
  if (auth.status !== 200) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const map = globalThis.__cloudcliPtyMap;
  let projects = null;
  const tabs = [];
  // 终端给的是 Claude 自己的会话 ID，后端也认，返回的 sessionId 是网页地址用的那个。
  const lookup = async (id) => {
    if (!id || !SAFE_ID.test(id)) {
      return null;
    }
    const details = await backendJson(`/api/providers/sessions/${encodeURIComponent(id)}`, authorization);
    return details.status === 200 ? (details.body?.data ?? details.body) : null;
  };
  const ptys = listPtys(map);
  for (const pty of ptys) {
    let session = await lookup(pty.sessionId);
    let cleared = pty.cleared;
    // /clear 后的新会话刚写记录、后端还没同步到：先按网页接上时的会话算，免得被当成新对话标签。
    if (!session && pty.attachedAs && pty.attachedAs !== pty.sessionId) {
      session = await lookup(pty.attachedAs);
      cleared = Boolean(session);
    }
    // 网页还没跟到新会话时，它显示的仍是接上时的会话；告诉网页这个标签也对应那个会话。
    const previous = !cleared && pty.attachedAs && pty.attachedAs !== pty.sessionId ? await lookup(pty.attachedAs) : null;
    let project = session?.project ?? null;
    if (!project) {
      projects ??= (await listProjects(authorization)).projects ?? [];
      project = projects.find((item) => item?.fullPath === pty.projectPath) ?? null;
    }
    tabs.push({
      key: pty.key,
      sessionId: session?.sessionId ?? null,
      claudeSessionId: pty.sessionId ?? null, // Claude 自己的会话 ID，引用会话时写给 Claude 看
      // CloudCLI 还没给会话起好标题时，用提议里的标题（由别的会话提议打开的才有）
      title: cleared ? '新对话' : (session?.summary !== 'Untitled Claude Session' && session?.summary)
        || readHolder(holds.dir, holderOf(pty.key))?.title || session?.summary || null,
      previousSessionId: previous?.sessionId ?? null,
      projectId: project?.projectId ?? null,
      projectName: project?.displayName || path.basename(pty.projectPath || '') || pty.projectPath || '',
      projectPath: pty.projectPath || '',
      connected: pty.connected,
      pid: pty.pid ?? null,
      // 圆点：busy 绿色；状态在你上次看过之后变过（答完了、等你确认）橙色。见 workspace-ui.js 的 dotState。
      status: pty.status?.status ?? null,
      statusAt: pty.status?.at ?? null,
      waitingFor: pty.status?.waitingFor ?? null,
    });
  }
  const forks = await collectForks(ptys, lookup);
  const background = await describeSessions(ptys, tabs, lookup).catch((error) => {
    console.error('[session-links]', error); // 只是少了关系和后台会话，标签照常返回
    return [];
  });
  // now：网页按服务器的时钟记“看过到什么时候”，和 statusAt 比较（别的设备的时钟可能不准）。
  // closed：关掉时记下了会话的项目（见 workspace-snapshots.mjs），网页据此把“继续”换成“恢复 N 个会话”。
  return sendJson(res, 200, {
    enabled: Boolean(map), tabs, background, proposals: describeProposals(tabs), requests: uiTools.waiting(), forks, closed: snapshots.summary(), now: Date.now(),
  });
}

// ---------- Claude 提议的新会话（见 session-tool.mjs） ----------
const SESSION_TOOL_PATH = '/__local/mcp';
// 出了问题想先停用：建一个空文件 ~/.hub-ui/no-session-tool，之后启动的 Claude 就不带这个工具。
const sessionToolOff = () => fs.existsSync(path.join(LOCAL_DIR, 'no-session-tool'));
const openedProposals = new Map(); // 提议 ID -> 启动的终端 key

function describeProposals(tabs) {
  return sessionTool.list().map((proposal) => {
    const tab = tabs.find((item) => item.projectPath === proposal.projectPath);
    return { ...proposal, projectName: tab?.projectName || path.basename(proposal.projectPath) };
  });
}

async function handleSessionTool(req, res) {
  const { status, body } = await sessionTool.handle({
    method: req.method,
    authorization: req.headers.authorization,
    origin: req.headers.origin,
    body: req.method === 'POST' ? await readBody(req, MAX_BODY) : '',
  });
  if (body) {
    return sendJson(res, status, body);
  }
  res.writeHead(status);
  return res.end();
}

// 像网页一样连一次后端的 Shell，让它启动终端，启动后就断开；终端留着，成为一个标签。
// takeKey()：启动了的终端的 key（由 holds 的 extend 记下），没启动是 null。
function startClaude(init, token, takeKey) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://${LOOPBACK}:${BACKEND_PORT}/shell?token=${encodeURIComponent(token)}`);
    let done = false;
    const finish = (error) => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      socket.close();
      const key = takeKey();
      if (key) {
        resolve(key);
      } else {
        reject(error ?? new Error('终端没有启动'));
      }
    };
    const timer = setTimeout(() => finish(new Error('启动超时')), 10000);
    socket.addEventListener('open', () => socket.send(JSON.stringify({
      type: 'init', provider: 'claude', isPlainShell: false, cols: 120, rows: 32, ...init,
    })));
    socket.addEventListener('message', () => finish()); // 第一条是欢迎文字或错误，这时终端已经启动或者失败
    socket.addEventListener('error', () => finish(new Error('连不上后端')));
    socket.addEventListener('close', () => finish());
  });
}

function startProposal(proposal, token, colorScheme) {
  // 不带 bypassPermissions：总是默认权限
  return startClaude({
    projectPath: proposal.projectPath, sessionId: null, hasSession: false, colorScheme, localFresh: true, localProposal: proposal.id,
  }, token, () => {
    const key = openedProposals.get(proposal.id);
    openedProposals.delete(proposal.id);
    return key;
  });
}

// ---------- 关掉项目时记下会话，下次全部恢复（见 workspace-snapshots.mjs） ----------
const restoring = new Map(); // 恢复 ID -> { openedBy, key }，由 holds 的 extend 填上 key

// 这个 Claude 是不是带 --dangerously-skip-permissions 启动的。托管进程记着；更早启动的托管进程没记，
// 就看进程的命令行（Claude 自己的进程和托管的终端进程）。
function startedWithBypass(holder, pids) {
  if (typeof holder?.bypass === 'boolean') {
    return Promise.resolve(holder.bypass);
  }
  return Promise.all(pids.filter((pid) => Number.isInteger(pid) && pid > 1).map((pid) => new Promise((resolve) => {
    try {
      execFile('ps', ['-o', 'args=', '-p', String(pid)], { timeout: 3000 }, (error, stdout) => {
        resolve(!error && /(^|\s)--dangerously-skip-permissions(\s|$)/.test(String(stdout)));
      });
    } catch {
      resolve(false);
    }
  }))).then((answers) => answers.some(Boolean));
}

// POST /__local/workspace/save { sessions: [{ key, parentKey }], activeKey }：网页关掉一个项目的全部会话前调用，
// sessions 按侧边栏的顺序（父会话在前）。只记 Claude 终端里有会话 ID、不是 /clear 后还没开始的。
async function handleSaveWorkspace(req, res) {
  const body = await readJsonBody(req);
  if ((await backendJson('/api/auth/user', String(req.headers.authorization || ''))).status !== 200) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const wanted = Array.isArray(body?.sessions) ? body.sessions.slice(0, MAX_SESSIONS * 2) : null;
  if (!wanted) {
    return sendJson(res, 400, { error: '参数不对' });
  }
  const ptys = new Map(listPtys(globalThis.__cloudcliPtyMap).map((pty) => [pty.key, pty]));
  const sessionOf = new Map();
  const sessions = [];
  let projectPath = null;
  for (const item of wanted) {
    const pty = typeof item?.key === 'string' ? ptys.get(item.key) : null;
    if (!pty || pty.cleared || !SAFE_ID.test(pty.sessionId || '') || (projectPath && pty.projectPath !== projectPath)) {
      continue;
    }
    projectPath ??= pty.projectPath;
    sessionOf.set(pty.key, pty.sessionId);
    const holder = readHolder(holds.dir, holderOf(pty.key));
    sessions.push({
      key: pty.key,
      parentKey: typeof item.parentKey === 'string' ? item.parentKey : null,
      sessionId: pty.sessionId,
      bypass: await startedWithBypass(holder, [pty.record?.pid, holder?.childPid, pty.pid]),
    });
  }
  if (!projectPath) {
    return sendJson(res, 200, { ok: true, saved: 0 });
  }
  const saved = snapshots.put(projectPath, {
    active: sessionOf.get(body.activeKey) ?? null,
    sessions: sessions.map((item) => ({ sessionId: item.sessionId, parent: sessionOf.get(item.parentKey) ?? null, bypass: item.bypass })),
  });
  return sendJson(res, 200, { ok: true, saved: saved?.sessions.length ?? 0 });
}

// 按顺序在后台恢复（resume）一组会话，已经开着的跳过。sessions: [{ sessionId, projectPath, parent, bypass }]。
// 返回 { keyOf: 会话 ID -> 终端 key, failed: 没恢复成功的, started: 新开了几个 }。
async function resumeSessions(sessions, colorScheme, authorization) {
  const scheme = ['light', 'dark'].includes(colorScheme) ? colorScheme : null;
  const token = authorization.replace(/^Bearer\s+/i, '');
  const keyOf = new Map();
  const failed = [];
  let started = 0;
  for (const session of sessions) {
    const running = listPtys(globalThis.__cloudcliPtyMap).find((pty) => pty.sessionId === session.sessionId);
    if (running) {
      keyOf.set(session.sessionId, running.key);
      continue;
    }
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    restoring.set(id, { openedBy: keyOf.get(session.parent) ?? null, key: null });
    try {
      const key = await startClaude({
        projectPath: session.projectPath, sessionId: session.sessionId, hasSession: true, colorScheme: scheme,
        bypassPermissions: session.bypass, localRestore: id,
      }, token, () => restoring.get(id)?.key ?? null);
      keyOf.set(session.sessionId, key);
      started += 1;
    } catch (error) {
      console.error('[workspace] 恢复失败：', session.sessionId, error.message);
      failed.push(session);
    } finally {
      restoring.delete(id);
    }
  }
  return { keyOf, failed, started };
}

// ---------- 保存的标签组（见 saved-groups.mjs） ----------
async function signedIn(req) {
  return (await backendJson('/api/auth/user', String(req.headers.authorization || ''))).status === 200;
}

// GET /__local/groups：全部保存的标签组。
async function handleListGroups(req, res) {
  if (!(await signedIn(req))) {
    return sendJson(res, 401, { error: '未登录' });
  }
  return sendJson(res, 200, { groups: savedGroups.list() });
}

// POST /__local/groups/save { name, id?, sessions: [{ key, parentKey, title }], activeKey }：把这些标签存成一组，
// 给了 id 就覆盖那一组。只记 Claude 终端里有会话 ID、不是 /clear 后还没开始的。
async function handleSaveGroup(req, res) {
  const body = await readJsonBody(req);
  if (!(await signedIn(req))) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const wanted = Array.isArray(body?.sessions) ? body.sessions.slice(0, MAX_GROUP_SESSIONS * 2) : null;
  if (!wanted) {
    return sendJson(res, 400, { error: '参数不对' });
  }
  const ptys = new Map(listPtys(globalThis.__cloudcliPtyMap).map((pty) => [pty.key, pty]));
  const sessionOf = new Map();
  const sessions = [];
  for (const item of wanted) {
    const pty = typeof item?.key === 'string' ? ptys.get(item.key) : null;
    if (!pty || pty.cleared || !SAFE_ID.test(pty.sessionId || '') || typeof pty.projectPath !== 'string') {
      continue;
    }
    sessionOf.set(pty.key, pty.sessionId);
    const holder = readHolder(holds.dir, holderOf(pty.key));
    sessions.push({
      sessionId: pty.sessionId,
      projectPath: pty.projectPath,
      parentKey: typeof item.parentKey === 'string' ? item.parentKey : null,
      title: typeof item.title === 'string' ? item.title : null,
      bypass: await startedWithBypass(holder, [pty.record?.pid, holder?.childPid, pty.pid]),
    });
  }
  if (!sessions.length) {
    return sendJson(res, 400, { error: '没有能保存的会话（还没发过消息的新对话存不了）' });
  }
  const group = savedGroups.save({
    id: typeof body.id === 'string' ? body.id : null,
    name: body.name,
    active: sessionOf.get(body.activeKey) ?? null,
    sessions: sessions.map(({ parentKey, ...item }) => ({ ...item, parent: sessionOf.get(parentKey) ?? null })),
  });
  return group ? sendJson(res, 200, { ok: true, group }) : sendJson(res, 404, { error: '这个标签组已经不在了' });
}

// POST /__local/groups/restore { id, colorScheme }：把组里的会话一个个在后台恢复（已经开着的跳过），组本身留着。
async function handleRestoreGroup(req, res) {
  const body = await readJsonBody(req);
  const authorization = String(req.headers.authorization || '');
  if (!(await signedIn(req))) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const group = typeof body?.id === 'string' ? savedGroups.get(body.id) : null;
  if (!group) {
    return sendJson(res, 404, { error: '这个标签组已经不在了' });
  }
  const { keyOf, failed, started } = await resumeSessions(group.sessions, body.colorScheme, authorization);
  const active = keyOf.has(group.active) ? group.active : group.sessions.find((item) => keyOf.has(item.sessionId))?.sessionId ?? null;
  return sendJson(res, 200, { ok: true, active, started, failed: failed.length });
}

// ---------- 后台任务（见 transcript.mjs 的 tasks / task） ----------
// 和 /__local/transcript 一样按 ?key=（标签的终端）或 ?session= 找会话。
async function taskSession(req, res) {
  const params = new URL(req.url, 'http://local').searchParams;
  if (!(await signedIn(req))) {
    sendJson(res, 401, { error: '未登录' });
    return null;
  }
  const key = params.get('key');
  const pty = key ? listPtys(globalThis.__cloudcliPtyMap).find((item) => item.key === key) : null;
  const sessionId = pty ? (pty.cleared ? null : pty.sessionId) : params.get('session');
  return { params, pty, sessionId: SAFE_ID.test(sessionId || '') ? sessionId : null };
}

// GET /__local/tasks?key=|session=：这个会话的后台命令和子智能体
async function handleTasks(req, res) {
  const found = await taskSession(req, res);
  if (!found) {
    return;
  }
  sendJson(res, 200, {
    tasks: found.sessionId ? await transcripts.tasks(found.sessionId) : [],
    todos: todoView(found.pty, found.pty?.sessionId || found.sessionId),
  });
}

// ---------- 待办（见 todos.mjs） ----------
function todoView(pty, sessionId) {
  const holder = pty ? holderOf(pty.key) : null;
  todos.follow(holder, pty && !pty.cleared ? sessionId : null);
  return todos.view(sessionId, holder);
}

// POST /__local/todos { key | session, action, … }：网页上的增删、排序、开始做。返回改完的整份
async function handleTodos(req, res) {
  const body = await readJsonBody(req);
  if (!(await signedIn(req))) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const pty = body?.key ? listPtys(globalThis.__cloudcliPtyMap).find((item) => item.key === body.key) : null;
  const sessionId = pty ? pty.sessionId : body?.session;
  if (typeof sessionId !== 'string' || !SAFE_ID.test(sessionId)) {
    return sendJson(res, 409, { error: '这个对话还没开始，先说第一句话' });
  }
  const { action } = body;
  const outcome = action === 'add' ? todos.add(sessionId, { text: body.text, first: body.first === true })
    : action === 'take' ? todos.take(sessionId, body.id, true, !todoView(pty, sessionId).hook) : todos.update(sessionId, body);
  return outcome.error ? sendJson(res, 400, { error: outcome.error }) : sendJson(res, 200, { ...outcome, todos: todoView(pty, sessionId) });
}

// POST /__local/hook/stop：标签里的 Claude 每做完一轮来问（Stop 钩子），令牌和 MCP 工具用的是同一个
async function handleStopHook(req, res) {
  const holder = req.headers.origin ? null : sessionTool.holderOfToken(req.headers.authorization);
  if (!holder) {
    return sendJson(res, 403, { error: '令牌无效' });
  }
  let input = null;
  try {
    input = JSON.parse(await readBody(req, 8 * 1024 * 1024)); // 里面有 Claude 这一轮最后说的话
  } catch {
    // 太大或者不是 JSON：让它停
  }
  if (typeof input?.session_id !== 'string' || !SAFE_ID.test(input.session_id)) {
    return sendJson(res, 200, {});
  }
  todos.follow(holder, input.session_id);
  return sendJson(res, 200, todos.stop(input.session_id, input));
}

// GET /__local/task?key=|session=&id=<工具调用 ID>&epoch=&since=：一个任务的输出或子智能体的对话
async function handleTask(req, res) {
  const found = await taskSession(req, res);
  if (!found) {
    return;
  }
  const id = found.params.get('id');
  const detail = found.sessionId && SAFE_ID.test(id || '')
    ? await transcripts.task(found.sessionId, id, found.params.get('epoch'), Number(found.params.get('since')) || 0)
    : null;
  return detail ? sendJson(res, 200, detail) : sendJson(res, 404, { error: '找不到这个任务' });
}

// GET /__local/tool-image?key=|session=&id=<工具调用 ID>&i=<第几张>：工具结果里的图片（Claude 读的图片、截图）
async function handleToolImage(req, res) {
  const found = await taskSession(req, res);
  if (!found) {
    return;
  }
  const id = found.params.get('id') || '';
  const image = found.sessionId && SAFE_ID.test(id) ? await transcripts.toolImage(found.sessionId, id, Number(found.params.get('i')) || 0) : null;
  if (!image) {
    return sendJson(res, 404, { error: '找不到这张图' });
  }
  res.writeHead(200, { 'content-type': image.type, 'content-length': image.data.length, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
  return res.end(image.data);
}

// POST /__local/groups/rename { id, name }、POST /__local/groups/delete { id }
async function handleEditGroup(req, res) {
  const body = await readJsonBody(req);
  if (!(await signedIn(req))) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const id = typeof body?.id === 'string' ? body.id : '';
  if (req.url.split('?')[0].endsWith('/delete')) {
    return savedGroups.remove(id) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: '这个标签组已经不在了' });
  }
  const group = savedGroups.rename(id, body?.name);
  return group ? sendJson(res, 200, { ok: true, group }) : sendJson(res, 400, { error: '名字不能为空' });
}

// POST /__local/workspace/restore { projectPath, colorScheme }：把记下的会话一个个在后台恢复（已经开着的跳过），
// 返回当时正看着的那个，网页接着打开它。
async function handleRestoreWorkspace(req, res) {
  const body = await readJsonBody(req);
  const authorization = String(req.headers.authorization || '');
  if ((await backendJson('/api/auth/user', authorization)).status !== 200) {
    return sendJson(res, 401, { error: '未登录' });
  }
  if (typeof body?.projectPath !== 'string') {
    return sendJson(res, 400, { error: '参数不对' });
  }
  const snapshot = snapshots.take(body.projectPath);
  if (!snapshot) {
    return sendJson(res, 404, { error: '没有记下这个项目关闭时的会话' });
  }
  const sessions = snapshot.sessions.map((session) => ({ ...session, projectPath: body.projectPath }));
  const { keyOf, failed, started } = await resumeSessions(sessions, body.colorScheme, authorization);
  if (failed.length) {
    // 没恢复成功的留着，下次还能再试；正看着的那个没成功，就换成成功了的第一个。
    snapshots.put(body.projectPath, { active: snapshot.active, sessions: failed });
  }
  const active = keyOf.has(snapshot.active) ? snapshot.active : snapshot.sessions.find((item) => keyOf.has(item.sessionId))?.sessionId ?? null;
  return sendJson(res, 200, { ok: true, active, started, failed: failed.length });
}

async function handleProposal(req, res) {
  const body = await readJsonBody(req);
  const authorization = String(req.headers.authorization || '');
  if ((await backendJson('/api/auth/user', authorization)).status !== 200) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const gone = () => sendJson(res, 404, { error: '这个提议已经处理过了' });
  if (typeof body?.id !== 'string') {
    return sendJson(res, 400, { error: '提议无效' });
  }
  if (req.url.split('?')[0].endsWith('/dismiss')) {
    return sessionTool.dismiss(body.id) ? sendJson(res, 200, { ok: true }) : gone();
  }
  const proposal = sessionTool.approve(body.id);
  if (!proposal) {
    return gone();
  }
  try {
    const scheme = ['light', 'dark'].includes(body.colorScheme) ? body.colorScheme : null;
    const key = await startProposal(proposal, authorization.replace(/^Bearer\s+/i, ''), scheme);
    return sendJson(res, 200, { ok: true, key });
  } catch (error) {
    sessionTool.restore(body.id);
    return sendJson(res, 500, { error: `新会话没能启动：${error.message}` });
  }
}

// POST /__local/ui-requests/take { id }：网页领取 Claude 要它做的一件事（见 ui-tools.mjs），领到才执行
async function handleTakeRequest(req, res) {
  const body = await readJsonBody(req);
  if (!(await signedIn(req))) {
    return sendJson(res, 401, { error: '未登录' });
  }
  return uiTools.take(String(body?.id || '')) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: '已经处理过了' });
}

// POST /__local/transcript/rewind { key, epoch, item }：在网页上退回到了这条消息之前（见 transcript.mjs 的 rewind）
async function handleTranscriptRewind(req, res) {
  const body = await readJsonBody(req);
  if (!(await signedIn(req))) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const pty = listPtys(globalThis.__cloudcliPtyMap).find((item) => item.key === body?.key);
  const ok = pty?.sessionId && !pty.cleared && await transcripts.rewind(pty.sessionId, String(body.epoch || ''), Number(body.item));
  return ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 409, { error: '对话已经变了' });
}

// ---------- 全局搜索（见 search.mjs） ----------
// GET /__local/search?q=&scope=all|chat|memory|tools&project=<项目文件夹>、/search/around?id=&before=&after=：一条的前后文
// GET /__local/search/session?id=：这个会话在 CloudCLI 里是哪个，用来打开它
async function handleSearch(req, res) {
  if (!(await signedIn(req))) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const { pathname, searchParams: params } = new URL(req.url, 'http://local');
  const count = (name, fallback, max) => Math.max(0, Math.min(max, Number.parseInt(params.get(name), 10) || fallback));
  try {
    if (pathname.endsWith('/around')) {
      const id = Number(params.get('id'));
      const found = Number.isInteger(id) ? await search.around({ id, before: count('before', 0, 100), after: count('after', 0, 100) }) : null;
      return found ? sendJson(res, 200, found) : sendJson(res, 404, { error: '这条内容已经不在了' });
    }
    if (pathname.endsWith('/session')) {
      const id = params.get('id') || '';
      const details = SAFE_ID.test(id) ? await backendJson(`/api/providers/sessions/${encodeURIComponent(id)}`, String(req.headers.authorization || '')) : null;
      const session = details?.status === 200 ? (details.body?.data ?? details.body) : null;
      return session?.sessionId && session.project
        ? sendJson(res, 200, { sessionId: session.sessionId, title: session.summary || null, projectId: session.project.projectId ?? null, projectName: session.project.displayName || '' })
        : sendJson(res, 404, { error: '这个会话不在 CloudCLI 的项目里，打不开，只能在这里看内容' });
    }
    const found = await search.search({
      query: (params.get('q') || '').slice(0, 500), scope: params.get('scope') || 'all', project: params.get('project') || null, limit: 40,
    });
    return sendJson(res, 200, { ...found, index: search.progress() });
  } catch (error) {
    return sendJson(res, 503, { error: error.message, index: search.progress() });
  }
}

// 粘贴 Finder 里复制的文件（见 clipboard-files.mjs），只在这台 Mac 上打开的网页能用：别的设备粘贴的是它自己的剪贴板。
//   POST /__local/clipboard-files             剪贴板里文件的路径，网页把它输入对话
//   POST /__local/files-paste { projectId, dir }  把这些文件复制到项目里的 dir（相对项目根目录或绝对路径，空的是根目录）
async function handleClipboardFiles(req, res) {
  if (!fromLocalPage(req)) {
    req.resume();
    return sendJson(res, 403, { error: '只能在 Mac 本机上粘贴复制的文件' });
  }
  const authorization = String(req.headers.authorization || '');
  if (req.url.split('?')[0] === '/__local/clipboard-files') {
    req.resume();
    if ((await backendJson('/api/auth/user', authorization)).status !== 200) {
      return sendJson(res, 401, { error: '未登录' });
    }
    try {
      return sendJson(res, 200, { paths: await readClipboardFiles() });
    } catch (error) {
      return sendJson(res, 500, { error: error.message });
    }
  }
  const body = await readJsonBody(req);
  const projectId = body?.projectId;
  if (typeof projectId !== 'string' || !SAFE_ID.test(projectId) || (body.dir != null && typeof body.dir !== 'string')) {
    return sendJson(res, 400, { error: '参数不对' });
  }
  const cwd = await projectDirectory(res, projectId, authorization);
  if (!cwd) {
    return undefined;
  }
  try {
    const sources = await readClipboardFiles();
    if (!sources.length) {
      return sendJson(res, 200, { paths: [] });
    }
    const dir = await resolveUploadDir(cwd, body.dir || '');
    return sendJson(res, 200, { paths: await copyInto(sources, dir) });
  } catch (error) {
    if (error.statusCode) {
      return sendJson(res, error.statusCode, { error: error.message });
    }
    const known = { ENOSPC: [507, '磁盘空间不够'], EACCES: [403, '没有权限读或写'], EPERM: [403, '没有权限读或写'], ENOENT: [404, '复制的文件已经不在了'] };
    const [status, message] = known[error.code] || [500, `复制失败：${error.message}`];
    return sendJson(res, status, { error: message });
  }
}

// 从 Finder 拖进网页的文件在这台 Mac 上的路径（见 clipboard-files.mjs 的 readDragFiles），只在本机打开的网页能用。
//   POST /__local/drag-files { files: [{ name, size, lastModified, dir }] }  -> { paths }；对不上时 paths 是空的，网页改成上传
async function handleDragFiles(req, res) {
  if (!fromLocalPage(req)) {
    req.resume();
    return sendJson(res, 403, { error: '只能在 Mac 本机上用' });
  }
  const body = await readJsonBody(req);
  if ((await backendJson('/api/auth/user', String(req.headers.authorization || ''))).status !== 200) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const files = Array.isArray(body?.files) ? body.files.slice(0, 200) : [];
  try {
    return sendJson(res, 200, { paths: (await matchDropped(await readDragFiles(), files)) || [] });
  } catch (error) {
    return sendJson(res, 200, { paths: [], error: error.message });
  }
}

// 主页“快速对话”输入框：登记用户输入的话，返回 ID；网页随后开的新对话 init 带上它（localProposal），claude 以这段话开场。
async function handleQuickPrompt(req, res) {
  const body = await readJsonBody(req);
  const authorization = String(req.headers.authorization || '');
  if ((await backendJson('/api/auth/user', authorization)).status !== 200) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const id = sessionTool.approveDirect(body?.projectPath, body?.prompt);
  return id ? sendJson(res, 200, { id }) : sendJson(res, 400, { error: '内容为空或太长' });
}

// 文件目录里被 .gitignore 隐藏的项（见 ignored-files.mjs）。不带 path：列出被隐藏的最上层的项；
// 带 path：列出项目里这个文件夹的一层，点开被隐藏的文件夹时用。
const ignoredFiles = createIgnoredFiles({ appRoot: APP_ROOT });
async function handleHiddenFiles(req, res) {
  const params = new URL(req.url, 'http://local').searchParams;
  const projectId = params.get('projectId');
  if (!SAFE_ID.test(projectId || '')) {
    return sendJson(res, 400, { error: '项目 ID 不对' });
  }
  const root = await projectDirectory(res, projectId, String(req.headers.authorization || ''));
  if (!root) {
    return;
  }
  const dir = params.get('path');
  try {
    return sendJson(res, 200, dir ? await ignoredFiles.listDirectory(root, dir) : await ignoredFiles.ignoredEntries(root));
  } catch (error) {
    if (error.statusCode) {
      return sendJson(res, error.statusCode, { error: error.message });
    }
    return sendJson(res, error.code === 'ENOENT' ? 404 : 500, { error: error.code === 'ENOENT' ? '文件夹不存在' : '读取失败' });
  }
}

// 懒加载的文件目录：files-dir 列出一个文件夹的一层（不带 path 是项目根目录），files-search 按名字在整个项目里找。
// 不再用 CloudCLI 一次读完整个项目的接口（超过一万项就报错）。见 ignored-files.mjs 的 listLevel、search。
async function handleFilesDir(req, res) {
  const params = new URL(req.url, 'http://local').searchParams;
  const projectId = params.get('projectId');
  if (!SAFE_ID.test(projectId || '')) {
    return sendJson(res, 400, { error: '项目 ID 不对' });
  }
  const root = await projectDirectory(res, projectId, String(req.headers.authorization || ''));
  if (!root) {
    return;
  }
  try {
    if (req.url.startsWith('/__local/files-search')) {
      return sendJson(res, 200, await ignoredFiles.search(root, String(params.get('q') || '').slice(0, 200)));
    }
    return sendJson(res, 200, await ignoredFiles.listLevel(root, params.get('path') || ''));
  } catch (error) {
    if (error.statusCode) {
      return sendJson(res, error.statusCode, { error: error.message });
    }
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return sendJson(res, 404, { error: '文件夹不存在' });
    }
    if (error.code === 'EACCES' || error.code === 'EPERM') {
      return sendJson(res, 403, { error: '没有权限读这个文件夹' });
    }
    console.error('[files-dir]', error);
    return sendJson(res, 500, { error: '读取失败' });
  }
}

// ---------- 远程（SSH）目录 ----------
// 每个项目可以配几个远程服务器上的目录，文件目录里和本地文件一起显示，编辑器照样能打开、保存。见 remote-files.mjs。
// 关掉项目时记下的会话（见 handleSaveWorkspace）
const snapshots = createWorkspaceSnapshots({ file: path.join(LOCAL_DIR, 'closed-workspaces.json') });
const search = createSearch({ dbFile: path.join(LOCAL_DIR, 'search.db') });
// 手动保存的标签组（见 handleSaveGroup）
const savedGroups = createSavedGroups({ file: path.join(LOCAL_DIR, 'saved-groups.json') });
const remoteFiles = createRemoteFiles({
  configPath: path.join(LOCAL_DIR, 'remotes.json'),
  controlDir: LOCAL_DIR,
  appRoot: APP_ROOT,
});

function sendRemoteError(res, error) {
  if (error?.statusCode) {
    return sendJson(res, error.statusCode, { error: error.message });
  }
  console.error('[remote-files]', error);
  return sendJson(res, 500, { error: '远程操作失败' });
}

function remoteView(remote) {
  return { id: remote.id, host: remote.host, path: remote.path, root: remoteFiles.markerOf(remote, remote.path) };
}

// GET：这个项目的远程目录和 ~/.ssh/config 里的主机；POST：添加 { projectId, host, path }；
// POST /remove：删掉 { projectId, id }（只删配置，不动远程文件）。
// 主页的项目分类（见 project-groups.mjs）。GET 读全部，POST 一次做一个操作，都返回改完的全部。
const projectGroups = createProjectGroups({ configPath: path.join(LOCAL_DIR, 'project-groups.json') });

// 主页“最近项目”：各项目最近一次打开标签的时间（见 recent-projects.mjs）。
const recentProjects = createRecentProjects({ configPath: path.join(LOCAL_DIR, 'recent-projects.json') });

async function handleRecentProjects(req, res) {
  const auth = await backendJson('/api/auth/user', String(req.headers.authorization || ''));
  if (auth.status !== 200) {
    return sendJson(res, 401, { error: '未登录' });
  }
  return sendJson(res, 200, { opened: recentProjects.list() });
}

async function handleProjectGroups(req, res) {
  const body = req.method === 'POST' ? await readJsonBody(req) : null;
  const auth = await backendJson('/api/auth/user', String(req.headers.authorization || ''));
  if (auth.status !== 200) {
    return sendJson(res, 401, { error: '未登录' });
  }
  if (req.method === 'GET') {
    return sendJson(res, 200, projectGroups.read());
  }
  try {
    return sendJson(res, 200, projectGroups.apply(body));
  } catch (error) {
    if (error instanceof GroupError) {
      return sendJson(res, error.status, { error: error.message });
    }
    throw error;
  }
}

async function handleRemotes(req, res) {
  const authorization = String(req.headers.authorization || '');
  const pathname = req.url.split('?')[0];
  const body = req.method === 'POST' ? await readJsonBody(req) : null;
  const projectId = req.method === 'POST' ? body?.projectId : new URL(req.url, 'http://local').searchParams.get('projectId');
  if (!SAFE_ID.test(projectId || '')) {
    return sendJson(res, 400, { error: '项目 ID 不对' });
  }
  const root = await projectDirectory(res, projectId, authorization);
  if (!root) {
    return;
  }
  try {
    if (req.method === 'GET') {
      return sendJson(res, 200, {
        remotes: remoteFiles.remotesOf(root).map(remoteView),
        hosts: remoteFiles.sshHosts(path.join(os.homedir(), '.ssh', 'config')),
      });
    }
    if (pathname === '/__local/remotes/remove') {
      return sendJson(res, remoteFiles.removeRemote(root, String(body?.id || '')) ? 200 : 404, { ok: true });
    }
    return sendJson(res, 200, { remote: remoteView(await remoteFiles.addRemote(root, body?.host, body?.path)) });
  } catch (error) {
    return sendRemoteError(res, error);
  }
}

// 列出远程目录的一层。path 是网页里的远程路径（/__ssh__/<ID>/...）。
async function handleRemoteDir(req, res) {
  const params = new URL(req.url, 'http://local').searchParams;
  const projectId = params.get('projectId');
  if (!SAFE_ID.test(projectId || '')) {
    return sendJson(res, 400, { error: '项目 ID 不对' });
  }
  const root = await projectDirectory(res, projectId, String(req.headers.authorization || ''));
  if (!root) {
    return;
  }
  try {
    const target = remoteFiles.parseMarker(root, params.get('path'));
    if (!target) {
      return sendJson(res, 400, { error: '不是远程路径' });
    }
    return sendJson(res, 200, await remoteFiles.listDirectory(target.remote, target.remotePath));
  } catch (error) {
    return sendRemoteError(res, error);
  }
}

// CloudCLI 编辑器读写文件的三个接口。路径是远程路径时在这里用 ssh 处理，返回和后端一样的格式；
// 其他照常转给后端。返回 false 表示不是远程路径，交给 proxyHttp。
const EDITOR_ROUTE = /^\/api\/file-tree\/projects\/([^/]+)\/(file|files\/content)$/;

function readBuffer(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('文件太大'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// 已经读出请求体的请求照原样转给后端。
function proxyWithBody(req, res, body) {
  const headers = { ...req.headers, 'content-length': String(body.length) };
  delete headers['transfer-encoding'];
  const upstream = http.request({ host: LOOPBACK, port: BACKEND_PORT, method: req.method, path: req.url, headers }, (response) => {
    res.writeHead(response.statusCode, response.headers);
    response.pipe(res);
  });
  upstream.on('error', () => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: '后端还没有就绪' });
    }
  });
  upstream.end(body);
}

// 预览对话里提到的、项目外面的文件（临时目录、下载等，见 path-links.js）。后端只让读项目里的，所以在这里读。
// 只读；保存仍由后端拒绝。返回 false 表示文件在项目里，交给后端。
const MAX_OUTSIDE_TEXT = 10 * 1024 * 1024;

async function handleOutsideFile(req, res, projectId, kind, filePath) {
  if (!filePath || !path.isAbsolute(filePath) || filePath.includes('\0') || !SAFE_ID.test(projectId)) {
    return false;
  }
  const root = await projectDirectory(res, projectId, String(req.headers.authorization || ''));
  if (!root) {
    return true;
  }
  const target = path.resolve(filePath);
  if (target === path.resolve(root) || target.startsWith(path.resolve(root) + path.sep)) {
    return false;
  }
  let handle;
  try {
    // O_NONBLOCK：万一是管道，不会一直等着
    handle = await fs.promises.open(target, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile()) {
      sendJson(res, 400, { error: '这不是文件' });
      return true;
    }
    if (kind === 'file') {
      if (info.size > MAX_OUTSIDE_TEXT) {
        sendJson(res, 413, { error: '文件太大，不能在网页里预览' });
      } else {
        sendJson(res, 200, { content: await handle.readFile('utf8'), path: target });
      }
      return true;
    }
    // 类型由网页按扩展名决定；这里不给可执行的类型，直接打开这个地址也不会当成网页运行
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
    await pipeline(handle.createReadStream({ autoClose: false }), res);
  } catch (error) {
    if (res.headersSent) {
      res.destroy(); // 传到一半断了，多半是网页关掉了预览
    } else {
      const missing = error.code === 'ENOENT' || error.code === 'ENOTDIR';
      const denied = error.code === 'EACCES' || error.code === 'EPERM';
      sendJson(res, missing ? 404 : denied ? 403 : 500, { error: missing ? '文件不存在' : denied ? '没有权限读这个文件' : '读取失败' });
    }
  } finally {
    await handle?.close().catch(() => {});
  }
  return true;
}

async function handleRemoteEditor(req, res, match) {
  const projectId = decodeURIComponent(match[1]);
  const kind = match[2];
  const authorization = String(req.headers.authorization || '');
  const params = new URL(req.url, 'http://local').searchParams;
  let marker = null;
  let content = null;
  if (req.method === 'GET') {
    marker = params.get(kind === 'file' ? 'filePath' : 'path');
    if (!marker?.startsWith(REMOTE_PREFIX)) {
      return handleOutsideFile(req, res, projectId, kind, marker);
    }
  } else if (req.method === 'PUT' && kind === 'file') {
    let body;
    try {
      body = await readBuffer(req, 60 * 1024 * 1024);
    } catch (error) {
      return sendRemoteError(res, error);
    }
    let parsed = null;
    try {
      parsed = JSON.parse(body.toString('utf8'));
    } catch {
      // 交给后端报错
    }
    if (typeof parsed?.filePath !== 'string' || !parsed.filePath.startsWith(REMOTE_PREFIX)) {
      proxyWithBody(req, res, body);
      return true;
    }
    if (typeof parsed.content !== 'string') {
      return sendJson(res, 400, { error: 'Content must be a string' });
    }
    marker = parsed.filePath;
    content = parsed.content;
  } else {
    return false;
  }
  if (!SAFE_ID.test(projectId)) {
    return sendJson(res, 400, { error: '项目 ID 不对' });
  }
  const root = await projectDirectory(res, projectId, authorization);
  if (!root) {
    return true;
  }
  try {
    const target = remoteFiles.parseMarker(root, marker);
    if (content !== null) {
      await remoteFiles.writeText(target.remote, target.remotePath, content);
      return sendJson(res, 200, { success: true, path: marker, message: 'File saved successfully' });
    }
    if (kind === 'file') {
      return sendJson(res, 200, { content: await remoteFiles.readText(target.remote, target.remotePath), path: marker });
    }
    const file = await remoteFiles.readBinary(target.remote, target.remotePath);
    res.writeHead(200, { 'content-type': file.contentType, 'content-length': String(file.buffer.length), 'cache-control': 'no-store' });
    res.end(file.buffer);
    return true;
  } catch (error) {
    return sendRemoteError(res, error);
  }
}

// 拖进 Shell 的文件：复制到当前项目的文件夹，返回路径，网页把路径输入终端。见 drop-upload.mjs。
async function handleUpload(req, res) {
  const params = new URL(req.url, 'http://local').searchParams;
  const projectId = params.get('projectId');
  if (!SAFE_ID.test(projectId || '')) {
    req.resume();
    return sendJson(res, 400, { error: '项目无效' });
  }
  // 按项目 ID 找项目文件夹，同时完成登录校验；失败时已经回复了错误。
  const cwd = await projectDirectory(res, projectId, String(req.headers.authorization || ''));
  if (!cwd) {
    req.resume();
    return undefined;
  }
  try {
    // 拖进左边文件目录的：放到拖到的那个文件夹（dir），拖进来的是文件夹时还有里面的相对路径（sub）
    // （单独的地址：老 launcher 没有它，请求会失败，而不是忽略 dir 把文件放到根目录）
    const dir = req.url.startsWith('/__local/files-upload') ? await resolveUploadDir(cwd, params.get('dir'), params.get('sub')) : await attachmentDir(cwd);
    if (!await hasSpaceFor(dir, Number(req.headers['content-length']))) {
      req.resume();
      return sendJson(res, 507, { error: '磁盘空间不够' });
    }
    return sendJson(res, 200, { path: await saveUpload(req, dir, params.get('name')) });
  } catch (error) {
    req.resume();
    if (error.code === 'ENOSPC') {
      return sendJson(res, 507, { error: '磁盘空间不够' });
    }
    if (error.statusCode) {
      return sendJson(res, error.statusCode, { error: error.message });
    }
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EEXIST') {
      return sendJson(res, 400, { error: '目标文件夹不存在或不是文件夹' });
    }
    if (error.code === 'EACCES' || error.code === 'EPERM') {
      return sendJson(res, 403, { error: '没有权限写这个文件夹' });
    }
    throw error;
  }
}

// 关标签：结束对应的终端。
async function handleCloseTab(req, res) {
  const key = (await readJsonBody(req))?.key;
  if (typeof key !== 'string') {
    return sendJson(res, 400, { error: '标签无效' });
  }
  const auth = await backendJson('/api/auth/user', String(req.headers.authorization || ''));
  if (auth.status !== 200) {
    return sendJson(res, 401, { error: '未登录' });
  }
  if (!closePty(globalThis.__cloudcliPtyMap, key)) {
    return sendJson(res, 404, { error: '这个终端已经结束了' });
  }
  return sendJson(res, 200, { ok: true });
}

// 右边侧栏关掉一个终端：结束那个 plain shell（CloudCLI 断开后会留 30 分钟），只认侧栏自己开的（local-side、local-side-2……）
const SIDE_SHELL_ID = /^local-side(?:-\d+)?$/;
async function handleCloseSideShell(req, res) {
  const body = await readJsonBody(req);
  const projectPath = body?.projectPath;
  const id = body?.id;
  if (typeof projectPath !== 'string' || !projectPath || typeof id !== 'string' || !SIDE_SHELL_ID.test(id)) {
    return sendJson(res, 400, { error: '终端无效' });
  }
  const auth = await backendJson('/api/auth/user', String(req.headers.authorization || ''));
  if (auth.status !== 200) {
    return sendJson(res, 401, { error: '未登录' });
  }
  const map = globalThis.__cloudcliPtyMap;
  let closed = 0;
  for (const [key, entry] of map ?? []) {
    if (entry?.projectPath !== projectPath || !key.startsWith(`${projectPath}_${id}_`)) {
      continue;
    }
    if (entry.timeoutId) {
      clearTimeout(entry.timeoutId);
      entry.timeoutId = null;
    }
    try {
      entry.pty?.kill();
    } catch {
      // 已经退出
    }
    map.delete(key);
    closed += 1;
  }
  return sendJson(res, 200, { ok: true, closed });
}

async function runInTerminal(res, command) {
  if (DRY_RUN) {
    return sendJson(res, 200, { ok: true, dryRun: true, command });
  }
  try {
    await openTerminal(command);
    return sendJson(res, 200, { ok: true });
  } catch (error) {
    return sendJson(res, 500, { error: `无法打开终端：${error.message}` });
  }
}

// Shell 标签页里执行 /clear 后，Claude 已经换到新会话，网页据此跳过去。
async function handleShellFollow(req, res) {
  const sessionId = new URL(req.url, 'http://local').searchParams.get('session');
  if (!SAFE_ID.test(sessionId || '')) {
    return sendJson(res, 400, { error: '会话 ID 无效' });
  }
  const authorization = String(req.headers.authorization || '');
  const own = await backendJson(`/api/providers/sessions/${encodeURIComponent(sessionId)}`, authorization);
  if (own.status !== 200) {
    return sendJson(res, own.status === 401 || own.status === 403 ? 401 : 404, { error: '未登录或会话不存在' });
  }
  if (new URL(req.url, 'http://local').searchParams.get('adopt') === '1') {
    return sendJson(res, 200, { adopted: adoptSession(sessionId) });
  }
  const target = followTarget(sessionId);
  if (!target) {
    return sendJson(res, 200, { sessionId: null });
  }
  // 新会话要等 CloudCLI 同步进列表才能打开，没同步到就下次再说。
  const next = await backendJson(`/api/providers/sessions/${encodeURIComponent(target)}`, authorization);
  return sendJson(res, 200, { sessionId: next.status === 200 ? target : null });
}

// 改过的主程序，按文件名缓存在内存里。文件名带内容哈希，升级后自然是另一份。
const patchedEntries = new Map();

function loadPatchedEntry(pathname) {
  if (!patchedEntries.has(pathname)) {
    const pending = new Promise((resolve, reject) => {
      http.get({ host: LOOPBACK, port: BACKEND_PORT, path: pathname }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          if (response.statusCode !== 200) {
            reject(new Error(`后端返回 ${response.statusCode}`));
            return;
          }
          resolve(Buffer.from(patchKeepShell(patchUrlRegex(patchTerminalOpen(patchShellLabels(patchBrand(patchBundle(Buffer.concat(chunks).toString('utf8')))))))));
        });
        response.on('error', reject);
      }).on('error', reject);
    });
    pending.catch(() => patchedEntries.delete(pathname)); // 失败了下次重试
    patchedEntries.set(pathname, pending);
  }
  return patchedEntries.get(pathname);
}

async function servePatchedEntry(pathname, res) {
  const body = await loadPatchedEntry(pathname);
  res.writeHead(200, {
    'content-type': 'application/javascript; charset=utf-8',
    'content-length': body.length,
    // 地址里有补丁版本号，内容不会变，可以和原来一样长期缓存。
    'cache-control': 'public, max-age=31536000, immutable',
  });
  res.end(body);
}

function proxyHttp(req, res) {
  const headers = { ...req.headers };
  const wantsHtml = req.method === 'GET' && String(headers.accept || '').includes('text/html');
  if (wantsHtml) {
    // 拿到未压缩、非 304 的 HTML 才能插入脚本。
    delete headers['accept-encoding'];
    delete headers['if-none-match'];
    delete headers['if-modified-since'];
  }
  const upstream = http.request(
    { host: LOOPBACK, port: BACKEND_PORT, method: req.method, path: req.url, headers },
    (response) => {
      const isHtml = wantsHtml && String(response.headers['content-type'] || '').includes('text/html');
      if (!isHtml) {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
        return;
      }
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const rewritten = rewriteHtml(brandHtml(deferWebFonts(Buffer.concat(chunks).toString('utf8'))));
        const html = rewritten.html;
        // ui.js 要在主程序之前同步执行；workspace-ui.js（标签栏、主页、文件目录）等页面解析完再跑。
        const tag = `${EARLY_THEME}${PAGE_SCRIPTS.map((name) => `<script${name === 'ui.js' ? '' : ' defer'} src="/__local/${name}"></script>`).join('')}${rewritten.head}`;
        const body = html.includes('<head>') ? html.replace('<head>', `<head>${tag}`) : tag + html;
        const outgoing = { ...response.headers, 'cache-control': 'no-store' };
        delete outgoing['content-length'];
        delete outgoing.etag;
        delete outgoing['last-modified'];
        res.writeHead(response.statusCode, outgoing);
        res.end(body);
      });
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: '后端还没有就绪' });
    } else {
      res.destroy();
    }
  });
  req.pipe(upstream);
}

// requestTimeout：Node 默认 5 分钟没传完就断开，大文件会传到一半失败，所以关掉。
const gateway = http.createServer({ requestTimeout: 0 }, (req, res) => {
  if (!ALLOWED_HOSTS.has(req.headers.host)) {
    return sendJson(res, 403, { error: 'Host 不被允许' });
  }
  const pathname = req.url.split('?')[0];
  if (req.method === 'GET' && ENTRY_PATH.test(pathname)
    && new URL(req.url, 'http://local').searchParams.get('local') === PATCH_VERSION) {
    return void servePatchedEntry(pathname, res).catch((error) => {
      console.error('[recent-fix]', error.message);
      if (!res.headersSent) {
        sendJson(res, 502, { error: '后端还没有就绪' });
      }
    });
  }
  const icon = req.method === 'GET' ? brandIcon(pathname) : null;
  if (icon) {
    res.writeHead(200, { 'content-type': icon.type, 'cache-control': 'no-cache' });
    return fs.createReadStream(icon.file).on('error', () => res.destroy()).pipe(res);
  }
  if (pathname === '/manifest.json' && req.method === 'GET') {
    return void fs.readFile(path.join(APP_ROOT, 'dist', 'manifest.json'), 'utf8', (error, text) => {
      if (error) {
        return proxyHttp(req, res);
      }
      res.writeHead(200, { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'no-cache' });
      return res.end(brandManifest(text));
    });
  }
  if (VENDOR[pathname] && req.method === 'GET') {
    const type = pathname.endsWith('.css') ? 'text/css' : 'text/javascript';
    res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'max-age=3600' });
    return fs.createReadStream(VENDOR[pathname]).on('error', () => res.end()).pipe(res);
  }
  if (PAGE_SCRIPTS.includes(pathname.slice('/__local/'.length)) && pathname.startsWith('/__local/')) {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    if (pathname === '/__local/ui.js') { // 它最先执行；告诉页面是不是在这台 Mac 上打开的
      res.write(`window.__cloudcliOnThisMac = ${onThisMac(req)};\n`);
    }
    return fs.createReadStream(path.join(HERE, 'web', path.basename(pathname))).pipe(res);
  }
  // 配套安卓 App 的安装包（它的 build.sh publish 放进 ~/.hub-ui/hub-app/ 的；没放就是 404）：App 自己来查新版。不用登录，和页面脚本一样；
  // 里面没有密钥，装的时候安卓还会核对签名。
  if (HUB_APP_FILES[pathname] && (req.method === 'GET' || req.method === 'HEAD')) {
    const file = path.join(LOCAL_DIR, 'hub-app', path.basename(pathname));
    return void fs.stat(file, (error, info) => {
      if (error) {
        return sendJson(res, 404, { error: '还没有发布过安装包' });
      }
      res.writeHead(200, { 'content-type': HUB_APP_FILES[pathname], 'content-length': info.size, 'cache-control': 'no-store' });
      return req.method === 'HEAD' ? res.end() : fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    });
  }
  if (pathname.startsWith(PREVIEW_PREFIX)) {
    return void previews.serve(req, res);
  }
  if (pathname === '/__local/viewer' && req.method === 'GET') {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; media-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'",
    });
    return fs.createReadStream(path.join(HERE, 'web', 'viewer.html')).pipe(res);
  }
  if (pathname === '/__local/shell-follow') {
    return void handleShellFollow(req, res).catch((error) => {
      console.error('[shell-follow]', error);
      if (!res.headersSent) {
        sendJson(res, 500, { error: '查询失败' });
      }
    });
  }
  const local = {
    'GET /__local/tabs': handleListTabs,
    'POST /__local/ui-requests/take': handleTakeRequest,
    'GET /__local/search': handleSearch,
    'GET /__local/search/around': handleSearch,
    'GET /__local/search/session': handleSearch,
    'POST /__local/todos': handleTodos,
    'POST /__local/hook/stop': handleStopHook,
    'GET /__local/transcript': handleTranscript,
    'POST /__local/transcript/rewind': handleTranscriptRewind,
    'GET /__local/tool-image': handleToolImage,
    'GET /__local/commands': handleCommands,
    'GET /__local/usage': handleUsage,
    'POST /__local/tabs/close': handleCloseTab,
    'POST /__local/side-shell/close': handleCloseSideShell,
    'POST /__local/proposals/open': handleProposal,
    'POST /__local/workspace/save': handleSaveWorkspace,
    'POST /__local/workspace/restore': handleRestoreWorkspace,
    'GET /__local/groups': handleListGroups,
    'GET /__local/tasks': handleTasks,
    'GET /__local/task': handleTask,
    'POST /__local/groups/save': handleSaveGroup,
    'POST /__local/groups/restore': handleRestoreGroup,
    'POST /__local/groups/rename': handleEditGroup,
    'POST /__local/groups/delete': handleEditGroup,
    'POST /__local/proposals/dismiss': handleProposal,
    'POST /__local/quick-prompt': handleQuickPrompt,
    'POST /__local/clipboard-files': handleClipboardFiles,
    'POST /__local/files-paste': handleClipboardFiles,
    'POST /__local/drag-files': handleDragFiles,
    [`${req.method} ${SESSION_TOOL_PATH}`]: handleSessionTool,
    'POST /__local/open-finder': handleOpenFinder,
    'POST /__local/paths/find': handleFindPaths,
    'POST /__local/paths/lines': handleFindPathLines,
    'POST /__local/paths/open': handleOpenPath,
    'POST /__local/preview': handlePreview,
    'POST /__local/upload': handleUpload,
    'POST /__local/files-upload': handleUpload,
    'GET /__local/files-hidden': handleHiddenFiles,
    'GET /__local/files-dir': handleFilesDir,
    'GET /__local/files-search': handleFilesDir,
    'GET /__local/remotes': handleRemotes,
    'POST /__local/remotes': handleRemotes,
    'POST /__local/remotes/remove': handleRemotes,
    'GET /__local/remote-dir': handleRemoteDir,
    'GET /__local/project-groups': handleProjectGroups,
    'GET /__local/recent-projects': handleRecentProjects,
    'POST /__local/project-groups': handleProjectGroups,
  }[`${req.method} ${pathname}`];
  if (local) {
    return void local(req, res).catch((error) => {
      console.error(`[${pathname}]`, error);
      if (!res.headersSent) {
        sendJson(res, 500, { error: '处理失败' });
      }
    });
  }
  if (pathname === '/__local/open-terminal') {
    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: '只接受 POST' });
    }
    return void handleOpenTerminal(req, res).catch((error) => {
      console.error('[open-terminal]', error);
      if (!res.headersSent) {
        sendJson(res, 500, { error: '打开终端失败' });
      }
    });
  }
  const editorRoute = (req.method === 'GET' || req.method === 'PUT') && EDITOR_ROUTE.exec(pathname);
  if (editorRoute) {
    return void handleRemoteEditor(req, res, editorRoute).then((handled) => {
      if (handled === false) {
        proxyHttp(req, res);
      }
    }).catch((error) => {
      console.error('[remote-editor]', error);
      if (!res.headersSent) {
        sendJson(res, 500, { error: '处理失败' });
      }
    });
  }
  return proxyHttp(req, res);
});

// WebSocket（聊天状态、Shell 标签页）原样转发。
gateway.on('upgrade', (req, socket, head) => {
  if (!ALLOWED_HOSTS.has(req.headers.host)) {
    socket.destroy();
    return;
  }
  const upstream = net.connect(BACKEND_PORT, LOOPBACK, () => {
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head.length) {
      upstream.write(head);
    }
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

gateway.on('error', (error) => {
  console.error(`网关启动失败（${LOOPBACK}:${PUBLIC_PORT}）：${error.message}`);
  process.exit(1);
});

gateway.listen(PUBLIC_PORT, LOOPBACK, () => {
  console.log(`\n${NAME}：http://localhost:${PUBLIC_PORT}（SDK 已禁用，后端端口 ${BACKEND_PORT}）\n`);
});

if (config.tailscale.enabled) {
  listenForProxy(gateway, config.tailscale.port, LOOPBACK);
}

globalThis.__cloudcliLastMessageAt = lastMessageAt;
globalThis.__cloudcliSkipUpsert = shouldSkipUpsert;
// 网页每次连上一个 Claude 终端（打开、切换到这个标签）都会经过这里，顺便记下这个项目最近打开过。
globalThis.__cloudcliPtyKey = (map, lookupKey, info) => {
  const key = ptyKey(map, lookupKey, info);
  if (info?.provider === 'claude' && !info.isPlainShell) {
    recentProjects.touch(info.projectPath);
  }
  return key;
};
globalThis.__cloudcliKeepPty = keepPty;
globalThis.__cloudcliTrackPty = (pty) => {
  trackPty(pty);
  watchExit(pty);
};
globalThis.__cloudcliPtyGone = ptyGone;
globalThis.__cloudcliReuseOnRestart = reuseOnRestart;
// 终端窗口接上标签页里的 Claude 用的本地 socket（目录只有本用户能进）。
const attachSocket = startAttachServer(
  path.join(LOCAL_DIR, `attach-${PUBLIC_PORT}.sock`),
  () => globalThis.__cloudcliPtyMap,
);
globalThis.__cloudcliRedrawPty = redrawOnReattach;
// 标签里的 Claude 交给托管进程运行，launcher 重启不结束它们；启动后把还在运行的接回来。见 pty-hold.mjs。
const holds = createHolds({
  appRoot: APP_ROOT,
  here: path.join(HERE, 'server'),
  extend: (id, key, data) => {
    const proposal = sessionTool.takeApproved(data?.localProposal, data?.projectPath);
    if (proposal && !proposal.direct) {
      openedProposals.set(proposal.id, key);
    }
    // 恢复关闭前的会话时（见 handleRestoreWorkspace）：记下启动的 key，侧边栏里照旧排在原来的父会话下面
    const restore = typeof data?.localRestore === 'string' ? restoring.get(data.localRestore) : null;
    if (restore) {
      restore.key = key;
    }
    if (sessionToolOff() && !proposal) {
      return restore?.openedBy ? { flags: '', openedBy: restore.openedBy } : null;
    }
    return { flags: sessionTool.launchFlags(id, proposal), openedBy: proposal?.key ?? restore?.openedBy ?? null, title: proposal?.title };
  },
});
// 右边侧栏的终端（见 side.js）：这个项目开着的，按打开顺序
function sideTerminals(projectPath) {
  const found = [];
  for (const [key, entry] of globalThis.__cloudcliPtyMap ?? []) {
    const id = entry?.projectPath === projectPath && key.startsWith(`${projectPath}_`) ? /^local-side(?:-\d+)?(?=_|#|$)/.exec(key.slice(projectPath.length + 1))?.[0] : null;
    if (id) {
      found.push({ id, text: () => (entry.buffer ?? []).join('') });
    }
  }
  return found;
}
const uiTools = createUiTools({
  sessions: () => listPtys(globalThis.__cloudcliPtyMap).map((pty) => ({
    key: pty.key, projectPath: pty.projectPath, sessionId: pty.sessionId, status: pty.status?.status ?? null, name: pty.record?.name ?? null,
  })),
  terminals: sideTerminals,
  search,
  remotes: remoteFiles,
  usage: () => claudeInfo.usage({}),
});
const todos = createTodos({ file: path.join(LOCAL_DIR, 'todos.json') });
const sessionTool = createSessionTool({
  extraTools: [...uiTools.tools, ...todos.tools],
  stopUrl: `http://${LOOPBACK}:${PUBLIC_PORT}/__local/hook/stop`,
  onLaunch: (holder) => todos.hooked(holder),
  secretFile: path.join(LOCAL_DIR, 'session-tool.key'),
  url: `http://${LOOPBACK}:${PUBLIC_PORT}${SESSION_TOOL_PATH}`,
  callerOf: (id) => {
    const meta = readHolder(holds.dir, id);
    const entry = meta && globalThis.__cloudcliPtyMap?.get(meta.key);
    if (!entry || holderOf(meta.key) !== id) {
      return null;
    }
    const pty = listPtys(globalThis.__cloudcliPtyMap).find((item) => item.key === meta.key);
    return { key: meta.key, projectPath: meta.projectPath, sessionId: pty?.sessionId ?? null, name: ptyRecord(meta.key, entry)?.name ?? null };
  },
});
globalThis.__cloudcliHoldCommand = holds.holdCommand;
globalThis.__cloudcliReleaseHolder = holds.releaseHolder;
await import(pathToFileURL(SERVER_ENTRY).href);
if (globalThis.__cloudcliPtyMap) {
  try {
    const nodePty = createRequire(path.join(APP_ROOT, 'package.json'))('node-pty');
    const adopted = holds.adoptHolders(globalThis.__cloudcliPtyMap, nodePty.spawn);
    if (adopted) {
      console.log(`[pty-hold] 接回了 ${adopted} 个还在运行的 Claude`);
    }
    // 还开着标签的项目，“最近项目”里没有记录就按标签打开的时间补上
    for (const meta of listHolders(holds.dir)) {
      recentProjects.touch(meta.projectPath, meta.createdAt, true);
    }
  } catch (error) {
    console.error('[pty-hold] 接回还在运行的 Claude 失败：', error);
  }
}
ptysReady = true;
startSessionFix({ appRoot: APP_ROOT, statePath: SESSION_FIX_STATE, intervalMs: SESSION_FIX_INTERVAL });
