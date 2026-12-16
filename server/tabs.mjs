// 顶部标签页：每个标签是服务器上一个运行 Claude 的终端（PTY）。
//
// CloudCLI 原本在网页断开终端 30 分钟后结束它，切走再回来就可能已经没了。launcher.mjs 把
// Claude 终端的这个计时去掉，改成由标签页决定：标签在，终端就一直在后台运行；关掉标签才结束。
// 标签列表直接取 CloudCLI 自己的终端表，不另存一份，所以不会和实际运行的终端对不上。
// 重启 launcher 时所有终端都会结束，标签也随之清空。
import { holderDir, stopHolder } from './holder-files.mjs';
import { backgroundPid, holderOf, isClaudePty, ptyRecord, ptySession, recordStatus } from './shell-follow.mjs';

const KILL_GRACE_MS = 3000;

/** 列出所有 Claude 终端，按打开顺序。 */
export function listPtys(map) {
  const result = [];
  for (const [key, entry] of map ?? []) {
    const described = ptySession(key, entry);
    if (!described || !entry?.pty) {
      continue;
    }
    const record = ptyRecord(key, entry);
    result.push({
      key,
      projectPath: entry.projectPath,
      sessionId: described.sessionId,
      cleared: described.cleared, // /clear 后新会话还没开始，sessionId 仍是之前的会话
      attachedAs: described.attachedAs, // 网页接上时用的会话；/clear 后网页跟过去之前和 sessionId 不同
      connected: Boolean(entry.ws),
      pid: entry.pty.pid, // 同一个保存键重启 launcher 后可能再用到，加上进程号才能认准是哪个终端
      status: recordStatus(record), // { status: busy | idle | waiting, at, waitingFor } 或 null
      record, // Claude 自己的会话记录，还没启动好时是 null
    });
  }
  return result;
}

/** CloudCLI 断开终端时问这里：是 Claude 终端就不计时，留到关标签。 */
export function keepPty(key) {
  return isClaudePty(key);
}

// 已经退出的终端。CloudCLI 只在启动终端的那条连接里把终端清空，接回的连接（切换标签后都是接回）
// 还拿着已经退出的终端，网页再发改大小就会报 ioctl(2) failed, EBADF，打字也会写到已关闭的终端。
const exited = new WeakSet();

/** 终端启动时调用：记下它什么时候退出。 */
export function watchExit(pty) {
  try {
    pty.onExit(() => exited.add(pty));
  } catch {
    // 不支持就算了，改大小那里还有 try/catch 兜底
  }
}

/** 终端已经退出：不再给它发输入、改大小。 */
export function ptyGone(pty) {
  return Boolean(pty) && exited.has(pty);
}

/**
 * Shell 的 Restart（现在叫 Refresh）和断线后的“继续”按钮都会要求强制重启，CloudCLI 会先结束正在运行的
 * 终端。标签页下这会把别的设备正在用的 Claude 杀掉。Claude 终端还活着时改成直接接上；已经退出才重新启动。
 */
export function reuseOnRestart(map, key, message) {
  if (message?.localRestart === true) {
    return false; // 网页明确要重启（切换了 Bypass，要按新参数重新启动 Claude），见 ui.js
  }
  const entry = map?.get(key);
  return Boolean(entry?.pty) && isClaudePty(key) && !exited.has(entry.pty);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// 先给进程组发（后台 Claude 跑的命令也一起结束），不是组长时只给它自己发。
function signal(pid, name) {
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, name);
      return;
    } catch {
      // 不是进程组组长，或已经退出
    }
  }
}

/** 结束后台运行的 Claude：先 SIGTERM 让它正常退出，几秒后还在就强制结束。 */
function stopBackground(pid) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || !isAlive(pid)) {
    return;
  }
  signal(pid, 'SIGTERM');
  setTimeout(() => {
    if (isAlive(pid)) {
      signal(pid, 'SIGKILL');
    }
  }, KILL_GRACE_MS).unref();
}

/**
 * 关标签：结束终端。CloudCLI 收到退出事件后会自己从表里删掉它并通知还连着的网页。
 * 标签接着的是后台 Claude（/fork 的分支等，终端里只是 claude attach）时，关掉终端只是断开，
 * 所以把后台的 Claude 也结束掉：关标签就是结束这个对话。
 */
export function closePty(map, key) {
  const entry = map?.get(key);
  if (!entry || !isClaudePty(key)) {
    return false;
  }
  const background = backgroundPid(key, entry);
  // Claude 在托管进程里（见 pty-holder.mjs）：让它结束 Claude。只关标签终端的话，Claude 会一直在后台运行。
  const holder = holderOf(key);
  if (holder) {
    stopHolder(holderDir(), holder);
  }
  if (entry.timeoutId) {
    clearTimeout(entry.timeoutId);
    entry.timeoutId = null;
  }
  const pid = entry.pty.pid;
  try {
    entry.pty.kill(); // SIGHUP，和关掉终端窗口一样，Claude 会正常退出
  } catch {
    // 已经退出
  }
  stopBackground(background);
  // 几秒后还没退出就强制结束整个进程组（终端进程是会话首进程，组号等于它的 pid）。
  setTimeout(() => {
    if (map.get(key) !== entry) {
      return;
    }
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, 'SIGKILL');
      } catch {
        // 已经退出
      }
    }
    map.delete(key);
  }, KILL_GRACE_MS).unref();
  return true;
}
