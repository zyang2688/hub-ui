// 让 Shell 标签页跟上终端里 Claude 实际所在的会话。
//
// CloudCLI 按打开时的会话 ID 保存终端（PTY）。终端里执行 /clear 或 /resume 后，Claude 换到了
// 另一个会话，这个对应关系就过时了：点旧会话会接回已经换成新对话的终端，点新会话又会再开一个
// Claude 恢复它，同一个对话被打开两次。
//
// 这里改成按 Claude 当前的会话来匹配终端。Claude Code 在 ~/.claude/sessions/<pid>.json 里
// 记录每个进程当前的会话，/clear 后会更新。终端的保存键改成一次性的唯一值，不再和会话 ID 绑定，
// 这样 CloudCLI 原有的回调（输出缓存、退出清理）都继续可用。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR } from './config.mjs';
import { holderDir, readHolder } from './holder-files.mjs';

const HOLDERS = holderDir();
const SESSIONS_DIR = path.join(CLAUDE_DIR, 'sessions');
const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');
const SAFE_ID = /^[A-Za-z0-9_.:-]+$/;
const meta = new Map(); // 保存键 -> { entry, claude, wanted, attachedAs, claudePid }
let ptyMap = null;
let counter = 0;

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function recordOfPid(pid) {
  if (!isAlive(pid)) {
    return null;
  }
  try {
    const record = JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, `${pid}.json`), 'utf8'));
    return record.pid === pid ? record : null;
  } catch {
    return null; // 不是 Claude 进程，或者文件正在写入
  }
}

function sessionOfPid(pid) {
  const record = recordOfPid(pid);
  return record && SAFE_ID.test(record.sessionId ?? '') ? record.sessionId : null;
}

function descendants(rootPid) {
  let output;
  try {
    output = execFileSync('/bin/ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 2000 });
  } catch {
    return [];
  }
  const children = new Map();
  for (const line of output.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid && ppid) {
      if (!children.has(ppid)) {
        children.set(ppid, []);
      }
      children.get(ppid).push(pid);
    }
  }
  const found = [];
  const queue = [rootPid];
  while (queue.length && found.length < 200) {
    for (const child of children.get(queue.shift()) ?? []) {
      found.push(child);
      queue.push(child);
    }
  }
  return found;
}

// 后台运行的 Claude（/fork 出来的分支、关窗口时还有后台命令的会话）。标签里对它们跑的是 claude attach，
// attach 本身不写会话记录，只能按后台任务的记录（kind: bg）找。记录一秒内重复用。
let backgroundCache = { at: 0, records: [] };
export function backgroundRecords() {
  if (Date.now() - backgroundCache.at < 1000) {
    return backgroundCache.records;
  }
  const records = [];
  let entries = [];
  try {
    entries = fs.readdirSync(SESSIONS_DIR);
  } catch {
    // 没有目录
  }
  for (const name of entries) {
    if (!name.endsWith('.json')) {
      continue;
    }
    try {
      const record = JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, name), 'utf8'));
      if (record.kind === 'bg' && Number.isInteger(record.pid) && isAlive(record.pid) && SAFE_ID.test(record.sessionId ?? '')) {
        records.push(record);
      }
    } catch {
      // 正在写入
    }
  }
  backgroundCache = { at: Date.now(), records };
  return records;
}

/** 这个终端接着的后台 Claude：第一次按要打开的会话找，之后按任务 ID（/clear 后会话变了任务 ID 不变）。 */
function backgroundOf(info) {
  const records = backgroundRecords();
  if (info.bgJob) {
    return records.find((record) => (record.jobId ?? record.sessionId) === info.bgJob) ?? null;
  }
  const record = info.wanted ? records.find((item) => item.sessionId === info.wanted) : null;
  if (record) {
    info.bgJob = record.jobId ?? record.sessionId;
  }
  return record ?? null;
}

function infoFor(key, entry) {
  const info = meta.get(key);
  if (!info) {
    return null;
  }
  if (info.entry !== entry) {
    // 同一个键上换了新终端（比如强制重启），之前找到的进程作废
    info.entry = entry;
    info.claudePid = null;
    info.bgJob = null;
  }
  return info;
}

