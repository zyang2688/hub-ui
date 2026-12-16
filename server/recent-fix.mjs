// 修正侧栏“对话”列表（按时间排的那个）不跟着更新的问题。
// CloudCLI 只在打开这个标签时拉一次列表，之后实时推送只改标题，不改时间和顺序，
// 所以继续一个旧对话，它不会移到最前，时间也停在打开标签那一刻。
// 项目列表本身是实时的，这里让“对话”列表也从项目列表取最新时间，并补上新会话，再重新排序。
// 合并逻辑在 ui.js 的 __cloudcliMergeRecent 里，这里只负责改主程序的代码。
//
// 主程序文件名带内容哈希，浏览器和 Service Worker 都会把它永久缓存，所以改过的版本换一个带
// ?local= 的地址，再用 import map 把其他代码块对它的引用也指过去，保证页面里只有一份主程序。

import { ICON_VERSION, NAME } from './brand.mjs';

/** 改了补丁内容就换这个值，已经缓存了旧补丁的浏览器才会重新下载。 */
export const PATCH_VERSION = `recent-5-${Buffer.from(NAME).toString('hex')}-${ICON_VERSION}`; // 名字、图标改了也要换。 2：加了 shell-labels.mjs 的按钮改名；3：加了 shell-terminal.mjs；4：终端网址遇到中文结束；5：跟到新会话时不断开 Shell

const ENTRY_TAG = /<script type="module" crossorigin src="(\/assets\/index-[\w-]+\.js)"><\/script>/;
export const ENTRY_PATH = /^\/assets\/index-[\w-]+\.js$/;

// “对话”列表的标题合并：useMemo(() => { ...; return changed ? next : rows }, [projects, rows])
const RECENT_MEMO = /(if\((\w+)\.length===0\)return \2;const \w+=new Map;for\(const \w+ of (\w+)\)for\(const \w+ of \w+\.sessions\?\?\[\]\)\{[^}]*?\.summary\.trim\(\):"";[^]*?\.sessionTitle\?[^]*?)return (\w+\?\w+:\2)\},\[\3,\2\]\)/g;

/**
 * 给页面加 import map，并让入口脚本走改过的地址。没找到入口就原样返回。
 * import map 要排在所有模块脚本和 modulepreload 之前，所以返回的片段由调用方放在 <head> 最前面。
 */
export function rewriteHtml(html) {
  const match = html.match(ENTRY_TAG);
  if (!match) {
    console.error('[recent-fix] 页面里没找到主程序入口，CloudCLI 可能已升级；本次跳过这项修正。');
    return { html, head: '' };
  }
  const entry = match[1];
  const patched = `${entry}?local=${PATCH_VERSION}`;
  const importMap = JSON.stringify({ imports: { [entry]: patched } });
  return {
    html: html.replace(match[0], () => match[0].replace(entry, patched)),
    head: `<script type="importmap">${importMap}</script>`,
  };
}

/** 改主程序代码；对不上就原样返回，页面照常工作，只是没有这项修正。 */
export function patchBundle(source) {
  const matches = [...source.matchAll(RECENT_MEMO)];
  if (matches.length !== 1) {
    console.error(`[recent-fix] 主程序里“对话”列表的代码找到 ${matches.length} 处，CloudCLI 可能已升级；本次跳过这项修正。`);
    return source;
  }
  const [whole, body, rows, projects, result] = matches[0];
  const merge = 'globalThis.__cloudcliMergeRecent';
  const replacement = `${body}return ${merge}?${merge}(${projects},${result}):${result}},[${projects},${rows}])`;
  return source.replace(whole, () => replacement);
}
