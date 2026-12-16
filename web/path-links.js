// 由 launcher.mjs 注入（defer），在 workspace-ui.js 之后执行。
// 终端对话里的本机路径：鼠标移上去出现下划线，点一下直接预览，按住 Cmd 点用默认应用打开。预览界面上有“用默认应用打开”
// “在 Finder 中显示”。文件夹和网页里显示不了的文件（Word、压缩包等）点一下弹出菜单。
// 在别的设备上没有这两项（它们会在这台 Mac 上弹出窗口），Cmd 点也是预览。
// 哪段文字是路径由 launcher 对照磁盘判断，见 path-links.mjs。
(function () {
  'use strict';

  var L = window.__cloudcliLocal;
  if (!L || !L.ui || !L.eachTerminal) { return; }
  var ui = L.ui;

  // ---------- Markdown 预览里的相对路径图片 ----------
  // 编辑器把 ![](图/a.png) 原样放进网页，浏览器会相对 CloudCLI 的网址去找。这里按 Markdown 文件所在的文件夹算出路径，
  // 带上登录信息读出来再换上去。远程目录（/__ssh__/…）里的也一样。不限本机。

  // node 在不在编辑器里（比如别处的图标就不是）。
  function inEditor(node) {
    var key = Object.keys(node).find(function (name) { return name.indexOf('__reactFiber$') === 0; });
    for (var fiber = key && node[key]; fiber; fiber = fiber.return) {
      if (isEditor(fiber.memoizedProps)) { return true; }
    }
    return false;
  }

  function isEditor(props) {
    return Boolean(props && props.file && typeof props.file.path === 'string' && props.file.projectId && typeof props.onClose === 'function');
  }

  // 编辑器正打开的文件 { path, projectId, name }。节点上挂的数据可能是上一次渲染的，所以从最新的组件树里找。
  function openFile() {
    return L.findInReact(function (props) { return isEditor(props) ? props.file : null; });
  }

  function resolveFrom(file, relative) {
    var parts = relative.charAt(0) === '/' ? [] : file.split('/').slice(0, -1);
    relative.split('/').forEach(function (part) {
      if (part === '..') { parts.pop(); } else if (part && part !== '.') { parts.push(part); }
    });
    return '/' + parts.filter(Boolean).join('/');
  }

  function fixImage(image) {
    var source = image.getAttribute('src');
    if (!source || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(source)) { return; }
    var file = inEditor(image) ? openFile() : null;
    if (!file || !/\.(?:md|markdown)$/i.test(file.path)) { return; }
    var relative = source.replace(/[?#].*$/, '');
    try { relative = decodeURIComponent(relative); } catch (e) { /* 文件名里本来就有 % */ }
    var target = resolveFrom(file.path, relative);
    image.removeAttribute('src');
    fetch('/api/file-tree/projects/' + encodeURIComponent(file.projectId) + '/files/content?path=' + encodeURIComponent(target), {
      headers: { authorization: 'Bearer ' + ui.authToken() },
    }).then(function (response) {
      if (!response.ok) { throw new Error(String(response.status)); }
      return response.blob();
    }).then(function (blob) {
      if (!image.isConnected || image.hasAttribute('src')) { return; }
      var url = URL.createObjectURL(/\.svg$/i.test(target) ? new Blob([blob], { type: 'image/svg+xml' }) : blob);
      function release() { URL.revokeObjectURL(url); }
      image.addEventListener('load', release, { once: true });
      image.addEventListener('error', release, { once: true });
      image.src = url;
    }).catch(function () { image.title = '找不到图片：' + target; });
  }

  new MutationObserver(function (changes) {
    changes.forEach(function (change) {
      if (change.type === 'attributes') {
        if (change.target.nodeName === 'IMG') { fixImage(change.target); }
        return;
      }
      change.addedNodes.forEach(function (node) {
        if (node.nodeName === 'IMG') { fixImage(node); }
        else if (node.firstElementChild) { Array.prototype.forEach.call(node.getElementsByTagName('img'), fixImage); }
      });
    });
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });


  var around = 8; // 长路径会折行，连同上下各几行一起判断。没重启的旧 launcher 最多收 9 行，见 find
  var ASK_DELAY_MS = 60; // 鼠标一路划过去时不逐行查
  var KEEP_MS = 15000; // 结果留多久：文件可能刚建好或刚删掉
  var KEEP_MAX = 200;
  var DRAG_PX = 4;
  var MARGIN = 6; // Claude 排版时右边留的空

  // ---------- 认路径 ----------

  // 一行的文字，以及每个字符在第几列（中文占两列）。
  function readRow(buffer, y, cols) {
    var line = buffer.getLine(y);
    if (!line) { return null; }
    var text = '';
    var columns = []; // 第 i 个字符：[从第几列, 到第几列)，从 0 数
    for (var x = 0; x < cols; x += 1) {
      var cell = line.getCell(x);
      if (!cell || cell.getWidth() === 0) { continue; }
      var chars = (cell.getChars() || ' ').normalize('NFC');
      for (var i = 0; i < chars.length; i += 1) { columns.push([x, x + cell.getWidth()]); }
      text += chars;
    }
    text = text.replace(/\s+$/, '');
    // 正文的范围：去掉框线（│ … │）
    var end = text.replace(/\s*[│┃║]$/, '').length;
    var lead = /^\s*(?:[│┃║]\s*)?/.exec(text)[0].length;
    var word = /^\S*/.exec(text.slice(lead, end))[0].length;
    return {
      text: text,
      columns: columns,
      width: end ? columns[end - 1][1] : 0,
      firstWord: word ? columns[lead + word - 1][1] - columns[lead][0] : 0,
    };
  }

  // 第 y 行（缓冲区里的行号，从 0 数）和上下几行。joins：下一行的第一个词放不进这一行，才可能是折行。
  function question(terminal, y) {
    var project = ui.currentProject();
    if (!project) { return null; }
    var buffer = terminal.buffer.active;
    var rows = [];
    var target = 0;
    for (var at = Math.max(0, y - around); at <= y + around; at += 1) {
      var row = readRow(buffer, at, terminal.cols);
      if (!row) { break; }
      if (at === y) { target = rows.length; }
      rows.push(row);
    }
    if (!rows[target] || !rows[target].text) { return null; }
    // Claude 右边留多少空不一定，所以拿附近最宽的一行当折行的位置：下一行的第一个词接在这一行后面会比它还宽，才可能是折行。
    var widest = Math.max.apply(null, rows.map(function (row) { return row.width; }));
    var limit = Math.min(terminal.cols - MARGIN, widest);
    var payload = rows.map(function (row, index) {
      var next = rows[index + 1];
      return { text: row.text, joins: Boolean(next && next.firstWord && row.width + 1 + next.firstWord > limit) };
    });
    if (!payload.some(function (row) { return /\/|\.[A-Za-z0-9]/.test(row.text); })) { return null; }
    var body = { projectId: project.projectId, rows: payload, target: target };
    return { body: body, key: JSON.stringify(body), columns: rows[target].columns };
  }

  var answers = new Map(); // key -> { at, paths }
  var unsupported = false; // 旧的 launcher 没有这个接口

  function known(ask) {
    var answer = answers.get(ask.key);
    return answer && Date.now() - answer.at < KEEP_MS ? answer.paths : null;
  }

  function find(ask) {
    return ui.send('POST', '/__local/paths/find', ask.body).then(function (result) {
      var paths = result.ok && result.body && Array.isArray(result.body.paths) ? result.body.paths : null;
      if (!paths) {
        if (result.status === 404 && !(result.body && result.body.error)) { unsupported = true; }
        if (result.status === 400 && around > 4) { around = 4; } // 旧 launcher，下次少发几行
        return [];
      }
      answers.delete(ask.key);
      answers.set(ask.key, { at: Date.now(), paths: paths });
      if (answers.size > KEEP_MAX) { answers.delete(answers.keys().next().value); }
      return paths;
    });
  }

  function install(terminal) {
    var latest = 0;
    var timer = null;
    terminal.registerLinkProvider({
      provideLinks: function (line, callback) {
        latest += 1;
        var turn = latest;
        clearTimeout(timer);
        var ask = unsupported ? null : question(terminal, line - 1);
        if (!ask) { callback(undefined); return; }
        function reply(paths) {
          if (turn !== latest) { return; } // 鼠标已经到别的行
          callback(paths.length ? paths.map(function (item) { return link(item, ask.columns, line); }) : undefined);
        }
        var ready = known(ask);
        if (ready) { reply(ready); return; }
        timer = setTimeout(function () { find(ask).then(reply); }, ASK_DELAY_MS);
      },
    });
  }

  function link(item, columns, line) {
    return {
      text: item.path,
      range: { start: { x: columns[item.start][0] + 1, y: line }, end: { x: columns[item.end - 1][1], y: line } },
      activate: function () { /* 点击在下面自己处理 */ },
    };
  }

  // ---------- 点击 ----------
  // 不用 xterm 的 activate：Claude 一重画，按下和松开就不算同一个链接，点了会没反应。Claude 自己也会响应点击
  // （比如用默认应用打开文件），两边都处理就会开两次。所以按在路径上时先不交给终端：没拖动就松开算点击，
  // 拖动了再把按下补给终端，照常选字。

  // 点的是哪一格、那附近的文字；没点在终端的文字上返回 null。
  function cellAt(event) {
    var element = event.target && event.target.closest ? event.target.closest('.xterm') : null;
    var terminal = element && opened.filter(function (item) { return item.element === element; })[0];
    if (!terminal || unsupported) { return null; }
    var screen = element.querySelector('.xterm-screen');
    var box = screen.getBoundingClientRect();
    var x = Math.floor((event.clientX - box.left) / (box.width / terminal.cols));
    var y = Math.floor((event.clientY - box.top) / (box.height / terminal.rows));
    if (x < 0 || y < 0 || x >= terminal.cols || y >= terminal.rows) { return null; }
    var ask = question(terminal, terminal.buffer.active.viewportY + y);
    return ask ? { terminal: terminal, ask: ask, x: x } : null;
  }

  function hitIn(cell, paths) {
    var item = (paths || []).filter(function (one) {
      return cell.x >= cell.ask.columns[one.start][0] && cell.x < cell.ask.columns[one.end - 1][1];
    })[0];
    return item ? { terminal: cell.terminal, item: item } : null;
  }

  // 手机上没有“鼠标移上去”，点的时候还不知道是不是路径。手指一按下就去查，等浏览器补发的鼠标事件到了再决定：
  // 还没查完就先扣着，查完是路径就打开，不是就把这次点击补给终端。点在空白处（比如输入框）不用等。
  var touchedAt = 0;
  var asking = null; // { key, done }

  function lookUp(cell) {
    if (!asking || asking.key !== cell.ask.key) {
      asking = { key: cell.ask.key, done: find(cell.ask) };
    }
    return asking.done;
  }

  function onText(cell) {
    return cell.ask.columns.some(function (column, index) {
      return cell.x >= column[0] && cell.x < column[1] && /\S/.test(cell.ask.body.rows[cell.ask.body.target].text.charAt(index));
    });
  }

  window.addEventListener('touchstart', function (event) {
    touchedAt = Date.now();
    asking = null;
    if (event.touches.length !== 1) { return; }
    var touch = event.touches[0];
    var cell = cellAt({ target: event.target, clientX: touch.clientX, clientY: touch.clientY });
    if (cell && !known(cell.ask) && onText(cell)) { lookUp(cell); }
  }, { capture: true, passive: true });
  window.addEventListener('touchend', function () { touchedAt = Date.now(); }, { capture: true, passive: true });

  function replay(type, down, target) {
    target.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, composed: true, view: window, detail: 1, button: 0, buttons: type === 'mousedown' ? 1 : 0,
      clientX: down.clientX, clientY: down.clientY, screenX: down.screenX, screenY: down.screenY, metaKey: down.metaKey,
    }));
  }

  var opened = [];
  var pressed = null;

  function swallow(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  window.addEventListener('mousedown', function (event) {
    if (!event.isTrusted) { return; } // 下面补发的
    pressed = null;
    if (event.button !== 0 || event.shiftKey || event.altKey || event.ctrlKey || event.detail > 1) { return; }
    var cell = cellAt(event);
    if (!cell) { return; }
    var paths = known(cell.ask);
    var touch = Date.now() - touchedAt < 1000;
    var hit = hitIn(cell, paths);
    var waiting = !paths && touch && onText(cell) ? lookUp(cell) : null;
    if (!hit && !waiting) { return; }
    pressed = { hit: hit, waiting: waiting, cell: cell, touch: touch, event: event, target: event.target };
    swallow(event);
  }, true);

  window.addEventListener('mousemove', function (event) {
    if (!pressed) { return; }
    var down = pressed.event;
    if (!(event.buttons & 1)) { pressed = null; return; } // 在窗口外面松开了
    if (Math.abs(event.clientX - down.clientX) <= DRAG_PX && Math.abs(event.clientY - down.clientY) <= DRAG_PX) {
      swallow(event);
      return;
    }
    var target = pressed.target.isConnected ? pressed.target : pressed.cell.terminal.element;
    pressed = null;
    replay('mousedown', down, target);
  }, true);

  window.addEventListener('mouseup', function (event) {
    if (!pressed || event.button !== 0) { return; }
    var click = pressed;
    pressed = null;
    swallow(event);
    if (click.waiting) {
      click.waiting.then(function (paths) {
        var found = hitIn(click.cell, paths);
        if (found) { activate(found, event.clientX, event.clientY, true, true); return; }
        var target = click.target.isConnected ? click.target : click.cell.terminal.element;
        if (!target) { return; } // 已经切到别的对话
        replay('mousedown', click.event, target);
        replay('mouseup', click.event, target);
        click.cell.terminal.focus();
      });
      return;
    }
    if (click.event.metaKey && ui.IS_LOCAL) {
      click.hit.terminal.focus();
      openPath(click.hit.item, false);
    } else {
      activate(click.hit, event.clientX, event.clientY, click.touch, false);
    }
  }, true);

  // late：是等查完路径才打开的，已经不算在点击里，这时开新标签页会被浏览器拦住，所以改成弹菜单让人再点一下。
  function activate(hit, x, y, touch, late) {
    if (!canPreview(hit.item) || (late && needsTab(hit.item)) || !preview(hit.item)) { showMenu(hit, x, y, touch); }
  }

  // ---------- 预览 ----------
  // 一般用主程序自带的编辑器面板，在 Shell 旁边打开：图片、PDF、音视频直接显示，代码和文字带高亮，Markdown 切到渲染好的样子。
  // 项目外面的文件由 launcher 读（见 launcher.mjs 的 handleOutsideFile）。
  // 编辑器要把文件整个读进来，所以大文件在新标签页里打开，用到哪里读到哪里（见 viewer.html）；HTML 也在新标签页里（见 preview-files.mjs）。
  var LARGE_TEXT = 5 * 1024 * 1024;
  var LARGE_MEDIA = 50 * 1024 * 1024;
  var MEDIA = /\.(?:mp4|m4v|mov|webm|ogv|mp3|wav|m4a|aac|flac|opus|oga|ogg|weba)$/i;
  var IMAGE = /\.(?:png|apng|jpe?g|gif|svg|webp|ico|bmp|avif)$/i; // 图片只能整张读

  // 网页里显示不了的。其余的都当文字或图片等试着显示。
  var NO_PREVIEW = new RegExp('\\.(?:' + [
    'zip|tar|t?gz|rar|7z|bz2|xz|zst|dmg|iso|img|pkg|mpkg|xip',
    'app|exe|dll|so|dylib|a|o|node|wasm|class|jar|war|pyc|pyo|msi|bin|dat',
    'docx?|xlsx?|pptx?|od[tsp]|pages|numbers|key|rtfd?|epub|sketch|psd|ai',
    'avi|mkv|flv|wmv|heic|heif|tiff?|ttf|otf|ttc|woff2?|eot',
    'db|sqlite3?|parquet|npy|npz|pkl|pt|safetensors|gguf',
  ].join('|') + ')$', 'i');

  function canPreview(item) { return !item.directory && !NO_PREVIEW.test(item.path); }

  function isLarge(item) {
    if (!item.size || IMAGE.test(item.path) || !canPreview(item)) { return false; }
    return item.size > (/\.pdf$/i.test(item.path) || MEDIA.test(item.path) ? LARGE_MEDIA : LARGE_TEXT);
  }

  function needsTab(item) { return /\.html?$/i.test(item.path) || isLarge(item); }

  // 左边的文件目录也用：大文件在新标签页打开，返回 true；不算大的返回 false。
  L.previewLarge = function (item) { return isLarge(item) && openPreviewTab(item); };

  // 打不开（新标签页被拦住等）返回 false。
  function preview(item) {
    if (needsTab(item)) { return openPreviewTab(item); }
    if (!ui.openFileInEditor(item.path)) { return false; }
    if (!/\.(?:md|markdown)$/i.test(item.path)) { return true; }
    // 编辑器打开 Markdown 时先显示源码；等它读完文件，点一次它自己的“预览”开关。已经是预览就不动。
    ui.whenReady(function () {
      return L.findInReact(function (props) {
        return typeof props.onToggleMarkdownPreview === 'function' && props.file && props.file.path === item.path ? props : null;
      });
    }, function (props) {
      if (!props.markdownPreview) { props.onToggleMarkdownPreview(); }
    });
    return true;
  }

  // 在新标签页里用 viewer.html 显示。
  function openPreviewTab(item) {
    var project = ui.currentProject();
    var page = project && window.open('', '_blank'); // 要在点击时马上打开，等有了地址再开会被浏览器拦住
    if (!page) { ui.toast('浏览器拦住了新标签页'); return false; }
    page.opener = null;
    ui.send('POST', '/__local/preview', { projectId: project.projectId, path: item.path }).then(function (result) {
      if (!result.ok || !result.body || !result.body.url) {
        page.close();
        ui.toast(ui.errorText(result, '读取失败'));
        return;
      }
      page.location.replace(new URL('/__local/viewer#' + new URLSearchParams({
        src: result.body.url, path: item.path, project: project.projectId, local: ui.IS_LOCAL ? '1' : '0',
        dark: document.documentElement.classList.contains('dark') ? '1' : '0',
      }), window.location.href).href);
    });
    return true;
  }

  // 阅读视图（reader.js）里点了一段像路径的文字：是文件就和终端里点路径一样处理。返回是不是路径。
  L.openPathText = function (text, x, y) {
    var project = ui.currentProject();
    if (!project || !text) { return Promise.resolve(false); }
    return ui.send('POST', '/__local/paths/find', { projectId: project.projectId, rows: [{ text: text, joins: false }], target: 0 }).then(function (result) {
      var item = result.ok && result.body && Array.isArray(result.body.paths) ? result.body.paths[0] : null;
      if (!item) { return false; }
      activate({ terminal: null, item: item }, x, y, true, true);
      return true;
    });
  };

  // ---------- 编辑器面板顶栏的按钮 ----------
  // 顶栏是主程序画的，只在它那排按钮最前面插一组自己的；点的时候再看正打开的是哪个文件。从左边文件目录打开的也有。

  function syncFileActions() {
    document.querySelectorAll('h3.truncate.text-sm').forEach(function (title) {
      var header = title.closest('.border-b');
      var existing = header && header.querySelector('.local-file-actions');
      var file = header && inEditor(title) ? openFile() : null;
      if (!file || file.path.charAt(0) !== '/' || file.path.indexOf('/__ssh__/') === 0) { // 远程目录里的文件不在这台 Mac 上
        if (existing) { existing.remove(); }
        return;
      }
      if (existing) { return; }
      var last = header.lastElementChild;
      var sample = last && (last.nodeName === 'BUTTON' ? last : last.querySelector('button:last-of-type'));
      if (!sample) { return; }
      function button(label, name, action) {
        return ui.el('button', {
          type: 'button', class: sample.className, title: label, 'aria-label': label,
          onclick: function () { var now = openFile(); if (now) { action({ path: now.path }); } },
        }, [ui.icon(name)]);
      }
      var group = ui.el('span', { class: 'local-file-actions' }, [
        ui.IS_LOCAL && button('用默认应用打开', 'launch', function (item) { openPath(item, false); }),
        ui.IS_LOCAL && button('在 Finder 中显示', 'folder', function (item) { openPath(item, true); }),
        header.querySelector('p[title]') ? null : button('复制路径', 'copy', copyPath), // 图片、PDF 的顶栏没有自带的复制
      ]);
      if (last === sample) { header.insertBefore(group, last); } else { last.insertBefore(group, last.firstChild); }
    });
  }
  setInterval(syncFileActions, 500);

  // ---------- 菜单 ----------

  function openPath(item, reveal) {
    var project = ui.currentProject();
    if (!project) { return; }
    ui.send('POST', '/__local/paths/open', { projectId: project.projectId, path: item.path, reveal: reveal }).then(function (result) {
      if (!result.ok) { ui.toast(ui.errorText(result, '打开失败')); return; }
      var revealed = result.body && result.body.revealed;
      ui.toast(reveal ? '已在 Finder 中显示' : revealed ? '不能直接打开这种文件，已在 Finder 中显示' : '已打开');
    });
  }

  // 用 http 加 IP 打开网页时浏览器不给 navigator.clipboard，所以走老办法。
  function copyPath(item) {
    var before = document.activeElement; // 终端的输入框，复制完还给它
    var area = ui.el('textarea', { style: 'position: fixed; top: 0; opacity: 0;' });
    area.value = item.path;
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { /* 下面提示 */ }
    area.remove();
    if (before && before.focus) { before.focus({ preventScroll: true }); }
    ui.toast(ok ? '已复制路径' : '复制失败');
  }

  var menu = null; // { node, terminal }

  function closeMenu() {
    if (!menu) { return; }
    var closing = menu;
    menu = null;
    var focused = closing.node.contains(document.activeElement);
    closing.node.remove();
    if (focused && closing.terminal && closing.terminal.element && closing.terminal.element.isConnected) { closing.terminal.focus(); }
  }

  function placeMenu() {
    var node = menu.node;
    node.style.left = Math.max(8, Math.min(menu.x, window.innerWidth - node.offsetWidth - 8)) + 'px';
    var below = menu.y + 10 + node.offsetHeight <= window.innerHeight;
    node.style.top = (below ? menu.y + 10 : Math.max(8, Math.min(menu.y, window.innerHeight) - node.offsetHeight - 10)) + 'px';
  }

  function showMenu(hit, x, y, touch) {
    closeMenu();
    var item = hit.item;
    function choice(label, name, action) {
      return ui.menuItem(label, { icon: name, onclick: function () { closeMenu(); action(); } });
    }
    var node = ui.el('div', { class: 'lh-menu', role: 'menu', 'aria-label': '路径操作', id: 'local-path-menu' }, [
      ui.el('div', { class: 'lh-menu-label', text: item.path }),
      canPreview(item) ? choice('预览', 'eye', function () { preview(item); }) : null,
      ui.IS_LOCAL && choice(item.directory ? '打开文件夹' : '用默认应用打开', item.directory ? 'folder' : 'file', function () { openPath(item, false); }),
      ui.IS_LOCAL && choice('在 Finder 中显示', 'reveal', function () { openPath(item, true); }),
      choice('复制路径', 'copy', function () { copyPath(item); }),
    ]);
    document.body.appendChild(node);
    menu = { node: node, terminal: hit.terminal, x: x, y: y };
    placeMenu();
    if (!touch) { node.querySelector('button').focus({ preventScroll: true }); } // 手机上抢走焦点会让键盘收起来，画面跟着跳
  }

  window.addEventListener('pointerdown', function (event) {
    if (menu && !menu.node.contains(event.target)) { closeMenu(); }
  }, true);
  window.addEventListener('wheel', function (event) {
    if (menu && !menu.node.contains(event.target)) { closeMenu(); }
  }, { capture: true, passive: true });
  window.addEventListener('blur', closeMenu);
  window.addEventListener('resize', function () { if (menu) { placeMenu(); } }); // 手机键盘弹出、收起也会触发，不能关
  window.addEventListener('keydown', function (event) {
    if (!menu) { return; }
    if (event.key === 'Escape') { swallow(event); closeMenu(); return; }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') { return; }
    swallow(event);
    var buttons = Array.prototype.slice.call(menu.node.querySelectorAll('button'));
    var next = buttons.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1);
    buttons[(next + buttons.length) % buttons.length].focus();
  }, true);

  var style = document.createElement('style');
  style.textContent = '.local-file-actions { display: inline-flex; align-items: center; gap: 2px; flex: none; }'
    + '.local-file-actions .l-icon, .local-file-actions .l-icon svg { display: block; width: 16px; height: 16px; }'
    + '#local-path-menu { position: fixed; right: auto; z-index: 10000; max-width: min(420px, calc(100vw - 16px)); }'
    + '#local-path-menu .lh-menu-label { font-weight: 400; line-height: 1.4; overflow-wrap: anywhere; }';
  document.head.appendChild(style);

  // ---------- Claude 自己输出的网址链接 ----------
  // Claude 会把对话里的网址做成终端超链接（OSC 8，下面画虚线的那种），但它找网址时不认中文标点：
  // “（http://127.0.0.1:8860/）换成……”整段都算进链接，点开的地址也是错的。终端自带的网址识别也有这个问题，见 shell-terminal.mjs。
  // 这里在写进终端前改：网址从第一个中文字符、中文标点或全角符号处截断，屏幕上的链接也在那个字之前结束。
  // 网址里直接写汉字的（少见）会被截短。
  var LINK_STOP = /[\u2018-\u201f\u2026\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/;
  var LINK_CLOSE = '\x1b]8;;\x07';
  var MAX_HELD = 4096; // 没写完的控制序列最多先扣下这么多，等下一段输出接上

  function createLinkTrimmer() {
    var held = '';
    var cutting = false; // 正在写一个截短过的链接的文字，遇到中文就结束链接

    function link(body, ending) {
      var at = body.indexOf(';', 2);
      if (at < 0) { return '\x1b]' + body + ending; }
      var uri = body.slice(at + 1);
      var cut = uri ? uri.search(LINK_STOP) : -1;
      cutting = false;
      if (cut < 0) { return '\x1b]' + body + ending; }
      var trimmed = uri.slice(0, cut);
      if (!/^[a-z][a-z0-9+.-]*:\/\/[^/]/i.test(trimmed)) { return LINK_CLOSE; } // 截完不剩网址：不当链接
      cutting = true;
      return '\x1b]' + body.slice(0, at + 1) + trimmed + ending;
    }

    function plain(text) {
      if (!cutting) { return text; }
      var cut = text.search(LINK_STOP);
      if (cut < 0) { return text; }
      cutting = false;
      return text.slice(0, cut) + LINK_CLOSE + text.slice(cut);
    }

    return {
      push: function (chunk) {
        var text = held + chunk;
        held = '';
        if (!cutting && text.indexOf('\x1b]') < 0 && text.charAt(text.length - 1) !== '\x1b') { return text; }
        var out = '';
        var i = 0;
        while (i < text.length) {
          var esc = text.indexOf('\x1b', i);
          out += plain(text.slice(i, esc < 0 ? text.length : esc));
          if (esc < 0) { break; }
          if (esc === text.length - 1) { held = '\x1b'; break; }
          if (text.charAt(esc + 1) !== ']') { out += '\x1b'; i = esc + 1; continue; } // 其他控制序列都是英文字符，照常往下看
          var bell = text.indexOf('\x07', esc);
          var st = text.indexOf('\x1b\\', esc);
          var end = bell < 0 ? st : st < 0 ? bell : Math.min(bell, st);
          if (end < 0) {
            if (text.length - esc > MAX_HELD) { out += text.slice(esc); } else { held = text.slice(esc); }
            break;
          }
          var ending = end === bell ? '\x07' : '\x1b\\';
          var body = text.slice(esc + 2, end);
          out += body.slice(0, 2) === '8;' ? link(body, ending) : '\x1b]' + body + ending;
          i = end + ending.length;
        }
        return out;
      },
      // 扣下的半截控制序列，原样交出去
      flush: function () { var rest = held; held = ''; return rest; },
      holding: function () { return held !== ''; },
    };
  }
  L.createLinkTrimmer = createLinkTrimmer;

  function trimLinks(terminal) {
    var write = terminal.write.bind(terminal);
    var trimmer = createLinkTrimmer();
    var timer = null;
    terminal.write = function (data, callback) {
      if (typeof data !== 'string') { return write(data, callback); }
      clearTimeout(timer);
      var out = trimmer.push(data);
      if (trimmer.holding()) { // 一般下一段马上就到；等不到就原样写出去
        timer = setTimeout(function () { var rest = trimmer.flush(); if (rest) { write(rest); } }, 50);
      }
      return write(out, callback);
    };
  }

  L.eachTerminal(function (terminal) {
    opened = opened.filter(function (item) { return item.element && item.element.isConnected; });
    opened.push(terminal);
    trimLinks(terminal);
    install(terminal);
  });
})();
