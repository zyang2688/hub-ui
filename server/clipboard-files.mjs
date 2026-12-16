// 在 Finder 里复制（Cmd+C）的文件，粘贴到网页上时浏览器只给文件内容，不给路径。网页在这台 Mac 上打开时，
// 剪贴板就是这台 Mac 的，由 launcher 读出文件路径：粘到对话里输入路径，粘到文件目录里把文件复制进去。
// 拖文件也一样：macOS 拖拽时用的是另一块“拖拽剪贴板”，松手后还留着，读它就知道刚拖进来的文件在哪（readDragFiles）。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { candidateName, safeFileName } from './drop-upload.mjs';

const MAX_FILES = 200;
const MAX_RENAMES = 1000;

// 先看剪贴板里有没有文件（只看类型），有才读路径；剪贴板里是文字、图片时什么都不读。
const script = (board) => `
ObjC.import('AppKit');
(function () {
  var pb = ${board};
  var types = ObjC.deepUnwrap(pb.types) || [];
  if (types.indexOf('public.file-url') === -1) { return '[]'; }
  var options = $.NSDictionary.dictionaryWithObjectForKey(true, $.NSPasteboardURLReadingFileURLsOnlyKey);
  var urls = pb.readObjectsForClassesOptions($.NSArray.arrayWithObject($.NSURL), options);
  var paths = [];
  for (var i = 0; urls && i < urls.count; i++) { paths.push(urls.objectAtIndex(i).path.js); }
  return JSON.stringify(paths);
})();
`;

const SCRIPT = script('$.NSPasteboard.generalPasteboard');
const DRAG_SCRIPT = script('$.NSPasteboard.pasteboardWithName($.NSPasteboardNameDrag)');

/** 剪贴板里复制的文件的绝对路径；没有文件时是空数组。 */
export function readClipboardFiles({ run = execFile } = {}) {
  return readPasteboard(SCRIPT, run);
}

/** 最近一次拖拽（从 Finder 等处拖出）的文件的绝对路径；没有文件时是空数组。 */
export function readDragFiles({ run = execFile } = {}) {
  return readPasteboard(DRAG_SCRIPT, run);
}

/**
 * 拖拽剪贴板里是上一次拖拽的东西，不一定是这次拖进网页的（比如这次是从别的程序拖的）。
 * 网页报上拖进来的每一项 { name, size, lastModified, dir }，名字、类型都对上，文件的大小、修改时间也对上，才算同一批；
 * 有一项对不上就返回 null，网页照旧把内容传上来。返回顺序和 dropped 一致。
 */
export async function matchDropped(paths, dropped) {
  if (!Array.isArray(dropped) || !dropped.length || dropped.length !== paths.length) {
    return null;
  }
  const left = paths.slice();
  const result = [];
  for (const item of dropped) {
    const index = await findMatch(left, item);
    if (index < 0) {
      return null;
    }
    result.push(left.splice(index, 1)[0]);
  }
  return result;
}

async function findMatch(candidates, item) {
  for (let i = 0; i < candidates.length; i += 1) {
    if (path.basename(candidates[i]) !== String(item?.name ?? '')) {
      continue;
    }
    let stat;
    try {
      stat = await fs.promises.stat(candidates[i]);
    } catch {
      continue;
    }
    if (item.dir === true) {
      if (stat.isDirectory()) {
        return i;
      }
    } else if (stat.isFile() && stat.size === item.size && Math.abs(stat.mtimeMs - Number(item.lastModified)) < 2000) {
      return i;
    }
  }
  return -1;
}

function readPasteboard(source, run) {
  return new Promise((resolve, reject) => {
    run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', source], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) {
        reject(new Error('读不了剪贴板'));
        return;
      }
      try {
        const paths = JSON.parse(String(stdout).trim() || '[]');
        resolve(Array.isArray(paths) ? paths.filter((item) => typeof item === 'string' && path.isAbsolute(item)).slice(0, MAX_FILES) : []);
      } catch {
        resolve([]);
      }
    });
  });
}

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * 把 sources 复制到文件夹 dir（已经确认在项目里，见 drop-upload.mjs 的 resolveUploadDir）。
 * 和 Finder 粘贴一样：同名时改名为“名字 (1).扩展名”，不覆盖；文件夹整个复制，但不能复制到它自己里面。
 * APFS 上用克隆，大文件也很快。返回复制出来的路径。
 */
export async function copyInto(sources, dir) {
  const saved = [];
  for (const source of sources) {
    const stat = await fs.promises.lstat(source);
    const name = safeFileName(path.basename(source));
    if (stat.isDirectory() && inside(await fs.promises.realpath(source), dir)) {
      throw Object.assign(new Error(`不能把文件夹“${name}”复制到它自己里面`), { statusCode: 400 });
    }
    saved.push(await copyOne(source, stat, dir, name));
  }
  return saved;
}

async function copyOne(source, stat, dir, name) {
  for (let n = 0; n < MAX_RENAMES; n += 1) {
    const target = path.join(dir, candidateName(name, n));
    try {
      if (stat.isDirectory()) {
        await fs.promises.mkdir(target); // 先占住名字，已存在就换下一个
        try {
          await fs.promises.cp(source, target, { recursive: true, force: false, preserveTimestamps: true, verbatimSymlinks: true });
        } catch (error) {
          await fs.promises.rm(target, { recursive: true, force: true }); // 复制到一半失败：删掉刚建的这份，不留半截
          throw Object.assign(new Error(`复制文件夹失败：${error.message}`), { code: error.code === 'EEXIST' ? 'ECOPY' : error.code });
        }
      } else if (stat.isSymbolicLink()) {
        await fs.promises.symlink(await fs.promises.readlink(source), target);
      } else {
        await fs.promises.copyFile(source, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      }
      return target;
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    }
  }
  throw new Error('同名文件太多');
}
