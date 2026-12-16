// 决定 `claude --resume <id>` 实际该怎么打开，供 bin/claude 调用。
// 输出 "attach <任务 ID>" 或 "resume <会话 ID>"；没有输出就按原样恢复。
//
// 正在后台运行的会话（比如关掉窗口时还有后台命令）不能 --resume，只能 attach；
// 已经接续到新会话的旧会话，要打开的其实是新会话。
import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR } from './config.mjs';
import { scanTail } from './session-fix.mjs';

const SAFE_ID = /^[A-Za-z0-9_.:-]+$/;

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function liveBackgroundJobs() {
  const jobs = new Map();
  const dir = path.join(CLAUDE_DIR, 'sessions');
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith('.json')) {
      continue;
    }
    try {
      const record = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8'));
      if (record.kind === 'bg' && Number.isInteger(record.pid) && isAlive(record.pid)
        && SAFE_ID.test(record.sessionId ?? '') && SAFE_ID.test(record.jobId ?? record.sessionId)) {
        jobs.set(record.sessionId, record.jobId ?? record.sessionId);
      }
    } catch {
      // 文件可能正在写入，当作不存在
    }
  }
  return jobs;
}

function transcriptOf(sessionId) {
  const root = path.join(CLAUDE_DIR, 'projects');
  for (const project of fs.readdirSync(root)) {
    const candidate = path.join(root, project, `${sessionId}.jsonl`);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

const requested = process.argv[2];
if (requested && SAFE_ID.test(requested)) {
  const jobs = liveBackgroundJobs();
  let current = requested;
  // 限制层数，防止记录成环时死循环
  for (let depth = 0; depth < 8; depth += 1) {
    if (jobs.has(current)) {
      console.log(`attach ${jobs.get(current)}`);
      break;
    }
    const transcript = transcriptOf(current);
    const next = transcript ? (await scanTail(transcript)).continuedIn : null;
    if (!next || !SAFE_ID.test(next) || !transcriptOf(next)) {
      if (current !== requested) {
        console.log(`resume ${current}`);
      }
      break;
    }
    current = next;
  }
}