/** 终端里的 Claude 当前在哪个会话；还没启动或已经退出时返回 null。 */
function currentSession(key, entry) {
  const info = infoFor(key, entry);
  // 托管进程运行的 Claude（见 pty-holder.mjs）不是标签终端的子进程，从托管进程记录的进程号往下找。
  if (info?.holder && !info.holderChild) {
    info.holderChild = readHolder(HOLDERS, info.holder)?.childPid ?? null;
  }
  const rootPid = info?.holder ? info.holderChild : entry?.pty?.pid;
  if (!info?.claude || !Number.isInteger(rootPid)) {
    return null;
  }
  if (info.claudePid) {
    const sessionId = sessionOfPid(info.claudePid);
    if (sessionId) {
      return sessionId;
    }
  }
  if (info.bgJob) {
    const background = backgroundOf(info);
    if (background) {
      return background.sessionId;
    }
  }
  // 启动链路全程 exec，通常终端进程本身就是 Claude；不是的话再找子进程。
  for (const pid of [rootPid, ...descendants(rootPid)]) {
    const sessionId = sessionOfPid(pid);
    if (sessionId) {
      info.claudePid = pid;
      return sessionId;
    }
  }
  // 终端里是 claude attach：真正的 Claude 在后台。
  return backgroundOf(info)?.sessionId ?? null;
}

/** 标签接着的后台 Claude 的进程号；终端里就是 Claude 本身（不是 attach）时返回 null。关标签时用。 */
export function backgroundPid(key, entry) {
  const info = infoFor(key, entry);
  if (!info?.claude) {
    return null;
  }
  currentSession(key, entry); // 确定接的是哪个后台任务
  return info.bgJob ? backgroundOf(info)?.pid ?? null : null;
}

function prune(map) {
  const now = Date.now();
  for (const [key, info] of meta) {
    // 刚分配的键还没来得及放进去，留一分钟
    if (!map.has(key) && now - info.createdAt > 60000) {
      meta.delete(key);
    }
  }
}

const baseOf = (key) => key.slice(0, key.lastIndexOf('#'));

// /clear 之后 Claude 马上换到新会话，但新会话的记录文件要等发出第一条消息才写，在那之前 CloudCLI
// 不知道这个会话，网页也还停在旧会话。这段时间里，这个终端对外仍算作网页接上它时的那个会话：
// 点标签、Refresh 都接回它，而不是为旧会话再开一个 Claude。记录文件出现后，网页照常跟到新会话。
const persisted = new Set();
function isPersisted(sessionId) {
  if (persisted.has(sessionId)) {
    return true;
  }
  let dirs;
  try {
    dirs = fs.readdirSync(PROJECTS_DIR);
  } catch {
    return true; // 判断不了就按原来的方式处理
  }
  if (dirs.some((dir) => fs.existsSync(path.join(PROJECTS_DIR, dir, `${sessionId}.jsonl`)))) {
    persisted.add(sessionId);
    return true;
  }
  return false;
}

/** 对外算作哪个会话：通常是 Claude 当前的会话；/clear 后新会话还没写记录时，是网页接上时的那个。 */
function visibleSession(info, current) {
  if (current && info.attachedAs && info.attachedAs !== current && !isPersisted(current)) {
    return { sessionId: info.attachedAs, cleared: true };
  }
  return { sessionId: current, cleared: false };
}

/**
 * 给 shell-websocket.service 用：根据请求返回终端的保存键。
 * 返回已有的键就接回那个终端，返回新键就启动新终端。
 */
export function ptyKey(map, lookupKey, { sessionId, resumeId, provider, isPlainShell, fresh, attachKey }) {
  ptyMap = map;
  prune(map);
  const wanted = resumeId || sessionId;
  const claude = provider === 'claude' && !isPlainShell;
  const matches = (ids) => ids.includes(wanted) || ids.includes(sessionId);
  let key = null;

  if (claude && !wanted && attachKey) {
    // 网页回到一个还没有会话 ID 的新对话标签：接回标签对应的那个终端（见 ui.js 的 allowNewSession）。
    if (map.has(attachKey) && meta.get(attachKey)?.claude) {
      key = attachKey;
    }
  } else if (claude && !wanted && fresh) {
    // 网页明确要一个新对话：一定开新终端。
  } else if (claude && wanted) {
    // 优先找 Claude 当前就在这个会话的终端；其次是刚为它启动、Claude 还没就绪的终端。
    // 已经换到别的会话的终端不再算数，即使它当初是为这个会话打开的。
    let starting = null;
    for (const [candidate, entry] of map) {
      const info = infoFor(candidate, entry);
      if (!info?.claude) {
        continue;
      }
      const current = currentSession(candidate, entry);
      if (current && matches([visibleSession(info, current).sessionId])) {
        key = candidate;
        break;
      }
      if (!current && !starting && matches([info.wanted, info.sessionId])) {
        starting = candidate;
      }
    }
    key ??= starting;
  } else {
    // 新对话、普通 Shell、其他工具：保持 CloudCLI 原来的行为（按“项目 + default”找）。
    // 但已经发过消息、变成正式会话的新对话终端不算，否则再点“新对话”会接回上一次的对话。
    for (const [candidate, entry] of map) {
      if (baseOf(candidate) !== lookupKey) {
        continue;
      }
      const info = infoFor(candidate, entry);
      const current = info?.claude ? currentSession(candidate, entry) : null;
      if (current && isPersisted(current)) {
        continue;
      }
      key = candidate;
      break;
    }
  }

  if (key) {
    const info = meta.get(key);
    if (info) {
      info.attachedAs = wanted;
    }
    return key;
  }
  key = `${lookupKey}#${++counter}`;
  meta.set(key, { entry: null, claude, wanted, sessionId, attachedAs: wanted, claudePid: null, createdAt: Date.now() });
  return key;
}

