// 标签里执行 /fork 后，给分支开一个新标签。
//
// 这个版本的 Claude Code 执行 /fork 时，当前终端继续原来的对话，分支在一个单独的后台 Claude（kind: bg）
// 里运行，网页上看不到它。/fork 会在原对话的记录里留下一行：
//   {"type":"system","subtype":"local_command","commandRun":{"command":"fork"},
//    "content":"<local-command-stdout>session waiting for a prompt · 名字 · <jobId></local-command-stdout>", ...}
// 这里读标签所在对话记录的末尾，找新出现的这种行，再用 jobId 在 ~/.claude/sessions 里找到分支的会话 ID。
// 第一次读某个对话时只记下已有的 /fork，不报告，免得打开旧对话就把以前的分支都打开。
import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR } from './config.mjs';

const SAFE_ID = /^[A-Za-z0-9_.:-]+$/;
const TAIL_BYTES = 256 * 1024;
const FORK_LINE = '"commandRun":{"command":"fork"';
const JOB = /·\s*([A-Za-z0-9_-]+)\s*<\/local-command-stdout>/;

const watched = new Map(); // 会话 ID -> { file, size, seen: Set<uuid> }

function transcriptOf(sessionId) {
  const root = path.join(CLAUDE_DIR, 'projects');
  let dirs;
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return null;
  }
  for (const dir of dirs) {
    const candidate = path.join(root, dir, `${sessionId}.jsonl`);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function readTail(file, size) {
  const start = Math.max(0, size - TAIL_BYTES);
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(size - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    return buffer.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function forkLines(text) {
  const found = [];
  for (const line of text.split('\n')) {
    if (!line.includes(FORK_LINE)) {
      continue;
    }
    try {
      const record = JSON.parse(line);
      const job = JOB.exec(String(record.content ?? ''))?.[1];
      if (record.uuid && job) {
        found.push({ uuid: record.uuid, jobId: job, at: Date.parse(record.timestamp) || Date.now() });
      }
    } catch {
      // 截断的第一行或正在写入的最后一行
    }
  }
  return found;
}

/** 这个对话自上次查看以来新执行的 /fork：[{ uuid, jobId, at }]。 */
export function newForks(sessionId) {
  if (!sessionId || !SAFE_ID.test(sessionId)) {
    return [];
  }
  let state = watched.get(sessionId);
  if (!state) {
    state = { file: transcriptOf(sessionId), size: -1, seen: null };
    watched.set(sessionId, state);
  }
  if (!state.file) {
    state.file = transcriptOf(sessionId);
  }
  let size = 0;
  try {
    size = state.file ? fs.statSync(state.file).size : 0;
  } catch {
    state.file = null;
  }
  if (size === state.size) {
    return [];
  }
  state.size = size;
  const forks = state.file && size ? forkLines(readTail(state.file, size)) : [];
  if (!state.seen) {
    state.seen = new Set(forks.map((fork) => fork.uuid)); // 第一次：只记下
    return [];
  }
  const fresh = forks.filter((fork) => !state.seen.has(fork.uuid));
  fresh.forEach((fork) => state.seen.add(fork.uuid));
  return fresh;
}

/** 后台任务 jobId 对应的会话 ID（分支的 Claude 正在运行时才找得到）。 */
export function sessionOfJob(jobId) {
  const dir = path.join(CLAUDE_DIR, 'sessions');
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.endsWith('.json')) {
      continue;
    }
    try {
      const record = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8'));
      if (record.jobId === jobId && SAFE_ID.test(record.sessionId ?? '')) {
        return record.sessionId;
      }
    } catch {
      // 正在写入
    }
  }
  return null;
}
