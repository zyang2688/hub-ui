// 主页“最近项目”：记下每个项目最近一次打开标签（网页连上它的 Claude 终端）是什么时候。
// 在 launcher 里记，所以换浏览器、换设备打开的也算。存在 ~/.hub-ui/recent-projects.json：
// { <项目路径>: 毫秒时间戳 }，只留最近的 MAX_ENTRIES 个。切换标签才写一次，文件很小，直接同步写，
// launcher 被结束时也不会丢。
import fs from 'node:fs';
import path from 'node:path';

const MAX_ENTRIES = 200;

export function createRecentProjects({ configPath }) {
  const opened = {};
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    for (const [key, value] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      if (path.isAbsolute(key) && Number.isFinite(value) && value > 0) {
        opened[key] = value;
      }
    }
  } catch {
    // 还没有记录
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
      const temp = `${configPath}.${process.pid}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify(opened)}\n`, { mode: 0o600 });
      fs.renameSync(temp, configPath);
    } catch (error) {
      console.error('[recent-projects] 保存失败：', error.message);
    }
  }

  function trim() {
    const keys = Object.keys(opened);
    if (keys.length <= MAX_ENTRIES) {
      return;
    }
    keys.sort((a, b) => opened[b] - opened[a]);
    for (const key of keys.slice(MAX_ENTRIES)) {
      delete opened[key];
    }
  }

  /** 记下打开了这个项目。onlyIfMissing：只在没有记录（或记录更早）时补上，用于启动时按接回的终端补记录。 */
  function touch(projectPath, at = Date.now(), onlyIfMissing = false) {
    if (typeof projectPath !== 'string' || !path.isAbsolute(projectPath) || !Number.isFinite(at)) {
      return;
    }
    if (onlyIfMissing && (opened[projectPath] || 0) >= at) {
      return;
    }
    opened[projectPath] = at;
    trim();
    save();
  }

  function list() {
    return { ...opened };
  }

  return { touch, list };
}
