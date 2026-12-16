// 终端对话里的本机路径：认出来（网页上变成可点的链接），用默认应用打开，或在 Finder 里显示。
//
// 光看文字分不清路径到哪里结束：文件名里可以有空格和中文，后面常常直接跟着标点或正文，长路径还会被 Claude 折成几行。
// 所以网页只把鼠标附近几行文字发过来，这里按磁盘上真实存在的文件去对，取能对上的最长一段；不存在的不算路径。
// 只用 stat，不列目录：列“文稿”“下载”这些文件夹会让 macOS 弹授权窗口。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_ROWS = 17;
const MAX_ROW_LENGTH = 1000;
const MAX_NAME = 255;
const MAX_ENDS = 24; // 一个名字最多试几种结尾
const MAX_STATS = 6000; // 一次请求最多查多少次磁盘，防止特别的文字拖慢
const MAX_READINGS = 8; // 折行处有没有空格的组合最多试几种，再往后的折行只当没有空格

const CJK = /[⺀-鿿가-힯豈-﫿]/;
const SPACE = /\s/;
const BORDER = /[│┃║]/; // Claude 画的框的竖线
// 名字后面跟着这些字符就可能到头了；是不是真的到头由磁盘上有没有这个文件决定。
const END = /[\s,;:()[\]{}<>"'`|*#=…│，。；：、（）【】《》「」『』“”‘’！？]/;
const SENTENCE_END = /[.!?]/; // 句末标点：后面是空白、中文或没有了才算
const BEFORE_RELATIVE = /[\s([{<"'`|*=:,;│，。；：、（【《「『“‘]/;
const NOT_BEFORE_ABSOLUTE = /[A-Za-z0-9._~\-/@%+\\]/;
const NAME_START = /[A-Za-z0-9._@⺀-鿿가-힯豈-﫿]/;
const AUTOMOUNT = /^\/(?:home|net)(?:\/|$)/; // macOS 的自动挂载点，查询可能很慢；对话里的 /home/… 都是别的机器的路径

/** 对话里的几行是不是有效：[{ text, joins }]，joins 表示这一行可能折到了下一行。 */
export function validRows(rows, target) {
  return Array.isArray(rows) && rows.length > 0 && rows.length <= MAX_ROWS
    && Number.isInteger(target) && target >= 0 && target < rows.length
    && rows.every((row) => typeof row?.text === 'string' && row.text.length <= MAX_ROW_LENGTH);
}

// 一行里正文的范围 [from, to)：去掉两边的空白和框线。
function inner(text) {
  let to = text.trimEnd().length;
  if (to > 0 && BORDER.test(text[to - 1])) {
    to = text.slice(0, to - 1).trimEnd().length;
  }
  let from = text.length - text.trimStart().length;
  if (from < to && BORDER.test(text[from])) {
    from += 1;
    while (from < to && SPACE.test(text[from])) {
      from += 1;
    }
  }
  return [from, Math.max(from, to)];
}

// 从第 row 行起的文字，接上折到后面几行的部分。折行处原来有没有空格看不出来，两种都试；
// 组合太多时后面的折行只当没有空格（很长、折很多行的多半是没有空格的路径）。
// 每个元素是一个字符和它在屏幕上的位置；折行处补的空格没有位置，直接接上的那一行第一个字符标上 wrapped（名字可以在这里结束）。
function readings(rows, row) {
  let result = [[]];
  for (let i = row; i < rows.length; i += 1) {
    const [from, to] = inner(rows[i].text);
    const cells = [];
    for (let at = i === row ? 0 : from; at < to; at += 1) {
      cells.push({ ch: rows[i].text[at], row: i, start: at, end: at + 1 });
    }
    if (i === row) {
      result = [cells];
    } else {
      const spaced = result.length * 2 <= MAX_READINGS;
      const joined = cells.length ? [{ ...cells[0], wrapped: true }, ...cells.slice(1)] : cells;
      result = result.flatMap((head) => spaced ? [[...head, ...joined], [...head, { ch: ' ' }, ...cells]] : [[...head, ...joined]]);
    }
    if (!rows[i].joins) {
      break;
    }
  }
  return result;
}

// 终端写法里的反斜杠（My\ Docs）去掉，位置算在后面那个字符上。
function unescape(cells) {
  const result = [];
  for (let i = 0; i < cells.length; i += 1) {
    const next = cells[i + 1];
    if (cells[i].ch === '\\' && next?.row === cells[i].row && !/[A-Za-z0-9/]/.test(next.ch)) {
      result.push({ ...next, start: cells[i].start, escaped: true });
      i += 1;
    } else {
      result.push(cells[i]);
    }
  }
  return result;
}

function startKind(text, at) {
  const before = at === 0 ? ' ' : text[at - 1];
  const ch = text[at];
  if (ch === '/' || (ch === '~' && text[at + 1] === '/')) {
    const ok = text[at + (ch === '~' ? 2 : 1)] !== '/' && (!NOT_BEFORE_ABSOLUTE.test(before) || text.slice(0, at).endsWith('file://'));
    return ok ? 'absolute' : null;
  }
  if (!NAME_START.test(ch)) {
    return null;
  }
  return BEFORE_RELATIVE.test(before) || (CJK.test(before) && !CJK.test(ch)) ? 'relative' : null;
}

function endsAt(cells, at) {
  const ch = cells[at]?.ch;
  if (ch === undefined) {
    return true;
  }
  if (cells[at].escaped || ch === '/') {
    return false;
  }
  if (cells[at].wrapped) {
    return true;
  }
  if (END.test(ch)) {
    return true;
  }
  const next = cells[at + 1]?.ch;
  if (SENTENCE_END.test(ch) && (next === undefined || SPACE.test(next) || CJK.test(next))) {
    return true;
  }
  return CJK.test(ch) && !CJK.test(cells[at - 1].ch);
}

const nameOf = (cells, from, to) => cells.slice(from, to).map((cell) => cell.ch).join('');

// 从 dir 往下一层层对，返回 { path, end, directory }；对不上返回 null。
async function walk(dir, cells, at, stat) {
  let slash = at;
  while (slash < cells.length && cells[slash].ch !== '/') {
    slash += 1;
  }
  if (slash < cells.length && slash > at && slash - at <= MAX_NAME) {
    const next = path.join(dir, nameOf(cells, at, slash));
    if (await stat(next) === 'directory') {
      const deeper = await walk(next, cells, slash + 1, stat);
      if (deeper) {
        return deeper;
      }
      if (endsAt(cells, slash + 1)) {
        return { path: next, end: slash + 1, directory: true };
      }
    }
  }
  const ends = [];
  for (let end = at + 1; end <= Math.min(slash, at + MAX_NAME) && ends.length < MAX_ENDS; end += 1) {
    if (endsAt(cells, end) && !SPACE.test(cells[end - 1].ch)) {
      ends.push(end);
    }
  }
  for (const end of ends.reverse()) {
    const name = nameOf(cells, at, end);
    const kind = name === '.' || name === '..' ? null : await stat(path.join(dir, name));
    if (kind) {
      return { path: path.join(dir, name), end, directory: kind === 'directory' };
    }
  }
  return null;
}

function createStat() {
  const known = new Map();
  let left = MAX_STATS;
  return async (target) => {
    if (known.has(target)) {
      return known.get(target);
    }
    if (left <= 0 || target.includes('\0') || AUTOMOUNT.test(target)) {
      return null;
    }
    left -= 1;
    const info = await fs.promises.stat(target).catch(() => null);
    const kind = info?.isDirectory() ? 'directory' : info?.isFile() ? 'file' : null;
    known.set(target, kind);
    return kind;
  };
}

/**
 * 找出经过第 target 行的路径。相对路径从 base（项目目录）算起。
 * 返回 [{ path, directory, size, start, end }]，start、end 是它在第 target 行文字里的位置。
 */
export async function findPaths(base, rows, target, home = os.homedir()) {
  const stat = createStat();
  const found = [];
  let taken = { row: -1, end: 0 }; // 上一个路径到哪里为止，里面的文字不再重新认
  let first = target; // 能一路折到第 target 行的最上面一行；更上面开始的路径到不了这一行
  while (first > 0 && rows[first - 1].joins) {
    first -= 1;
  }
  for (let row = first; row <= target; row += 1) {
    const variants = readings(rows, row).flatMap((cells) => {
      const plain = unescape(cells);
      return plain.length === cells.length ? [cells] : [plain, cells];
    });
    const text = rows[row].text.trimEnd();
    for (let at = 0; at < text.length; at += 1) {
      if (row < taken.row || (row === taken.row && at < taken.end)) {
        continue;
      }
      const kind = startKind(text, at);
      if (!kind) {
        continue;
      }
      let best = null;
      for (const cells of variants) {
        const first = cells.findIndex((cell) => cell.row === row && cell.start === at);
        if (first === -1) {
          continue;
        }
        const skip = kind === 'relative' ? 0 : text[at] === '~' ? 2 : 1;
        const root = kind === 'relative' ? base : text[at] === '~' ? home : '/';
        const match = await walk(root, cells, first + skip, stat);
        if (match && (!best || match.path.length > best.path.length)) {
          best = { ...match, cells: cells.slice(first, match.end).filter((cell) => cell.row !== undefined) };
        }
      }
      if (!best) {
        continue;
      }
      // 单独一个词刚好和项目里的文件夹同名，多半不是在说路径
      const written = best.cells.map((cell) => cell.ch).join('');
      if (kind === 'relative' && !/\/|^\.[^.]|\.[A-Za-z0-9]{1,10}$/.test(written)) {
        continue;
      }
      const last = best.cells.at(-1);
      taken = { row: last.row, end: last.end };
      const here = best.cells.filter((cell) => cell.row === target);
      if (here.length) {
        const size = best.directory ? null : (await fs.promises.stat(best.path).catch(() => null))?.size ?? null;
        found.push({ path: best.path, directory: best.directory, size, start: here[0].start, end: here.at(-1).end });
      }
    }
  }
  return found;
}

// 双击就会运行、安装或改系统设置的东西：路径是对话里来的，点一下不该直接执行，只在 Finder 里显示。
const RUNS = new Set(['app', 'command', 'tool', 'terminal', 'workflow', 'action', 'scptd', 'jar', 'jnlp', 'pkg', 'mpkg',
  'prefpane', 'mobileconfig', 'shortcut', 'webloc', 'inetloc', 'fileloc', 'url', 'kext', 'saver', 'osax', 'plugin', 'bundle', 'appex', 'xpc', 'exe']);
// 脚本的默认应用可能是解释器或终端，固定用文本编辑器打开。
const SCRIPTS = new Set(['py', 'pyw', 'sh', 'bash', 'zsh', 'csh', 'ksh', 'fish', 'rb', 'pl', 'lua', 'tcl']);

/** 打开 target 时给 /usr/bin/open 的参数；revealed 表示改成了在 Finder 里显示。文件不存在返回 null。 */
export function openPlan(target, reveal) {
  let real;
  let info;
  try {
    real = fs.realpathSync(target); // 链接按它指向的文件判断
    info = fs.statSync(real);
  } catch {
    return null;
  }
  const show = { args: ['-R', target], revealed: true };
  if (reveal) {
    return show;
  }
  const extension = path.extname(real).slice(1).toLowerCase();
  if (RUNS.has(extension) || !(info.isFile() || info.isDirectory())) {
    return show;
  }
  if (info.isDirectory()) {
    return fs.existsSync(path.join(real, 'Contents', 'Info.plist')) ? show : { args: [real], revealed: false };
  }
  if (SCRIPTS.has(extension)) {
    return { args: ['-t', real], revealed: false };
  }
  if (!extension && info.mode & 0o111) {
    return show; // 没有扩展名的可执行文件，open 会在终端里运行它
  }
  return { args: [real], revealed: false };
}
