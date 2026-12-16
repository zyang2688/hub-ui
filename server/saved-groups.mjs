// 保存的标签组：把当时开着的全部标签（可以跨项目）记下来，以后在主页点一下全部恢复（resume）。
// 和 workspace-snapshots.mjs 不同：那个是关掉项目时自动记、恢复一次就删；这里是手动保存，一直留着，直到删掉。
// 存在 ~/.hub-ui/saved-groups.json：
//   [{ id, name, savedAt, active, sessions: [{ sessionId, projectPath, parent, bypass, title }] }]
// 按保存时标签栏的顺序；parent 是同一组里的另一个会话（fork 或由它提议打开），恢复时先开它。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './holder-files.mjs';

const MAX_GROUPS = 50;
export const MAX_GROUP_SESSIONS = 40;
const MAX_NAME = 80;
const SAFE_ID = /^[A-Za-z0-9_.:-]+$/;

function text(value, max) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function clean(group) {
  if (!group || typeof group !== 'object' || !SAFE_ID.test(group.id ?? '') || !Array.isArray(group.sessions)) {
    return null;
  }
  const seen = new Set();
  const sessions = [];
  for (const item of group.sessions) {
    const sessionId = item?.sessionId;
    if (typeof sessionId !== 'string' || !SAFE_ID.test(sessionId) || seen.has(sessionId)
      || typeof item.projectPath !== 'string' || !path.isAbsolute(item.projectPath) || sessions.length >= MAX_GROUP_SESSIONS) {
      continue;
    }
    seen.add(sessionId);
    sessions.push({
      sessionId,
      projectPath: item.projectPath,
      parent: typeof item.parent === 'string' && SAFE_ID.test(item.parent) ? item.parent : null,
      bypass: item.bypass === true,
      title: text(item.title, 120) || null,
    });
  }
  if (!sessions.length) {
    return null;
  }
  return {
    id: group.id,
    name: text(group.name, MAX_NAME) || '标签组',
    savedAt: Number(group.savedAt) || Date.now(),
    active: seen.has(group.active) ? group.active : sessions[0].sessionId,
    sessions,
  };
}

export function createSavedGroups({ file }) {
  function load() {
    const data = readJson(file);
    return Array.isArray(data) ? data.map(clean).filter(Boolean) : [];
  }

  function store(list) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeJson(file, list.slice(0, MAX_GROUPS));
  }

  /** 全部，最近保存的在前。 */
  function list() {
    return load().sort((a, b) => b.savedAt - a.savedAt);
  }

  function get(id) {
    return load().find((group) => group.id === id) ?? null;
  }

  /** 新存一组；给了 id 就覆盖那一组（“用现在的标签更新”），名字没给就沿用。 */
  function save({ id, name, active, sessions }) {
    const groups = load();
    const old = id ? groups.find((group) => group.id === id) : null;
    if (id && !old) {
      return null;
    }
    const value = clean({
      id: old ? old.id : crypto.randomBytes(8).toString('hex'),
      name: text(name, MAX_NAME) || old?.name || '',
      savedAt: Date.now(),
      active,
      sessions,
    });
    if (!value) {
      return null;
    }
    store([value, ...groups.filter((group) => group.id !== value.id)]);
    return value;
  }

  function rename(id, name) {
    const groups = load();
    const group = groups.find((item) => item.id === id);
    const value = text(name, MAX_NAME);
    if (!group || !value) {
      return null;
    }
    group.name = value;
    store(groups);
    return group;
  }

  function remove(id) {
    const groups = load();
    const rest = groups.filter((group) => group.id !== id);
    if (rest.length === groups.length) {
      return false;
    }
    store(rest);
    return true;
  }

  return { list, get, save, rename, remove };
}
