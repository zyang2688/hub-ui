// 侧边栏“会话”列表里会话之间的关系：谁是从谁 /fork 出来的，谁给谁发过消息（Claude 的 SendMessage）。
//
// Claude Code 没有现成的关系记录，只能从对话记录（~/.claude/projects/*/<会话 ID>.jsonl）里认两种行：
//   - /fork：commandRun 是 fork 的那行，输出末尾是分支的后台任务 ID（见 fork-watch.mjs）。
//   - 收到的消息：origin（或 attachment.origin）里 kind 是 peer、from 以 uds: 开头，带 msg_id 和发送方进程号。
//     同一条消息会记在好几行里，按 msg_id 去重。子代理交回结果也是 kind: peer，但 from 不是 uds:，不算。
// 这些格式不是公开接口，以后的版本变了就认不出来，列表照常显示，只是没有关系。
//
// 只看正在运行的会话。对话记录可能有几百 MB，第一次在后台分块读完，之后只读新增的部分；
// 接口直接返回已经读到的结果，不等它。
import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR } from './config.mjs';

const FORK_MARK = Buffer.from('"commandRun":{"command":"fork"');
const PEER_MARK = Buffer.from('"kind":"peer"');
const JOB = /·\s*([A-Za-z0-9_-]+)\s*<\/local-command-stdout>/;
const SAFE_ID = /^[A-Za-z0-9_.:-]+$/;
const CHUNK = 1024 * 1024;
const MAX_LINE = 64 * 1024 * 1024; // 超过这么长还没换行就放弃这一行，不无限占内存
const REFRESH_MS = 2000;

function parseLine(buffer, found) {
  const fork = buffer.includes(FORK_MARK);
  if (!fork && !buffer.includes(PEER_MARK)) {
    return;
  }
  let record;
  try {
    record = JSON.parse(buffer.toString('utf8'));
  } catch {
    return;
  }
  const at = Date.parse(record.timestamp);
  if (!Number.isFinite(at)) {
    return;
  }
  if (fork && record.commandRun?.command === 'fork') {
    const jobId = JOB.exec(String(record.content ?? ''))?.[1];
    if (jobId) {
      found.forks.set(jobId, at);
    }
  }
  const origin = record.origin ?? record.attachment?.origin;
  if (origin?.kind === 'peer' && typeof origin.from === 'string' && origin.from.startsWith('uds:')
    && typeof origin.msg_id === 'string' && Number.isInteger(origin.verifiedPeerPid) && !found.messages.has(origin.msg_id)) {
    found.messages.set(origin.msg_id, { pid: origin.verifiedPeerPid, at });
  }
}

