// 修正 CloudCLI 会话列表的三个问题，只改 CloudCLI 自己的数据库，不写 ~/.claude：
//   1. 时间：Claude 会话用最后一条真实消息的时间，而不是文件修改时间。
//   2. 分裂：Claude Code 接续到新会话后，自动归档旧会话（可在归档列表恢复）。
//   3. 标题：CloudCLI 只在第一次见到会话时取标题，那时 Claude 往往还没起名，就一直停在你的第一句话。
//      这里换成 Claude 起的名字（或你用 /rename 起的）；在网页里手动改过的不动。
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { CLAUDE_DIR } from './config.mjs';

const CLAUDE_PROJECTS = path.join(CLAUDE_DIR, 'projects') + path.sep;
const FIRST_WINDOW = 64 * 1024;
const MAX_WINDOW = 8 * 1024 * 1024;
const cache = new Map();

/**
 * 从文件末尾往前读到最后一条真实消息为止。
 * 只有写在这条消息之后的 continued-in 才算数：如果接续之后旧会话又有新消息，
 * 说明两边已经各自发展，不能当成同一个对话隐藏。
 */
export async function scanTail(filePath) {
  const handle = await fs.open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    let windowSize = Math.min(FIRST_WINDOW, size);
    for (;;) {
      const buffer = Buffer.alloc(windowSize);
      await handle.read(buffer, 0, windowSize, size - windowSize);
      const lines = buffer.toString('utf8').split('\n');
      if (windowSize < size) {
        lines.shift(); // 第一行可能不完整
      }
      let continuedIn = null;
      const title = lastTitle(lines);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (!lines[i].trim()) {
          continue;
        }
        let row;
        try {
          row = JSON.parse(lines[i]);
        } catch {
          continue; // 可能正在写入
        }
        if (row.type === 'continued-in' && typeof row.continuedInSessionId === 'string') {
          continuedIn ??= row.continuedInSessionId;
        } else if ((row.type === 'user' || row.type === 'assistant')
          && !row.isSidechain && !row.isMeta && typeof row.timestamp === 'string') {
          return { lastMessageAt: row.timestamp, continuedIn, title };
        }
      }
      if (windowSize >= size || windowSize >= MAX_WINDOW) {
        return { lastMessageAt: null, continuedIn, title };
      }
      windowSize = Math.min(windowSize * 4, size, MAX_WINDOW);
    }
  } finally {
    await handle.close();
  }
}

const titleOf = (row) => [row.type === 'custom-title' ? row.customTitle : row.type === 'ai-title' ? row.aiTitle : null]
  .filter((title) => typeof title === 'string').map(normalizeName)[0] || null;
// 和 CloudCLI 存标题时的整理方式一样（normalizeSessionName）
const normalizeName = (value) => String(value).replace(/\s+/g, ' ').trim().slice(0, 120);

/** 这几行里最后的标题；/rename 起的优先于 Claude 起的。 */
export function lastTitle(lines) {
  let auto = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!/"type":\s*"(custom|ai)-title"/.test(lines[i])) {
      continue;
    }
    try {
      const row = JSON.parse(lines[i]);
      const title = titleOf(row);
      if (title && row.type === 'custom-title') {
        return title;
      }
      auto ??= title;
    } catch { /* 可能正在写入 */ }
  }
  return auto;
}

// 现在存的标题是不是 CloudCLI 自己从记录里取的（你的某句话、Claude 以前起的名）。都不是，就是在网页里手动改的。
const origins = new Map(); // 文件 + 标题 -> 是不是
export async function isDerivedTitle(filePath, name) {
  if (/^\/[\w:-]+$/.test(name)) {
    return true; // 第一句是 /model 这样的命令
  }
  const key = `${filePath}\n${name}`;
  if (!origins.has(key)) {
    let found = false;
    const input = createReadStream(filePath);
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (line.length > 400000 || !/"type":\s*"(last-prompt|ai-title|custom-title)"/.test(line)) {
        continue;
      }
      try {
        const row = JSON.parse(line);
        found = titleOf(row) === name || (row.type === 'last-prompt' && normalizeName(row.lastPrompt ?? '') === name);
      } catch { /* 坏行 */ }
      if (found) {
        break;
      }
    }
    input.destroy();
    origins.set(key, found);
  }
  return origins.get(key);
}

async function scanCached(filePath) {
  const { mtimeMs } = await fs.stat(filePath);
  const hit = cache.get(filePath);
  if (hit?.mtimeMs === mtimeMs) {
    return hit.result;
  }
  const result = await scanTail(filePath);
  cache.set(filePath, { mtimeMs, result });
  return result;
}

/** 给 readFileTimestamps 用；非 Claude 会话或读取失败时返回 null，沿用文件时间。 */
export async function lastMessageAt(filePath) {
  if (typeof filePath !== 'string' || !filePath.startsWith(CLAUDE_PROJECTS) || !filePath.endsWith('.jsonl')) {
    return null;
  }
  try {
    return (await scanCached(filePath)).lastMessageAt;
  } catch {
    return null;
  }
}