/** 这个终端的 Claude 交给了哪个托管进程（launcher 包装启动命令时调用，见 pty-hold.mjs）。 */
export function setHolder(key, id) {
  const info = meta.get(key);
  if (info) {
    info.holder = id;
    info.holderChild = null;
    info.claudePid = null;
  }
}

export function holderOf(key) {
  return meta.get(key)?.holder ?? null;
}

/** launcher 重启后，把还在运行的托管进程按原来的 key 重新登记成标签。之后新开的 key 编号接着往后排。 */
export function adoptPty(key, { wanted = null, holder }) {
  const number = Number(key.slice(key.lastIndexOf('#') + 1));
  if (Number.isInteger(number) && number > counter) {
    counter = number;
  }
  meta.set(key, {
    entry: null, claude: true, wanted, sessionId: wanted, attachedAs: wanted,
    claudePid: null, createdAt: Date.now(), holder, holderChild: null,
  });
}

/** 是不是运行 Claude 的终端。这种终端归标签页管：网页断开后不自动结束，关掉标签才结束。 */
export function isClaudePty(key) {
  return Boolean(meta.get(key)?.claude);
}

/**
 * 给标签页用：终端里的 Claude 当前在哪个会话；Claude 还没就绪时是打开时要的会话。
 * 不是 Claude 的终端返回 undefined，新对话还没有会话时 sessionId 为 null。
 */
export function ptySession(key, entry) {
  const info = infoFor(key, entry);
  if (!info?.claude) {
    return undefined;
  }
  const current = currentSession(key, entry);
  if (!current) {
    return { sessionId: info.wanted || null, cleared: false, attachedAs: info.attachedAs || null };
  }
  return { ...visibleSession(info, current), attachedAs: info.attachedAs || null };
}

/** 终端里的 Claude 自己的记录（~/.claude/sessions/<pid>.json）；接着后台 Claude 时是后台那个的。找不到返回 null。 */
export function ptyRecord(key, entry) {
  const info = infoFor(key, entry);
  if (!info?.claude) {
    return null;
  }
  currentSession(key, entry); // 顺便找到 Claude 的进程号或后台任务
  return info.claudePid ? recordOfPid(info.claudePid) : info.bgJob ? backgroundOf(info) : null;
}

/**
 * 给标签页的圆点用：Claude 现在在干什么。Claude Code 把状态写在 ~/.claude/sessions/<pid>.json：
 * busy（正在回答/跑工具）、idle（答完了，等你输入）、waiting（等你确认权限等），状态变化时更新 statusUpdatedAt。
 * 后台 Claude（标签里是 claude attach）读后台任务自己的记录。读不到（还没启动、旧版本）返回 null。
 */
export function recordStatus(record) {
  if (!record || typeof record.status !== 'string') {
    return null;
  }
  return {
    status: record.status,
    at: Number.isFinite(record.statusUpdatedAt) ? record.statusUpdatedAt : null,
    waitingFor: typeof record.waitingFor === 'string' ? record.waitingFor : null,
  };
}

/**
 * 网页跟到新会话时没有重连终端（见 shell-terminal.mjs 的 patchKeepShell），在这里补记“网页现在以哪个会话接着它”，
 * 和重连时 ptyKey 记的一样。不补的话再 /clear 一次就跟不过去，标签也还算着旧会话。
 */
export function adoptSession(sessionId) {
  if (!ptyMap || !SAFE_ID.test(sessionId ?? '')) {
    return false;
  }
  for (const [key, entry] of ptyMap) {
    const info = infoFor(key, entry);
    if (!info?.claude || !entry.ws || currentSession(key, entry) !== sessionId) {
      continue;
    }
    info.attachedAs = sessionId;
    return true;
  }
  return false;
}

/**
 * 给网页用：正在以 sessionId 显示的终端，Claude 是否已经换到别的会话。
 * 只看有人连着的终端，避免把专门回来看旧会话的人又带走。
 */
export function followTarget(sessionId) {
  if (!ptyMap || !SAFE_ID.test(sessionId ?? '')) {
    return null;
  }
  for (const [key, entry] of ptyMap) {
    const info = infoFor(key, entry);
    if (!info?.claude || info.attachedAs !== sessionId || !entry.ws) {
      continue;
    }
    const current = currentSession(key, entry);
    if (current && current !== sessionId && !visibleSession(info, current).cleared) {
      return current;
    }
  }
  return null;
}
