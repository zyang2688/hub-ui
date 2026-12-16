// 文件目录里被 .gitignore 隐藏的文件。
//
// CloudCLI 的文件目录接口按项目根目录的 .gitignore 过滤（没有 .gitignore 时隐藏 dist、build、.venv 等常见目录），
// Claude 生成的数据、日志、结果多半就在这些地方（data/、logs/、artifacts/……），所以刷新也看不到。
// 不过滤又不行：连 .venv 一起读，目录项超过一万，接口直接报错。
// 所以这里另外提供两件事，网页把被隐藏的项浅色显示，文件夹点开时才读里面：
//   - ignoredEntries：列出被隐藏的“最上层”的项（被隐藏的文件夹不往里走），只走没被隐藏的目录，量和原来的目录差不多。
//   - listDirectory：列出一个文件夹（只一层），给点开被隐藏的文件夹用。
// 规则和 CloudCLI 一致：只看项目根目录的 .gitignore；node_modules、.git、.svn、.hg 一律不显示。
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const HARD_EXCLUDED = new Set(['node_modules', '.git', '.svn', '.hg']);
const JUNK_FILES = new Set(['.DS_Store']); // Finder 自己生成的，显示出来只是干扰
// CloudCLI 在没有 .gitignore 时隐藏的目录（file-tree.service.js 的 IGNORED_DIRECTORY_NAMES）
const FALLBACK_IGNORED = new Set([
  'dist', 'build', '.next', '.nuxt', '.cache', '.parcel-cache',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.tox', 'venv', '.venv',
  'target', 'vendor', '.gradle', '.idea', 'coverage', '.nyc_output',
]);
const MAX_DEPTH = 10; // CloudCLI 的目录也只读到第 10 层
const MAX_VISITED = 20000;
const MAX_IGNORED = 3000;
const MAX_LIST = 2000;

