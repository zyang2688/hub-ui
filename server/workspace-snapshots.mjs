// 关掉一个项目的全部会话时记下它们，下次“继续”这个项目时全部恢复（见 launcher.mjs 的 /__local/workspace/*）。
// 存在 ~/.hub-ui/closed-workspaces.json，按项目路径：
//   { [projectPath]: { closedAt, active, sessions: [{ sessionId, parent, bypass }] } }
// parent 是同一次关闭里的另一个会话（fork 或由它提议打开），恢复时先开它，侧边栏里照旧排在它下面。
// bypass：当初带 --dangerously-skip-permissions 启动的，恢复时也带上。
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './holder-files.mjs';

const MAX_PROJECTS = 50;
export const MAX_SESSIONS = 20;
const SAFE_ID = /^[A-Za-z0-9_.:-]+$/;

function clean(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.sessions)) {
    return null;
  }
  const seen = new Set();
  const sessions = [];
  for (const item of snapshot.sessions) {
    const sessionId = item?.sessionId;
    if (typeof sessionId !== 'string' || !SAFE_ID.test(sessionId) || seen.has(sessionId) || sessions.length >= MAX_SESSIONS) {
      continue;
    }
    seen.add(sessionId);
    sessions.push({
      sessionId,
      parent: typeof item.parent === 'string' && SAFE_ID.test(item.parent) ? item.parent : null,
      bypass: item.bypass === true,
    });
  }
  if (!sessions.length) {
    return null;
  }
  const active = seen.has(snapshot.active) ? snapshot.active : sessions[0].sessionId;
  return { closedAt: Number(snapshot.closedAt) || Date.now(), active, sessions };
}

export function createWorkspaceSnapshots({ file }) {
  function load() {
    const data = readJson(file);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  }

  function store(data) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeJson(file, data);
  }

  /** 记下一个项目关掉时的会话；没有能恢复的会话就删掉旧的记录。 */
  function put(projectPath, snapshot) {
    if (typeof projectPath !== 'string' || !projectPath) {
      return null;
    }
    const data = load();
    const value = clean({ ...snapshot, closedAt: Date.now() });
    delete data[projectPath];
    if (value) {
      data[projectPath] = value;
    }
    const kept = Object.entries(data).sort((a, b) => (b[1]?.closedAt ?? 0) - (a[1]?.closedAt ?? 0)).slice(0, MAX_PROJECTS);
    store(Object.fromEntries(kept));
    return value;
  }

  /** 取出并删掉（恢复时用）。 */
  function take(projectPath) {
    const data = load();
    const value = clean(data[projectPath]);
    if (projectPath in data) {
      delete data[projectPath];
      store(data);
    }
    return value;
  }

  /** 网页用：{ [projectPath]: { count, closedAt } } */
  function summary() {
    const result = {};
    for (const [projectPath, raw] of Object.entries(load())) {
      const value = clean(raw);
      if (value) {
        result[projectPath] = { count: value.sessions.length, closedAt: value.closedAt };
      }
    }
    return result;
  }

  return { put, take, summary };
}