export function createSessionLinks({ claudeDir = CLAUDE_DIR } = {}) {
  const projectsDir = path.join(claudeDir, 'projects');
  const scans = new Map(); // 会话 ID -> { file, offset, forks: Map<任务 ID, 时间>, messages: Map<msg_id, { pid, at }> }
  const known = new Map(); // 进程号@启动时间 -> 这个进程待过的会话 ID（/clear 后换了会话，之前的关系还算它的）
  let refreshing = null;
  let refreshedAt = 0;

  const uid = (record) => `${record.pid}@${record.startedAt}`;

  async function locate(sessionId) {
    const dirs = await fs.promises.readdir(projectsDir).catch(() => []);
    for (const dir of dirs) {
      const file = path.join(projectsDir, dir, `${sessionId}.jsonl`);
      if (await fs.promises.access(file).then(() => true, () => false)) {
        return file;
      }
    }
    return null;
  }

  // 从上次读到的地方接着读，只处理完整的行；最后没写完的一行下次再读。
  async function scan(sessionId) {
    let state = scans.get(sessionId);
    if (!state) {
      state = { file: null, offset: 0, forks: new Map(), messages: new Map() };
      scans.set(sessionId, state);
    }
    state.file ??= await locate(sessionId);
    if (!state.file) {
      return;
    }
    let handle;
    try {
      handle = await fs.promises.open(state.file, 'r');
      const { size } = await handle.stat();
      if (size < state.offset) {
        state.offset = 0; // 文件被改写过，重新读
      }
      let position = state.offset;
      let pending = []; // 还没见到换行的部分
      let pendingSize = 0;
      while (position < size) {
        const chunk = Buffer.allocUnsafe(Math.min(CHUNK, size - position));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
        if (!bytesRead) {
          break;
        }
        position += bytesRead;
        const data = chunk.subarray(0, bytesRead);
        let start = 0;
        for (let end = data.indexOf(10); end !== -1; end = data.indexOf(10, start)) {
          const rest = data.subarray(start, end);
          parseLine(pending.length ? Buffer.concat([...pending, rest]) : rest, state);
          pending = [];
          pendingSize = 0;
          start = end + 1;
        }
        if (start < data.length) {
          pending.push(data.subarray(start));
          pendingSize += data.length - start;
          if (pendingSize > MAX_LINE) {
            pending = [];
            pendingSize = 0;
          }
        }
        state.offset = position - pendingSize;
      }
    } catch {
      state.file = null; // 删掉或挪走了，下次重新找
      state.offset = 0;
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  function remember(records) {
    const live = new Set(records.map(uid));
    for (const key of known.keys()) {
      if (!live.has(key)) {
        known.delete(key);
      }
    }
    const wanted = new Set();
    for (const record of records) {
      const sessions = known.get(uid(record)) ?? new Set();
      if (SAFE_ID.test(record.sessionId ?? '')) {
        sessions.add(record.sessionId);
      }
      known.set(uid(record), sessions);
      sessions.forEach((id) => wanted.add(id));
    }
    for (const id of scans.keys()) {
      if (!wanted.has(id)) {
        scans.delete(id);
      }
    }
    return wanted;
  }

  /** 后台更新一遍；正在更新或刚更新过就不重复。测试里可以等它返回的 Promise。 */
  function refresh(records) {
    const wanted = remember(records);
    if (refreshing || Date.now() - refreshedAt < REFRESH_MS) {
      return refreshing ?? Promise.resolve();
    }
    refreshing = (async () => {
      for (const id of wanted) {
        await scan(id);
      }
    })().catch((error) => console.error('[session-links]', error)).finally(() => {
      refreshing = null;
      refreshedAt = Date.now();
    });
    return refreshing;
  }

  /**
   * records：正在运行的 Claude 的记录（~/.claude/sessions/<pid>.json）。
   * 返回 { parents: Map<子进程号, 父进程号>, messages: [{ from, to, count, lastAt }] }，都用进程号表示。
   */
  function links(records) {
    void refresh(records);
    const scansOf = (record) => [...(known.get(uid(record)) ?? [])].map((id) => scans.get(id)).filter(Boolean);
    const parents = new Map();
    const forkedAt = new Map();
    for (const parent of records) {
      for (const { forks } of scansOf(parent)) {
        for (const [jobId, at] of forks) {
          const child = records.find((item) => item !== parent
            && (item.jobId ? item.jobId === jobId : String(item.sessionId).startsWith(jobId)));
          // 分支复制了原对话的历史，同一行可能在两边都有：以先见到的、不成环的为准
          if (child && !parents.has(child.pid) && parents.get(parent.pid) !== child.pid) {
            parents.set(child.pid, parent.pid);
            forkedAt.set(child.pid, at);
          }
        }
      }
    }
    const pairs = new Map();
    for (const to of records) {
      const counted = new Set();
      for (const { messages } of scansOf(to)) {
        for (const [id, message] of messages) {
          const from = records.find((item) => item.pid === message.pid);
          // 进程号会重复使用：发送方现在这个进程启动之前的消息不是它发的。分支之前的消息是复制来的历史。
          if (!from || from === to || counted.has(id) || message.at < from.startedAt || message.at < (forkedAt.get(to.pid) ?? 0)) {
            continue;
          }
          counted.add(id);
          const key = `${from.pid}>${to.pid}`;
          const pair = pairs.get(key) ?? { from: from.pid, to: to.pid, count: 0, lastAt: 0 };
          pair.count += 1;
          pair.lastAt = Math.max(pair.lastAt, message.at);
          pairs.set(key, pair);
        }
      }
    }
    return { parents, messages: [...pairs.values()] };
  }

  return { links, refresh };
}