async function loadHandled(statePath) {
  try {
    return new Set(JSON.parse(await fs.readFile(statePath, 'utf8')).autoHidden ?? []);
  } catch {
    return new Set();
  }
}

async function saveHandled(statePath, handled) {
  const temp = `${statePath}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify({ autoHidden: [...handled] }, null, 2)}\n`);
  await fs.rename(temp, statePath);
}

// 网页对每个 session_upserted 都会亮“需要关注”的黄点，而文件有任何写入都会触发它。
// 只有时间（真实消息）或标题变了才放行，第一轮维护完成后才开始过滤。
let upsertSignatures = null;
const signature = (row) => `${Date.parse(row.updated_at)}|${row.custom_name ?? ''}`;

export function shouldSkipUpsert(row) {
  if (!upsertSignatures) {
    return false;
  }
  const next = signature(row);
  if (upsertSignatures.get(row.session_id) === next) {
    return true;
  }
  upsertSignatures.set(row.session_id, next);
  return false;
}

export function startSessionFix({ appRoot, statePath, intervalMs = 30000 }) {
  const moduleUrl = pathToFileURL(path.join(appRoot, 'dist-server', 'server', 'modules', 'database', 'index.js')).href;
  let handled = null;
  let running = false;

  async function maintain() {
    const { getConnection, sessionsDb } = await import(moduleUrl);
    handled ??= await loadHandled(statePath);
    const db = getConnection();
    const rows = db.prepare(`SELECT session_id, jsonl_path, updated_at, isArchived, custom_name FROM sessions
      WHERE provider = 'claude' AND jsonl_path IS NOT NULL`).all();
    const setTime = db.prepare('UPDATE sessions SET updated_at = ? WHERE session_id = ?');
    const setName = db.prepare('UPDATE sessions SET custom_name = ? WHERE session_id = ?');
    let retimed = 0;
    let renamed = 0;
    let handledChanged = false;

    for (const row of rows) {
      let scan;
      try {
        scan = await scanCached(row.jsonl_path);
      } catch {
        continue; // 文件可能刚被删除，由 CloudCLI 自己清理
      }
      // 直接改时间列，不走 createSession，避免影响归档状态。
      if (scan.lastMessageAt && Date.parse(scan.lastMessageAt) !== Date.parse(row.updated_at)) {
        setTime.run(scan.lastMessageAt, row.session_id);
        retimed += 1;
      }
      if (scan.title && scan.title !== row.custom_name
        && (!row.custom_name || row.custom_name === 'Untitled Claude Session' || await isDerivedTitle(row.jsonl_path, row.custom_name).catch(() => false))) {
        setName.run(scan.title, row.session_id);
        renamed += 1;
        // 只是换了标题，不要让网页亮“需要关注”
        upsertSignatures?.set(row.session_id, signature({ updated_at: scan.lastMessageAt || row.updated_at, custom_name: scan.title }));
      }
      // 每个旧会话只处理一次，之后用户手动恢复就不再隐藏。
      const successor = scan.continuedIn && !handled.has(row.session_id)
        ? sessionsDb.getSessionByProviderSessionId(scan.continuedIn)
        : null;
      if (successor) {
        if (!row.isArchived) {
          sessionsDb.updateSessionIsArchived(row.session_id, true);
          console.log(`[session-fix] 已隐藏 ${row.session_id}，已接续到 ${scan.continuedIn}`);
          // 归档不会推送给网页，不通知的话已打开的页面会一直同时显示新旧两个会话。
          try {
            await globalThis.__cloudcliAnnounceReplacement?.(successor.session_id, row.session_id);
          } catch (error) {
            console.error('[session-fix] 通知网页失败：', error.message);
          }
        }
        handled.add(row.session_id);
        handledChanged = true;
      }
    }
    if (handledChanged) {
      await saveHandled(statePath, handled);
    }
    if (retimed) {
      console.log(`[session-fix] 已修正 ${retimed} 个会话的时间`);
    }
    if (renamed) {
      console.log(`[session-fix] 已把 ${renamed} 个会话的标题换成 Claude 起的名字`);
    }
    // 只在启动时取一次基准。之后 maintain 改时间不更新基准，否则会吞掉真实新消息的事件。
    upsertSignatures ??= new Map(
      db.prepare('SELECT session_id, updated_at, custom_name FROM sessions').all()
        .map((row) => [row.session_id, signature(row)]),
    );
  }

  async function tick() {
    if (running) {
      return;
    }
    running = true;
    try {
      await maintain();
    } catch (error) {
      // 数据库还没初始化时也会走到这里，下一轮会重试。
      console.error('[session-fix]', error.message);
    } finally {
      running = false;
    }
  }

  setTimeout(tick, Math.min(3000, intervalMs));
  setInterval(tick, intervalMs);
}