export function createIgnoredFiles({ appRoot }) {
  const require = createRequire(path.join(appRoot, 'package.json'));
  const ignore = require('ignore'); // 用 CloudCLI 自己带的同一个包，判断结果才一致

  async function ruleFor(root) {
    let content;
    try {
      content = await fs.readFile(path.join(root, '.gitignore'), 'utf8');
    } catch {
      return (name, isDirectory) => isDirectory && FALLBACK_IGNORED.has(name);
    }
    const matcher = ignore().add(content);
    return (name, isDirectory, fullPath) => {
      const relative = path.relative(root, fullPath).split(path.sep).join('/');
      return matcher.ignores(isDirectory ? `${relative}/` : relative);
    };
  }

  async function describe(fullPath, dirent) {
    const isDirectory = dirent.isDirectory();
    const item = { name: dirent.name, path: fullPath, type: isDirectory ? 'directory' : 'file', size: 0, modified: null };
    try {
      const stats = await fs.lstat(fullPath);
      item.size = stats.size;
      item.modified = stats.mtime.toISOString();
    } catch {
      // 读不到大小和时间也照样列出来
    }
    return item;
  }

  /** 被隐藏的最上层的项：[{ name, path, type, size, modified }]，path 是绝对路径。 */
  async function ignoredEntries(root) {
    const isIgnored = await ruleFor(root);
    const result = [];
    const queue = [{ dir: root, depth: 0 }];
    let visited = 0;
    let truncated = false;
    while (queue.length) {
      const { dir, depth } = queue.shift();
      let dirents;
      try {
        dirents = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        continue; // 没权限等
      }
      for (const dirent of dirents) {
        visited += 1;
        if (visited > MAX_VISITED || result.length >= MAX_IGNORED) {
          truncated = true;
          break;
        }
        const isDirectory = dirent.isDirectory();
        if (isDirectory ? HARD_EXCLUDED.has(dirent.name) : JUNK_FILES.has(dirent.name)) {
          continue;
        }
        const fullPath = path.join(dir, dirent.name);
        if (isIgnored(dirent.name, isDirectory, fullPath)) {
          result.push(await describe(fullPath, dirent));
        } else if (isDirectory && depth < MAX_DEPTH) {
          queue.push({ dir: fullPath, depth: depth + 1 });
        }
      }
      if (truncated) {
        break;
      }
    }
    return { entries: result, truncated };
  }

  /** 列出 dir 这一层（dir 必须在 root 里面，符号链接解析后也一样）。 */
  async function listDirectory(root, dir) {
    const realRoot = await fs.realpath(root);
    const realDir = await fs.realpath(path.resolve(root, dir));
    const relative = path.relative(realRoot, realDir);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      const error = new Error('只能列出项目里的文件夹');
      error.statusCode = 403;
      throw error;
    }
    const stats = await fs.stat(realDir);
    if (!stats.isDirectory()) {
      const error = new Error('不是文件夹');
      error.statusCode = 400;
      throw error;
    }
    // 返回的路径用请求里的写法（不是解析后的真实路径），和目录里其他项对得上
    const shown = path.resolve(root, dir);
    const dirents = (await fs.readdir(realDir, { withFileTypes: true }))
      .filter((dirent) => !(dirent.isDirectory() ? HARD_EXCLUDED.has(dirent.name) : JUNK_FILES.has(dirent.name)));
    const entries = await Promise.all(dirents.slice(0, MAX_LIST).map((dirent) => describe(path.join(shown, dirent.name), dirent)));
    return { entries, truncated: dirents.length > MAX_LIST };
  }

  // ---------- 懒加载的文件目录 ----------
  // CloudCLI 的目录接口一次递归读完整个项目，超过一万项就报错（主目录这种大项目根本打不开）。
  // 网页改成点开文件夹时才读那一层（listLevel），筛选时在服务器上找（search），没有总数限制。

  /** dir 解析符号链接后必须还在 root 里面。返回 { shown（请求里的写法）, real }。 */
  async function resolveInside(root, dir) {
    const realRoot = await fs.realpath(root);
    const shown = path.resolve(root, dir || '.');
    const real = await fs.realpath(shown);
    const relative = path.relative(realRoot, real);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      const error = new Error('只能列出项目里的文件夹');
      error.statusCode = 403;
      throw error;
    }
    return { shown, real };
  }

  // dir 本身或它的某一层上级被隐藏了，里面的东西就都算被隐藏。
  function insideIgnored(root, shown, isIgnored) {
    const relative = path.relative(root, shown);
    if (!relative) {
      return false;
    }
    let current = root;
    for (const part of relative.split(path.sep)) {
      current = path.join(current, part);
      if (isIgnored(part, true, current)) {
        return true;
      }
    }
    return false;
  }

  function sortDirents(dirents) {
    return dirents.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) {
        return a.isDirectory() ? -1 : 1;
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
  }

  function visible(dirent) {
    return !(dirent.isDirectory() ? HARD_EXCLUDED.has(dirent.name) : JUNK_FILES.has(dirent.name));
  }

  // 网页按大小决定用编辑器打开，还是在新标签页里按需读（见 path-links.js 的 previewLarge）。
  // 只给 1 MB 以上的，并且取整：列表一变网页就重画，日志每写一行都重画就太频繁了。
  const MB = 1024 * 1024;
  async function addSizes(items) {
    await Promise.all(items.map(async (item) => {
      if (item.type === 'file') {
        const size = (await fs.stat(item.path).catch(() => null))?.size ?? 0;
        if (size >= MB) {
          item.size = Math.floor(size / MB) * MB;
        }
      }
    }));
  }

  /**
   * 列出 dir 这一层（不带 dir 就是项目根目录），被 .gitignore 隐藏的项标 hidden。
   * 返回 { root, dir, entries: [{ name, path, type, hidden }], truncated }，一层最多 MAX_LIST 项（先文件夹后文件，按名字排）。
   */
  async function listLevel(root, dir) {
    const { shown, real } = await resolveInside(root, dir);
    const stats = await fs.stat(real);
    if (!stats.isDirectory()) {
      const error = new Error('不是文件夹');
      error.statusCode = 400;
      throw error;
    }
    const isIgnored = await ruleFor(root);
    const parentHidden = insideIgnored(root, shown, isIgnored);
    const dirents = sortDirents((await fs.readdir(real, { withFileTypes: true })).filter(visible));
    const entries = dirents.slice(0, MAX_LIST).map((dirent) => {
      const fullPath = path.join(shown, dirent.name);
      const isDirectory = dirent.isDirectory();
      const item = { name: dirent.name, path: fullPath, type: isDirectory ? 'directory' : 'file' };
      if (parentHidden || isIgnored(dirent.name, isDirectory, fullPath)) {
        item.hidden = true;
      }
      return item;
    });
    await addSizes(entries);
    return { root, dir: shown, entries, truncated: dirents.length > MAX_LIST };
  }

  /**
   * 按名字找（不分大小写，包含就算）。走遍没被隐藏的文件夹；被隐藏的项本身能找到，但不进去找（.venv 这种太大）。
   * 最多看 maxVisited 项、找 maxMatches 个、花 maxMs 毫秒，超过就停下，truncated 为 true。
   * 返回 { root, matches: [{ name, path, type, hidden }], truncated }。
   */
  async function search(root, query, { maxVisited = 300000, maxMatches = 500, maxMs = 4000 } = {}) {
    const needle = String(query || '').trim().toLowerCase();
    if (!needle) {
      return { root, matches: [], truncated: false };
    }
    const isIgnored = await ruleFor(root);
    const started = Date.now();
    const matches = [];
    const queue = [root];
    let visited = 0;
    let truncated = false;
    for (let index = 0; index < queue.length && !truncated; index += 1) {
      const dir = queue[index];
      queue[index] = null; // 走过的不留着
      let dirents;
      try {
        dirents = sortDirents((await fs.readdir(dir, { withFileTypes: true })).filter(visible));
      } catch {
        continue; // 没权限等
      }
      for (const dirent of dirents) {
        visited += 1;
        if (visited > maxVisited || matches.length >= maxMatches || Date.now() - started > maxMs) {
          truncated = true;
          break;
        }
        const isDirectory = dirent.isDirectory();
        const fullPath = path.join(dir, dirent.name);
        const hidden = isIgnored(dirent.name, isDirectory, fullPath);
        if (dirent.name.toLowerCase().includes(needle)) {
          const item = { name: dirent.name, path: fullPath, type: isDirectory ? 'directory' : 'file' };
          if (hidden) {
            item.hidden = true;
          }
          matches.push(item);
        }
        if (isDirectory && !hidden) {
          queue.push(fullPath);
        }
      }
    }
    await addSizes(matches);
    return { root, matches, truncated };
  }

  return { ignoredEntries, listDirectory, listLevel, search };
}
