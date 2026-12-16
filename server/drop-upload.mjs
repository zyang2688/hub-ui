// 把文件拖进网页上的 Shell、粘贴、拍照上传：浏览器拿不到文件在电脑上的路径，只能把内容传上来。
// 存到项目里的附件文件夹（见 attachmentDir；拖进左边文件目录的放到拖到的那个文件夹），网页再把路径
// 输入终端或放进输入框（和原生终端拖文件一样）。已有同名文件时改名为“名字 (1).扩展名”，不覆盖。
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const MAX_RENAMES = 1000;

// 粘贴、拍照、拖进 Shell、输入框里传的文件（不是拖进左边文件目录的）：放到项目里的隐藏文件夹
// .cloudcli/attachments/<日期>/，不堆在项目根目录。还在项目里，Claude 读它不用额外授权；
// 写进 .git/info/exclude（只在本机生效，不改项目的 .gitignore），不会被提交。超过 30 天的日期文件夹自动删掉。
export const ATTACHMENTS = path.join('.cloudcli', 'attachments');
const KEEP_DAYS = 30;
const pruned = new Map(); // 项目文件夹 -> 上次清理的日期

function today(now = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

async function excludeFromGit(cwd) {
  const gitDir = path.join(cwd, '.git');
  try {
    if (!(await fs.promises.stat(gitDir)).isDirectory()) {
      return; // worktree 之类 .git 是个文件，不管
    }
    const file = path.join(gitDir, 'info', 'exclude');
    const current = await fs.promises.readFile(file, 'utf8').catch(() => '');
    if (current.split('\n').some((line) => line.trim() === '/.cloudcli/')) {
      return;
    }
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.appendFile(file, `${current && !current.endsWith('\n') ? '\n' : ''}# CloudCLI 本地界面上传的附件\n/.cloudcli/\n`);
  } catch {
    // 不是 git 仓库，或者写不了：不影响上传
  }
}

async function pruneOld(root) {
  const day = today();
  if (pruned.get(root) === day) {
    return;
  }
  pruned.set(root, day);
  const cutoff = Date.now() - KEEP_DAYS * 86400000;
  let names = [];
  try {
    names = await fs.promises.readdir(root);
  } catch {
    return;
  }
  for (const name of names) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(name);
    if (match && new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime() < cutoff) {
      await fs.promises.rm(path.join(root, name), { recursive: true, force: true }).catch(() => {});
    }
  }
}

/** 今天的附件文件夹（没有就建）。 */
export async function attachmentDir(cwd) {
  const root = path.join(cwd, ATTACHMENTS);
  const dir = path.join(root, today());
  await fs.promises.mkdir(dir, { recursive: true });
  await excludeFromGit(cwd);
  await pruneOld(root);
  return dir;
}

/** 只留文件名本身，去掉控制字符和路径分隔符；空了就叫 file。 */
export function safeFileName(name) {
  const base = path.basename(String(name ?? '').replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f/]/g, '')
    .trim()
    .slice(0, 200);
  return base && base !== '.' && base !== '..' ? base : 'file';
}

/** 第 n 个候选文件名：a.png、a (1).png、a (2).png……（.开头的隐藏文件不拆扩展名） */
export function candidateName(name, n) {
  if (n === 0) {
    return name;
  }
  const ext = path.extname(name);
  const stem = ext && ext !== name ? name.slice(0, -ext.length) : name;
  return `${stem} (${n})${ext && ext !== name ? ext : ''}`;
}

/** 在 dir 里新建一个不和现有文件重名的文件，返回它的路径和写入流。 */
function createUnique(dir, name) {
  for (let n = 0; n < MAX_RENAMES; n += 1) {
    const target = path.join(dir, candidateName(name, n));
    try {
      const fd = fs.openSync(target, 'wx', 0o644);
      return { target, stream: fs.createWriteStream(null, { fd }) };
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    }
  }
  throw new Error('同名文件太多');
}

function outside(base, target) {
  const relative = path.relative(base, target);
  return relative.startsWith('..') || path.isAbsolute(relative);
}

function forbidden(message) {
  return Object.assign(new Error(message), { statusCode: 403 });
}

/**
 * 拖进左边文件目录时文件放到哪个文件夹：dir 是网页上的路径（绝对路径，或相对项目根目录），
 * sub 是拖进来的文件夹里的相对路径（a/b，可以没有）。不存在的文件夹会建出来。
 * 不管怎么写（..、符号链接），最后都必须在项目文件夹里面。返回真实路径。
 */
export async function resolveUploadDir(root, dir, sub) {
  const realRoot = await fs.promises.realpath(root);
  const parts = String(sub || '').split(/[\\/]+/).filter(Boolean);
  if (parts.length > 64 || parts.some((part) => part === '.' || part === '..' || safeFileName(part) !== part)) {
    throw Object.assign(new Error('文件夹名不对'), { statusCode: 400 });
  }
  const target = path.resolve(root, String(dir || '.'), ...parts);
  if (outside(path.resolve(root), target)) {
    throw forbidden('只能放到项目文件夹里');
  }
  // 最近一层已经存在的上级解析符号链接后也要在项目里，再建缺的那几层
  let existing = target;
  while (!fs.existsSync(existing)) {
    existing = path.dirname(existing);
  }
  if (outside(realRoot, await fs.promises.realpath(existing))) {
    throw forbidden('只能放到项目文件夹里');
  }
  await fs.promises.mkdir(target, { recursive: true });
  const real = await fs.promises.realpath(target);
  if (outside(realRoot, real)) {
    throw forbidden('只能放到项目文件夹里');
  }
  if (!(await fs.promises.stat(real)).isDirectory()) {
    throw Object.assign(new Error('目标不是文件夹'), { statusCode: 400 });
  }
  return real;
}

/** 磁盘剩余空间够不够放 size 字节；不知道大小或查不到就当够，写满时再报错。 */
export async function hasSpaceFor(dir, size) {
  if (!(size > 0)) {
    return true;
  }
  try {
    const { bavail, bsize } = await fs.promises.statfs(dir);
    return size <= bavail * bsize;
  } catch {
    return true;
  }
}

/** 把请求体存成 dir 里的文件，返回保存的路径。大小不限；没传完或写失败时删掉半截文件。 */
export async function saveUpload(req, dir, name) {
  const { target, stream } = createUnique(dir, safeFileName(name));
  try {
    await pipeline(req, stream);
  } catch (error) {
    fs.rmSync(target, { force: true });
    throw error;
  }
  return target;
}
