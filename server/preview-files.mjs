// 预览用的文件地址：/__local/api/preview/<随机码>/<相对路径>。
//
// 网页里的 <img>、<link>、<video> 发请求时不会带登录信息，所以登录后的网页先来要一个带随机码的地址，之后凭地址就能读。
// 一个随机码对应一个文件夹（项目目录，或者项目外文件所在的文件夹），只能读里面的文件，launcher 重启后失效。
// 有了真实的地址，HTML 里的相对路径就能找到文件；支持 Range，大文件、视频只读用到的部分。
//
// HTML 和 CloudCLI 是同一个网址，直接打开的话里面的脚本能读到登录信息。所以给它加上 CSP sandbox，
// 浏览器会把它当成另一个来源：读不到登录信息，也读不到 .env、.json 这些文件的内容（和双击打开 HTML 一样）。
// 地址里有 /api/ 是因为 CloudCLI 的 Service Worker 遇到 /api/ 不插手，别的会被它缓存。
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

export const PREVIEW_PREFIX = '/__local/api/preview/';
const MAX_ROOTS = 200;
const SANDBOX = 'sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads';

const TYPES = {
  html: 'text/html', htm: 'text/html', xhtml: 'application/xhtml+xml', xml: 'text/xml', svg: 'image/svg+xml',
  css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', map: 'application/json', wasm: 'application/wasm',
  txt: 'text/plain', md: 'text/plain', csv: 'text/plain', log: 'text/plain', vtt: 'text/vtt',
  png: 'image/png', apng: 'image/apng', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/ogg', oga: 'audio/ogg', ogg: 'audio/ogg', weba: 'audio/webm',
  pdf: 'application/pdf',
};
// 沙盒里的页面算别的来源，字体和 <script type="module"> 要明确允许跨来源才能加载。
const CROSS_ORIGIN = new Set(['css', 'js', 'mjs', 'wasm', 'woff', 'woff2', 'ttf', 'otf']);
// 浏览器自带的 PDF 阅读器在沙盒里打不开；PDF 不会当成网页运行，可以不加。
const NO_SANDBOX = new Set(['pdf']);

const inside = (root, target) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** 解析 Range 头。没有或看不懂返回 null（给整个文件），超出范围返回 false。 */
export function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!match || (!match[1] && !match[2])) {
    return null;
  }
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start >= size || start > end ? false : { start, end };
}

// HTML 自己没写编码时按 UTF-8 显示，否则中文会乱码。
async function declaresCharset(handle) {
  const { buffer, bytesRead } = await handle.read(Buffer.alloc(1024), 0, 1024, 0);
  return /charset\s*=/i.test(buffer.toString('latin1', 0, bytesRead));
}

export function createPreviews() {
  const tokens = new Map(); // 文件夹 -> 随机码，按最近使用排序
  const roots = new Map(); // 随机码 -> 文件夹

  /** 给一个文件发地址。文件不存在时抛出 ENOENT。 */
  async function issue(project, file) {
    const real = await fs.promises.realpath(file);
    const realProject = await fs.promises.realpath(project);
    const root = inside(realProject, real) ? realProject : path.dirname(real);
    const token = tokens.get(root) ?? randomBytes(24).toString('base64url');
    tokens.delete(root);
    tokens.set(root, token);
    roots.set(token, root);
    if (tokens.size > MAX_ROOTS) {
      const [oldest, expired] = tokens.entries().next().value;
      tokens.delete(oldest);
      roots.delete(expired);
    }
    return PREVIEW_PREFIX + token + '/' + path.relative(root, real).split(path.sep).map(encodeURIComponent).join('/');
  }

  function fail(res, status, text) {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(text);
  }

  async function serve(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return fail(res, 405, '只能读取');
    }
    let parts;
    try {
      parts = req.url.split(/[?#]/)[0].slice(PREVIEW_PREFIX.length).split('/').map(decodeURIComponent);
    } catch {
      return fail(res, 400, '地址无效');
    }
    const root = roots.get(parts.shift());
    if (!root) {
      return fail(res, 404, '预览已失效，请回到对话里重新点一次“预览”。');
    }
    const wanted = path.join(root, ...parts);
    if (parts.some((part) => part.includes('\0')) || !inside(root, wanted)) {
      return fail(res, 404, '文件不存在');
    }
    let handle;
    try {
      const real = await fs.promises.realpath(wanted);
      if (!inside(root, real)) {
        return fail(res, 404, '文件不存在');
      }
      handle = await fs.promises.open(real, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); // 万一是管道，不会一直等着
      const info = await handle.stat();
      if (!info.isFile()) {
        return fail(res, 404, '文件不存在');
      }
      const extension = path.extname(real).slice(1).toLowerCase();
      let type = TYPES[extension] ?? 'application/octet-stream';
      if (/^text\/(?:plain|css|javascript|vtt)$/.test(type) || (type === 'text/html' && !(await declaresCharset(handle)))) {
        type += '; charset=utf-8';
      }
      const headers = {
        'content-type': type,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cache-control': 'no-store',
        'accept-ranges': 'bytes',
        ...(NO_SANDBOX.has(extension) ? {} : { 'content-security-policy': SANDBOX }),
        ...(CROSS_ORIGIN.has(extension) ? { 'access-control-allow-origin': '*' } : {}),
      };
      const range = parseRange(req.headers.range, info.size);
      if (range === false) {
        res.writeHead(416, { 'content-range': `bytes */${info.size}`, 'cache-control': 'no-store' });
        return res.end();
      }
      const start = range?.start ?? 0;
      const end = range?.end ?? info.size - 1;
      headers['content-length'] = String(end - start + 1);
      if (range) {
        headers['content-range'] = `bytes ${start}-${end}/${info.size}`;
      }
      res.writeHead(range ? 206 : 200, headers);
      if (req.method === 'HEAD' || end < start) {
        return res.end();
      }
      await pipeline(handle.createReadStream({ start, end, autoClose: false }), res);
    } catch (error) {
      if (res.headersSent) {
        res.destroy(); // 传到一半断了：视频跳到别处、关掉页面都会这样
      } else if (error.code === 'EACCES' || error.code === 'EPERM') {
        fail(res, 403, '没有权限读这个文件');
      } else {
        fail(res, 404, '文件不存在');
      }
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  return { issue, serve };
}
