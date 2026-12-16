// 主页的项目分类：分类由用户自己建，按项目路径记下每个项目在哪个分类。
// 存在服务器的 ~/.hub-ui/project-groups.json，换浏览器、换设备都是同一套。不改 CloudCLI 自己的数据库。
//
// 文件内容：{ groups: [{ id, name }], assign: { <项目路径>: <分类 ID> } }，groups 的顺序就是主页上的顺序。
// 网页一次发一个操作（见 apply），不整份覆盖，两个页面同时改也不会互相冲掉。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_GROUPS = 200;
const MAX_ASSIGN = 5000;
const MAX_PATHS = 1000;
const MAX_NAME = 40;
const ID_PATTERN = /^g[0-9a-f]{8,32}$/;

export class GroupError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function cleanName(value) {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > MAX_NAME || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new GroupError(`分类名要 1 到 ${MAX_NAME} 个字`);
  }
  return name;
}

function cleanPaths(value) {
  if (!Array.isArray(value) || value.length > MAX_PATHS) {
    throw new GroupError('项目路径不对');
  }
  return value.map((item) => {
    if (typeof item !== 'string' || !path.isAbsolute(item) || item.length > 4096 || item.includes('\0')) {
      throw new GroupError('项目路径不对');
    }
    return item;
  });
}

function emptyConfig() {
  return { groups: [], assign: {} };
}

// 读出来的内容也检查一遍：手改坏了就当没有，不让主页打不开。
function normalize(raw) {
  const config = emptyConfig();
  if (!raw || typeof raw !== 'object') {
    return config;
  }
  const seen = new Set();
  for (const group of Array.isArray(raw.groups) ? raw.groups : []) {
    if (group && ID_PATTERN.test(group.id) && !seen.has(group.id) && config.groups.length < MAX_GROUPS) {
      try {
        config.groups.push({ id: group.id, name: cleanName(group.name) });
        seen.add(group.id);
      } catch {
        // 名字不对的分类跳过
      }
    }
  }
  if (raw.assign && typeof raw.assign === 'object') {
    for (const [key, id] of Object.entries(raw.assign)) {
      if (path.isAbsolute(key) && seen.has(id) && Object.keys(config.assign).length < MAX_ASSIGN) {
        config.assign[key] = id;
      }
    }
  }
  return config;
}

export function createProjectGroups({ configPath }) {
  function read() {
    try {
      return normalize(JSON.parse(fs.readFileSync(configPath, 'utf8')));
    } catch {
      return emptyConfig();
    }
  }

  function write(config) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
    const temp = `${configPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, configPath);
  }

  function newId(config) {
    let id;
    do {
      id = `g${crypto.randomBytes(6).toString('hex')}`;
    } while (config.groups.some((group) => group.id === id));
    return id;
  }

  function create(config, name) {
    if (config.groups.length >= MAX_GROUPS) {
      throw new GroupError('分类太多了');
    }
    const group = { id: newId(config), name };
    config.groups.push(group);
    return group;
  }

  function assign(config, paths, id) {
    for (const item of paths) {
      if (id) {
        if (!(item in config.assign) && Object.keys(config.assign).length >= MAX_ASSIGN) {
          throw new GroupError('分类记录太多了');
        }
        config.assign[item] = id;
      } else {
        delete config.assign[item];
      }
    }
  }

  function groupIndex(config, id) {
    const index = config.groups.findIndex((group) => group.id === id);
    if (index === -1) {
      throw new GroupError('这个分类已经不在了', 404);
    }
    return index;
  }

  /**
   * 执行一个操作，返回 { groups, assign, id? }（id 是新建分类的 ID）。
   *   create { name, paths? }       新建分类，给了 paths 就把这些项目放进去
   *   rename { id, name }
   *   remove { id }                 删掉分类，里面的项目回到“未分类”
   *   move   { id, index }          调整顺序
   *   assign { paths, id | null }   把项目放进分类；id 为 null 就是移出（回到“未分类”）
   *   auto   { groups: [{ name, paths }] }  按文件夹自动分组：同名分类就用已有的，没有再建
   */
  function apply(op) {
    const config = read();
    let id;
    switch (op?.op) {
      case 'create': {
        const name = cleanName(op.name);
        const paths = op.paths == null ? [] : cleanPaths(op.paths);
        id = create(config, name).id;
        assign(config, paths, id);
        break;
      }
      case 'rename':
        config.groups[groupIndex(config, op.id)].name = cleanName(op.name);
        break;
      case 'remove': {
        const index = groupIndex(config, op.id);
        config.groups.splice(index, 1);
        for (const [key, value] of Object.entries(config.assign)) {
          if (value === op.id) {
            delete config.assign[key];
          }
        }
        break;
      }
      case 'move': {
        const index = groupIndex(config, op.id);
        const target = Number(op.index);
        if (!Number.isInteger(target)) {
          throw new GroupError('位置不对');
        }
        const [group] = config.groups.splice(index, 1);
        config.groups.splice(Math.max(0, Math.min(target, config.groups.length)), 0, group);
        break;
      }
      case 'assign': {
        const paths = cleanPaths(op.paths);
        if (op.id != null) {
          groupIndex(config, op.id);
        }
        assign(config, paths, op.id ?? null);
        break;
      }
      case 'auto': {
        if (!Array.isArray(op.groups) || op.groups.length > MAX_GROUPS) {
          throw new GroupError('分组不对');
        }
        // 先全部检查一遍，有一项不对就什么都不改
        const plan = op.groups.map((item) => ({ name: cleanName(item?.name), paths: cleanPaths(item?.paths) }));
        for (const item of plan) {
          const existing = config.groups.find((group) => group.name === item.name);
          assign(config, item.paths, (existing || create(config, item.name)).id);
        }
        break;
      }
      default:
        throw new GroupError('不认识的操作');
    }
    write(config);
    return id ? { ...config, id } : config;
  }

  return { read, apply };
}
