// 界面上显示的名字，在 ~/.hub-ui/config.json 的 name 里改，重启后生效（主程序的缓存地址带着名字，会自己换新）。
// 只换平时看得到的地方；“关于”里的版本、开源声明、官方插件这些说的是上游软件 CloudCLI，保持原样。

import fs from 'node:fs';
import path from 'node:path';
import { ROOT, displayName } from './config.mjs';

export const NAME = displayName();

// 图标在 brand/：icon 是圆角的（浏览器标签、页面里），full 是铺满的（加到手机桌面时由系统裁成圆角）。改了图标就把 ICON_VERSION 加一。
export const ICON_VERSION = 1;
const ICON_DIR = path.join(ROOT, 'brand');

/** 这个地址该给哪个图标文件；不是图标返回 null。 */
export function brandIcon(pathname) {
  const size = /^\/(?:logo-|icons\/icon-)(\d+)(?:x\1)?\.png$/.exec(pathname)?.[1];
  const name = pathname === '/favicon.svg' || pathname === '/logo.svg' ? 'icon.svg'
    : pathname === '/favicon.png' ? 'icon-64.png'
      : size ? `${pathname.startsWith('/icons/') ? 'full' : 'icon'}-${size}.png`
        : /^\/icons\/icon-\d+x\d+\.svg$/.test(pathname) ? 'icon-full.svg' : null;
  const file = name && path.join(ICON_DIR, name);
  return file && fs.existsSync(file) ? { file, type: name.endsWith('.svg') ? 'image/svg+xml' : 'image/png' } : null;
}

const TEXTS = [
  ['"/logo.svg"', `"/logo.svg?brand=${ICON_VERSION}"`],
  ['"CloudCLI UI"', `"${NAME}"`], // 浏览器标题、通知
  ['title:"CloudCLI"', `title:"${NAME}"`], // 左侧边栏顶上
  ['alt:"CloudCLI"', `alt:"${NAME}"`],
  ['children:"CloudCLI"}),s.jsx("p",{className:"sr-only"', `children:"${NAME}"}),s.jsx("p",{className:"sr-only"`], // 启动画面
  ['loading:"正在加载 CloudCLI"', `loading:"正在加载 ${NAME}"`],
  ['loading:"Loading CloudCLI"', `loading:"Loading ${NAME}"`],
  ['description:"登录您的 CloudCLI 账户"', `description:"登录您的 ${NAME} 账户"`],
  ['description:"Sign in to your CloudCLI self-hosted account"', `description:"Sign in to your ${NAME} account"`],
  ['footerText:"Enter your credentials to access CloudCLI"', `footerText:"Enter your credentials to access ${NAME}"`],
];

/** 改主程序里的名字；对不上的跳过，只是那一处还显示原名。 */
export function patchBrand(source) {
  let result = source;
  for (const [from, to] of TEXTS) {
    if (!result.includes(from)) {
      console.error(`[brand] 没找到 ${from.slice(0, 50)}，CloudCLI 可能已升级；这一处还显示原名。`);
      continue;
    }
    result = result.replaceAll(from, () => to);
  }
  return result;
}

/** 网页标题，以及加到手机、Dock 时用的名字。 */
export function brandHtml(html) {
  return html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${NAME}</title>`)
    .replace(/(<link rel="(?:icon|apple-touch-icon)"[^>]*href="[^"?]*)"/g, (_, head) => `${head}?brand=${ICON_VERSION}"`) // 浏览器会把图标记很久
    .replace(/(<meta name="apple-mobile-web-app-title" content=")[^"]*/, (_, head) => head + NAME);
}

export function brandManifest(text) {
  return JSON.stringify({ ...JSON.parse(text), name: NAME, short_name: NAME, description: NAME });
}
